// Local meeting point between the MCP server (OpenCode side) and the Chrome
// extension. Listens on loopback only and requires the pairing token.

import { EventEmitter } from "node:events";
import { createHash, timingSafeEqual } from "node:crypto";
import { WebSocketServer } from "ws";

const HELLO_TIMEOUT_MS = 3000;
const COMMAND_TIMEOUT_MS = 45000;

const digest = (value) => createHash("sha256").update(String(value)).digest();

export class Hub extends EventEmitter {
  #server = null;
  #extension = null;
  #pending = new Map();
  #nextId = 1;

  constructor({ port, token, extensionId }) {
    super();
    this.port = port;
    this.token = digest(token);
    this.extensionOrigin = `chrome-extension://${extensionId}`;
  }

  get extensionOnline() {
    return this.#extension !== null;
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
        this.#acceptExtension(socket);
      } else if (trusted && hello.role === "mcp" && !origin) {
        this.#acceptMcp(socket);
      } else {
        socket.close(4403, "forbidden");
        return;
      }
      socket.send(JSON.stringify({ type: "welcome" }));
    });
  }

  #acceptExtension(socket) {
    this.#extension?.close(4409, "replaced");
    this.#extension = socket;
    this.emit("extension", true);
    socket.on("message", (raw) => {
      const message = parse(raw);
      if (message?.type === "result") this.#settle(message.id, message);
    });
    socket.on("close", () => {
      if (this.#extension !== socket) return;
      this.#extension = null;
      this.cancelAll("O Chrome se desconectou do Midnight APX.");
      this.emit("extension", false);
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

  send(command, args) {
    if (!this.#extension) {
      return Promise.resolve({
        ok: false,
        error:
          "A extensão Midnight APX não está conectada. Verifique se o Chrome está aberto e se a extensão está ativada em chrome://extensions.",
      });
    }
    return new Promise((resolve) => {
      const id = this.#nextId++;
      const timer = setTimeout(
        () => this.#settle(id, { ok: false, error: `O Chrome não respondeu a "${command}" a tempo.` }),
        COMMAND_TIMEOUT_MS,
      );
      this.#pending.set(id, { resolve, timer });
      this.#extension.send(JSON.stringify({ type: "command", id, command, args }));
    });
  }

  #settle(id, { ok, value, error }) {
    const entry = this.#pending.get(id);
    if (!entry) return;
    this.#pending.delete(id);
    clearTimeout(entry.timer);
    entry.resolve({ ok, value, error });
  }

  cancelAll(reason) {
    for (const id of [...this.#pending.keys()]) this.#settle(id, { ok: false, error: reason });
  }
}

function parse(raw) {
  try {
    return JSON.parse(raw.toString());
  } catch {
    return null;
  }
}
