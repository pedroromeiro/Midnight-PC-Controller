// Turns tool calls into short sentences for the action log.

import { classifyRisk } from "./safety.js";

const clip = (value, max = 64) => {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};
const fileName = (value) => clip(String(value ?? "").split(/[\\/]/).pop());
const host = (value) => {
  try {
    return new URL(value).hostname.replace(/^www\./, "");
  } catch {
    return clip(value, 40);
  }
};

const STEPS = {
  open: (value) => `Abrindo ${/^https?:/.test(value) ? host(value) : clip(value, 40)}`,
  goto: (value) => `Indo para ${host(value)}`,
  go: () => "Navegando",
  app: (value) => `Indo para ${clip(value, 40)}`,
  spotify: (value) => `Tocando no Spotify: ${clip(value, 40)}`,
  whatsapp: (value) => `Enviando no WhatsApp para ${clip(value?.to, 30)}`,
  volume: (value) => `Volume ${value}`,
  media: (value) => ({ play: "Continuando", pause: "Pausando", next: "Próxima música", previous: "Música anterior" })[value] ?? "Controlando a música",
  click: (value) => `Clicando em ${clip(value, 40)}`,
  type: (value) => `Escrevendo: ${clip(value, 40)}`,
  select: (value) => `Escolhendo ${clip(value, 40)}`,
  key: (value) => `Tecla ${value}`,
  scroll: () => "Rolando",
};

// The waits are not worth telling.
function describeSteps({ steps }, fallback) {
  const labels = (Array.isArray(steps) ? steps : []).flatMap((step) => {
    const name = Object.keys(STEPS).find((key) => step?.[key] !== undefined);
    return name ? STEPS[name](step[name]) : [];
  });
  return labels.length > 3 ? `${labels.slice(0, 3).join(", ")} e mais ${labels.length - 3}` : labels.join(", ") || fallback;
}

const LABELS = {
  pc_do: (i) => describeSteps(i, `Trabalhando em ${i.app ?? "um programa"}`),
  pc_read: (i) => (i.app ? `Lendo ${i.app}` : "Vendo quais programas estão abertos"),
  pc_ocr: (i) => (i.app ? `Lendo texto (OCR) em ${i.app}` : "Lendo texto da tela via OCR local"),
  pc_look: (i) => `Olhando a tela de ${i.app}`,
  pc_point: (i) => (i.action === "drag" ? `Arrastando em ${i.app}` : `Clicando em ${i.app}`),
  chrome_do: (i) => describeSteps(i, "Trabalhando na página"),
  chrome_tabs: () => "Vendo as abas do navegador",
  chrome_activate: () => "Trocando de aba",
  chrome_close: () => "Fechando abas",
  chrome_read: () => "Lendo a página",
  chrome_screenshot: () => "Olhando a página",
  assistant_weather: (i) => `Consultando o clima${i.city ? ` em ${clip(i.city, 30)}` : ""}`,
  assistant_news: (i) => (i.topic ? `Notícias sobre ${clip(i.topic, 32)}` : "Buscando manchetes"),
  assistant_web_search: (i) => `Pesquisando: ${clip(i.query)}`,
  assistant_morning_brief: () => "Preparando o resumo do dia",
  assistant_reminders: (i) => ({ create: "Criando lembrete", list: "Vendo lembretes", cancel: "Cancelando lembrete" })[i.action] ?? "Lembretes",
  assistant_memory: (i) => ({ save: "Salvando na memória", list: "Consultando memória", forget: "Esquecendo da memória" })[i.action] ?? "Memória",
  assistant_routines: (i) => `Rotinas (${i.action ?? "gerenciando"})`,
  assistant_calendar: () => "Consultando Google Calendar",
  assistant_gmail: (i) => ({ check: "Verificando Gmail", draft: "Preparando rascunho de e-mail", send: "Enviando e-mail" })[i.action] ?? "Gmail",
  assistant_pc_care: (i) =>
    ({
      health: "Verificando saúde do PC",
      app_usage: "Consultando uso de aplicativos",
      startup_list: "Vendo apps da inicialização",
      startup_toggle: `Alterando inicialização de ${clip(i.name, 30)}`,
      clean_temp: i.execute ? "Limpando arquivos temporários" : "Analisando arquivos temporários",
      close_app: `Fechando ${clip(i.name, 30)}`,
      brightness: "Ajustando brilho da tela",
      lock: "Bloqueando o computador",
      power: `Energia: ${i.power_action ?? ""}`,
    })[i.action] ?? "Cuidando do PC",
  assistant_clipboard: (i) => (i.action === "write" ? "Copiando para a área de transferência" : "Lendo a área de transferência"),
  assistant_files: (i) => (i.action === "open" ? "Abrindo arquivo" : `Procurando arquivo: ${clip(i.query, 32)}`),
  assistant_read_screen: () => "Lendo a tela localmente (privado)",
  assistant_hud: () => "Ajustando visual do Midnight",
  shell: (i) => `Terminal: ${clip(i.description || i.command)}`,
  read: (i) => `Lendo ${fileName(i.path ?? i.filePath)}`,
  write: (i) => `Escrevendo ${fileName(i.path ?? i.filePath)}`,
  edit: (i) => `Editando ${fileName(i.path ?? i.filePath)}`,
  glob: (i) => `Procurando arquivos: ${clip(i.pattern, 40)}`,
  grep: (i) => `Procurando "${clip(i.pattern, 40)}"`,
  websearch: (i) => `Pesquisando: ${clip(i.query)}`,
  webfetch: (i) => `Consultando ${host(i.url)}`,
  execute: () => "Executando uma rotina",
  subagent: (i) => `Delegando: ${clip(i.description, 48)}`,
  skill: (i) => `Consultando a habilidade ${clip(i.id, 40)}`,
};

