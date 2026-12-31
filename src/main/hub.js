// Local meeting point between the MCP server (OpenCode side) and the Chrome
// extension, which can be in several browsers at once. Listens on loopback only
// and requires the pairing token.

import { EventEmitter } from "node:events";
import { createHash, timingSafeEqual } from "node:crypto";
import { WebSocketServer } from "ws";
import { family } from "./browsers.js";

const HELLO_TIMEOUT_MS = 3000;
// Longer than the slowest page the extension waits for.
const COMMAND_TIMEOUT_MS = 20000;
// A task stays in the browser where it started, even if the person clicks on another.
const TASK_MS = 120000;
// How long a browser takes to open and the extension to find the app.
const BROWSER_MS = 9000;

const digest = (value) => createHash("sha256").update(String(value)).digest();

export class Hub extends EventEmitter {
  #server = null;
  #extensions = new Map();
  #pending = new Map();
  #nextId = 1;

  /**
   * Emits "browsers" (names) when a browser connects or leaves. `openBrowser(url)`
   * opens a page when none is connected, and returns whether it is worth waiting.
   */
  constructor({ port, token, extensionId, extensionVersion, openBrowser = null }) {
    super();
    this.openBrowser = openBrowser;
    this.extensionVersion = extensionVersion;
    this.port = port;
    this.token = digest(token);
    this.extensionOrigin = `chrome-extension://${extensionId}`;
  }

  get browsers() {
    return [...this.#extensions.values()].map(({ browser }) => browser);
  }

  start() {
    return new Promise((resolve, reject) => {
      const server = new WebSocketServer({
        host: "127.0.0.1",
        port: this.port,
        maxPayload: 32 * 1024 * 1024,
      });
      server.once("listening", () => {
        this.#server = server;
        this.port = server.address().port;
        resolve();
      });
      server.once("error", reject);
      server.on("connection", (socket, request) => this.#accept(socket, request.headers.origin));
    });
  }

  close() {
    for (const client of this.#server?.clients ?? []) client.terminate();
    this.#server?.close();
  }

  #accept(socket, origin) {
    const timer = setTimeout(() => socket.close(4401, "hello"), HELLO_TIMEOUT_MS);
    socket.on("error", () => {});
    socket.once("message", (raw) => {
      clearTimeout(timer);
      const hello = parse(raw);
      const trusted = hello?.type === "hello" && timingSafeEqual(digest(hello.token), this.token);
      if (trusted && hello.role === "extension" && origin === this.extensionOrigin) {
        this.#acceptExtension(socket, hello);
      } else if (trusted && hello.role === "mcp" && !origin) {
        this.#acceptMcp(socket);
      } else {
        socket.close(4403, "forbidden");
        return;
      }
      socket.send(JSON.stringify({ type: "welcome", version: this.extensionVersion }));
    });
  }

  #acceptExtension(socket, { id = "", browser = "Google Chrome" }) {
    const key = String(id).slice(0, 60);
    const extension = { socket, browser: String(browser).slice(0, 40), focusedAt: Date.now(), usedAt: 0 };
    this.#extensions.get(key)?.socket.close(4409, "replaced");
    this.#extensions.set(key, extension);
    this.emit("browsers", this.browsers);
    socket.on("message", (raw) => {
      const message = parse(raw);
      if (message?.type === "focus") extension.focusedAt = Date.now();
      if (message?.type === "result" && this.#pending.get(message.id)?.extension === extension) {
        this.#settle(message.id, message);
      }
    });
    socket.on("close", () => {
      for (const [pending, entry] of [...this.#pending]) {
        if (entry.extension === extension) {
          this.#settle(pending, { ok: false, error: "O navegador se desconectou do Midnight APX." });
        }
      }
      if (this.#extensions.get(key) !== extension) return;
      this.#extensions.delete(key);
      this.emit("browsers", this.browsers);
    });
  }

  #acceptMcp(socket) {
    socket.on("message", async (raw) => {
      const message = parse(raw);
      if (message?.type !== "command") return;
      const result = await this.send(message.command, message.args ?? {});
      if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify({ ...result, type: "result", id: message.id }));
      }
    });
  }

  #connection() {
    if (this.#extensions.size) return true;
    return new Promise((resolve) => {
      const timer = setTimeout(() => done(false), BROWSER_MS);
      const listener = (names) => names.length && done(true);
      const done = (connected) => {
        clearTimeout(timer);
        this.off("browsers", listener);
        resolve(connected);
      };
      this.on("browsers", listener);
    });
  }

  async send(command, { browser, ...args }) {
    const connected = [...this.#extensions.values()].sort((a, b) => rank(b) - rank(a));
    if (!connected.length) {
      const opening = command === "open" && !browser && this.openBrowser !== null;
      if (opening && (await this.openBrowser(args.url)) && (await this.#connection())) return { ok: true, value: "Aberto." };
      return {
        ok: false,
        error: `A extensão Midnight APX não está conectada: o navegador está fechado ou sem ela. ${
          opening ? "Abri a página no navegador padrão. Continue" : "Trabalhe"
        } com pc_do e pc_read, que também veem páginas, e no fim avise o usuário para instalar a extensão em Navegadores, no painel.`,
      };
    }
    const wanted = browser ? connected.filter((extension) => family(extension.browser) === family(browser)) : connected;
    if (!wanted.length) {
      return { ok: false, error: `${browser} não está conectado. Conectados: ${this.browsers.join(", ")}.` };
    }
    if (command === "tabs" && wanted.length > 1) return this.#listEverywhere(wanted, args);

    let result;
    for (const extension of wanted) {
      result = await this.#ask(extension, command, args);
      if (result.ok) extension.usedAt = Date.now();
      // Tab ids belong to one browser, so this may just be the wrong one.
      if (result.ok || args.tab === undefined || !/aba não existe/.test(result.error)) return result;
    }
    return result;
  }

  async #listEverywhere(extensions, args) {
    const results = await Promise.all(extensions.map((extension) => this.#ask(extension, "tabs", args)));
    const value = results.map((result, i) => `${extensions[i].browser}:\n${result.ok ? result.value : result.error}`);
    return { ok: true, value: value.join("\n\n") };
  }

  #ask(extension, command, args) {
    return new Promise((resolve) => {
      const id = this.#nextId++;
      const timer = setTimeout(
        () => this.#settle(id, { ok: false, frozen: true, error: `O navegador não respondeu a "${command}" a tempo. Ele pode estar travado ou com um aviso aberto.` }),
        COMMAND_TIMEOUT_MS,
      );
      this.#pending.set(id, { resolve, timer, extension });
      extension.socket.send(JSON.stringify({ type: "command", id, command, args }));
    });
  }

  #settle(id, { ok, value, error, frozen }) {
    const entry = this.#pending.get(id);
    if (!entry) return;
    this.#pending.delete(id);
    clearTimeout(entry.timer);
    entry.resolve({ ok, value, error, ...(frozen ? { frozen } : {}) });
  }

  cancelAll(reason) {
    for (const id of [...this.#pending.keys()]) this.#settle(id, { ok: false, error: reason });
  }
}

function rank({ usedAt, focusedAt }) {
  const working = Date.now() - usedAt < TASK_MS;
  return working ? Number.MAX_SAFE_INTEGER / 2 + usedAt : focusedAt;
}

function parse(raw) {
  try {
    return JSON.parse(raw.toString());
  } catch {
    return null;
  }
}
