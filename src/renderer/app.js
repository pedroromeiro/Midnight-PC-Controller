import { resolveAccent } from "./accent.js";
import { Player, openMicrophone, readLevel } from "./audio.js";
import { startCore } from "./core.js";
import { Preferences } from "./settings.js";
import { VisionController } from "./vision.js";

const { midnight } = window;
const $ = (id) => document.getElementById(id);

const STATES = {
  offline: "Conectando",
  idle: "À disposição",
  listening: "Ouvindo",
  thinking: "Pensando",
  acting: "Agindo",
  speaking: "Falando",
};
const CORE_CYCLE = ["eclipse", "neural", "sentinel"];
const SLASH_COMMANDS = [
  { cmd: "/briefing", desc: "Resumo do dia (clima, notícias, lembretes, agenda)", send: "resumo do dia" },
  { cmd: "/clima", desc: "Previsão do tempo atual", send: "como está o tempo" },
  { cmd: "/noticias", desc: "Principais manchetes de hoje", send: "quais as notícias de hoje" },
  { cmd: "/saude", desc: "Saúde do PC (0-100) e uso de memória", send: "saúde do pc" },
  { cmd: "/tela", desc: "Ler a tela localmente (100% privado)", send: "o que tem na minha tela" },
  { cmd: "/lembretes", desc: "Listar lembretes ativos", send: "quais meus lembretes" },
  { cmd: "/memoria", desc: "Ver fatos salvos na memória", send: "o que você lembra sobre mim" },
  { cmd: "/rotinas", desc: "Listar rotinas por voz", send: "quais minhas rotinas" },
  { cmd: "/visao", desc: "Alternar modo visão pela webcam", run: () => void vision.toggle() },
  { cmd: "/neural", desc: "Ativar núcleo Neural Orb WebGL2", run: () => request("set", { name: "visual.core", value: "neural" }) },
  { cmd: "/sentinel", desc: "Ativar holograma humanoide Sentinel", run: () => request("set", { name: "visual.core", value: "sentinel" }) },
  { cmd: "/eclipse", desc: "Voltar para o núcleo Eclipse clássico", run: () => request("set", { name: "visual.core", value: "eclipse" }) },
];

const MAX_ITEMS = 120;
const PROBLEM_MS = 9000;
const CAPTION_MS = 9000;
const BROWSER_WAIT_MS = 40000;
const UPDATED_MS = 60000;

let state = "offline";
let busy = false;
let microphone = null;
let values = {};
let problemTimer = null;
let captionTimer = null;
let browsersTimer = null;
let interactive = false;
let slashIndex = 0;
const drafts = new Map();

const request = (name, argument) =>
  midnight.request(name, argument).catch((err) => showProblem(err.message.replace(/^.*?Error: /, "")));

const player = new Player(() => request("drained"));
const preferences = new Preferences({
  readLevel: () => readLevel(microphone?.analyser),
  recordClip: recordVoiceClip,
});
const core = startCore({
  eclipseCanvas: $("eclipse"),
  neuralCanvas: $("neural"),
  sentinelCanvas: $("sentinel"),
  dialCanvas: $("dial"),
  readLevel: () => {
    if (state === "listening") return readLevel(microphone?.analyser);
    return readLevel(player.analyser);
  },
});

const vision = new VisionController({
  container: $("vision-box"),
  isBusy: () => busy || state === "speaking" || state === "thinking" || state === "acting",
  onStop: () => request("stop"),
  onAsk: (text, frame) => request("send", { text, frame }),
});

// Helper to record a 16 kHz mono Int16 PCM clip for local Voice ID enrollment
async function recordVoiceClip(durationMs = 3600) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      ...(values["listen.microphone"] ? { deviceId: { exact: values["listen.microphone"] } } : {}),
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
    },
  });
  const ctx = new AudioContext({ sampleRate: 16000 });
  await ctx.audioWorklet.addModule("microphone-worklet.js");
  const source = ctx.createMediaStreamSource(stream);
  const worklet = new AudioWorkletNode(ctx, "microphone", { numberOfOutputs: 0 });
  const chunks = [];
  worklet.port.onmessage = ({ data }) => chunks.push(new Uint8Array(data));
  source.connect(worklet);
  await new Promise((r) => setTimeout(r, durationMs));
  for (const t of stream.getTracks()) t.stop();
  await ctx.close();
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

