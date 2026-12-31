import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import WebSocket from "ws";
import { Hub } from "../src/main/hub.js";
import { EXTENSION_ID, ROOT, loadPairing } from "../src/main/config.js";

const token = "segredo-de-teste";
const origin = `chrome-extension://${EXTENSION_ID}`;
let hub;

async function dial(hello, headers = {}) {
  const socket = new WebSocket(`ws://127.0.0.1:${hub.port}`, { headers });
  await once(socket, "open");
  socket.send(JSON.stringify(hello));
  return Promise.race([
    once(socket, "message").then(() => socket),
    once(socket, "close").then(([code]) => code),
  ]);
}

before(async () => {
  hub = new Hub({ port: 0, token, extensionId: EXTENSION_ID });
  await hub.start();
});
after(() => hub.close());

test("recusa token errado, site comum e papel com origem trocada", async () => {
  assert.equal(await dial({ type: "hello", role: "mcp", token: "errado" }), 4403);
  assert.equal(await dial({ type: "hello", role: "extension", token }, { origin: "https://site.example" }), 4403);
  assert.equal(await dial({ type: "hello", role: "mcp", token }, { origin: "https://site.example" }), 4403);
  assert.equal(await dial({ type: "hello", role: "extension", token }), 4403);
});

test("explica quando a extensão não está conectada", async () => {
  const result = await hub.send("tabs", {});
  assert.equal(result.ok, false);
  assert.match(result.error, /extensão Midnight APX não está conectada/);
});

test("leva o comando do servidor MCP até a extensão e devolve a resposta", async () => {
  const extension = await dial({ type: "hello", role: "extension", token }, { origin });
  extension.on("message", (raw) => {
    const { id, command, args } = JSON.parse(raw);
    extension.send(JSON.stringify({ type: "result", id, ok: true, value: `${command}:${args.url}` }));
  });

  // The server locates pairing.json relative to itself, so it runs from a copy.
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "midnight-"));
  fs.mkdirSync(path.join(folder, "mcp"));
  fs.mkdirSync(path.join(folder, "extension"));
  fs.copyFileSync(path.join(ROOT, "mcp", "chrome-server.js"), path.join(folder, "mcp", "chrome-server.mjs"));
  fs.writeFileSync(path.join(folder, "extension", "pairing.json"), JSON.stringify({ port: hub.port, token }));

  const server = spawn(process.execPath, [path.join(folder, "mcp", "chrome-server.mjs")], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  let output = "";
  server.stdout.on("data", (data) => (output += data));
  const ask = async (id, method, params) => {
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    for (;;) {
      const line = output.split("\n").find((l) => l && JSON.parse(l).id === id);
      if (line) return JSON.parse(line);
      await once(server.stdout, "data");
    }
  };

  const started = await ask(1, "initialize", { protocolVersion: "2025-06-18" });
  assert.equal(started.result.protocolVersion, "2025-06-18");
  assert.ok((await ask(2, "tools/list", {})).result.tools.some((tool) => tool.name === "read"));
  const opened = await ask(3, "tools/call", { name: "open", arguments: { url: "exemplo.com" } });
  assert.deepEqual(opened.result.content, [{ type: "text", text: "open:exemplo.com" }]);
  assert.equal((await ask(4, "tools/call", { name: "inexistente" })).error.code, -32601);

  server.stdin.end();
  await once(server, "exit");
  extension.close();
  fs.rmSync(folder, { recursive: true });
});

test("a parada de emergência encerra comandos pendentes", async () => {
  const extension = await dial({ type: "hello", role: "extension", token }, { origin });
  const pending = hub.send("read", {});
  hub.cancelAll("Interrompido pelo usuário.");
  assert.deepEqual(await pending, { ok: false, value: undefined, error: "Interrompido pelo usuário." });
  extension.close();
});

test("o pareamento mantém o mesmo token entre execuções", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "midnight-")), "pairing.json");
  const first = loadPairing(1234, file);
  assert.equal(first.length, 64);
  assert.equal(loadPairing(5678, file), first);
  assert.equal(JSON.parse(fs.readFileSync(file)).port, 5678);
});
