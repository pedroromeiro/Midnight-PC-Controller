// Sits between OpenCode and open-computer-use and keeps screenshots out of the
// conversation unless the agent asks for one: they are slow to send and the
// accessibility tree is usually enough.
//
// Usage: node pc-server.mjs <open-computer-use.exe> mcp

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const NOTE = "Captura não incluída. Se precisar ver a janela, use get_app_state com include_screenshot: true.";

const [command, ...args] = process.argv.slice(2);
const server = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
const pending = new Map();

function onRequest(message) {
  if (message.method === "tools/list") pending.set(message.id, "list");
  if (message.method !== "tools/call") return;
  const { name, arguments: input = {} } = message.params;
  if (name === "get_app_state") {
    if (input.include_screenshot !== undefined || input.include_ax === false) return;
    message.params.arguments = { ...input, include_screenshot: false };
  } else {
    pending.set(message.id, "action");
  }
}

function onResponse(message) {
  const kind = pending.get(message.id);
  pending.delete(message.id);
  if (kind === "list") {
    const state = message.result?.tools?.find((tool) => tool.name === "get_app_state");
    if (!state) return;
    state.description =
      "Lê a janela principal de um programa: árvore de elementos com índices, foco e seleção. Não inclui a captura de tela, a menos que include_screenshot seja true.";
    state.inputSchema.properties.include_screenshot = {
      type: "boolean",
      default: false,
      description: "Inclui a captura da janela. Mais lento; use só quando precisar ver ou usar coordenadas.",
    };
  }
  if (kind === "action" && message.result?.content?.some((part) => part.type === "image")) {
    message.result.content = message.result.content.filter((part) => part.type !== "image");
    message.result.content.push({ type: "text", text: NOTE });
  }
}

function pipe(input, output, inspect) {
  createInterface({ input }).on("line", (line) => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    inspect(message);
    output.write(JSON.stringify(message) + "\n");
  });
}

pipe(process.stdin, server.stdin, onRequest);
pipe(server.stdout, process.stdout, onResponse);
process.stdin.on("end", () => server.stdin.end());
server.on("error", (err) => {
  console.error(err.message);
  process.exit(1);
});
server.on("exit", (code) => process.exit(code ?? 1));