// ---- Rendering ----

function setState(next, nextBusy = false) {
  state = next;
  busy = nextBusy;
  document.body.dataset.state = next;
  $("state").textContent = STATES[next];
  $("stop").hidden = !(busy || ["listening", "speaking"].includes(next));
  $("link-ai").dataset.online = next !== "offline";
  $("link-ai").querySelector("span").textContent = next === "offline" ? "conectando" : "conectado";
  core.setState(next);
}

function setMode({ mode, side, maximized }) {
  document.body.dataset.mode = mode;
  document.body.dataset.side = side;
  document.body.dataset.maximized = maximized;
  $("maximize").textContent = maximized ? "Restaurar" : "Maximizar";
  interactive = false;
}

function setCaption(text, { hold = false } = {}) {
  clearTimeout(captionTimer);
  $("caption").textContent = text;
  if (text && !hold) captionTimer = setTimeout(() => ($("caption").textContent = ""), CAPTION_MS);
}

function showProblem(message) {
  clearTimeout(problemTimer);
  $("problem").textContent = message;
  $("problem").hidden = false;
  core.pulseError();
  problemTimer = setTimeout(() => ($("problem").hidden = true), PROBLEM_MS);
}

function append(list, item) {
  const pinned = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  list.append(item);
  while (list.children.length > MAX_ITEMS) list.firstElementChild.remove();
  if (pinned) list.scrollTop = list.scrollHeight;
  $(`${list.id}-empty`).hidden = true;
}

function showMessage({ id, role, text }) {
  let item = document.querySelector(`#messages [data-id="${CSS.escape(id)}"]`);
  if (!item) {
    item = document.createElement("li");
    item.dataset.id = id;
    item.className = role;
    append($("messages"), item);
  }
  item.textContent = text;
  $("messages").scrollTop = $("messages").scrollHeight;
}

