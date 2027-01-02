// MCP server that gives OpenCode the browsers. It forwards every call to the
// Midnight APX hub, which talks to the extension. It runs with the Node.js
// inside the app, and MIDNIGHT_PAIRING points to the pairing file.

import fs from "node:fs";
import { findElements, isSure, parseElements, plain } from "./match.mjs";
import { redactText } from "./redact.mjs";
import { SAY, failure, serve, text, tool } from "./server.mjs";

const PASSWORD_FIELD_RE = /\b(?:password|passcode|passwd|senha|pin|otp|cvv|cvc|card\s*number|cart[ãa]o)\b/i;

const FIND_MS = 8000;
const POLL_MS = 250;
// The exact name may still be loading, so a similar one waits this long.
const UNSURE_MS = 1500;

const tab = { type: "integer", description: "Id da aba (de chrome_tabs). Padrão: a aba ativa." };
const browser = { type: "string", description: 'Navegador, por exemplo "Edge", quando há mais de um. Padrão: o que está em uso.' };
const flag = (description) => ({ type: "boolean", description });

const STEP = {
  type: "object",
  description: "Um passo, com uma ação e as opções dela.",
  properties: {
    open: { type: "string", description: "Abre um endereço em uma aba nova." },
    goto: { type: "string", description: "Vai para um endereço na mesma aba." },
    go: { type: "string", enum: ["back", "forward", "reload"] },
    click: {
      type: "string",
      description: 'O que está escrito no elemento, a referência "0:12" de chrome_read, ou o começo do endereço do link, como "/watch". Espera até 8 s ele aparecer.',
    },
    type: { type: "string", description: "Escreve em um campo, trocando o conteúdo." },
    select: { type: "string", description: "Escolhe uma opção de uma lista suspensa." },
    key: { type: "string", description: 'Tecla ou atalho, como "Enter" ou "Control+k".' },
    wait: { type: ["string", "number"], description: "Espera um texto aparecer na página. Um número é uma pausa em segundos." },
    scroll: { type: "string", enum: ["up", "down", "top", "bottom"] },
    into: { type: "string", description: "Com type ou select: nome ou referência do campo. Padrão: a busca, ou o primeiro campo." },
    enter: flag("Com type: aperta Enter no fim."),
    append: flag("Com type: mantém o texto que já existe."),
    nth: { type: "integer", description: "Com click: qual dos iguais, a partir de 1." },
    real: flag("Com click: clique real, se o normal não teve efeito. O navegador mostra um aviso de depuração."),
  },
  additionalProperties: false,
};

const TOOLS = [
  tool(
    "do",
    'Executa uma sequência inteira no navegador e devolve a página lida. Não precisa ler antes: os elementos são achados pelo que está escrito neles. Para em um passo que falhar e mostra a página. Exemplo: {"steps":[{"open":"https://www.youtube.com/results?search_query=lo-fi"},{"click":"/watch"}],"say":"Coloquei o primeiro vídeo de lo-fi."}',
    { steps: { type: "array", minItems: 1, items: STEP }, tab, browser, say: SAY },
    ["steps"],
  ),
  tool("read", "Lê a página: textos e elementos com suas referências. chrome_do já devolve uma leitura resumida; use para ver mais ou procurar.", {
    find: { type: "string", description: "Mostra só elementos e trechos que contêm este texto." },
    max_text: { type: "integer", description: "Limite de caracteres do texto. Padrão 6000; 0 omite o texto." },
    max_elements: { type: "integer", description: "Limite de elementos. Padrão 120." },
    tab,
    browser,
  }),
  tool("tabs", "Lista as abas abertas em cada navegador, com id, título e endereço.", { browser }),
  tool("activate", "Traz uma aba para a frente.", { tab, browser }, ["tab"]),
  tool("close", "Fecha abas.", { tabs: { type: "array", items: { type: "integer" } }, browser }, ["tabs"]),
  tool("screenshot", "Captura a parte visível da página. Mais lento que chrome_read: use só quando a aparência importar.", { tab, browser }),
];

// ---- Connection with the app ----

let connection = null;
let nextId = 1;
let stopped = false;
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

async function ask(command, args) {
  let socket;
  try {
    socket = await connect();
  } catch {
    throw new Error("O aplicativo Midnight APX não está aberto, então não há acesso ao navegador.");
  }
  const { ok, value, error, frozen } = await new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    socket.send(JSON.stringify({ type: "command", id, command, args }));
  });
  if (!ok) throw Object.assign(new Error(error || "Falha desconhecida."), { frozen });
  return value;
}

// ---- Steps ----

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tries until `attempt` finds something, because pages keep loading. */
async function patiently(attempt, message) {
  const deadline = Date.now() + FIND_MS;
  let problem = null;
  for (;;) {
    if (stopped) throw new Error("Interrompido pelo usuário.");
    try {
      const found = await attempt();
      if (found) return found;
      problem = null;
    } catch (err) {
      // A page being replaced cannot be read for a moment.
      problem = err;
      if (err.frozen) throw err;
    }
    if (Date.now() > deadline) throw problem ?? new Error(message);
    await pause(POLL_MS);
  }
}

