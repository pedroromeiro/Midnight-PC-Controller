// Conversation state: joins voice turns, OpenCode events and speech, and tells
// the HUD what is going on.

import { EventEmitter } from "node:events";
import { describePermission, describeTool, needsScreen } from "./labels.js";
import { REDO, safeSoFar, withoutLeak } from "./leaks.js";

const ACK_DELAY_MS = 3500;
const ACKS = ["Certo.", "Um instante.", "Já vejo isso.", "Deixa comigo."];
// 1.6 s, enough to include the whole wake word.
const PREROLL_CHUNKS = 20;
const MAX_REDOS = 2;
const SEQUENCES = new Set(["pc_do", "chrome_do"]);
// Someone who asks for information needs the model to read the result, even if
// it thought that a ready sentence would do.
const WANTS_ANSWER =
  /\?\s*$|(?<!\p{L})(?:me\s+(?:di[zg]|fal|cont|expli|inform|avis|respond|resum|l[eê])\p{L}*|qua(?:l|is)|quant[oa]s?|quem|quando|onde|o que|l[eê]|leia|ler|resum\p{L}*|verifi\p{L}*|confer\p{L}*|confir\p{L}*|descobr\p{L}*|v[eê] se|veja)(?!\p{L})/iu;

export class Assistant extends EventEmitter {
  #turn = null;
  #running = new Set();
  #tools = new Map();
  #permissions = new Map();
  #preroll = [];
  #ackTimer = null;
  #ackIndex = 0;
  #state = "offline";
  #spokenTurn = false;
  #lastText = "";
  #opening = null;
  #texts = new Map();
  #leaked = new Set();
  #redos = 0;
  #quickRun = null;
  #shown = null;
  #asked = "";

