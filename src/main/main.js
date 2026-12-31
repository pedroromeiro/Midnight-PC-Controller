import path from "node:path";
import { pathToFileURL } from "node:url";
import { cpSync, mkdirSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  powerMonitor,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
} from "electron";
import electronUpdater from "electron-updater";
import { AI_PROVIDERS, checkAI, findProvider, missingForAI, pickEffort, pickModel } from "./ai.js";
import { Assistant } from "./assistant.js";
import { Backend } from "./backend.js";
import { family, findBrowsers, openGuide, writeGuide } from "./browsers.js";
import { EXTENSION_ID, HUB_PORT, RESOURCES, ROOT, loadPairing } from "./config.js";
import { Hub } from "./hub.js";
import { OpenCodeClient } from "./opencode.js";
import { ORB_WINDOW, cornerBox, orbBox, placeOrb } from "./orb-place.js";
import { PANEL, centerPanel, fitPanel, resizePanel, restoreUnder } from "./panel-place.js";
import { QuickActions } from "./quick.js";
import { Settings } from "./settings.js";
import { createStore } from "./store.js";
import { startTelemetry } from "./telemetry.js";
import { Updater } from "./updater.js";
import { SUGGESTED_WORDS } from "./voice/keywords.js";
import { Speech } from "./voice/speech.js";
import { STT_PROVIDERS, createTurn, tryTranscription } from "./voice/stt.js";
import { TTS_PROVIDERS, listVoices, synthesize } from "./voice/tts.js";
import { createSpeechDetector, createWakeWord } from "./voice/wake-word.js";

