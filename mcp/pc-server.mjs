// MCP server that gives OpenCode the Windows programs. midnight-hands.exe does
// almost everything, by element name. Now upgraded with OpenUltron capabilities:
// - Secret redaction on all outputs
// - Local Windows WinRT OCR (`pc_ocr` + auto fallback in `pc_read` + OCR text clicking in `pc_point`)
// - Numbered red visual tags in `pc_look` + password-screen safety guard
// - Live Pilot cursor/status-pill event forwarding to Midnight APX main process
//
// Usage: node pc-server.mjs <midnight-hands.exe> <open-computer-use.exe>

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { Hands } from "./hands.mjs";
import { findOcrText, formatOcrLines, recognizeImage } from "./ocr.mjs";
import { asksForSecret, redactText } from "./redact.mjs";
import { SAY, failure, serve, text, tool } from "./server.mjs";

const [handsFile, eyesFile] = process.argv.slice(2);
const hands = new Hands(handsFile);
const API_URL = process.env.MIDNIGHT_API_URL || "";
const API_TOKEN = process.env.MIDNIGHT_API_TOKEN || "";

// Forward Pilot UI events from Hands.cs to Electron overlay (fire-and-forget).
hands.on("event", (ev) => {
  if (!API_URL || ev.event !== "pilot") return;
  fetch(`${API_URL}/pilot-event`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${API_TOKEN}`,
    },
    body: JSON.stringify(ev),
  }).catch(() => {});
});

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
        to: { type: "string", description: 'Nome do contato como aparece na conversa, por exemplo "Stalin".' },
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
  tool("read", "Lê os botões, campos e textos de uma janela (com fallback automático para OCR local se a janela não expuser elementos). Sem app, lista as janelas abertas.", {
    app,
    find: { type: "string", description: "Mostra só o que contém este texto." },
  }),
  tool("ocr", "Lê o texto visível na tela ou em uma janela usando o OCR local do Windows (sem enviar imagem para a nuvem). Ideal para apps gráficos, jogos ou textos que pc_read não encontra.", {
    app,
    find: { type: "string", description: "Filtra linhas que contenham este texto e informa a posição para clicar." },
  }),
  tool(
    "look",
    "Captura a imagem de uma janela (bloqueada automaticamente se houver campo de senha). Por padrão marca elementos clicáveis com etiquetas vermelhas numeradas para uso com pc_point(tag).",
    {
      app,
      tagged: flag("Quando true (padrão), desenha etiquetas vermelhas numeradas nos controles clicáveis."),
    },
    ["app"],
  ),
  tool(
    "point",
    "Usa o mouse em uma janela por número de etiqueta (tag de pc_look), por texto visível via OCR local (text), ou por coordenadas x,y da última imagem de pc_look.",
    {
      app,
      action: { type: "string", enum: ["click", "double", "right", "drag"] },
      tag: { type: "integer", description: "Número da etiqueta vermelha mostrada em pc_look." },
      text: { type: "string", description: "Texto visível na janela para localizar via OCR local e clicar." },
      nth: { type: "integer", description: "Com text: qual ocorrência clicar (padrão 1)." },
      x: { type: "number" },
      y: { type: "number" },
      to_x: { type: "number", description: "Com drag: destino." },
      to_y: { type: "number" },
    },
    ["app", "action"],
  ),
];

// ---- open-computer-use (fallback when native capture/click needs it) ----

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

async function runOcr(appName, find) {
  const cap = await hands.ask("capture", { ...(appName ? { app: appName } : {}), scale: 2 });
  const lines = await recognizeImage(Buffer.from(cap.image, "base64"), { scale: cap.scale ?? 2 });
  const joined = lines.map((l) => l.text).join("\n");
  if (asksForSecret(joined)) {
    return { cap, lines: [], blocked: true, text: "(tela contém campo de senha/código — OCR ocultado por segurança)" };
  }
  if (find) {
    const hits = findOcrText(lines, find);
    if (!hits.length) return { cap, lines, blocked: false, text: `Nada encontrado via OCR com "${find}".` };
    const formatted = hits
      .slice(0, 15)
      .map((h, i) => `${i + 1}. "${redactText(h.text)}" em (${cap.left + h.cx}, ${cap.top + h.cy})`)
      .join("\n");
    return { cap, lines, hits, blocked: false, text: formatted };
  }
  const { text: formatted } = formatOcrLines(lines, { maxLines: 45 });
  return { cap, lines, blocked: false, text: formatted || "(nenhum texto legível encontrado)" };
}

async function point({ app: name, action, tag, text: ocrQuery, nth = 1, x, y, to_x, to_y }) {
  const seen = looks.get(String(name ?? "").toLowerCase());

  // 1. Click by numbered visual tag from pc_look
  if (tag != null) {
    const box = seen?.tags?.find((b) => b.tag === Number(tag));
    if (!box) throw new Error(`Etiqueta [${tag}] não encontrada. Chame pc_look novamente.`);
    await hands.ask("click_at", { app: name, action, x: box.cx, y: box.cy, label: box.name || `[${tag}]` });
    return { ok: true };
  }

  // 2. Click by visible text via local WinRT OCR
  if (ocrQuery) {
    const { cap, hits, blocked } = await runOcr(name, ocrQuery);
    if (blocked) throw new Error("Bloqueado por segurança: campo de senha visível na janela.");
    const hit = hits?.[Math.max(0, Number(nth) - 1)];
    if (!hit) throw new Error(`Não achei "${ocrQuery}" na janela via OCR local.`);
    const sx = cap.left + hit.cx;
    const sy = cap.top + hit.cy;
    await hands.ask("click_at", { app: name, action, x: sx, y: sy, label: hit.text });
    return { ok: true };
  }

  // 3. Click by image coordinates
  if (x == null || y == null) throw new Error("Informe tag, text ou coordenadas x e y.");
  if (seen?.area) {
    const sx = seen.area.left + scaled(name, x, "x");
    const sy = seen.area.top + scaled(name, y, "y");
    const tx = to_x != null ? seen.area.left + scaled(name, to_x, "x") : sx;
    const ty = to_y != null ? seen.area.top + scaled(name, to_y, "y") : sy;
    await hands.ask("click_at", { app: name, action, x: sx, y: sy, to_x: tx, to_y: ty, label: `${action} (${Math.round(x)},${Math.round(y)})` });
    return { ok: true };
  }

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
    const safe = redactText(result);
    return complete ? text(safe) : failure(safe);
  }
  if (name === "read") {
    let result = await hands.ask(args.app ? "read" : "windows", args);
    // Automatic local WinRT OCR fallback for custom-drawn apps/games/canvases (OpenUltron pattern)
    if (args.app && result.includes("Este programa não informa os seus elementos")) {
      try {
        const ocr = await runOcr(args.app, args.find);
        if (!ocr.blocked && ocr.text && !ocr.text.startsWith("(nenhum")) {
          result += `\n\nTexto visível lido via OCR local (use pc_point com text="..." para clicar):\n${ocr.text}`;
        }
      } catch {}
    }
    return text(redactText(result));
  }
  if (name === "ocr") {
    const { text: out, blocked } = await runOcr(args.app, args.find);
    return blocked ? failure(out) : text(out);
  }
  if (name === "look") {
    const tagged = args.tagged !== false;
    const title = await hands.ask("title", args);
    // Always check password guard before taking any screenshot
    const hasPwd = await hands.ask("has_password", args).catch(() => false);
    if (hasPwd) return failure("Bloqueado por segurança: a janela exibe um campo de senha, então não enviei a captura.");

    try {
      const cap = await hands.ask("capture", { app: args.app, tagged, scale: 1 });
      const seen = {
        area: { left: cap.left, top: cap.top, width: cap.width, height: cap.height },
        image: { width: cap.width, height: cap.height },
        tags: cap.tags ?? [],
      };
      looks.set(String(args.app ?? "").toLowerCase(), seen);
      looks.set(String(title ?? "").toLowerCase(), seen);
      const tagSummary = (cap.tags ?? [])
        .slice(0, 60)
        .map((t) => `[${t.tag}] ${t.kind} "${redactText(t.name)}"`)
        .join(" | ");
      const info = [
        `A imagem tem ${cap.width}x${cap.height} pixels.`,
        cap.tags?.length
          ? `Use pc_point com tag (1 a ${cap.tags.length}), text (OCR) ou x/y. Etiquetas: ${tagSummary}`
          : "No pc_point, informe text (OCR) ou x e y em pixels dessa imagem.",
      ].join("\n");
      return {
        content: [
          { type: "image", data: cap.image, mimeType: cap.mimeType },
          { type: "text", text: info },
        ],
      };
    } catch {
      // Fallback to open-computer-use if native capture fails
      const area = await hands.ask("area", args).catch(() => null);
      const result = await openEyes().call("get_app_state", { app: title, include_ax: false, include_screenshot: true });
      const picture = (result.content ?? []).find((part) => part.type === "image");
      const size = picture ? imageSize(picture) : null;
      if (area && size?.width && size?.height) {
        const seen = { area, image: size, tags: [] };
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
  }
  const result = await point(args);
  if (result?.isError) return result;
  return text(redactText(`Feito.\n${await hands.ask("read", { app: args.app, max: 70 })}`));
}

serve({ name: "midnight-pc", tools: TOOLS, call, cancel: () => hands.cancel() });