  constructor({ client, speech, startTurn, cancelBrowser, store, quick = null }) {
    super();
    Object.assign(this, { client, speech, startTurn, cancelBrowser, store, quick });
    this.quickEnabled = true;
    this.sessionID = null;
    this.wakeWord = null;
    this.wakeEnabled = true;
    // While the settings test the wake word, hearing it does not open a turn.
    this.testingWake = false;
    this.confirmWake = true;
    this.fillers = true;
    this.followUp = true;

    // One at a time: checking who owns a session is asynchronous.
    let events = Promise.resolve();
    client.on("event", (event) => {
      events = events
        .then(() => this.#onEvent(event))
        .catch((err) => this.emit("ui", { type: "problem", message: err.message }));
    });
    client.on("online", (online) => void this.#onOnline(online));
    client.on("problem", (message) => this.emit("ui", { type: "problem", message }));
    speech.on("active", (active) => {
      this.#refresh();
      if (!active) this.#maybeFollowUp();
    });
    speech.on("problem", (message) => this.emit("ui", { type: "problem", message }));
  }

  get state() {
    return this.#state;
  }

  get permissions() {
    return [...this.#permissions.values()];
  }

  // ---- Connection ----

  async #onOnline(online) {
    if (!online) {
      this.#running.clear();
      this.#tools.clear();
    }
    this.#refresh();
    if (!online) return;
    try {
      const saved = this.store.get("sessionID");
      if (saved && (await this.client.sessionExists(saved))) {
        this.sessionID = saved;
        if (this.client.model) await this.client.setModel(this.client.model, saved);
        this.emit("ui", { type: "history", messages: await this.client.history(saved) });
      }
    } catch (err) {
      this.emit("ui", { type: "problem", message: err.message });
    }
  }

  async #session() {
    if (this.sessionID) return this.sessionID;
    this.#opening ??= this.client.createSession().finally(() => (this.#opening = null));
    this.sessionID = await this.#opening;
    this.store.set("sessionID", this.sessionID);
    return this.sessionID;
  }

  async newConversation() {
    await this.stop();
    this.sessionID = null;
    this.store.set("sessionID", null);
    this.emit("ui", { type: "history", messages: [] });
  }

  setModel(model) {
    return this.client.setModel(model, this.sessionID);
  }

  // ---- Input ----

  async send(text, { spoken = false } = {}) {
    const message = text.trim();
    if (!message) return;
    this.speech.stop();
    this.#spokenTurn = spoken;
    this.#lastText = "";
    this.#asked = message;
    this.#redos = 0;
    if (await this.#doQuickly(message)) return;
    try {
      await this.client.prompt(await this.#session(), message);
      this.#scheduleAck();
    } catch (err) {
      this.emit("ui", { type: "problem", message: err.message });
    }
  }

  // Everyday requests run right away, without the AI. When it is not one of them,
  // or it did not work, the AI gets the original words.
  async #doQuickly(message) {
    const request = this.quickEnabled ? this.quick?.understand(message) : null;
    if (!request) return false;
    const run = (this.#quickRun = {});
    const started = Date.now();
    const id = `quick-${started}`;
    this.emit("ui", { type: "message", id: `${id}-user`, role: "user", text: message });
    this.emit("ui", { type: "action", id, label: request.label, status: "running" });
    if (request.screen) this.emit("needs-screen");
    this.#refresh();
    const said = await this.quick.run(request).catch(() => null);
    this.emit("ui", { type: "action", id, status: said === null ? "failed" : "done", ms: Date.now() - started });
    if (this.#quickRun !== run) return true; // Stopped by the person.
    this.#quickRun = null;
    if (said === null) {
      this.#shown = message;
      this.#refresh();
      return false;
    }
    if (said) this.#answer(id, said);
    else this.emit("ui", { type: "caption", text: request.label });
    this.emit("ui", { type: "settled" });
    this.#refresh();
    void this.#remember({ asked: message, did: request.label, said });
    return true;
  }

  #answer(id, text) {
    this.#lastText = text;
    this.speech.say(text);
    this.emit("ui", { type: "message", id, role: "assistant", text });
  }

  // The AI did not see it happen, and the next request may be about it.
  async #remember(entry) {
    try {
      await this.client.note(await this.#session(), entry);
    } catch {}
  }

  // The model already left the final sentence ready, so going back to it only
  // to hear "done" would be a waste of seconds.
  async #finishEarly(sessionID, id, say) {
    this.#answer(`${id}-say`, say);
    await this.client.interrupt(sessionID).catch(() => {});
    await this.client.note(sessionID, { said: say }).catch(() => {});
  }

  microphone(chunk) {
    if (this.#turn) {
      this.#turn.write(chunk);
      return;
    }
    this.#preroll.push(chunk);
    if (this.#preroll.length > PREROLL_CHUNKS) this.#preroll.shift();
    if (!this.wakeEnabled && !this.testingWake) return;
    if (!this.wakeWord?.detect(chunk)) return;
    if (this.testingWake) this.emit("ui", { type: "wake-heard" });
    else this.listen({ preroll: this.#preroll, woken: true });
  }

  toggleTalk() {
    if (this.#turn) this.#turn.finish();
    else this.listen();
  }

  listen({ preroll = [], followUp = false, woken = false } = {}) {
    if (this.#turn) return;
    if (!this.client.online) {
      this.emit("ui", { type: "problem", message: "Ainda estou conectando. Tente de novo em instantes." });
      return;
    }
    this.speech.stop();
    let turn;
    try {
      turn = this.startTurn({ preroll: [...preroll] });
    } catch (err) {
      this.emit("ui", { type: "problem", message: err.message });
      return;
    }
    this.#turn = turn;
    this.#preroll = [];
    this.emit("ui", { type: "listening", followUp });
    turn.on("working", () => this.emit("ui", { type: "hearing", text: "Entendendo" }));
    turn.on("interim", (text) => this.emit("ui", { type: "hearing", text }));
    turn.on("done", (text) => {
      this.#closeTurn();
      // The local detector can be fooled by similar words. The transcript tells.
      if (woken && this.confirmWake && !turn.heardWakeWord) {
        if (text) this.emit("ui", { type: "ignored" });
      } else if (text) {
        void this.send(text, { spoken: true });
      }
    });
    turn.on("failed", (message) => {
      this.#closeTurn();
      this.emit("ui", { type: "problem", message });
    });
    this.#refresh();
  }

  #closeTurn() {
    this.#turn = null;
    this.emit("ui", { type: "listened" });
    this.#refresh();
  }

  // A reply that ends in a question reopens the microphone, so the user can
  // answer without repeating the wake word.
  #maybeFollowUp() {
    if (!this.followUp || !this.#spokenTurn || this.#turn || this.#running.size) return;
    if (!/\?\s*$/.test(this.#lastText)) return;
    this.#lastText = "";
    this.listen({ followUp: true });
  }

  #scheduleAck() {
    clearTimeout(this.#ackTimer);
    if (!this.#spokenTurn || !this.fillers) return;
    this.#ackTimer = setTimeout(() => {
      if (!this.#running.size || this.speech.active || this.#turn) return;
      this.speech.say(ACKS[this.#ackIndex++ % ACKS.length]);
    }, ACK_DELAY_MS);
  }

  // ---- Emergency stop ----

  async stop() {
    clearTimeout(this.#ackTimer);
    this.#spokenTurn = false;
    this.#turn?.cancel();
    this.speech.stop();
    this.cancelBrowser();
    this.#quickRun = null;
    this.quick?.cancel();
    this.#refresh();
    const sessions = new Set([...this.#running, this.sessionID].filter(Boolean));
    const results = await Promise.allSettled([...sessions].map((id) => this.client.interrupt(id)));
    if (results.some((result) => result.status === "rejected")) {
      this.emit("ui", { type: "problem", message: "Não consegui interromper a tarefa." });
    }
    this.emit("ui", { type: "halted" });
  }

  async replyPermission(id, decision) {
    const request = this.#permissions.get(id);
    if (request) await this.client.replyPermission(request.sessionID, id, decision);
  }

  // ---- OpenCode events ----

  async #onEvent({ type, data }) {
    const sessionID = data?.sessionID;
    if (!sessionID || !HANDLED.has(type)) return;
    if (sessionID !== this.sessionID && !(await this.client.owns(sessionID))) return;

    switch (type) {
      case "session.execution.started":
        this.#running.add(sessionID);
        break;
      case "session.execution.succeeded":
      case "session.execution.interrupted":
      case "session.execution.failed":
        this.#running.delete(sessionID);
        this.#tools.clear();
        this.#texts.clear();
        clearTimeout(this.#ackTimer);
        if (this.#leaked.delete(sessionID) && type.endsWith("succeeded")) {
          if (this.#redos++ < MAX_REDOS) {
            await this.client.prompt(sessionID, REDO);
            break;
          }
          this.emit("ui", { type: "problem", message: "O modelo não conseguiu usar as ferramentas. Tente de novo ou troque de modelo." });
          if (this.#spokenTurn) this.speech.say("Não consegui executar isso.");
        }
        if (type.endsWith("failed")) {
          const message = data.error?.message ?? "erro desconhecido";
          this.emit("ui", { type: "problem", message: `O modelo falhou: ${message}` });
          if (this.#spokenTurn) this.speech.say("Tive um problema para concluir isso.");
        }
        this.emit("ui", { type: "settled" });
        if (!this.speech.active) this.#maybeFollowUp();
        break;
      case "session.inbox.enqueued":
        // A shortcut that did not work already put this one on the screen.
        if (data.item?.type === "user" && data.item.payload.text === this.#shown) this.#shown = null;
        else if (data.item?.type === "user" && data.item.payload.text !== REDO) {
          this.emit("ui", { type: "message", id: data.inboxID, role: "user", text: data.item.payload.text });
        }
        break;
      case "session.text.delta": {
        clearTimeout(this.#ackTimer);
        const key = this.#textKey(data);
        const text = this.#texts.get(key) ?? { raw: "", shown: 0 };
        text.raw += data.delta;
        this.#texts.set(key, text);
        this.#showText(key, text, safeSoFar(text.raw));
        break;
      }
      case "session.text.ended": {
        const key = this.#textKey(data);
        const { text, leaked } = withoutLeak(data.text);
        if (leaked) this.#leaked.add(sessionID);
        this.#showText(key, this.#texts.get(key) ?? { shown: 0 }, text);
        this.#texts.delete(key);
        this.#lastText = text;
        this.speech.finish(key);
        if (text) this.emit("ui", { type: "message", id: key, role: "assistant", text });
        break;
      }
      case "session.tool.input.started":
        clearTimeout(this.#ackTimer);
        this.#tools.set(data.id, { name: data.name, started: Date.now() });
        break;
      case "session.tool.called": {
        const tool = this.#tools.get(data.id);
        if (!tool) break;
        tool.input = data.input;
        if (needsScreen(tool.name, data.input)) this.emit("needs-screen");
        this.emit("ui", {
          type: "action",
          id: data.id,
          label: describeTool(tool.name, data.input),
          status: "running",
        });
        break;
      }
      case "session.tool.success":
      case "session.tool.failed": {
        const tool = this.#tools.get(data.id);
        this.#tools.delete(data.id);
        this.emit("ui", {
          type: "action",
          id: data.id,
          status: type.endsWith("failed") ? "failed" : "done",
          ms: tool ? Date.now() - tool.started : null,
          error: data.error?.message,
        });
        const say = SEQUENCES.has(tool?.name) && type.endsWith("success") && String(tool.input?.say ?? "").trim();
        if (say && !this.#tools.size && !WANTS_ANSWER.test(this.#asked)) void this.#finishEarly(sessionID, data.id, say);
        break;
      }
      case "permission.asked":
        this.#permissions.set(data.id, {
          id: data.id,
          sessionID,
          ...describePermission(data, this.#tools.get(data.source?.id)?.input),
        });
        this.emit("ui", { type: "permissions", requests: this.permissions });
        this.speech.say("Preciso da sua autorização. Veja na tela.");
        break;
      case "permission.replied":
        this.#permissions.delete(data.requestID);
        this.emit("ui", { type: "permissions", requests: this.permissions });
        break;
    }
    this.#refresh();
  }

  #showText(key, progress, visible) {
    const delta = visible.slice(progress.shown);
    if (!delta) return;
    progress.shown = visible.length;
    this.speech.feed(key, delta);
    this.emit("ui", { type: "delta", id: key, delta });
  }

  #textKey(data) {
    return `${data.assistantMessageID}:${data.ordinal}`;
  }

  #refresh() {
    let state = "idle";
    if (this.#turn) state = "listening";
    else if (!this.client.online) state = "offline";
    else if (this.speech.active) state = "speaking";
    else if (this.#tools.size || this.#quickRun) state = "acting";
    else if (this.#running.size) state = "thinking";
    const busy = this.#running.size > 0 || this.#quickRun !== null;
    if (state === this.#state && busy === this.busy) return;
    this.#state = state;
    this.busy = busy;
    this.emit("ui", { type: "state", state, busy });
  }
}

const HANDLED = new Set([
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.interrupted",
  "session.execution.failed",
  "session.inbox.enqueued",
  "session.text.delta",
  "session.text.ended",
  "session.tool.input.started",
  "session.tool.called",
  "session.tool.success",
  "session.tool.failed",
  "permission.asked",
  "permission.replied",
]);
