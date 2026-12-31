import path from "node:path";
import fs from "node:fs/promises";
import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  globalShortcut,
  ipcMain,
  nativeImage,
  protocol,
  screen,
  session,
  shell,
} from "electron";
import { AGENT_DIR, EXTENSION_ID, ROOT, loadConfig, loadPairing, toWslPath } from "./config.js";
import { Assistant } from "./assistant.js";
import { Hub } from "./hub.js";
import { OpenCodeClient } from "./opencode.js";
import { createStore } from "./store.js";
import { startTelemetry } from "./telemetry.js";
import { keepAlive, readServiceCredentials, readVoiceKeys, startService } from "./wsl.js";
import { Speech } from "./voice/speech.js";
import { Turn, buildLiveSetup, buildLiveUrl } from "./voice/transcriber.js";
import { createWakeWord } from "./voice/wake-word.js";

const ORIGIN = "midnight://app";
const PANEL = { width: 1240, height: 760 };
const ORB = { width: 460, height: 240 };
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
};

protocol.registerSchemesAsPrivileged([
  { scheme: "midnight", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
app.setAppUserModelId("apx.midnight");

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(start);

async function start() {
  const config = loadConfig();
  const store = createStore(path.join(app.getPath("userData"), "state.json"));
  const problems = [];

  serveInterface();
  const window = createWindow();
  let mode = "panel";
  let shownInitially = false;

  const ui = (message) => {
    if (!window.isDestroyed()) window.webContents.send("ui", message);
  };
  const report = (message) => {
    problems.push(message);
    ui({ type: "problem", message });
  };

  // ---- Window modes ----

  function setMode(next, { focus = false } = {}) {
    mode = next;
    const { workArea } = screen.getDisplayMatching(window.getBounds());
    const size = next === "panel" ? PANEL : ORB;
    const width = Math.min(size.width, workArea.width);
    const height = Math.min(size.height, workArea.height);
    window.setBounds(
      next === "panel"
        ? {
            x: Math.round(workArea.x + (workArea.width - width) / 2),
            y: Math.round(workArea.y + (workArea.height - height) / 2),
            width,
            height,
          }
        : { x: workArea.x + workArea.width - width, y: workArea.y + workArea.height - height, width, height },
    );
    window.setIgnoreMouseEvents(next === "orb", { forward: true });
    ui({ type: "mode", mode });
    if (!shownInitially) return;
    if (focus) window.show();
    else window.showInactive();
  }

  const togglePanel = () => {
    const open = mode === "panel" && window.isVisible() && window.isFocused();
    setMode(open ? "orb" : "panel", { focus: !open });
  };

  // ---- Services ----

  const keys = await readVoiceKeys().catch(() => ({ gemini: null, fish: null }));
  const stopKeepAlive = keepAlive();

  const hub = new Hub({
    port: config.hubPort,
    token: loadPairing(config.hubPort),
    extensionId: EXTENSION_ID,
  });
  hub.on("extension", (online) => ui({ type: "chrome", online }));
  await hub
    .start()
    .catch((err) => report(`A ponte com o Chrome não abriu na porta ${config.hubPort}: ${err.message}`));

  let wakeWord = null;
  try {
    wakeWord = createWakeWord({ modelsDir: path.join(ROOT, "models"), ...config.wakeWord });
  } catch (err) {
    report(`A ativação por voz não carregou: ${err.message}`);
  }

  const client = new OpenCodeClient({
    readCredentials: readServiceCredentials,
    startService,
    directory: toWslPath(AGENT_DIR),
    agent: config.agent,
    model: store.get("model", config.model),
  });
  const speech = new Speech({ apiKey: keys.fish, voice: config.voice });
  speech.muted = store.get("muted", false);
  speech.on("audio", (chunk) => ui({ type: "audio", chunk }));
  speech.on("fallback", (text) => ui({ type: "speak", text }));
  speech.on("stopped", () => ui({ type: "silence" }));

  const assistant = new Assistant({
    client,
    speech,
    wakeWord,
    store,
    cancelBrowser: () => hub.cancelAll("Interrompido pelo usuário."),
    startTurn({ preroll }) {
      if (!keys.gemini) throw new Error("Não encontrei a chave GEMINI_API_KEY para transcrever a sua voz.");
      return new Turn({
        url: buildLiveUrl(keys.gemini),
        setup: buildLiveSetup(config.transcriptionModel, config.language),
        preroll,
      });
    },
  });
  assistant.wakeEnabled = Boolean(wakeWord) && store.get("wakeEnabled", config.wakeWord.enabled);
  assistant.on("ui", ui);
  // The panel must not cover the window the agent is working on.
  assistant.on("needs-screen", () => {
    if (mode === "panel" && window.isVisible()) setMode("orb");
  });
  if (!keys.fish) report("Não encontrei a chave FISHAUDIO_API_KEY. Vou usar a voz do Windows.");

  const stopTelemetry = startTelemetry({
    isVisible: () => mode === "panel" && window.isVisible(),
    onSample: (sample) => ui({ type: "telemetry", ...sample }),
  });

  // ---- Interface requests ----

  const snapshot = () => ({
    mode,
    state: assistant.state,
    chrome: hub.extensionOnline,
    wakeAvailable: Boolean(wakeWord),
    wakeEnabled: assistant.wakeEnabled,
    muted: speech.muted,
    shortcuts: config.shortcuts,
    permissions: assistant.permissions,
    problems,
  });

  const requests = {
    ready: () => {
      if (!shownInitially) {
        shownInitially = true;
        if (process.argv.includes("--hidden")) setMode("orb");
        else setMode("panel", { focus: true });
        void client.run();
      }
      return snapshot();
    },
    send: (text) => assistant.send(String(text)),
    talk: () => assistant.toggleTalk(),
    stop: () => assistant.stop(),
    "new-conversation": () => assistant.newConversation(),
    models: async () => ({
      current: `${client.model.providerID}/${client.model.id}`,
      options: await client.models(),
    }),
    "set-model": (reference) => assistant.setModel(String(reference)),
    mode: (next) => setMode(next === "panel" ? "panel" : "orb", { focus: next === "panel" }),
    hide: () => window.hide(),
    interactive: (active) => {
      if (mode === "orb") window.setIgnoreMouseEvents(!active, { forward: true });
    },
    wake: (enabled) => {
      assistant.wakeEnabled = Boolean(enabled && wakeWord);
      store.set("wakeEnabled", Boolean(enabled));
    },
    mute: (muted) => {
      speech.muted = Boolean(muted);
      store.set("muted", speech.muted);
      if (muted) speech.stop();
    },
    permission: ({ id, decision }) =>
      assistant.replyPermission(id, decision === "once" ? "once" : "reject"),
    drained: () => speech.drained(),
    extension: () => shell.openPath(path.join(ROOT, "extension")),
  };

  const trusted = (event) => event.senderFrame?.origin === ORIGIN;
  ipcMain.handle("request", (event, name, argument) => {
    if (!trusted(event) || !Object.hasOwn(requests, name)) throw new Error("Pedido recusado.");
    return requests[name](argument);
  });
  ipcMain.on("microphone", (event, chunk) => {
    if (trusted(event)) assistant.microphone(Buffer.from(chunk));
  });

  // ---- Shortcuts and tray ----

  const actions = {
    talk: () => assistant.toggleTalk(),
    panel: togglePanel,
    stop: () => void assistant.stop(),
  };
  for (const [name, accelerator] of Object.entries(config.shortcuts)) {
    if (!globalShortcut.register(accelerator, actions[name])) {
      report(`O atalho ${accelerator} já está em uso por outro programa.`);
    }
  }

  const tray = new Tray(nativeImage.createFromPath(path.join(ROOT, "assets", "tray.png")));
  tray.setToolTip("Midnight APX");
  tray.on("click", () => setMode("panel", { focus: true }));
  const refreshMenu = () =>
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Abrir painel", click: () => setMode("panel", { focus: true }) },
        { label: "Falar", click: actions.talk },
        { label: "Parar tudo", click: actions.stop },
        { type: "separator" },
        {
          label: "Iniciar com o Windows",
          type: "checkbox",
          checked: app.getLoginItemSettings(loginItem()).openAtLogin,
          click: ({ checked }) => app.setLoginItemSettings({ ...loginItem(), openAtLogin: checked }),
        },
        { type: "separator" },
        { label: "Sair", click: () => app.quit() },
      ]),
    );
  refreshMenu();

  app.on("second-instance", () => setMode("panel", { focus: true }));
  app.on("window-all-closed", () => app.quit());
  app.on("will-quit", () => {
    globalShortcut.unregisterAll();
    stopTelemetry();
    client.close();
    hub.close();
    stopKeepAlive();
  });

  await window.loadURL(`${ORIGIN}/index.html`);
}

