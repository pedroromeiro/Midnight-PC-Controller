// MCP server (stdio) that gives OpenCode the Chrome tools. It forwards every
// call to the Midnight APX hub, which talks to the extension. It runs with the
// Node.js inside the app, and MIDNIGHT_PAIRING points to the pairing file.

import fs from "node:fs";
import { createInterface } from "node:readline";

const tab = { type: "integer", description: "Id da aba (de chrome_tabs). Padrão: a aba ativa." };
const browser = {
  type: "string",
  description: 'Navegador, por exemplo "Edge", quando há mais de um conectado. Padrão: o que está em uso.',
};
const ref = { type: "string", description: 'Referência do elemento em chrome_read, por exemplo "0:12".' };
const real = {
  type: "boolean",
  description:
    "Usa um clique real do navegador. Só tente se o clique normal não teve efeito; o Chrome mostra um aviso de depuração.",
};

const TOOLS = [
  ["tabs", "Lista as abas abertas em cada navegador conectado, com id, título e endereço.", {}],
  [
    "open",
    "Abre um endereço em uma nova aba, espera carregar e devolve a página lida.",
    { url: { type: "string" }, background: { type: "boolean", description: "Abre sem trocar de aba." } },
    ["url"],
  ],
  [
    "navigate",
    "Muda a página da aba (vai para um endereço, volta, avança ou recarrega) e devolve a página lida.",
    { action: { type: "string", enum: ["goto", "back", "forward", "reload"] }, url: { type: "string" }, tab },
    ["action"],
  ],
  ["activate", "Traz uma aba para a frente.", { tab }, ["tab"]],
  [
    "close",
    "Fecha abas.",
    { tabs: { type: "array", items: { type: "integer" }, description: "Ids das abas." } },
    ["tabs"],
  ],
  [
    "read",
    "Lê a página: texto e elementos interativos com suas referências. Abrir, navegar, clicar e apertar teclas já devolvem uma leitura resumida; use read para ver mais ou procurar algo com find.",
    {
      tab,
      find: { type: "string", description: "Mostra só elementos e trechos que contêm este texto." },
      max_text: { type: "integer", description: "Limite de caracteres do texto. Padrão 6000; 0 omite o texto." },
      max_elements: { type: "integer", description: "Limite de elementos. Padrão 120." },
    },
  ],
  ["click", "Clica em um elemento e devolve a página lida.", { ref, tab, real }, ["ref"]],
  [
    "type",
    "Escreve em um campo da página.",
    {
      ref,
      text: { type: "string" },
      append: { type: "boolean", description: "Mantém o texto que já existe no campo." },
      submit: { type: "boolean", description: "Aperta Enter no fim." },
      tab,
    },
    ["ref", "text"],
  ],
  [
    "select",
    "Escolhe uma opção de uma lista suspensa nativa, pelo texto ou valor.",
    { ref, option: { type: "string" }, tab },
    ["ref", "option"],
  ],
  [
    "scroll",
    "Rola a página ou um elemento.",
    {
      direction: { type: "string", enum: ["up", "down", "top", "bottom"] },
      pages: { type: "number", description: "Quantidade de telas. Padrão 0.8." },
      ref,
      tab,
    },
    ["direction"],
  ],
  [
    "key",
    'Aperta uma tecla ou atalho na página, por exemplo "Enter", "Escape" ou "Control+k".',
    { key: { type: "string" }, tab },
    ["key"],
  ],
  [
    "screenshot",
    "Captura a parte visível da página como imagem. É mais lento que chrome_read: use só quando a aparência importar.",
    { tab },
  ],
].map(([name, description, properties, required = []]) => ({
  name,
  description,
  inputSchema: { type: "object", properties: { ...properties, browser }, required, additionalProperties: false },
}));

let connection = null;
let nextId = 1;
const pending = new Map();

function connect() {
  connection ??= new Promise((resolve, reject) => {
    const { port, token } = JSON.parse(fs.readFileSync(process.env.MIDNIGHT_PAIRING, "utf8"));
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    socket.onopen = () => socket.send(JSON.stringify({ type: "hello", role: "mcp", token }));
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.type === "welcome") return resolve(socket);
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    };
    socket.onclose = () => {
      connection = null;
      reject(new Error("closed"));
      for (const settle of pending.values()) settle({ ok: false, error: "O Midnight APX foi fechado." });
      pending.clear();
    };
    socket.onerror = () => {};
  }).catch((err) => {
    connection = null;
    throw err;
  });
  return connection;
}

async function call(command, args) {
  let socket;
  try {
    socket = await connect();
  } catch {
    return { ok: false, error: "O aplicativo Midnight APX não está aberto, então não há acesso ao navegador." };
  }
  return new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    socket.send(JSON.stringify({ type: "command", id, command, args }));
  });
}

function toContent({ ok, value, error }) {
  if (!ok) return { content: [{ type: "text", text: error || "Falha desconhecida." }], isError: true };
  if (value?.image) {
    return {
      content: [
        { type: "text", text: value.text },
        { type: "image", data: value.image, mimeType: value.mimeType },
      ],
    };
  }
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] };
}

async function handle({ method, params }) {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "midnight-chrome", version: "0.1.0" },
      };
    case "ping":
      return {};
    case "tools/list":
      return { tools: TOOLS };
    case "tools/call":
      if (!TOOLS.some((tool) => tool.name === params.name)) break;
      return toContent(await call(params.name, params.arguments ?? {}));
  }
  throw Object.assign(new Error("Method not found"), { code: -32601 });
}

const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");

createInterface({ input: process.stdin }).on("line", async (line) => {
  if (!line.trim()) return;
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  try {
    write({ id: request.id, result: await handle(request) });
  } catch (err) {
    write({ id: request.id, error: { code: err.code ?? -32603, message: err.message } });
  }
}).on("close", () => process.exit(0));
