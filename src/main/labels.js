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

const LABELS = {
  pc_list_apps: () => "Vendo quais programas estão abertos",
  pc_list_windows: (i) => `Vendo as janelas de ${i.app}`,
  pc_get_app_state: (i) =>
    i.include_screenshot === true ? `Olhando a tela de ${i.app}` : `Lendo ${i.app}`,
  pc_click: (i) => `Clicando em ${i.app}`,
  pc_perform_secondary_action: (i) => `Acionando um item em ${i.app}`,
  pc_scroll: (i) => `Rolando ${i.app}`,
  pc_drag: (i) => `Arrastando em ${i.app}`,
  pc_type_text: (i) => `Digitando em ${i.app}: ${clip(i.text, 40)}`,
  pc_set_value: (i) => `Preenchendo um campo em ${i.app}`,
  pc_press_key: (i) => `Tecla ${i.key} em ${i.app}`,
  chrome_tabs: () => "Vendo as abas do navegador",
  chrome_open: (i) => `Abrindo ${host(i.url)}`,
  chrome_navigate: (i) =>
    ({ back: "Voltando a página", forward: "Avançando a página", reload: "Recarregando a página" })[
      i.action
    ] ?? `Indo para ${host(i.url)}`,
  chrome_activate: () => "Trocando de aba",
  chrome_close: () => "Fechando abas",
  chrome_read: () => "Lendo a página",
  chrome_click: () => "Clicando na página",
  chrome_type: (i) => `Escrevendo na página: ${clip(i.text, 40)}`,
  chrome_select: (i) => `Escolhendo ${clip(i.option, 40)}`,
  chrome_scroll: () => "Rolando a página",
  chrome_key: (i) => `Tecla ${i.key} na página`,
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

const HANDS_ON = /^(pc_(?!list_)|chrome_(?!tabs))/;

/** True when the tool works on a window the panel could be covering. */
export function needsScreen(name, input) {
  return unwrap(name, input).some((call) => HANDS_ON.test(call.name));
}
