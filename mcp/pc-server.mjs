// MCP server that gives OpenCode the Windows programs. midnight-hands.exe does
// almost everything, by element name. open-computer-use only takes pictures of
// windows and works by coordinates, for programs that do not describe their
// content, so it only starts when needed.
//
// Usage: node pc-server.mjs <midnight-hands.exe> <open-computer-use.exe>

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { Hands } from "./hands.mjs";
import { SAY, failure, serve, text, tool } from "./server.mjs";

const [handsFile, eyesFile] = process.argv.slice(2);
const hands = new Hands(handsFile);
const app = { type: "string", description: 'Programa ou título da janela, por exemplo "Spotify".' };
const flag = (description) => ({ type: "boolean", description });

const STEP = {
  type: "object",
  description: "Um passo, com uma ação e as opções dela.",
  properties: {
    open: { type: "string", description: 'Abre um programa pelo nome, um arquivo, uma pasta ou um endereço como "ms-settings:sound", e espera a janela.' },
    app: { type: "string", description: "Passa para outra janela já aberta." },
    click: { type: "string", description: 'Nome do elemento, ou "[12]" de pc_read. Espera até 6 s ele aparecer.' },
    type: { type: "string", description: "Escreve um texto. Com into, troca o conteúdo daquele campo; em documentos, escreve no fim." },
    key: { type: "string", description: 'Tecla ou atalho, como "enter" ou "ctrl+s".' },
    wait: { type: ["string", "number"], description: "Espera um texto aparecer na janela ou no título, para confirmar o resultado. Um número é uma pausa em segundos." },
    scroll: { type: "string", enum: ["up", "down"] },
    spotify: { type: "string", description: "Procura uma música ou um artista no Spotify, toca e confirma que começou. Não precisa de mais nenhum passo." },
    whatsapp: {
      type: "object",
      description: 'Manda uma mensagem para um contato no WhatsApp: abre o programa, procura o contato pelo nome, abre a conversa certa, escreve e envia, e confirma que saiu. Não precisa de mais nenhum passo. Exemplo: {"whatsapp":{"to":"Stalin","message":"Bom dia"}}.',
      properties: {
        to: { type: "string", description: "Nome do contato como aparece na conversa, por exemplo \"Stalin\"." },
        message: { type: "string", description: "Texto que será enviado." },
      },
      required: ["to", "message"],
      additionalProperties: false,
    },
    volume: { type: "string", description: 'Volume do Windows: "40", "+10" ou "-10".' },
    media: { type: "string", enum: ["play", "pause", "next", "previous"], description: "Controla a música ou o vídeo que está tocando, em qualquer programa." },
    into: { type: "string", description: 'Com type: nome ou "[12]" do campo. Um controle deslizante recebe um número.' },
    enter: flag("Com type: aperta enter no fim."),
    append: flag("Com type: mantém o texto que já existe."),
    first: flag("Com click: o primeiro da tela que combina, e não o mais parecido."),
    nth: { type: "integer", description: "Com click: qual dos iguais, a partir de 1." },
    double: flag("Com click: clique duplo."),
    right: flag("Com click: botão direito."),
    real: flag("Com click ou type: usa o mouse ou o teclado de verdade, se o normal não teve efeito."),
    times: { type: "integer", description: "Com key ou scroll: repetições." },
    timeout: { type: "integer", description: "Com click ou wait: segundos de espera." },
  },
  additionalProperties: false,
};

const TOOLS = [
  tool(
    "do",
    'Executa uma sequência inteira em um programa do Windows e devolve como a janela ficou. Não precisa ler antes: os elementos são achados pelo nome. Para em um passo que falhar e mostra o que há na janela. Para mandar mensagem no WhatsApp use só o passo whatsapp. Exemplo: {"steps":[{"open":"Calculadora"},{"key":"esc"},{"type":"12*8="},{"wait":"96"}],"say":"Doze vezes oito são noventa e seis."}',
    { app, steps: { type: "array", minItems: 1, items: STEP }, say: SAY },
    ["steps"],
  ),
  tool("read", "Lê os botões, campos e textos de uma janela, até os que só apareceriam rolando. Sem app, lista as janelas abertas.", {
    app,
    find: { type: "string", description: "Mostra só o que contém este texto." },
  }),
  tool(
    "look",
    "Captura a imagem de uma janela. Use só quando pc_read não mostrar o que você precisa ou quando a aparência importar.",
    { app },
    ["app"],
  ),
  tool(
    "point",
    "Usa o mouse em um ponto da última imagem de pc_look. Só para programas que não informam seus elementos.",
    {
      app,
      action: { type: "string", enum: ["click", "double", "right", "drag"] },
      x: { type: "number" },
      y: { type: "number" },
      to_x: { type: "number", description: "Com drag: destino." },
      to_y: { type: "number" },
    },
    ["app", "action", "x", "y"],
  ),
];

