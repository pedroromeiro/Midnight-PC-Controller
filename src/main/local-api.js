// Authenticated loopback HTTP API on 127.0.0.1:0 so MCP servers (assistant-server.mjs
// and pc-server.mjs) share single-source-of-truth state and live Pilot overlay events
// with the Midnight APX Electron main process.

import http from "node:http";
import { randomBytes } from "node:crypto";

export class LocalApi {
  #server = null;
  #handlers;
  #onPilotEvent;
  token = randomBytes(32).toString("hex");
  url = "";

  constructor({ handlers, onPilotEvent = () => {} }) {
    this.#handlers = handlers;
    this.#onPilotEvent = onPilotEvent;
  }

  start() {
    if (this.#server) return Promise.resolve(this.url);
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => void this.#handle(req, res));
      server.on("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address();
        this.#server = server;
        this.url = `http://127.0.0.1:${port}`;
        resolve(this.url);
      });
    });
  }

  async #handle(req, res) {
    const auth = req.headers.authorization || "";
    if (auth !== `Bearer ${this.token}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Não autorizado." }));
      return;
    }

    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let body = {};
    try {
      body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "JSON inválido." }));
      return;
    }

    if (req.url === "/pilot-event" && req.method === "POST") {
      this.#onPilotEvent(body);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    const toolMatch = req.url?.match(/^\/tool\/([a-z0-9_]+)$/i);
    if (toolMatch && req.method === "POST") {
      const name = toolMatch[1];
      const handler = this.#handlers[name];
      if (!handler) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: `Ferramenta desconhecida: ${name}` }));
        return;
      }
      try {
        const result = await handler(body);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, result }));
      } catch (err) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "Rota não encontrada." }));
  }

  close() {
    this.#server?.close();
    this.#server = null;
  }
}
