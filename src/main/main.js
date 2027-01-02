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
import { AppTracker } from "./app-tracker.js";
import { Assistant } from "./assistant.js";
import { addAttachment, listAttachments, removeAttachment } from "./attachments.js";
import { Backend } from "./backend.js";
import { family, findBrowsers, openGuide, writeGuide } from "./browsers.js";
import { EXTENSION_ID, HUB_PORT, RESOURCES, ROOT, loadPairing } from "./config.js";
import {
  buildCalendarAddLink,
  buildMorningBrief,
  checkGmail,
  createGmailDraft,
  getCalendarEvents,
  getNews,
  getWeather,
  sendGmailDraft,
  webSearchFree,
} from "./daily-services.js";
import { Hub } from "./hub.js";
import { LocalApi } from "./local-api.js";
import { MemoryStore } from "./memory.js";
import { OpenCodeClient } from "./opencode.js";
import { ORB_WINDOW, cornerBox, orbBox, placeOrb } from "./orb-place.js";
import { PANEL, centerPanel, fitPanel, resizePanel, restoreUnder } from "./panel-place.js";
import {
  closeApp,
  findUserFiles,
  getSystemHealth,
  listStartupApps,
  openUserFile,
  readClipboardSafe,
  readScreenPrivately,
  runPower,
  scanTempFiles,
  setBrightness,
  setStartupApp,
  writeClipboardSafe,
} from "./pc-care.js";
import { PilotOverlay } from "./pilot-overlay.js";
import { QuickActions } from "./quick.js";
import { Reminders, formatWhen } from "./reminders.js";
import { Routines } from "./routines.js";
import { AuditLog } from "./safety.js";
import { collectSecrets } from "./secret-redactor.js";
import { Settings } from "./settings.js";
import { createStore } from "./store.js";
import { TelegramBridge } from "./telegram.js";
import { startTelemetry } from "./telemetry.js";
import { Updater } from "./updater.js";
import { analyzeWebcamFrame } from "./vision.js";
import { SUGGESTED_WORDS } from "./voice/keywords.js";
import { Speech } from "./voice/speech.js";
import { STT_PROVIDERS, createTurn, tryTranscription } from "./voice/stt.js";
import { TTS_PROVIDERS, listVoices, synthesize } from "./voice/tts.js";
import { VoiceID } from "./voice/voice-id.js";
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