function showAction({ id, label, status, ms, error, preview, detail }) {
  let item = document.querySelector(`#actions [data-id="${CSS.escape(id)}"]`);
  if (!item) {
    if (!label) return;
    item = document.createElement("li");
    item.dataset.id = id;
    const row = document.createElement("div");
    row.className = "act-row";
    const span = document.createElement("span");
    span.className = "act-label";
    const time = document.createElement("small");
    row.append(span, time);
    const pre = document.createElement("pre");
    pre.className = "act-detail";
    pre.hidden = true;
    item.append(row, pre);
    item.addEventListener("click", () => {
      if (pre.textContent) pre.hidden = !pre.hidden;
    });
    append($("actions"), item);
  }
  item.dataset.status = status;
  const row = item.firstElementChild;
  const pre = item.lastElementChild;
  if (label) {
    row.firstElementChild.textContent = preview ? `${label}` : label;
    setCaption(label, { hold: true });
  }
  if (ms != null) row.lastElementChild.textContent = ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1).replace(".", ",")} s`;
  if (detail || error) {
    pre.textContent = [detail, error ? `Erro: ${error}` : ""].filter(Boolean).join("\n");
    if (error) item.title = error;
  }
}

function showPermissions(requests) {
  const [pending] = requests;
  $("permission").hidden = !pending;
  if (!pending) return;
  $("permission").dataset.id = pending.id;
  const risk = pending.risk || "medium";
  const badge = $("permission-risk");
  badge.dataset.risk = risk;
  badge.textContent = pending.riskLabel || (risk === "high" ? "Alto" : risk === "medium" ? "Médio" : "Baixo");
  $("permission-text").textContent = pending.question;
  $("permission-detail").textContent = pending.detail || "";
}

function showReminders(list = []) {
  const box = $("reminders-box");
  const ul = $("reminders-list");
  box.hidden = !list.length;
  ul.replaceChildren(
    ...list.slice(0, 5).map((item) => {
      const li = document.createElement("li");
      const time = new Date(item.dueAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
      const text = document.createElement("span");
      text.textContent = `${time} · ${item.text}`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "✕";
      btn.title = "Cancelar lembrete";
      btn.addEventListener("click", () => request("reminders", { action: "cancel", id: item.id }));
      li.append(text, btn);
      return li;
    }),
  );
}

function showAppUsage(apps = []) {
  const box = $("usage-box");
  const ul = $("usage-list");
  box.hidden = !apps.length;
  ul.replaceChildren(
    ...apps.slice(0, 4).map((app) => {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = app.name;
      const dur = document.createElement("small");
      dur.textContent = app.formatted;
      li.append(name, dur);
      return li;
    }),
  );
}

function setGauge(id, value, text) {
  const gauge = $(`gauge-${id}`);
  gauge.hidden = false;
  gauge.querySelector("dd").textContent = text;
  gauge.querySelector("meter").value = value;
}

function setBrowsers({ browsers, installed }) {
  clearTimeout(browsersTimer);
  const online = browsers.length > 0;
  const text = $("link-chrome").querySelector("span");
  $("link-chrome").dataset.online = online || installed;
  const names = [...new Set(browsers.map((name) => name.replace(/^(Google|Microsoft) /, "")))];
  text.textContent = online ? names.join(", ") : installed ? "conectando" : "sem extensão";
  if (!online && installed) browsersTimer = setTimeout(() => (text.textContent = "desconectado"), BROWSER_WAIT_MS);
  $("chrome-help").hidden = online || installed;
}

function setTelegram(online) {
  const li = $("link-telegram");
  li.hidden = !online;
  li.dataset.online = online;
  li.querySelector("span").textContent = online ? "ativo" : "inativo";
}

function showUpdate({ step, version }) {
  $("update-help").hidden = step !== "ready";
  $("update-help").querySelector("p").textContent = `A versão ${version} está pronta.`;
  $("update-help").querySelector("button").hidden = false;
}

function showUpdated(version) {
  $("update-help").hidden = false;
  $("update-help").querySelector("p").textContent = `Midnight atualizado para a versão ${version}.`;
  $("update-help").querySelector("button").hidden = true;
  setTimeout(() => {
    if ($("update-help").querySelector("button").hidden) $("update-help").hidden = true;
  }, UPDATED_MS);
}

function setPressed(button, pressed) {
  button.setAttribute("aria-pressed", String(pressed));
}

const handlers = {
  state: (m) => setState(m.state, m.busy),
  mode: (m) => setMode(m),
  browsers: (m) => {
    setBrowsers(m);
    preferences.browsersChanged(m.installed);
  },
  telegram: (m) => setTelegram(m.online),
  reminders: (m) => {
    showReminders(m.list);
    preferences.updateExtras({ reminders: m.list });
  },
  memories: (m) => preferences.updateExtras({ memories: m.list }),
  routines: (m) => preferences.updateExtras({ routines: m.list }),
  "voice-id": (m) => preferences.updateExtras({ voiceId: m.status }),
  "voice-id-progress": (m) => preferences.voiceProgress(m.message),
  vision: async (m) => {
    if (m.enabled) await vision.open();
    else vision.close();
    setPressed($("vision-btn"), vision.isOpen);
  },
  caption: (m) => setCaption(m.text, { hold: true }),
  problem: (m) => showProblem(m.message),
  permissions: (m) => showPermissions(m.requests),
  audio: (m) => player.play(m.chunk),
  speak: (m) => player.speak(m.text, m),
  silence: () => player.silence(),
  listening: () => {
    core.pulseWake();
    if (values["listen.chimes"]) player.chime(true);
    setCaption("", { hold: true });
  },
  hearing: (m) => setCaption(m.text, { hold: true }),
  listened: () => values["listen.chimes"] && player.chime(false),
  message: (m) => {
    drafts.delete(m.id);
    showMessage(m);
    setCaption(m.text);
  },
  delta: (m) => {
    const text = (drafts.get(m.id) ?? "") + m.delta;
    drafts.set(m.id, text);
    showMessage({ id: m.id, role: "assistant", text });
    setCaption(text, { hold: true });
  },
  action: showAction,
  settled: () => {
    core.pulseDone();
    for (const item of document.querySelectorAll('#actions [data-status="running"]')) item.dataset.status = "stopped";
  },
  ignored: () => setCaption(`Ignorei: a frase não começou com “${values["wake.word"]}”.`),
  halted: () => setCaption("Parei tudo."),
  history: (m) => {
    $("messages").replaceChildren();
    $("messages-empty").hidden = false;
    m.messages.forEach(showMessage);
    setCaption("");
  },
  telemetry: (m) => {
    setGauge("cpu", m.cpu, `${m.cpu}%`);
    setGauge("memory", m.memory, `${m.memory}%`);
    if (m.gpu) setGauge("gpu", m.gpu.load, `${m.gpu.load}%, ${m.gpu.temperature} °C`);
  },
  settings: (m) => {
    applySettings(m.values);
    preferences.update(m);
  },
  models: (m) => {
    showModels(m);
    preferences.showModels(m);
  },
  update: (m) => {
    if (m.update.step === "ready" || m.update.step === "installing") showUpdate(m.update);
    preferences.showUpdate(m.update);
  },
  "wake-heard": () => {
    core.pulseWake();
    preferences.wakeHeard();
  },
  "open-settings": (m) => preferences.open(m.tab),
};
midnight.onMessage((message) => handlers[message.type]?.(message));

// ---- Inline / Slash Command Menu ----

function filteredSlash(raw) {
  if (!raw.startsWith("/")) return [];
  const q = raw.toLowerCase();
  return SLASH_COMMANDS.filter((item) => item.cmd.startsWith(q) || item.desc.toLowerCase().includes(q.slice(1)));
}

function renderSlashMenu() {
  const menu = $("slash-menu");
  const matches = filteredSlash($("text").value.trim());
  if (!matches.length) {
    menu.hidden = true;
    return;
  }
  slashIndex = Math.max(0, Math.min(slashIndex, matches.length - 1));
  menu.hidden = false;
  menu.replaceChildren(
    ...matches.map((item, idx) => {
      const li = document.createElement("li");
      li.setAttribute("aria-selected", String(idx === slashIndex));
      const b = document.createElement("b");
      b.textContent = item.cmd;
      const s = document.createElement("span");
      s.textContent = item.desc;
      li.append(b, s);
      li.addEventListener("mousedown", (e) => {
        e.preventDefault();
        runSlash(item);
      });
      return li;
    }),
  );
}

function runSlash(item) {
  $("text").value = "";
  $("slash-menu").hidden = true;
  if (item.run) item.run();
  else if (item.send) request("send", item.send);
}

$("text").addEventListener("input", () => {
  slashIndex = 0;
  renderSlashMenu();
});
$("text").addEventListener("keydown", (event) => {
  const menu = $("slash-menu");
  if (menu.hidden) return;
  const matches = filteredSlash($("text").value.trim());
  if (event.key === "ArrowDown") {
    event.preventDefault();
    slashIndex = (slashIndex + 1) % matches.length;
    renderSlashMenu();
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    slashIndex = (slashIndex - 1 + matches.length) % matches.length;
    renderSlashMenu();
  } else if (event.key === "Enter" && matches.length) {
    event.preventDefault();
    runSlash(matches[slashIndex]);
  } else if (event.key === "Escape") {
    event.stopPropagation();
    menu.hidden = true;
  }
});
$("text").addEventListener("blur", () => setTimeout(() => ($("slash-menu").hidden = true), 120));

// ---- Controls ----

const DRAG_DISTANCE = 5;
let press = null;
let dragged = false;
function makeHandle(element, { edge = "", accepts }) {
  element.addEventListener("pointerdown", (event) => {
    dragged = false;
    if (event.button !== 0 || !accepts(event)) return;
    press = { x: event.screenX, y: event.screenY };
    element.setPointerCapture(event.pointerId);
    request("drag", { step: "start", edge });
  });
  element.addEventListener("pointermove", (event) => {
    if (!press) return;
    dragged ||= Math.hypot(event.screenX - press.x, event.screenY - press.y) > DRAG_DISTANCE;
    if (dragged) request("drag", { step: "move" });
  });
  for (const type of ["pointerup", "pointercancel"]) {
    element.addEventListener(type, () => {
      if (press && dragged) request("drag", { step: "end" });
      press = null;
    });
  }
}
const onBar = (event) => !event.target.closest("button, select, label");
makeHandle($("talk"), { accepts: () => document.body.dataset.mode === "orb" });
makeHandle($("bar"), { accepts: onBar });
for (const edge of ["n", "s", "e", "w", "ne", "nw", "se", "sw"]) {
  const handle = document.createElement("div");
  handle.className = "edge";
  handle.dataset.edge = edge;
  document.body.append(handle);
  makeHandle(handle, { edge, accepts: () => true });
}
$("bar").addEventListener("dblclick", (event) => onBar(event) && request("maximize"));
$("maximize").addEventListener("click", () => request("maximize"));
$("talk").addEventListener("click", () => {
  if (dragged) return;
  if (document.body.dataset.mode === "orb") request("mode", "panel");
  else request("talk");
});
$("stop").addEventListener("click", () => request("stop"));
$("new").addEventListener("click", () => request("new-conversation"));
$("shrink").addEventListener("click", () => request("mode", "orb"));
$("hide").addEventListener("click", () => request("hide"));
$("gear").addEventListener("click", () => preferences.open());
$("brief-btn").addEventListener("click", () => request("brief"));
$("vision-btn").addEventListener("click", async () => {
  const opened = await vision.toggle();
  setPressed($("vision-btn"), opened);
});
$("look-btn").addEventListener("click", () => {
  const idx = CORE_CYCLE.indexOf(values["visual.core"] || "eclipse");
  const next = CORE_CYCLE[(idx + 1) % CORE_CYCLE.length];
  request("set", { name: "visual.core", value: next });
});
$("chrome-help").querySelector("button").addEventListener("click", () => preferences.open("chrome"));
$("update-help").querySelector("button").addEventListener("click", () => request("update"));
$("problem").addEventListener("click", () => ($("problem").hidden = true));
$("compose").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = $("text").value.trim();
  if (!text) return;
  $("text").value = "";
  $("slash-menu").hidden = true;
  if (vision.isOpen) {
    const frame = vision.grabFrame();
    if (frame) {
      request("send", { text, frame });
      return;
    }
  }
  request("send", text);
});
for (const [button, name] of [
  [$("wake"), "wake.enabled"],
  [$("voice"), "tts.enabled"],
]) {
  button.addEventListener("click", () => request("set", { name, value: !values[name] }));
}
$("permission-allow").addEventListener("click", () => answerPermission("once"));
$("permission-deny").addEventListener("click", () => answerPermission("reject"));
const answerPermission = (decision) => request("permission", { id: $("permission").dataset.id, decision });

function showModels({ options, current, problem, loading, mode: infMode }) {
  const placeholder = loading ? "Buscando modelos" : problem ? "Configurar" : null;
  $("model").disabled = !options.length;
  $("model").title = problem ?? "";
  $("model").replaceChildren(
    ...(placeholder ? [new Option(placeholder, "")] : []),
    ...options.map(({ id, name, vision: hasVis }) => {
      return new Option(hasVis ? name : `${name} (não vê a tela)`, id, false, id === current);
    }),
  );
  if (infMode) {
    const chip = $("mode-chip");
    chip.dataset.kind = infMode;
    chip.textContent = { local: "Local", hybrid: "Híbrido", cloud: "Nuvem" }[infMode] ?? "Nuvem";
  }
}
$("model").addEventListener("change", () => {
  request("set", { name: `ai.${values["ai.provider"]}.model`, value: $("model").value });
});

document.addEventListener("mousemove", (event) => {
  if (document.body.dataset.mode !== "orb" || press) return;
  const over = Boolean(document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-hit]"));
  if (over === interactive) return;
  interactive = over;
  request("interactive", over);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !preferences.isOpen && $("slash-menu").hidden) request("mode", "orb");
});

function tickClock() {
  $("clock").textContent = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}
tickClock();
setInterval(tickClock, 1000);

// ---- Settings ----

function applySettings(next) {
  const changed = (name) => next[name] !== values[name];
  const microphoneChanged = changed("listen.microphone") || changed("listen.cleanup");
  const outputChanged = changed("tts.output");
  values = next;
  setPressed($("wake"), values["wake.enabled"]);
  setPressed($("voice"), values["tts.enabled"]);
  for (const place of document.querySelectorAll(".wake-word")) place.textContent = values["wake.word"];
  $("talk").title = `Falar (${(values["shortcut.talk"] || "").replace("Control", "Ctrl")})`;
  $("stop").title = `Parar tudo (${(values["shortcut.stop"] || "").replace("Control", "Ctrl")})`;
  player.volume = values["tts.volume"];

  // Visual theme, core, glow, grid, pulse
  const accentHex = resolveAccent(values["visual.accent"]);
  document.documentElement.style.setProperty("--acc", accentHex);
  document.body.dataset.glow = String(values["visual.glow"] !== false);
  document.body.dataset.grid = String(Boolean(values["visual.grid"]));
  document.body.dataset.pulse = String(values["visual.pulse"] !== false);
  const coreKind = values["visual.core"] || "eclipse";
  core.setCore(coreKind);
  core.setAccent(values["visual.accent"]);
  $("look-btn").textContent = { eclipse: "Eclipse", neural: "Neural", sentinel: "Sentinel" }[coreKind] ?? "Visual";

  if (outputChanged) player.setOutput(values["tts.output"]).catch(() => showProblem("Essa saída de som não está disponível."));
  if (microphoneChanged) void startMicrophone();
}

let opening = Promise.resolve();
function startMicrophone() {
  opening = opening.then(async () => {
    microphone?.close();
    microphone = null;
    const link = $("link-microphone");
    const options = { deviceId: values["listen.microphone"], cleanup: values["listen.cleanup"] };
    const send = (block) => midnight.microphone(block);
    try {
      microphone = await openMicrophone(options, send).catch((err) => {
        if (!options.deviceId) throw err;
        showProblem("O microfone escolhido não está disponível. Estou usando o padrão do Windows.");
        return openMicrophone({ ...options, deviceId: "" }, send);
      });
      microphone.track.onended = () => void startMicrophone();
      link.dataset.online = true;
      link.querySelector("span").textContent = "ativo";
      link.title = microphone.track.label;
    } catch (err) {
      link.dataset.online = false;
      link.querySelector("span").textContent = "indisponível";
      showProblem(`Não consegui abrir o microfone: ${err.message}`);
    }
  });
  return opening;
}

let devicesTimer = null;
navigator.mediaDevices.addEventListener("devicechange", () => {
  clearTimeout(devicesTimer);
  devicesTimer = setTimeout(startMicrophone, 800);
});

// Periodically refresh app usage list while panel is visible
setInterval(async () => {
  if (document.body.dataset.mode !== "panel" || document.hidden) return;
  const res = await midnight.request("health").catch(() => null);
  if (res?.appUsage) showAppUsage(res.appUsage);
}, 60_000);

// ---- Start ----

const initial = await request("ready");
setMode(initial);
setState(initial.state);
setBrowsers(initial);
setTelegram(initial.telegramOnline);
showPermissions(initial.permissions);
showReminders(initial.reminders);
showAppUsage(initial.appUsage);
preferences.load(initial);
applySettings(initial.values);
showModels(initial.models);
initial.problems.forEach(showProblem);
if (initial.updated) showUpdated(initial.version);
if (initial.needsSetup) {
  preferences.open("ai");
  document.querySelector("#settings-page input[type=password]")?.focus();
}

if (navigator.getBattery) {
  const battery = await navigator.getBattery();
  const show = () => {
    const level = Math.round(battery.level * 100);
    setGauge("battery", level, battery.charging ? `${level}%, carregando` : `${level}%`);
  };
  battery.addEventListener("levelchange", show);
  battery.addEventListener("chargingchange", show);
  show();
}