const ORIGIN = "midnight://app";
const RELEASES = "https://github.com/pedroromeiro/Midnight-PC-Controller/releases";
// Time without anyone using the computer or the assistant before a restart.
const QUIET_MS = 5 * 60_000;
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
  const dataDir = app.getPath("userData");
  const modelsDir = path.join(RESOURCES, "models");
  const extensionDir = path.join(dataDir, "extension");
  const store = createStore(path.join(dataDir, "state.json"));
  const settings = new Settings(path.join(dataDir, "settings.json"), {
    encrypt: (text) => safeStorage.encryptString(text).toString("base64"),
    decrypt: (data) => safeStorage.decryptString(Buffer.from(data, "base64")),
  });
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

  let side = settings.get("window.corner");

  function orbPlace() {
    const saved = store.get("orb");
    if (saved) return placeOrb(saved, screen.getDisplayNearestPoint(saved).workArea);
    const { workArea } = screen.getDisplayMatching(window.getBounds());
    return placeOrb(cornerBox(workArea, settings.get("window.corner")), workArea);
  }

  let panel = store.get("panel");
  let maximized = store.get("maximized", false);

  function panelBounds() {
    const { workArea } = screen.getDisplayMatching(panel ?? window.getBounds());
    panel = panel ? fitPanel(panel, workArea) : centerPanel(workArea);
    return maximized ? workArea : panel;
  }

  // A maximized panel always on top would hide every other window.
  const wantsOnTop = () => settings.get("window.onTop") && !(mode === "panel" && maximized);
  // The default level puts the window right behind the taskbar, and it stops being
  // on top in computers where the taskbar itself is not.
  const applyOnTop = () => window.setAlwaysOnTop(wantsOnTop(), "screen-saver");
  // Other programs can also take the window out of the top, or be always on top
  // themselves. The orb goes above those too, but not over its own tray menu.
  let trayMenuOpen = false;
  const keepOnTop = setInterval(() => {
    if (!wantsOnTop() || !window.isVisible() || trayMenuOpen) return;
    if (!window.isAlwaysOnTop()) applyOnTop();
    if (mode === "orb") window.moveTop();
  }, 1000);
  window.on("closed", () => clearInterval(keepOnTop));

  const describeMode = () => ({ mode, side, maximized: mode === "panel" && maximized });

  function setMode(next, { focus = false } = {}) {
    mode = next;
    if (next === "panel") {
      window.setBounds(panelBounds());
    } else {
      const place = orbPlace();
      side = place.side;
      window.setBounds(place.bounds);
    }
    applyOnTop();
    window.setIgnoreMouseEvents(next === "orb", { forward: true });
    ui({ type: "mode", ...describeMode() });
    if (!shownInitially) return;
    if (focus) window.show();
    else window.showInactive();
  }

  function setMaximized(next) {
    maximized = next;
    store.set("maximized", next);
    setMode("panel", { focus: true });
  }

  // Moves the orb, or moves and resizes the panel. The renderer only says when:
  // the cursor position comes from the system, which is right even between
  // monitors with different scales.
  let held = null;
  const drag = {
    start(edge) {
      const bounds = mode === "panel" ? panelBounds() : { ...window.getBounds(), ...ORB_WINDOW };
      held = { cursor: screen.getCursorScreenPoint(), bounds, edge: mode === "panel" ? edge : "" };
    },
    move() {
      if (!held) return;
      const cursor = screen.getCursorScreenPoint();
      if (mode === "panel" && maximized) {
        if (held.edge) return;
        held = { ...held, cursor, bounds: restoreUnder(cursor, held.bounds, panel) };
        maximized = false;
        store.set("maximized", false);
        applyOnTop();
        ui({ type: "mode", ...describeMode() });
      }
      const [dx, dy] = [cursor.x - held.cursor.x, cursor.y - held.cursor.y];
      const { bounds, edge } = held;
      const next = edge ? resizePanel(bounds, edge, dx, dy) : { ...bounds, x: bounds.x + dx, y: bounds.y + dy };
      // Reading it back from the window would add a rounding error each time.
      if (mode === "panel") panel = next;
      window.setBounds(next);
    },
    end() {
      if (!held) return;
      held = null;
      if (mode === "panel") {
        setMode("panel", { focus: true });
        store.set("panel", panel);
        return;
      }
      const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      store.set("orb", placeOrb(orbBox(window.getBounds(), side), workArea).box);
      setMode("orb");
    },
  };

  const togglePanel = () => {
    const open = mode === "panel" && window.isVisible() && window.isFocused();
    setMode(open ? "orb" : "panel", { focus: !open });
  };

  // ---- Services ----

  // Chrome loads the extension from this folder, so it has to stay in place
  // when the app is updated.
  cpSync(path.join(RESOURCES, "extension"), extensionDir, {
    recursive: true,
    filter: (source) => path.basename(source) !== "pairing.json",
  });
  const pairingFile = path.join(extensionDir, "pairing.json");
  const hub = new Hub({
    port: HUB_PORT,
    token: loadPairing(HUB_PORT, pairingFile),
    extensionId: EXTENSION_ID,
    extensionVersion: JSON.parse(readFileSync(path.join(extensionDir, "manifest.json"), "utf8")).version,
    async openBrowser(url) {
      await shell.openExternal(/^https?:\/\//i.test(url) ? url : `https://${url}`);
      return Boolean(store.get("browsers")?.length);
    },
  });
  const guideFile = path.join(dataDir, "instalar-extensao.html");
  writeGuide(guideFile, extensionDir);
  await hub
    .start()
    .catch((err) => report(`A ponte com os navegadores não abriu na porta ${HUB_PORT}: ${err.message}`));

  const backend = new Backend({
    settings,
    resources: RESOURCES,
    dataDir,
    node: process.execPath,
    pairingFile,
    folders: {
      "Área de Trabalho": app.getPath("desktop"),
      Documentos: app.getPath("documents"),
      Downloads: app.getPath("downloads"),
      Imagens: app.getPath("pictures"),
    },
  });
  const client = new OpenCodeClient({
    connect: () => backend.start(),
    directory: backend.agentDir,
    agent: "midnight",
  });

  const speech = new Speech({ synthesize: (text, signal) => synthesize(settings, text, signal) });
  speech.on("audio", (chunk) => ui({ type: "audio", chunk }));
  speech.on("fallback", (text) =>
    ui({ type: "speak", text, voice: settings.get("tts.windows.voice"), speed: settings.get("tts.speed") }),
  );
  speech.on("stopped", () => ui({ type: "silence" }));

  const { Hands } = await import(pathToFileURL(path.join(RESOURCES, "mcp", "hands.mjs")));
  const hands = new Hands(path.join(RESOURCES, "vendor", "midnight-hands.exe"));
  const quick = new QuickActions({
    hands,
    wakeWord: () => settings.get("wake.word"),
    async browse(url) {
      const { ok } = hub.browsers.length ? await hub.send("open", { url, read: false }) : { ok: false };
      if (!ok) await shell.openExternal(url);
    },
  });
  void quick.prepare();

  const speechDetector = () => createSpeechDetector({ modelsDir });
  const assistant = new Assistant({
    client,
    speech,
    store,
    quick,
    cancelBrowser: () => hub.cancelAll("Interrompido pelo usuário."),
    startTurn: ({ preroll }) => createTurn(settings, { preroll, createSpeechDetector: speechDetector }),
  });
  assistant.on("ui", ui);
  // The panel must not cover the window the agent is working on.
  assistant.on("needs-screen", () => {
    if (mode === "panel" && window.isVisible()) setMode("orb");
  });

  const stopTelemetry = startTelemetry({
    isVisible: () => mode === "panel" && window.isVisible(),
    onSample: (sample) => ui({ type: "telemetry", ...sample }),
  });

  // ---- Updates ----

  const updater = new Updater(electronUpdater.autoUpdater);
  updater.on("change", (update) => ui({ type: "update", update }));
  if (app.isPackaged) {
    // The installer of the last update stays there, and may still be closing.
    const { name } = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
    const pending = path.join(process.env.LOCALAPPDATA, `${name}-updater`, "pending");
    fs.rm(pending, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 }).catch(() => {});
  }

  const updating = store.get("updating");
  const updated = updating?.version === app.getVersion();
  if (updating) store.set("updating", null);
  if (updating && !updated) {
    store.set("updateFailed", updating.version);
    report(`A atualização para a versão ${updating.version} não terminou. Tente de novo em Configurações > Update.`);
  }

  let lastActivity = Date.now();
  assistant.on("ui", ({ type }) => {
    if (type === "state") lastActivity = Date.now();
  });

  function installUpdate() {
    store.set("updating", { version: updater.status.version, view: window.isVisible() ? mode : "hidden" });
    updater.install();
  }

  updater.watch({
    isEnabled: () => settings.get("update.auto"),
    isQuiet: () =>
      // Trying again by itself could restart the app forever.
      updater.status.version !== store.get("updateFailed") &&
      ["idle", "offline"].includes(assistant.state) &&
      !assistant.busy &&
      Date.now() - lastActivity > QUIET_MS &&
      powerMonitor.getSystemIdleTime() * 1000 > QUIET_MS,
    onQuiet: installUpdate,
  });

  // ---- Model ----

  let models = { options: [], current: "", problem: missingForAI(settings) };
  let connecting = Promise.resolve();

  function publishModels(next) {
    models = next;
    ui({ type: "models", ...models });
    return models;
  }

  function useModel(id) {
    const providerID = settings.get("ai.provider");
    const variant = pickEffort(settings.get("ai.effort"), models.options.find((model) => model.id === id)?.efforts);
    return assistant.setModel(id ? { providerID, id, ...(variant ? { variant } : {}) } : null).catch((err) => report(err.message));
  }

  async function listModels(allowed = null) {
    const provider = findProvider(AI_PROVIDERS, settings.get("ai.provider"));
    const all = await client.models(provider.id);
    const usable = allowed && all.filter(({ id }) => [...allowed].some((name) => name.startsWith(id)));
    const options = usable?.length ? usable : all;
    const current = pickModel(provider, options, settings.get(`ai.${provider.id}.model`));
    models = { ...models, options };
    await useModel(current);
    const problem = options.length ? null : `${provider.name} não informou nenhum modelo que use ferramentas.`;
    return publishModels({ options, current, problem });
  }

  // The key reaches OpenCode through its environment, so a new one needs a restart.
  function connectAI() {
    connecting = connecting.then(async () => {
      publishModels({ options: [], current: "", problem: null, loading: true });
      try {
        const missing = missingForAI(settings);
        if (missing) throw new Error(missing);
        const allowed = await checkAI(settings);
        await backend.stop();
        await client.reconnect();
        return await listModels(allowed);
      } catch (err) {
        return publishModels({ options: [], current: "", problem: err.message });
      }
    });
    return connecting;
  }

  client.on("online", (online) => {
    if (online && !models.loading && !missingForAI(settings)) {
      listModels().catch((err) => publishModels({ options: [], current: "", problem: err.message }));
    }
  });

  // ---- Settings ----

  function loadWakeWord() {
    try {
      assistant.wakeWord = createWakeWord({
        modelsDir,
        keywordsFile: path.join(dataDir, "keywords.txt"),
        word: settings.get("wake.word"),
        sensitivity: settings.get("wake.sensitivity"),
      });
    } catch (err) {
      report(`A ativação por voz não carregou: ${err.message}`);
    }
  }

  const actions = {
    talk: () => assistant.toggleTalk(),
    panel: togglePanel,
    stop: () => void assistant.stop(),
  };
  function registerShortcuts() {
    globalShortcut.unregisterAll();
    for (const [name, action] of Object.entries(actions)) {
      const accelerator = settings.get(`shortcut.${name}`);
      if (accelerator && !globalShortcut.register(accelerator, action)) {
        report(`O atalho ${accelerator.replace("Control", "Ctrl")} já está em uso por outro programa.`);
      }
    }
  }

  function applySimple() {
    assistant.wakeEnabled = settings.get("wake.enabled");
    assistant.confirmWake = settings.get("wake.confirm");
    assistant.followUp = settings.get("listen.followUp");
    assistant.fillers = settings.get("tts.fillers");
    // With "ask first", nothing can happen without a question.
    assistant.quickEnabled = settings.get("ai.quick") && settings.get("ai.autonomy") === "full";
    speech.muted = !settings.get("tts.enabled");
    updater.installOnQuit = settings.get("update.auto");
    applyOnTop();
  }

  mkdirSync(dataDir, { recursive: true });
  loadWakeWord();
  applySimple();
  registerShortcuts();

  settings.on("change", (name, value) => {
    const provider = settings.get("ai.provider");
    if (name === "wake.word" || name === "wake.sensitivity") loadWakeWord();
    if (name.startsWith("shortcut.")) registerShortcuts();
    if (name === "tts.enabled" && !value) speech.stop();
    if (name === "window.corner") {
      store.set("orb", null);
      if (mode === "orb") setMode("orb");
    }
    if (["user.name", "ai.autonomy", "ai.instructions"].includes(name)) backend.writeConfig();
    if (name === `ai.${provider}.model`) void useModel(value).then(() => publishModels({ ...models, current: value }));
    if (name === "ai.effort") void useModel(models.current);
    if (["ai.provider", `key.${provider}`, `ai.${provider}.baseURL`].includes(name)) void connectAI();
    applySimple();
    ui({ type: "settings", values: settings.values(), keys: settings.savedKeys() });
  });

  settings.on("replaced", () => {
    loadWakeWord();
    registerShortcuts();
    applySimple();
    void connectAI();
    ui({ type: "settings", values: settings.values(), keys: settings.savedKeys() });
  });

  const FILTERS = [{ name: "Configurações do Midnight", extensions: ["json"] }];

  async function exportSettings(withKeys) {
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      title: "Exportar configurações",
      defaultPath: path.join(app.getPath("documents"), "Midnight APX.json"),
      filters: FILTERS,
    });
    if (canceled) return null;
    await fs.writeFile(filePath, JSON.stringify(settings.export({ withKeys }), null, 2));
    return `Salvo em ${filePath}`;
  }

  async function importSettings() {
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      title: "Importar configurações",
      filters: FILTERS,
      properties: ["openFile"],
    });
    if (canceled) return null;
    const { imported, keys, skipped } = settings.import(await fs.readFile(filePaths[0], "utf8"));
    const parts = [`Importei ${imported} configurações`, keys ? ` e ${keys === 1 ? "1 chave" : `${keys} chaves`}` : ""];
    if (skipped) parts.push(`. ${skipped} não eram válidas e ficaram de fora`);
    return `${parts.join("")}.`;
  }

  // Someone who only has one key should be able to talk right after typing it.
  function shareKey(id) {
    const provider = findProvider(STT_PROVIDERS, settings.get("stt.provider"));
    if (provider.keyOptional || settings.key(provider.key)) return;
    const usable = STT_PROVIDERS.find((candidate) => candidate.key === id);
    if (usable) settings.set("stt.provider", usable.id);
  }

  // ---- Extension ----

  let installing = null;

  async function listBrowsers() {
    const connected = new Set(hub.browsers.map(family));
    const seen = new Set(store.get("browsers") ?? []);
    return (await findBrowsers()).map(({ name, exe }) => ({
      name,
      exe,
      connected: connected.has(family(name)),
      installed: seen.has(family(name)),
    }));
  }

  function guideNext() {
    const browser = installing.queue.shift();
    if (!browser) {
      installing = null;
      setMode("panel", { focus: true });
      ui({ type: "open-settings", tab: "chrome" });
      return;
    }
    installing.step++;
    // The panel would cover the steps.
    setMode("orb");
    const place = installing.total > 1 ? ` (${installing.step} de ${installing.total})` : "";
    ui({ type: "caption", text: `Adicione a extensão no ${browser.name}${place}` });
    openGuide(browser.exe, guideFile);
  }

  async function installIn(name) {
    const missing = (await listBrowsers()).filter((browser) => (name ? browser.name === name : !browser.installed));
    if (!missing.length) return "Todos os navegadores encontrados já têm a extensão.";
    installing = { queue: missing, total: missing.length, step: 0, known: hub.browsers.length };
    guideNext();
    return null;
  }

  hub.on("browsers", (browsers) => {
    const seen = new Set([...(store.get("browsers") ?? []), ...browsers.map(family)]);
    store.set("browsers", [...seen]);
    ui({ type: "browsers", browsers, installed: true });
    if (!installing) return;
    const added = browsers.length > installing.known;
    installing.known = browsers.length;
    if (added) guideNext();
  });

  // ---- Interface requests ----

  const describe = (providers) =>
    providers.map(({ id, name, key, keyPage, keyOptional = false, fields = [], models: ids = [] }) => ({
      id,
      name,
      key: key ?? (providers === AI_PROVIDERS ? id : null),
      keyPage,
      keyOptional,
      fields,
      models: ids,
    }));
  const catalog = {
    ai: describe(AI_PROVIDERS),
    stt: describe(STT_PROVIDERS),
    tts: describe(TTS_PROVIDERS),
    words: SUGGESTED_WORDS,
  };

  const snapshot = () => ({
    ...describeMode(),
    state: assistant.state,
    browsers: hub.browsers,
    installed: Boolean(store.get("browsers")?.length),
    values: settings.values(),
    keys: settings.savedKeys(),
    catalog,
    models,
    needsSetup: Boolean(missingForAI(settings)),
    extensionDir,
    startsWithWindows: app.getLoginItemSettings(loginItem()).openAtLogin,
    version: app.getVersion(),
    update: updater.status,
    updated,
    permissions: assistant.permissions,
    problems,
  });

  const requests = {
    ready: () => {
      if (!shownInitially) {
        shownInitially = true;
        const collapsed = process.argv.includes("--hidden") || settings.get("window.start") === "orb";
        const view = updated ? updating.view : collapsed && !missingForAI(settings) ? "orb" : "panel";
        // After an update it comes back the way it was.
        if (view !== "hidden") setMode(view, { focus: view === "panel" });
        void client.run();
      }
      return snapshot();
    },
    send: (text) => assistant.send(String(text)),
    talk: () => assistant.toggleTalk(),
    stop: () => assistant.stop(),
    "new-conversation": () => assistant.newConversation(),
    mode: (next) => setMode(next === "panel" ? "panel" : "orb", { focus: next === "panel" }),
    hide: () => window.hide(),
    maximize: () => setMaximized(!maximized),
    drag: ({ step, edge = "" }) => {
      if (Object.hasOwn(drag, step) && /^[ns]?[ew]?$/.test(edge)) drag[step](edge);
    },
    interactive: (active) => {
      if (mode === "orb") window.setIgnoreMouseEvents(!active, { forward: true });
    },
    permission: ({ id, decision }) =>
      assistant.replyPermission(id, decision === "once" ? "once" : "reject"),
    drained: () => speech.drained(),

    set: ({ name, value }) => settings.set(String(name), value),
    "set-key": ({ id, value }) => {
      const known = [...catalog.ai, ...catalog.stt, ...catalog.tts].some((provider) => provider.key === id);
      if (!known) throw new Error("Provedor desconhecido.");
      settings.setKey(id, String(value));
      if (value) shareKey(id);
    },
    "connect-ai": () => connectAI(),
    voices: () => listVoices(settings),
    "try-voice": () => {
      speech.stop();
      const name = settings.get("user.name").trim();
      speech.say(`Olá${name ? `, ${name}` : ""}, eu sou o Midnight. É só dizer ${settings.get("wake.word")} e fazer um pedido.`);
    },
    "try-transcription": async () => {
      const recording = await fs.readFile(path.join(ROOT, "assets", "teste.wav"));
      return tryTranscription(settings, recording.subarray(44), speechDetector);
    },
    "test-wake": (active) => {
      assistant.testingWake = Boolean(active);
    },
    "capture-shortcut": (active) => (active ? globalShortcut.unregisterAll() : registerShortcuts()),
    "start-with-windows": (active) => app.setLoginItemSettings({ ...loginItem(), openAtLogin: Boolean(active) }),
    browsers: listBrowsers,
    "install-extension": (name) => installIn(name ? String(name) : null),
    "open-extension": () => shell.openPath(extensionDir),
    export: (withKeys) => exportSettings(Boolean(withKeys)),
    import: () => importSettings(),
    update: async () => {
      if (await updater.prepare()) installUpdate();
    },
    releases: () => shell.openExternal(RELEASES),
    "copy-extension": () => clipboard.writeText(extensionDir),
    "key-page": (id) => {
      const page = [...AI_PROVIDERS, ...STT_PROVIDERS, ...TTS_PROVIDERS].find((provider) => provider.id === id)?.keyPage;
      if (page) return shell.openExternal(page);
    },
  };

  const trusted = (event) => event.senderFrame?.origin === ORIGIN;
  ipcMain.handle("request", (event, name, argument) => {
    if (!trusted(event) || !Object.hasOwn(requests, name)) throw new Error("Pedido recusado.");
    return requests[name](argument);
  });
  ipcMain.on("microphone", (event, chunk) => {
    if (trusted(event)) assistant.microphone(Buffer.from(chunk));
  });

  // ---- Tray ----

  const tray = new Tray(nativeImage.createFromPath(path.join(ROOT, "assets", "tray.png")));
  tray.setToolTip("Midnight APX");
  tray.on("click", () => setMode("panel", { focus: true }));
  const trayMenu = Menu.buildFromTemplate([
    { label: "Abrir painel", click: () => setMode("panel", { focus: true }) },
    { label: "Falar", click: actions.talk },
    { label: "Parar tudo", click: actions.stop },
    {
      label: "Configurações",
      click: () => {
        setMode("panel", { focus: true });
        ui({ type: "open-settings" });
      },
    },
    { type: "separator" },
    { label: "Sair", click: () => app.quit() },
  ]);
  trayMenu.on("menu-will-show", () => (trayMenuOpen = true));
  trayMenu.on("menu-will-close", () => (trayMenuOpen = false));
  tray.setContextMenu(trayMenu);

  app.on("second-instance", () => setMode("panel", { focus: true }));
  app.on("window-all-closed", () => app.quit());
  app.on("will-quit", () => {
    globalShortcut.unregisterAll();
    stopTelemetry();
    updater.close();
    client.close();
    hub.close();
    hands.close();
    void backend.stop();
  });

  await window.loadURL(`${ORIGIN}/index.html`);
}

function loginItem() {
  return { path: process.execPath, args: app.isPackaged ? ["--hidden"] : [ROOT, "--hidden"] };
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