const EXTRA_KEYS = new Set(["telegram", "gmail", "calendar"]);
const ACCENT_HEX = {
  midnight: "#7c9cff",
  ultron: "#ff2a1f",
  neon: "#2f9bff",
  arc: "#3ee6ff",
  crimson: "#ff4d5e",
  gold: "#ffc247",
  emerald: "#3dffa8",
  violet: "#b388ff",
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
  const folders = {
    "Área de Trabalho": app.getPath("desktop"),
    Documentos: app.getPath("documents"),
    Downloads: app.getPath("downloads"),
    Imagens: app.getPath("pictures"),
  };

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
  const applyOnTop = () => window.setAlwaysOnTop(wantsOnTop(), "screen-saver");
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

  mkdirSync(dataDir, { recursive: true });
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

  const { Hands } = await import(pathToFileURL(path.join(RESOURCES, "mcp", "hands.mjs")));
  const hands = new Hands(path.join(RESOURCES, "vendor", "midnight-hands.exe"));

  const reminders = new Reminders(path.join(dataDir, "reminders.json"));
  const memoryStore = new MemoryStore(path.join(dataDir, "memory.json"));
  const routines = new Routines(path.join(dataDir, "routines.json"));
  const audit = new AuditLog(path.join(dataDir, "action-audit.jsonl"));
  const voiceId = new VoiceID(dataDir);
  const appTracker = new AppTracker(path.join(dataDir, "app-usage.json"), { hands });
  const pilotOverlay = new PilotOverlay({
    origin: ORIGIN,
    preload: path.join(ROOT, "src", "preload", "preload.cjs"),
  });

  hands.on("event", (ev) => {
    if (ev.event === "pilot") pilotOverlay.push(ev);
  });

  const secrets = () => collectSecrets(settings);

  const speech = new Speech({ synthesize: (text, signal) => synthesize(settings, text, signal) });
  speech.on("audio", (chunk) => ui({ type: "audio", chunk }));
  speech.on("fallback", (text) =>
    ui({ type: "speak", text, voice: settings.get("tts.windows.voice"), speed: settings.get("tts.speed") }),
  );
  speech.on("stopped", () => ui({ type: "silence" }));

  // ---- Shared Assistant Services (used by both QuickActions & assistant MCP server) ----

  let quick;
  let assistant;

  const toolHandlers = {
    async weather({ city, days } = {}) {
      const target = String(city ?? "").trim() || settings.get("user.city").trim();
      return (await getWeather(target, { days })).summary;
    },
    async news({ topic, limit } = {}) {
      return (await getNews(topic, { limit })).summary;
    },
    async web_search({ query, limit } = {}) {
      return webSearchFree(query, { limit });
    },
    async morning_brief({ city } = {}) {
      return buildMorningBrief({
        city: String(city ?? "").trim() || settings.get("user.city").trim(),
        icsUrl: settings.key("calendar") ?? "",
        gmail: { email: settings.get("integrations.gmailEmail"), appPassword: settings.key("gmail") },
        reminders,
        secrets: secrets(),
      });
    },
    async reminders({ action, text, when, id_or_text } = {}) {
      if (action === "create") {
        const { item, formatted } = reminders.create({ text, when });
        return `Lembrete criado: "${item.text}" para ${formatted}.`;
      }
      if (action === "cancel") {
        const { removed } = reminders.cancel(id_or_text);
        return removed ? `Cancelei ${removed} ${removed === 1 ? "lembrete" : "lembretes"}.` : "Não encontrei nenhum lembrete com esse nome.";
      }
      const list = reminders.active();
      if (!list.length) return "Você não tem lembretes ativos.";
      return `Seus lembretes: ${list.map((r) => `${r.text} (${formatWhen(r.dueAt)})`).join("; ")}.`;
    },
    async memory({ action, fact, query } = {}) {
      if (action === "save") {
        const res = memoryStore.remember(fact, secrets());
        return res.duplicate ? `Já me lembrava disso: "${fact}".` : `Guardado na memória: "${res.entry.fact}".`;
      }
      if (action === "forget") {
        const { removed } = memoryStore.forget(query);
        return removed ? `Esqueci ${removed} ${removed === 1 ? "anotação" : "anotações"}.` : `Não encontrei nada na memória sobre "${query}".`;
      }
      const list = memoryStore.list();
      if (!list.length) return "Ainda não há fatos salvos na memória explícita.";
      return `O que lembro sobre você: ${list.slice(-20).map((f) => f.fact).join("; ")}.`;
    },
    async routines({ action, trigger, steps } = {}) {
      if (action === "list") {
        const list = routines.list();
        return list.length ? list.map((r) => `"${r.trigger}" -> ${r.steps.join(" + ")}`).join("\n") : "Nenhuma rotina cadastrada.";
      }
      if (action === "delete") {
        return routines.remove(trigger) ? `Rotina "${trigger}" apagada.` : `Rotina "${trigger}" não encontrada.`;
      }
      if (action === "create") {
        const created = routines.create(trigger, steps, (phrase) => quick.understand(phrase));
        return `Rotina "${created.trigger}" salva com passos: ${created.steps.join(", ")}.`;
      }
      if (action === "run") {
        const found = routines.find(trigger);
        if (!found) throw new Error(`Rotina "${trigger}" não encontrada.`);
        return quick.run({ kind: "routine_run", trigger: found.trigger, steps: found.steps });
      }
      throw new Error("Ação de rotina inválida.");
    },
    async calendar({ action, days, title, start, end, description, location } = {}) {
      if (action === "add_link") {
        const url = buildCalendarAddLink({ title, start, end, description, location });
        await shell.openExternal(url);
        return `Abri o Google Calendar já preenchido para "${title}". Basta clicar em Salvar.`;
      }
      return (await getCalendarEvents(settings.key("calendar") ?? "", { days })).summary;
    },
    async gmail({ action, limit, query, to, subject, body, draft_id } = {}) {
      const email = settings.get("integrations.gmailEmail");
      const appPassword = settings.key("gmail");
      if (action === "check") {
        return (await checkGmail({ email, appPassword, limit, query }, secrets())).summary;
      }
      if (action === "draft") {
        const draft = createGmailDraft({ to, subject, body });
        return `Rascunho criado (id: ${draft.id}) para ${draft.to}, assunto "${draft.subject}". Peça confirmação ao usuário antes de enviar.`;
      }
      if (action === "send") {
        return sendGmailDraft({ email, appPassword, draftId: draft_id });
      }
      throw new Error("Ação do Gmail inválida.");
    },
    async pc_care({ action, name, enabled, execute, level, change, power_action, days } = {}) {
      switch (action) {
        case "health":
          return (await getSystemHealth()).summary;
        case "app_usage":
          return appTracker.report(days).summary;
        case "startup_list":
          return (await listStartupApps()).summary;
        case "startup_toggle":
          return setStartupApp(name, Boolean(enabled));
        case "clean_temp":
          return scanTempFiles({ execute: Boolean(execute) });
        case "close_app":
          return closeApp(name);
        case "brightness":
          return setBrightness({ level, change });
        case "lock":
          await hands.ask("lock");
          return "Computador bloqueado.";
        case "power":
          return runPower(power_action);
        default:
          throw new Error(`Ação pc_care desconhecida: ${action}`);
      }
    },
    async clipboard({ action, text } = {}) {
      return action === "write" ? writeClipboardSafe(text) : readClipboardSafe(secrets());
    },
    async files({ action, query, folder, index_or_path } = {}) {
      return action === "open" ? openUserFile(index_or_path) : findUserFiles({ query, folder, folders });
    },
    async read_screen({ question, monitor } = {}) {
      return readScreenPrivately({
        hands,
        question,
        monitor,
        ollamaUrl: settings.get("integrations.ollamaUrl"),
        visionModel: settings.get("integrations.ollamaVisionModel"),
      });
    },
    async hud({ core, accent, vision } = {}) {
      const changes = [];
      if (core && ["eclipse", "neural", "sentinel"].includes(core)) {
        settings.set("visual.core", core);
        changes.push(`visual ${core}`);
      }
      if (accent) {
        settings.set("visual.accent", accent);
        changes.push(`tema ${accent}`);
      }
      if (typeof vision === "boolean") {
        if (vision && mode !== "panel") setMode("panel", { focus: true });
        ui({ type: "vision", enabled: vision });
        changes.push(vision ? "modo visão ativado" : "modo visão desativado");
      }
      return changes.length ? `Pronto: ${changes.join(", ")}.` : "Nenhuma alteração visual feita.";
    },
  };

  const localApi = new LocalApi({
    handlers: toolHandlers,
    onPilotEvent: (ev) => pilotOverlay.push(ev),
  });
  await localApi.start();

  const backend = new Backend({
    settings,
    resources: RESOURCES,
    dataDir,
    node: process.execPath,
    pairingFile,
    folders,
    apiUrl: localApi.url,
    apiToken: localApi.token,
    memorySection: () => memoryStore.asPromptSection(secrets()),
  });
  const client = new OpenCodeClient({
    connect: () => backend.start(),
    directory: backend.agentDir,
    agent: "midnight",
  });

  quick = new QuickActions({
    hands,
    wakeWord: () => settings.get("wake.word"),
    async browse(url) {
      const { ok } = hub.browsers.length ? await hub.send("open", { url, read: false }) : { ok: false };
      if (!ok) await shell.openExternal(url);
    },
    services: {
      routines,
      weather: toolHandlers.weather,
      news: toolHandlers.news,
      brief: toolHandlers.morning_brief,
      remind: toolHandlers.reminders,
      memory: toolHandlers.memory,
      brightness: (args) => toolHandlers.pc_care({ action: "brightness", ...args }),
      health: () => toolHandlers.pc_care({ action: "health" }),
      readScreen: toolHandlers.read_screen,
      hud: toolHandlers.hud,
      voiceId: (action) => {
        if (action === "forget") {
          voiceId.forget();
          settings.set("voiceId.enabled", false);
          ui({ type: "voice-id", status: voiceId.status() });
          return "Sua assinatura vocal foi apagada.";
        }
        setMode("panel", { focus: true });
        ui({ type: "open-settings", tab: "safety" });
        return "Abri a tela de segurança para cadastrar sua voz em 3 frases curtas.";
      },
    },
  });
  void quick.prepare();

  const speechDetector = () => createSpeechDetector({ modelsDir });
  assistant = new Assistant({
    client,
    speech,
    store,
    quick,
    voiceId,
    audit,
    getSecrets: secrets,
    analyzeVision: (frameBase64, question) => analyzeWebcamFrame({ frameBase64, question, settings }),
    cancelBrowser: () => {
      pilotOverlay.hide();
      hub.cancelAll("Interrompido pelo usuário.");
    },
    startTurn: ({ preroll }) => createTurn(settings, { preroll, createSpeechDetector: speechDetector }),
  });
  assistant.on("ui", ui);
  assistant.on("needs-screen", () => {
    if (mode === "panel" && window.isVisible()) setMode("orb");
  });

  // ---- Proactive Schedulers (Reminders, Morning Brief, Telegram, AppTracker) ----

  const telegram = new TelegramBridge({
    async onMessage(text) {
      const req = assistant.quickEnabled ? quick.understand(text) : null;
      if (req) {
        const quickReply = await quick.run(req).catch(() => null);
        if (quickReply) return quickReply;
      }
      await assistant.send(text, { spoken: false });
      return "Pedido recebido no seu PC pelo Midnight APX.";
    },
  });
  telegram.on("status", ({ online }) => ui({ type: "telegram", online }));

  reminders.on("due", (item) => {
    const line = `Lembrete: ${item.text}`;
    ui({ type: "message", id: `rem-${item.id}`, role: "assistant", text: line });
    ui({ type: "caption", text: line });
    speech.say(line);
    void telegram.broadcast(`⏰ ${line}`);
  });
  reminders.on("change", (list) => ui({ type: "reminders", list }));
  memoryStore.on("change", (list) => {
    backend.writeConfig();
    ui({ type: "memories", list });
  });
  routines.on("change", (list) => ui({ type: "routines", list }));

  reminders.start();
  appTracker.start();

  // Optional daily auto-brief scheduler
  const briefTimer = setInterval(async () => {
    const target = settings.get("brief.time");
    if (!target) return;
    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const today = now.toISOString().slice(0, 10);
    if (hhmm !== target || store.get("briefSent") === today) return;
    store.set("briefSent", today);
    try {
      const summary = await toolHandlers.morning_brief({});
      ui({ type: "message", id: `brief-${today}`, role: "assistant", text: summary });
      speech.say(summary);
      void telegram.broadcast(`☀️ ${summary}`);
    } catch {}
  }, 30_000);
  briefTimer.unref?.();

  const stopTelemetry = startTelemetry({
    isVisible: () => mode === "panel" && window.isVisible(),
    onSample: (sample) => ui({ type: "telemetry", ...sample }),
  });

  // ---- Updates ----

  const updater = new Updater(electronUpdater.autoUpdater);
  updater.on("change", (update) => ui({ type: "update", update }));
  if (app.isPackaged) {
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

  const inferenceMode = () => {
    const provider = settings.get("ai.provider");
    if (provider === "ollama") return "local";
    if (settings.get("ai.fallbackOllama") || provider === "omniroute") return "hybrid";
    return "cloud";
  };

  function publishModels(next) {
    models = { ...next, mode: inferenceMode() };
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
        // Automatic Ollama Local Fallback (OpenUltron pattern)
        if (settings.get("ai.fallbackOllama") && settings.get("ai.provider") !== "ollama") {
          try {
            const ollamaUrl = settings.get("integrations.ollamaUrl") || "http://127.0.0.1:11434";
            const probe = await fetch(`${ollamaUrl.replace(/\/+$/, "")}/api/tags`, { signal: AbortSignal.timeout(3000) });
            if (probe.ok) {
              report(`Provedor na nuvem indisponível (${err.message}). Alternando automaticamente para Ollama local.`);
              settings.set("ai.provider", "ollama");
              return models;
            }
          } catch {}
        }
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
    assistant.autonomy = settings.get("ai.autonomy");
    assistant.voiceIdEnabled = settings.get("voiceId.enabled");
    assistant.voiceIdThreshold = settings.get("voiceId.threshold");
    // Quick actions run in both "full" and "smart" (risky ones confirm in "smart").
    assistant.quickEnabled = settings.get("ai.quick") && settings.get("ai.autonomy") !== "ask";
    speech.muted = !settings.get("tts.enabled");
    updater.installOnQuit = settings.get("update.auto");
    pilotOverlay.enabled = settings.get("safety.pilotOverlay");
    const acc = settings.get("visual.accent");
    pilotOverlay.accent = ACCENT_HEX[acc] ?? (acc.startsWith("#") ? acc : "#ff3b3b");
    void hands.send("config", { guardPasswords: settings.get("safety.guardPasswords") }).catch(() => {});
    telegram.configure({
      token: settings.key("telegram") ?? "",
      allowedChatIds: settings.get("integrations.telegramChats"),
    });
    applyOnTop();
  }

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
    if (["user.name", "user.city", "ai.autonomy", "ai.adhd", "ai.instructions"].includes(name)) backend.writeConfig();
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
    models: { ...models, mode: inferenceMode() },
    needsSetup: Boolean(missingForAI(settings)),
    extensionDir,
    startsWithWindows: app.getLoginItemSettings(loginItem()).openAtLogin,
    version: app.getVersion(),
    update: updater.status,
    updated,
    permissions: assistant.permissions,
    reminders: reminders.active(),
    memories: memoryStore.list(),
    routines: routines.list(),
    voiceId: voiceId.status(),
    appUsage: appTracker.report(1).apps,
    telegramOnline: telegram.active,
    problems,
  });

  const requests = {
    ready: () => {
      if (!shownInitially) {
        shownInitially = true;
        const collapsed = process.argv.includes("--hidden") || settings.get("window.start") === "orb";
        const view = updated ? updating.view : collapsed && !missingForAI(settings) ? "orb" : "panel";
        if (view !== "hidden") setMode(view, { focus: view === "panel" });
        void client.run();
      }
      return snapshot();
    },
    send: (arg) => {
      if (arg && typeof arg === "object") {
        return assistant.send(String(arg.text ?? ""), { spoken: Boolean(arg.spoken), frame: arg.frame ?? null });
      }
      return assistant.send(String(arg));
    },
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
    "instructions-files": () => listAttachments(backend.agentDir),
    "attach-instructions": async () => {
      const { canceled, filePaths } = await dialog.showOpenDialog(window, {
        title: "Anexar arquivos às instruções",
        properties: ["openFile", "multiSelections"],
      });
      if (canceled || !filePaths.length) return null;
      for (const file of filePaths) {
        try {
          addAttachment(backend.agentDir, file);
        } catch (err) {
          throw new Error(`Não consegui anexar "${path.basename(file)}": ${err.message}`);
        }
      }
      backend.writeConfig();
      return listAttachments(backend.agentDir);
    },
    "remove-instructions-file": ({ id }) => {
      const files = removeAttachment(backend.agentDir, String(id));
      backend.writeConfig();
      return files;
    },
    "set-key": ({ id, value }) => {
      const known =
        EXTRA_KEYS.has(id) || [...catalog.ai, ...catalog.stt, ...catalog.tts].some((provider) => provider.key === id);
      if (!known) throw new Error("Provedor desconhecido.");
      settings.setKey(id, String(value));
      if (value && !EXTRA_KEYS.has(id)) shareKey(id);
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

    // ---- OpenUltron Ported IPC Requests ----
    brief: async () => {
      const text = await toolHandlers.morning_brief({});
      ui({ type: "message", id: `brief-${Date.now()}`, role: "assistant", text });
      speech.say(text);
      return text;
    },
    health: async () => ({
      health: await getSystemHealth(),
      appUsage: appTracker.report(1).apps,
    }),
    reminders: (arg = {}) => {
      if (arg.action === "create") reminders.create({ text: arg.text, when: arg.when });
      else if (arg.action === "cancel") reminders.cancel(arg.id);
      return reminders.active();
    },
    memory: (arg = {}) => {
      if (arg.action === "save") memoryStore.remember(arg.fact, secrets());
      else if (arg.action === "forget") memoryStore.forget(arg.query);
      else if (arg.action === "clear") memoryStore.clear();
      return memoryStore.list();
    },
    routines: (arg = {}) => {
      if (arg.action === "create") routines.create(arg.trigger, arg.steps, (phrase) => quick.understand(phrase));
      else if (arg.action === "delete") routines.remove(arg.trigger);
      else if (arg.action === "run") return toolHandlers.routines(arg);
      return routines.list();
    },
    audit: (arg = {}) => {
      if (arg.action === "clear") audit.clear();
      return audit.recent(arg.limit ?? 60);
    },
    "voice-id-status": () => voiceId.status(),
    "voice-id-enroll": async ({ clips }) => {
      const buffers = (clips ?? []).map((c) => Buffer.from(c));
      const status = await voiceId.enroll(buffers, (msg) => ui({ type: "voice-id-progress", message: msg }));
      settings.set("voiceId.enabled", true);
      ui({ type: "voice-id", status });
      return status;
    },
    "voice-id-forget": () => {
      const status = voiceId.forget();
      settings.set("voiceId.enabled", false);
      ui({ type: "voice-id", status });
      return status;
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
    { label: "Resumo do dia", click: () => void requests.brief() },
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
    clearInterval(briefTimer);
    globalShortcut.unregisterAll();
    stopTelemetry();
    reminders.stop();
    appTracker.stop();
    telegram.stop();
    localApi.close();
    pilotOverlay.close();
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