const isRef = (value) => /^\[?\d+:\d+\]?$/.test(value.trim());

function locate(where, wanted, { field = false, nth = 1 } = {}) {
  if (wanted && isRef(wanted)) return wanted.trim().replace(/[[\]]/g, "");
  const started = Date.now();
  return patiently(
    async () => {
      const elements = parseElements(await ask("read", { ...where, max_text: 0, max_elements: 400 }));
      if (wanted) {
        const found = findElements(elements, wanted, { field })[nth - 1];
        return found && (isSure(found, wanted) || Date.now() - started > UNSURE_MS) ? found.ref : null;
      }
      const fields = elements.filter(({ kind }) => /^(campo|busca)/.test(kind));
      return (fields.find(({ kind, name }) => kind === "busca" || /busca|pesquis|search/i.test(name)) ?? fields[0])?.ref;
    },
    wanted ? `não achei "${wanted}" na página.` : "não achei um campo para escrever.",
  );
}

async function runStep(step, where) {
  const quick = { ...where, read: false };
  if (step.open !== undefined) {
    // From here on, the new tab is the active one.
    delete where.tab;
    await ask("open", { browser: where.browser, url: step.open, read: false });
    return `abri ${step.open}`;
  }
  if (step.goto !== undefined || step.go !== undefined) {
    await ask("navigate", { ...quick, action: step.go ?? "goto", url: step.goto });
    return step.goto ? `fui para ${step.goto}` : `naveguei (${step.go})`;
  }
  if (step.click !== undefined) {
    const ref = await locate(where, step.click, { nth: step.nth });
    await ask("click", { ...quick, ref, real: step.real });
    await pause(150);
    return `cliquei em "${step.click}"`;
  }
  if (step.type !== undefined) {
    if (step.into && PASSWORD_FIELD_RE.test(step.into)) {
      throw new Error("Bloqueado por segurança: não digito em campos de senha, PIN, OTP ou cartão.");
    }
    const ref = await locate(where, step.into, { field: true });
    await ask("type", { ...quick, ref, text: step.type, append: step.append, submit: step.enter });
    return `escrevi "${step.type.slice(0, 40)}"`;
  }
  if (step.select !== undefined) {
    const ref = await locate(where, step.into, { field: true });
    await ask("select", { ...where, ref, option: step.select });
    return `escolhi "${step.select}"`;
  }
  if (step.key !== undefined) {
    await ask("key", { ...quick, key: step.key });
    return `apertei ${step.key}`;
  }
  if (step.scroll !== undefined) {
    await ask("scroll", { ...where, direction: step.scroll });
    return "rolei a página";
  }
  if (typeof step.wait === "number") {
    await pause(Math.min(10, step.wait) * 1000);
    return "esperei";
  }
  if (step.wait !== undefined) {
    const wanted = plain(step.wait);
    await patiently(
      async () => plain(await ask("read", { ...where, max_text: 40000, max_elements: 400 })).includes(wanted),
      `"${step.wait}" não apareceu na página.`,
    );
    return `vi "${step.wait}"`;
  }
  throw new Error("passo desconhecido. Use open, goto, go, click, type, select, key, wait ou scroll.");
}

async function runSteps({ steps, tab: id, browser: name }) {
  const where = { ...(id === undefined ? {} : { tab: id }), ...(name ? { browser: name } : {}) };
  const done = [];
  let problem = null;
  let frozen = false;
  stopped = false;
  for (const [index, step] of steps.entries()) {
    try {
      if (stopped) throw new Error("Interrompido pelo usuário.");
      done.push(await runStep(step, where));
    } catch (err) {
      problem = `Parei no passo ${index + 1} de ${steps.length}: ${err.message}`;
      frozen = err.frozen;
      break;
    }
  }
  const page = frozen ? "" : await ask("read", { ...where, max_text: 2500, max_elements: 60, settle: 4000 }).catch((err) => err.message);
  const result = redactText([done.length ? `Feito: ${done.join("; ")}.` : "", problem ?? "", page].filter(Boolean).join("\n"));
  return problem ? failure(result) : text(result);
}

async function call(name, args) {
  if (name === "do") return runSteps(args);
  const value = await ask(name, args);
  if (!value?.image) return text(redactText(typeof value === "string" ? value : JSON.stringify(value)));
  return {
    content: [
      { type: "text", text: redactText(value.text) },
      { type: "image", data: value.image, mimeType: value.mimeType },
    ],
  };
}

serve({
  name: "midnight-chrome",
  tools: TOOLS,
  call,
  cancel: () => {
    stopped = true;
  },
});
