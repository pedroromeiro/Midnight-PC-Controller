import { Player, openMicrophone, readLevel } from "./audio.js";
import { startEclipse } from "./eclipse.js";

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

let state = "offline";
let microphone = null;
let problemTimer = null;
let captionTimer = null;
const drafts = new Map();

const request = (name, argument) =>
  midnight.request(name, argument).catch((err) => showProblem(err.message.replace(/^.*?Error: /, "")));

const player = new Player(() => request("drained"));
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
  $("link-opencode").dataset.online = next !== "offline";
  $("link-opencode").querySelector("span").textContent = next === "offline" ? "conectando" : "conectado";
  eclipse.setState(next);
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
  $("permission-text").textContent = `Permitir ${pending.action} em ${pending.resources.join(", ")}?`;
}

function setGauge(id, value, text) {
  const gauge = $(`gauge-${id}`);
  gauge.hidden = false;
  gauge.querySelector("dd").textContent = text;
  gauge.querySelector("meter").value = value;
}

function setChrome(online) {
  $("link-chrome").dataset.online = online;
  $("link-chrome").querySelector("span").textContent = online ? "conectado" : "extensão ausente";
  $("chrome-help").hidden = online;
}

function setPressed(button, pressed) {
  button.setAttribute("aria-pressed", String(pressed));
}

const handlers = {
  state: (m) => setState(m.state, m.busy),
  mode: (m) => (document.body.dataset.mode = m.mode),
  chrome: (m) => setChrome(m.online),
  problem: (m) => showProblem(m.message),
  permissions: (m) => showPermissions(m.requests),
  audio: (m) => player.play(m.chunk),
  speak: (m) => player.speak(m.text),
  silence: () => player.silence(),
  listening: () => {
    player.chime(true);
    setCaption("", { hold: true });
  },
  hearing: (m) => setCaption(m.text, { hold: true }),
  listened: () => player.chime(false),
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
};
midnight.onMessage((message) => handlers[message.type]?.(message));

// ---- Controls ----

$("talk").addEventListener("click", () => {
  if (document.body.dataset.mode === "orb") request("mode", "panel");
  else request("talk");
});
$("stop").addEventListener("click", () => request("stop"));
$("new").addEventListener("click", () => request("new-conversation"));
$("shrink").addEventListener("click", () => request("mode", "orb"));
$("hide").addEventListener("click", () => request("hide"));
$("open-extension").addEventListener("click", () => request("extension"));
$("problem").addEventListener("click", () => ($("problem").hidden = true));
$("compose").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = $("text").value.trim();
  if (!text) return;
  $("text").value = "";
  request("send", text);
});
for (const [button, name, invert] of [
  [$("wake"), "wake", false],
  [$("voice"), "mute", true],
]) {
  button.addEventListener("click", () => {
    const pressed = button.getAttribute("aria-pressed") !== "true";
    setPressed(button, pressed);
    request(name, invert ? !pressed : pressed);
  });
}
$("permission-allow").addEventListener("click", () => answerPermission("once"));
$("permission-deny").addEventListener("click", () => answerPermission("reject"));
const answerPermission = (decision) => request("permission", { id: $("permission").dataset.id, decision });

async function loadModels() {
  const models = await request("models");
  if (!models) return;
  $("model").replaceChildren(
    ...models.options.map(({ ref, name, vision }) => {
      const label = vision ? name : `${name} (não vê a tela)`;
      return new Option(label, ref, false, ref === models.current);
    }),
  );
}
$("model").addEventListener("pointerdown", () => {
  if (!$("model").options.length) void loadModels();
});
$("model").addEventListener("change", () => request("set-model", $("model").value));

// In orb mode the window lets clicks through, except over marked elements.
let interactive = false;
document.addEventListener("mousemove", (event) => {
  if (document.body.dataset.mode !== "orb") return;
  const over = Boolean(document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-hit]"));
  if (over === interactive) return;
  interactive = over;
  request("interactive", over);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") request("mode", "orb");
});

function tickClock() {
  $("clock").textContent = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}
tickClock();
setInterval(tickClock, 1000);

// ---- Start ----

const initial = await request("ready");
document.body.dataset.mode = initial.mode;
setState(initial.state);
setChrome(initial.chrome);
showPermissions(initial.permissions);
setPressed($("wake"), initial.wakeEnabled);
$("wake").disabled = !initial.wakeAvailable;
setPressed($("voice"), !initial.muted);
$("talk").title = `Falar (${initial.shortcuts.talk.replace("Control", "Ctrl")})`;
$("stop").title = `Parar tudo (${initial.shortcuts.stop.replace("Control", "Ctrl")})`;
initial.problems.forEach(showProblem);

const online = new MutationObserver(() => {
  if (document.body.dataset.state === "offline") return;
  online.disconnect();
  void loadModels();
});
online.observe(document.body, { attributeFilter: ["data-state"] });

const link = $("link-microphone");
try {
  microphone = await openMicrophone((block) => midnight.microphone(block));
  link.dataset.online = true;
  link.querySelector("span").textContent = "ativo";
  link.title = microphone.track.label;
} catch (err) {
  link.dataset.online = false;
  link.querySelector("span").textContent = "indisponível";
  showProblem(`Não consegui abrir o microfone: ${err.message}`);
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