const CALL = /tools(?:\.(\w+)|\["([^"]+)"\])\s*(?:\.(\w+))?\s*\(/g;
const ARGUMENT = /["']?(\w+)["']?\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(true|false))/g;

// The model often wraps tools in a Code Mode script. This reads the calls back
// from its source, only to describe them.
export function unwrap(name, input = {}) {
  if (name !== "execute") return [{ name, input: input ?? {} }];
  const code = String(input?.code ?? "");
  const calls = [...code.matchAll(CALL)];
  return calls.map((call, index) => {
    const source = code.slice(call.index + call[0].length, calls[index + 1]?.index);
    const parsed = {};
    for (const [, key, double, single, flag] of source.matchAll(ARGUMENT)) {
      parsed[key] ??= flag ? flag === "true" : (double ?? single);
    }
    const tool = [call[1] ?? call[2], call[3]].filter(Boolean).join("_");
    return { name: tool, input: parsed };
  });
}

export function describeTool(name, input) {
  const calls = unwrap(name, input);
  if (!calls.length) return LABELS.execute();
  if (calls.every((call) => call.name.startsWith("automation_"))) return "Cuidando dos lembretes";
  const labels = calls.map((call) => LABELS[call.name]?.(call.input) ?? clip(call.name.replaceAll("_", " ")));
  return [...new Set(labels)].slice(0, 3).join(", ");
}

/** Question for the person when an action needs permission, with risk tier and detail. */
export function describePermission({ action, resources }, input) {
  const assessed = classifyRisk(action, input);
  const riskMeta = { risk: assessed.risk, riskLabel: assessed.label, reason: assessed.reason };
  if (action === "shell") return { ...riskMeta, question: "Posso executar este comando no terminal?", detail: input?.command ?? resources.join("\n") };
  if (action.startsWith("pc_")) {
    return {
      ...riskMeta,
      question: assessed.reason ? `Posso executar: ${assessed.reason}?` : "Posso controlar um programa do Windows?",
      detail: input ? JSON.stringify(input, null, 2).slice(0, 400) : "",
    };
  }
  if (action.startsWith("chrome_")) {
    return {
      ...riskMeta,
      question: assessed.reason ? `Posso executar no navegador: ${assessed.reason}?` : "Posso mexer no navegador?",
      detail: input ? JSON.stringify(input, null, 2).slice(0, 400) : "",
    };
  }
  if (action === "assistant_gmail") {
    return { ...riskMeta, question: assessed.reason ? `${assessed.reason}?` : "Posso acessar o Gmail?", detail: input ? JSON.stringify(input, null, 2).slice(0, 400) : "" };
  }
  if (action === "assistant_pc_care") {
    return { ...riskMeta, question: assessed.reason ? `Posso executar: ${assessed.reason}?` : "Posso alterar uma configuração do PC?", detail: input ? JSON.stringify(input, null, 2).slice(0, 400) : "" };
  }
  const question =
    { edit: "Posso mudar este arquivo?", read: "Posso ler este arquivo?", external_directory: "Posso acessar esta pasta?" }[action] ??
    `Posso usar ${action.replaceAll("_", " ")}?`;
  return { ...riskMeta, question, detail: resources.join("\n") };
}

const HANDS_ON = /^(pc_(?!read|ocr)|chrome_(?!tabs|read))/;

/** True when the tool works on a window the panel could be covering. */
export function needsScreen(name, input) {
  return unwrap(name, input).some((call) => HANDS_ON.test(call.name));
}
