// Turns tool calls into short sentences for the action log.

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
  pc_look: (i) => `Olhando a tela de ${i.app}`,
  pc_point: (i) => (i.action === "drag" ? `Arrastando em ${i.app}` : `Clicando em ${i.app}`),
  chrome_do: (i) => describeSteps(i, "Trabalhando na página"),
  chrome_tabs: () => "Vendo as abas do navegador",
  chrome_activate: () => "Trocando de aba",
  chrome_close: () => "Fechando abas",
  chrome_read: () => "Lendo a página",
  chrome_screenshot: () => "Olhando a página",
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

/** Question for the person when an action needs permission, with what will run. */
export function describePermission({ action, resources }, input) {
  if (action === "shell") return { question: "Posso executar este comando no terminal?", detail: input?.command ?? resources.join("\n") };
  if (action.startsWith("pc_")) return { question: "Posso controlar um programa do Windows?", detail: "" };
  if (action.startsWith("chrome_")) return { question: "Posso mexer no navegador?", detail: "" };
  const question =
    { edit: "Posso mudar este arquivo?", read: "Posso ler este arquivo?", external_directory: "Posso acessar esta pasta?" }[action] ??
    `Posso usar ${action.replaceAll("_", " ")}?`;
  return { question, detail: resources.join("\n") };
}

const HANDS_ON = /^(pc_(?!read)|chrome_(?!tabs|read))/;

/** True when the tool works on a window the panel could be covering. */
export function needsScreen(name, input) {
  return unwrap(name, input).some((call) => HANDS_ON.test(call.name));
}