// ---- open-computer-use ----

let eyes = null;

function openEyes() {
  if (eyes) return eyes;
  const child = spawn(eyesFile, ["mcp"], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const pending = new Map();
  let nextId = 1;
  const close = () => {
    eyes = null;
    for (const settle of pending.values()) settle({ error: { message: "O controle da tela fechou de repente." } });
    pending.clear();
  };
  child.on("error", close);
  child.on("exit", close);
  child.stdin.on("error", () => {});
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  const send = (message) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, ({ result, error }) => (error ? reject(new Error(error.message)) : resolve(result)));
      send({ id, method, params });
    });
  const ready = request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "midnight", version: "1" },
  }).then(() => send({ method: "notifications/initialized" }));
  eyes = { call: (name, args) => ready.then(() => request("tools/call", { name, arguments: args })) };
  return eyes;
}

// The picture comes smaller than the window. Remember how much, so pc_point can
// take the pixels the model actually saw in the image.
const looks = new Map();

function pngSize(buffer) {
  return buffer.length > 24 && buffer.toString("ascii", 1, 4) === "PNG"
    ? { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
    : null;
}

function jpegSize(buffer) {
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 < buffer.length) {
    if (buffer[at] !== 0xff) { at++; continue; }
    const marker = buffer[at + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buffer.readUInt16BE(at + 5), width: buffer.readUInt16BE(at + 7) };
    }
    at += 2 + buffer.readUInt16BE(at + 2);
  }
  return null;
}

function imageSize(part) {
  if (!part?.data) return null;
  const buffer = Buffer.from(part.data, "base64");
  return /jpe?g/i.test(part.mimeType ?? "") ? jpegSize(buffer) : pngSize(buffer);
}

function scaled(name, value, axis) {
  const seen = looks.get(String(name ?? "").toLowerCase());
  if (!seen || value == null) return value;
  const side = axis === "x" ? "width" : "height";
  return Math.round((Number(value) * seen.area[side]) / seen.image[side]);
}

async function point({ app: name, action, x, y, to_x, to_y }) {
  const title = await hands.ask("title", { app: name });
  await hands.ask("activate", { app: name });
  const at = { x: scaled(name, x, "x"), y: scaled(name, y, "y") };
  if (action === "drag") {
    return openEyes().call("drag", { app: title, from_x: at.x, from_y: at.y, to_x: scaled(name, to_x, "x"), to_y: scaled(name, to_y, "y") });
  }
  return openEyes().call("click", {
    app: title,
    x: at.x,
    y: at.y,
    click_method: "global",
    click_count: action === "double" ? 2 : 1,
    mouse_button: action === "right" ? "right" : "left",
  });
}

// ---- Tools ----

async function call(name, args) {
  if (name === "do") {
    const { complete, text: result } = await hands.ask("do", args);
    return complete ? text(result) : failure(result);
  }
  if (name === "read") return text(await hands.ask(args.app ? "read" : "windows", args));
  if (name === "look") {
    const title = await hands.ask("title", args);
    const area = await hands.ask("area", args).catch(() => null);
    const result = await openEyes().call("get_app_state", { app: title, include_ax: false, include_screenshot: true });
    const picture = (result.content ?? []).find((part) => part.type === "image");
    const size = picture ? imageSize(picture) : null;
    if (area && size?.width && size?.height) {
      const seen = { area, image: size };
      looks.set(String(args.app ?? "").toLowerCase(), seen);
      looks.set(String(title ?? "").toLowerCase(), seen);
      if (!result.content) result.content = [];
      result.content.push({
        type: "text",
        text: `A imagem tem ${size.width}x${size.height} pixels. No pc_point, x e y são os pixels dessa imagem.`,
      });
    }
    return result;
  }
  const result = await point(args);
  if (result.isError) return result;
  // The picture is slow to send, and the list of elements is usually enough.
  return text(`Feito.\n${await hands.ask("read", { app: args.app, max: 70 })}`);
}

serve({ name: "midnight-pc", tools: TOOLS, call, cancel: () => hands.cancel() });
