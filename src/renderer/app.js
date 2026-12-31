import { Player, openMicrophone, readLevel } from "./audio.js";
import { startEclipse } from "./eclipse.js";
import { Preferences } from "./settings.js";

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
const MAX_ITEMS = 120;
const PROBLEM_MS = 9000;
const CAPTION_MS = 9000;
const BROWSER_WAIT_MS = 40000;
const UPDATED_MS = 60000;

let state = "offline";
let microphone = null;
let values = {};
let problemTimer = null;
let captionTimer = null;
let browsersTimer = null;
let interactive = false;
const drafts = new Map();

const request = (name, argument) =>
  midnight.request(name, argument).catch((err) => showProblem(err.message.replace(/^.*?Error: /, "")));

const player = new Player(() => request("drained"));
const preferences = new Preferences({ readLevel: () => readLevel(microphone?.analyser) });
const eclipse = startEclipse({
  canvas: $("eclipse"),
  dial: $("dial"),
  readLevel: () => {
    if (state === "listening") return readLevel(microphone?.analyser);
    return readLevel(player.analyser);
  },
});

// ---- Rendering ----

function setState(next, busy = false) {
  state = next;
  document.body.dataset.state = next;
  $("state").textContent = STATES[next];
  $("stop").hidden = !(busy || ["listening", "speaking"].includes(next));
  $("link-ai").dataset.online = next !== "offline";
  $("link-ai").querySelector("span").textContent = next === "offline" ? "conectando" : "conectado";
  eclipse.setState(next);
}

function setMode({ mode, side, maximized }) {
  document.body.dataset.mode = mode;
  document.body.dataset.side = side;
  document.body.dataset.maximized = maximized;
  $("maximize").textContent = maximized ? "Restaurar" : "Maximizar";
  // The window goes back to letting clicks through on every mode change.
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

function showAction({ id, label, status, ms, error }) {
  let item = document.querySelector(`#actions [data-id="${CSS.escape(id)}"]`);
  if (!item) {
    if (!label) return;
    item = document.createElement("li");
    item.dataset.id = id;
    item.append(document.createElement("span"), document.createElement("small"));
    append($("actions"), item);
  }
  item.dataset.status = status;
  if (label) {
    item.firstElementChild.textContent = label;
    setCaption(label, { hold: true });
  }
  if (ms != null) item.lastElementChild.textContent = `${(ms / 1000).toFixed(1).replace(".", ",")} s`;
  if (error) item.title = error;
}

function showPermissions(requests) {
  const [pending] = requests;
  $("permission").hidden = !pending;
  if (!pending) return;
  $("permission").dataset.id = pending.id;
  $("permission-text").textContent = pending.question;
  $("permission-detail").textContent = pending.detail;
}

function setGauge(id, value, text) {
  const gauge = $(`gauge-${id}`);
  gauge.hidden = false;
  gauge.querySelector("dd").textContent = text;
  gauge.querySelector("meter").value = value;
}

// The extension takes a few seconds to find the app, and it cannot answer while
// the browser is closed. Neither means that it is missing.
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
  caption: (m) => setCaption(m.text, { hold: true }),
  problem: (m) => showProblem(m.message),
  permissions: (m) => showPermissions(m.requests),
  audio: (m) => player.play(m.chunk),
  speak: (m) => player.speak(m.text, m),
  silence: () => player.silence(),
  listening: () => {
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
  "wake-heard": () => preferences.wakeHeard(),
  "open-settings": (m) => preferences.open(m.tab),
};
midnight.onMessage((message) => handlers[message.type]?.(message));

// ---- Controls ----

// The title bar moves the panel, its edges resize it, and in orb mode the button
// moves the orb. Below this distance it is still a click.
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
$("chrome-help").querySelector("button").addEventListener("click", () => preferences.open("chrome"));
$("update-help").querySelector("button").addEventListener("click", () => request("update"));
$("problem").addEventListener("click", () => ($("problem").hidden = true));
$("compose").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = $("text").value.trim();
  if (!text) return;
  $("text").value = "";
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

function showModels({ options, current, problem, loading }) {
  const placeholder = loading ? "Buscando modelos" : problem ? "Configurar" : null;
  $("model").disabled = !options.length;
  $("model").title = problem ?? "";
  $("model").replaceChildren(
    ...(placeholder ? [new Option(placeholder, "")] : []),
    ...options.map(({ id, name, vision }) => {
      return new Option(vision ? name : `${name} (não vê a tela)`, id, false, id === current);
    }),
  );
}
$("model").addEventListener("change", () => {
  request("set", { name: `ai.${values["ai.provider"]}.model`, value: $("model").value });
});

// In orb mode the window lets clicks through, except over marked elements.
document.addEventListener("mousemove", (event) => {
  if (document.body.dataset.mode !== "orb" || press) return;
  const over = Boolean(document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-hit]"));
  if (over === interactive) return;
  interactive = over;
  request("interactive", over);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !preferences.isOpen) request("mode", "orb");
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
  $("talk").title = `Falar (${values["shortcut.talk"].replace("Control", "Ctrl")})`;
  $("stop").title = `Parar tudo (${values["shortcut.stop"].replace("Control", "Ctrl")})`;
  player.volume = values["tts.volume"];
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
        // The chosen device may be unplugged: use the default one meanwhile.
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

// ---- Start ----

const initial = await request("ready");
setMode(initial);
setState(initial.state);
setBrowsers(initial);
showPermissions(initial.permissions);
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
