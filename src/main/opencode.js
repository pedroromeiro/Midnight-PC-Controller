import { EventEmitter } from "node:events";

const RETRY_MS = 3000;

export async function* parseEventStream(body) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop();
    for (const block of blocks) {
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data) yield JSON.parse(data);
    }
  }
}

export function parseModel(reference) {
  const [providerID, ...rest] = reference.split("/");
  const [id, variant] = rest.join("/").split("#");
  return { providerID, id, ...(variant ? { variant } : {}) };
}

export class OpenCodeClient extends EventEmitter {
  #credentials = null;
  #abort = null;
  #closed = false;
  #owned = new Map();

  constructor({ readCredentials, startService, directory, agent, model }) {
    super();
    this.readCredentials = readCredentials;
    this.startService = startService;
    this.directory = directory;
    this.agent = agent;
    this.model = parseModel(model);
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
      throw new Error(`OpenCode respondeu ${response.status}: ${message}`);
    }
    return text ? JSON.parse(text) : null;
  }

  #headers() {
    const basic = Buffer.from(`opencode:${this.#credentials.password}`).toString("base64");
    return { authorization: `Basic ${basic}`, "content-type": "application/json" };
  }

  async #ensureService() {
    this.#credentials = await this.readCredentials();
    try {
      await this.request("GET", "/api/info", undefined, 4000);
    } catch {
      await this.startService();
      this.#credentials = await this.readCredentials();
      await this.request("GET", "/api/info", undefined, 10000);
    }
  }

  async run() {
    while (!this.#closed) {
      try {
        await this.#ensureService();
        this.#abort = new AbortController();
        const response = await fetch(this.#credentials.baseUrl + "/api/event", {
          headers: this.#headers(),
          signal: this.#abort.signal,
        });
        if (!response.ok) throw new Error(`Eventos indisponíveis (${response.status})`);
        this.#setOnline(true);
        for await (const event of parseEventStream(response.body)) this.emit("event", event);
      } catch (err) {
        if (!this.#closed) this.emit("problem", err.message);
      }
      this.#setOnline(false);
      if (!this.#closed) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }

  #setOnline(online) {
    if (this.online === online) return;
    this.online = online;
    this.emit("online", online);
  }

  close() {
    this.#closed = true;
    this.#abort?.abort();
  }

  async createSession() {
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

  // Models of the provider in use. Only these fields leave this module: the
  // full response carries the provider's API key.
  async models() {
    const { data } = await this.request("GET", "/api/model");
    return data
      .filter((model) => model.providerID === this.model.providerID)
      .filter((model) => model.enabled && model.capabilities?.tools)
      .map((model) => ({
        ref: `${model.providerID}/${model.id}`,
        name: model.name,
        vision: model.capabilities.input.includes("image"),
      }));
  }

  async setModel(reference, sessionID) {
    this.model = parseModel(reference);
    if (sessionID) {
      await this.request("POST", `/api/session/${sessionID}/model`, { model: this.model });
    }
  }

  prompt(id, text) {
    return this.request("POST", `/api/session/${id}/prompt`, { text });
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
    return data
      .reverse()
      .map((message) => ({ id: message.id, role: message.type, text: messageText(message) }))
      .filter((message) => ["user", "assistant"].includes(message.role) && message.text);
  }
}

function messageText(message) {
  if (message.type === "user") return message.text;
  return (message.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n\n")
    .trim();
}
