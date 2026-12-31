import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import WebSocket from "ws";
import { family, parseRegistry } from "../src/main/browsers.js";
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
  hub = new Hub({ port: 0, token, extensionId: EXTENSION_ID, extensionVersion: "1.2.3" });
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

test("abre o navegador fechado e espera a extensão conectar", async () => {
  const opened = [];
  let socket = null;
  hub.openBrowser = async (url) => {
    opened.push(url);
    socket = await dial({ type: "hello", role: "extension", token }, { origin });
    return true;
  };
  const waiting = hub.send("open", { url: "exemplo.com" });
  assert.deepEqual(await waiting, { ok: true, value: "Aberto." });
  socket.close();
  await once(hub, "browsers");

  hub.openBrowser = async (url) => opened.push(url) && false;
  assert.match((await hub.send("open", { url: "exemplo.com" })).error, /Abri a página no navegador padrão. Continue com pc_do/);
  assert.equal(opened.length, 2);
  hub.openBrowser = null;
});

test("leva o comando do servidor MCP até a extensão e devolve a resposta", async () => {
  const extension = await dial({ type: "hello", role: "extension", token }, { origin });
  const commands = [];
  extension.on("message", (raw) => {
    const { id, command, args } = JSON.parse(raw);
    commands.push([command, args]);
    const value = command === "read" ? '[0:1] busca "Pesquisar"\n[0:2] link "Comprar mais" (/mais)\n[0:3] botão "Comprar"' : command;
    extension.send(JSON.stringify({ type: "result", id, ok: true, value }));
  });

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "midnight-"));
  const pairing = path.join(folder, "pairing.json");
  fs.writeFileSync(pairing, JSON.stringify({ port: hub.port, token }));
  const server = spawn(process.execPath, [path.join(ROOT, "mcp", "chrome-server.mjs")], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, MIDNIGHT_PAIRING: pairing },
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
  assert.ok((await ask(2, "tools/list", {})).result.tools.some((tool) => tool.name === "do"));
  const tabs = await ask(3, "tools/call", { name: "tabs", arguments: {} });
  assert.deepEqual(tabs.result.content, [{ type: "text", text: "tabs" }]);
  const page = await ask(5, "tools/call", {
    name: "do",
    arguments: { steps: [{ open: "exemplo.com" }, { type: "arroz", enter: true }, { click: "Comprar" }] },
  });
  assert.equal(page.result.isError, undefined);
  assert.deepEqual(
    commands.filter(([command]) => command !== "read"),
    [
      ["tabs", {}],
      ["open", { url: "exemplo.com", read: false }],
      ["type", { ref: "0:1", text: "arroz", submit: true, read: false }],
      ["click", { ref: "0:3", read: false }],
    ],
    "acha os elementos pelo nome",
  );
  assert.match(page.result.content[0].text, /^Feito: abri exemplo.com; escrevi "arroz"; cliquei em "Comprar"\./);
  assert.equal((await ask(4, "tools/call", { name: "inexistente" })).error.code, -32601);

  server.stdin.end();
  await once(server, "exit");
  extension.close();
  fs.rmSync(folder, { recursive: true });
});

// A fake extension that answers with its own name.
async function browser(name, tabs = []) {
  const socket = await dial({ type: "hello", role: "extension", token, id: name, browser: name }, { origin });
  socket.on("message", (raw) => {
    const { id, command, args } = JSON.parse(raw);
    const missing = args.tab !== undefined && !tabs.includes(args.tab);
    const result = missing ? { ok: false, error: "Essa aba não existe mais." } : { ok: true, value: `${name} ${command}` };
    socket.send(JSON.stringify({ type: "result", id, ...result }));
  });
  return socket;
}

test("trabalha com vários navegadores ao mesmo tempo", async () => {
  const chrome = await browser("Google Chrome", [1]);
  const edge = await browser("Microsoft Edge", [2]);
  assert.deepEqual(hub.browsers, ["Google Chrome", "Microsoft Edge"]);

  assert.equal((await hub.send("read", { browser: "edge" })).value, "Microsoft Edge read");
  chrome.send('{"type":"focus"}');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await hub.send("read", {})).value, "Microsoft Edge read", "a tarefa continua onde começou");
  assert.equal((await hub.send("click", { tab: 1 })).value, "Google Chrome click", "acha a aba no navegador certo");
  assert.equal((await hub.send("click", { tab: 9 })).ok, false);
  assert.match((await hub.send("tabs", {})).value, /Google Chrome:\nGoogle Chrome tabs[^]*Microsoft Edge:/);
  assert.match((await hub.send("read", { browser: "Brave" })).error, /Brave não está conectado. Conectados: Google Chrome, Microsoft Edge/);

  edge.close();
  await once(hub, "browsers");
  assert.deepEqual(hub.browsers, ["Google Chrome"]);
  chrome.close();
  await once(hub, "browsers");
});

test("reconhece os navegadores do registro do Windows", () => {
  const key = "HKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet";
  const output = [
    key, `${key}\\Microsoft Edge`, "    (Padrão)    REG_SZ    Microsoft Edge",
    `${key}\\Microsoft Edge\\Capabilities`, "    (Padrão)    REG_SZ    outra coisa",
    `${key}\\Microsoft Edge\\shell\\open\\command`, '    (Padrão)    REG_SZ    "C:\\Program Files (x86)\\Edge\\msedge.exe"',
    `${key}\\OperaStable\\shell\\open\\command`, "    (Default)    REG_SZ    C:\\Opera\\launcher.exe --x",
  ].join("\r\n");
  assert.deepEqual(parseRegistry(output), [
    { name: "Microsoft Edge", exe: "C:\\Program Files (x86)\\Edge\\msedge.exe" },
    { name: "OperaStable", exe: "C:\\Opera\\launcher.exe" },
  ]);
  assert.deepEqual(["Microsoft Edge", "Brave Browser", "Opera GX", "Google Chrome"].map(family), ["edge", "brave", "opera", "chrome"]);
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