function loginItem() {
  return { path: process.execPath, args: [ROOT, "--hidden"] };
}

function serveInterface() {
  const roots = {
    fonts: path.join(ROOT, "node_modules", "@fontsource-variable", "saira", "files"),
    "": path.join(ROOT, "src", "renderer"),
  };
  protocol.handle("midnight", async (request) => {
    const { host, pathname } = new URL(request.url);
    const parts = decodeURIComponent(pathname).split("/").filter(Boolean);
    const root = parts[0] === "fonts" ? roots[parts.shift()] : roots[""];
    const file = path.join(root, ...parts);
    const type = TYPES[path.extname(file)];
    if (host !== "app" || !type || !file.startsWith(root + path.sep)) {
      return new Response("Não encontrado", { status: 404 });
    }
    try {
      return new Response(await fs.readFile(file), { headers: { "content-type": type } });
    } catch {
      return new Response("Não encontrado", { status: 404 });
    }
  });

  const allowed = (permission, origin) =>
    permission === "media" && (origin ?? "").replace(/\/$/, "") === ORIGIN;
  session.defaultSession.setPermissionRequestHandler((contents, permission, reply, details) =>
    reply(allowed(permission, details.securityOrigin ?? new URL(contents.getURL()).origin)),
  );
  session.defaultSession.setPermissionCheckHandler((contents, permission, origin) =>
    allowed(permission, origin),
  );
}

function createWindow() {
  const window = new BrowserWindow({
    ...PANEL,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    hasShadow: false,
    title: "Midnight APX",
    icon: path.join(ROOT, "assets", "icon.png"),
    webPreferences: {
      preload: path.join(ROOT, "src", "preload", "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  return window;
}
