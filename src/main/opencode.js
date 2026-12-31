import { EventEmitter } from "node:events";
import { parseEventStream } from "./http.js";
import { REDO, withoutLeak } from "./leaks.js";

const RETRY_MS = 1500;
const DISCOVERY_MS = 15000;

export class OpenCodeClient extends EventEmitter {
  #credentials = null;
  #abort = null;
  #closed = false;
  #owned = new Map();

  constructor({ connect, directory, agent }) {
    super();
    this.connect = connect;
    this.directory = directory;
    this.agent = agent;
    this.model = null;
    this.online = false;
  }

  async request(method, path, body, timeout = 30000) {
    const response = await fetch(this.#credentials.baseUrl + path, {
      method,
      headers: this.#headers(),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    const text = await response.text();
    if (!response.ok) {
      let message = text.slice(0, 200);
      try {
        message = JSON.parse(text).message || message;
      } catch {}
      throw new Error(`A inteligência respondeu ${response.status}: ${message}`);
    }
    return text ? JSON.parse(text) : null;
  }

  #headers() {
    const basic = Buffer.from(`opencode:${this.#credentials.password}`).toString("base64");
    return { authorization: `Basic ${basic}`, "content-type": "application/json" };
  }

  async run() {
    while (!this.#closed) {
      try {
        this.#abort = new AbortController();
        this.#credentials = await this.connect();
        const response = await fetch(this.#credentials.baseUrl + "/api/event", {
          headers: this.#headers(),
          signal: this.#abort.signal,
        });
        if (!response.ok) throw new Error(`Eventos indisponíveis (${response.status})`);
        this.#setOnline(true);
        for await (const event of parseEventStream(response.body)) this.emit("event", event);
      } catch (err) {
        if (!this.#closed && !this.#abort?.signal.aborted) this.emit("problem", err.message);
      }
      this.#setOnline(false);
      const pause = this.#abort?.signal.aborted ? 0 : RETRY_MS;
      if (!this.#closed) await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }

  #setOnline(online) {
    if (this.online === online) return;
    this.online = online;
    this.emit("online", online);
  }

  /** Drops the connection and waits for run() to connect() again. */
  async reconnect(timeout = 45000) {
    this.#setOnline(false);
    this.#abort?.abort();
    const deadline = AbortSignal.timeout(timeout);
    while (!this.online) {
      if (deadline.aborted) throw new Error("A inteligência não voltou a responder.");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  close() {
    this.#closed = true;
    this.#abort?.abort();
  }

  async createSession() {
    if (!this.model) throw new Error("Escolha um modelo nas configurações.");
    const { data } = await this.request("POST", "/api/session", {
      title: "Midnight APX",
      agent: this.agent,
      model: this.model,
      location: { directory: this.directory },
    });
    this.#owned.set(data.id, true);
    return data.id;
  }

  async sessionExists(id) {
    try {
      return this.#remember(id, (await this.request("GET", `/api/session/${id}`)).data);
    } catch {
      return false;
    }
  }

  // Reminders can wake an earlier conversation, so every top-level session of
  // the agent folder belongs to the assistant.
  async owns(id) {
    if (this.#owned.has(id)) return this.#owned.get(id);
    return this.sessionExists(id);
  }

  #remember(id, info) {
    const owned = info.location?.directory === this.directory && !info.parentID;
    this.#owned.set(id, owned);
    return owned;
  }

  // Models that can use tools. The list fills in a moment after the server
  // starts. Only these fields leave this module: the full response carries the
  // provider's API key.
  async models(providerID) {
    const location = `?location[directory]=${encodeURIComponent(this.directory)}`;
    const deadline = Date.now() + DISCOVERY_MS;
    for (;;) {
      const { data } = await this.request("GET", `/api/model${location}`);
      const found = data.filter(
        (model) => model.providerID === providerID && model.enabled && model.capabilities?.tools,
      );
      if (found.length || Date.now() > deadline) {
        return found
          .sort((a, b) => (b.time?.released ?? 0) - (a.time?.released ?? 0))
          .map((model) => ({
            id: model.id,
            name: model.name ?? model.id,
            vision: model.capabilities.input.includes("image"),
            efforts: (model.variants ?? []).map(({ id }) => id),
          }));
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }

  async setModel(model, sessionID) {
    this.model = model;
    if (sessionID) await this.request("POST", `/api/session/${sessionID}/model`, { model });
  }

  prompt(id, text) {
    return this.request("POST", `/api/session/${id}/prompt`, { text });
  }

  /** Tells the model what happened without it, and does not ask for an answer. */
  note(id, { asked = "", did = "", said = "" }) {
    const parts = [
      asked && `O usuário pediu: "${asked}". O aplicativo já fez, sem você: ${did}.`,
      said && `Dito ao usuário: "${said}"`,
    ];
    return this.request("POST", `/api/session/${id}/synthetic`, {
      text: `[registro automático do aplicativo, não responda] ${parts.filter(Boolean).join(" ")}`,
      metadata: { asked, said },
      resume: false,
    });
  }

  interrupt(id) {
    return this.request("POST", `/api/session/${id}/interrupt`);
  }

  replyPermission(sessionID, requestID, decision) {
    return this.request("POST", `/api/session/${sessionID}/permission/${requestID}/reply`, {
      decision,
    });
  }

  async history(id, limit = 40) {
    const { data } = await this.request("GET", `/api/session/${id}/message?order=desc&limit=${limit}`);
    // Notes only join the conversation together with the next request.
    const { data: waiting } = await this.request("GET", `/api/session/${id}/inbox`);
    const notes = waiting.filter((item) => item.type === "synthetic").map((item) => ({ ...item.payload, id: item.id, type: "synthetic" }));
    return [...data.reverse(), ...notes]
      .flatMap((message) =>
        message.type === "synthetic"
          ? [
              { id: `${message.id}-user`, role: "user", text: message.metadata?.asked },
              { id: message.id, role: "assistant", text: message.metadata?.said },
            ]
          : { id: message.id, role: message.type, text: messageText(message) },
      )
      .filter((message) => ["user", "assistant"].includes(message.role) && message.text && message.text !== REDO);
  }
}

function messageText(message) {
  if (message.type === "user") return message.text;
  return (message.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => withoutLeak(part.text).text)
    .join("\n\n")
    .trim();
}
