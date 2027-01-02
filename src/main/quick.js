// Everyday requests that need no AI: they run right away. Only a sentence that
// is recognized from beginning to end counts. Anything else, or anything that
// fails here, goes to the AI with the original words.
// Upgraded with OpenUltron instant commands: brightness, lock PC, browser navigation,
// weather, news, morning brief, local timers/reminders, explicit memory, routines,
// system health, private screen reading, vision mode, core visual look, and Voice ID.

import { parseRoutineIntent } from "./routines.js";

const SITES = {
  youtube: "https://www.youtube.com",
  google: "https://www.google.com",
  gmail: "https://mail.google.com",
  "e-mail": "https://mail.google.com",
  email: "https://mail.google.com",
  outlook: "https://outlook.live.com",
  whatsapp: "https://web.whatsapp.com",
  "whatsapp web": "https://web.whatsapp.com",
  instagram: "https://www.instagram.com",
  facebook: "https://www.facebook.com",
  twitter: "https://x.com",
  x: "https://x.com",
  tiktok: "https://www.tiktok.com",
  linkedin: "https://www.linkedin.com",
  reddit: "https://www.reddit.com",
  twitch: "https://www.twitch.tv",
  netflix: "https://www.netflix.com",
  "prime video": "https://www.primevideo.com",
  spotify: "https://open.spotify.com",
  github: "https://github.com",
  chatgpt: "https://chatgpt.com",
  gemini: "https://gemini.google.com",
  claude: "https://claude.ai",
  wikipedia: "https://pt.wikipedia.org",
  amazon: "https://www.amazon.com.br",
  "mercado livre": "https://www.mercadolivre.com.br",
  shopee: "https://shopee.com.br",
  g1: "https://g1.globo.com",
  globo: "https://www.globo.com",
  "google maps": "https://maps.google.com",
  "google drive": "https://drive.google.com",
  "google agenda": "https://calendar.google.com",
  "google tradutor": "https://translate.google.com",
};

const SEARCH = {
  youtube: "https://www.youtube.com/results?search_query=",
  google: "https://www.google.com/search?q=",
};

const FOLDERS = {
  downloads: "shell:Downloads",
  documentos: "shell:Personal",
  imagens: "shell:My Pictures",
  fotos: "shell:My Pictures",
  videos: "shell:My Video",
  musicas: "shell:My Music",
  "area de trabalho": "shell:Desktop",
};

// Names people say, and what they may be called in the Start menu.
const PROGRAMS = {
  calculadora: ["Calculadora", "Calculator"],
  "bloco de notas": ["Bloco de Notas", "Notepad"],
  configuracoes: ["Configurações", "Settings"],
  "configuracoes do windows": ["Configurações", "Settings"],
  "explorador de arquivos": ["Explorador de Arquivos", "File Explorer"],
  "gerenciador de tarefas": ["Gerenciador de Tarefas", "Task Manager"],
  "painel de controle": ["Painel de Controle", "Control Panel"],
  chrome: ["Google Chrome"],
  edge: ["Microsoft Edge"],
  "vs code": ["Visual Studio Code"],
  vscode: ["Visual Studio Code"],
  "visual studio code": ["Visual Studio Code"],
  camera: ["Câmera", "Camera"],
};

/** Lower case and without accents, letter by letter, so positions match the original. */
const flat = (text) => [...text].map((letter) => letter.normalize("NFD")[0].toLowerCase()).join("");

const POLITE_START =
  /^(?:(?:ei|oi|ola|e ai|entao|agora|por favor|por gentileza|faz favor|voce (?:pode|poderia|consegue)|pode|poderia|consegue|da pra|eu quero que voce|quero que voce|preciso que voce)[\s,]+)+/;
const POLITE_END = /(?:[\s,]+(?:por favor|por gentileza|faz favor|pra mim|para mim|pra gente|ai|agora|entao|obrigad[oa]|valeu|beleza))+$/;
// A second order in the same sentence is a job for the AI.
const COMPOUND =
  /,|\b(?:e|depois|entao)\s+(?:depois|em seguida|me|tambem|ai|clica|clique|abr\w+|toca|toque|pesquis\w+|procur\w+|escrev\w+|digit\w+|cri[ae]\w*|faz|faca|calcul\w+|manda|mande|envi\w+|diz|diga|fala|fale|mostr\w+|le|leia|colo\w+|bot[ae]|poe|aument\w+|abaix\w+|fech\w+|paus\w+|resum\w+|entr[ae]|v[ea]|compr\w+)\b/;
const QUESTION = /^(?:qual|quais|quanto|quantos|quantas|quem|quando|onde|como|por ?que|o que|se)\b/;

const OPEN = /^(?:abre|abra|abrir|abri|inicia|inicie|entra|entre|acessa|acesse|vai|va)\s+(?:(?:ai|la)\s+)?(?:(?:o|a|os|as|no|na|em|ao|pro|para o|um|uma)\s+)?(?:(?:meu|minha)\s+)?(.+)$/;
const SPOTIFY =
  /^(?:toca|toque|tocar|coloca|coloque|poe|bota|bote|reproduz|reproduza)\s+(?:(?:ai|la)\s+)?(?:(?:a|o|uma|um)\s+)?(?:(?:musica|faixa|cancao|som)\s+)?(.+?)\s+(?:no|pelo|la no|ai no)\s+spotify(?:\s+(?:do|no|aqui no)\s+(?:windows|pc|computador))?$/;
// Things that are not a song or an artist need someone to choose.
const NOT_A_SONG = /\b(?:playlist|album|radio|podcast|episodio|curtidas|discografia|minhas?|meus?|qualquer|alguma?|aleatori\w+)\b/;
const WHATSAPP = [
  /^(?:manda|mande|envia|envie)\s+(?:uma\s+)?mensagem\s+(?:no\s+|pelo\s+)?whatsapp\s+para\s+(?:o\s+|a\s+)?(.+?)\s+(?:dizendo|falando|com\s+o\s+texto)\s+(.+)$/,
  /^(?:manda|mande|envia|envie)\s+(?:uma\s+)?mensagem\s+para\s+(?:o\s+|a\s+)?(.+?)\s+(?:no|pelo)\s+whatsapp\s+(?:dizendo|falando|com\s+o\s+texto)\s+(.+)$/,
  /^(?:manda|mande|envia|envie)\s+(?:um\s+)?whatsapp\s+para\s+(?:o\s+|a\s+)?(.+?)\s+(?:dizendo|falando|com\s+o\s+texto)\s+(.+)$/,
  /^(?:va|vai)\s+(?:ate\s+)?(?:o\s+)?whatsapp,?\s+(?:e\s+)?(?:encontre|procure|abra|ache)\s+(?:o\s+)?(?:contato|conversa)\s+(.+?)\s+e\s+(?:mande|envie)\s+(?:a\s+)?seguinte\s+mensagem[.:, ]+(.+)$/,
];
const SEARCH_AFTER = /^(?:pesquisa|pesquise|pesquisar|procura|procure|busca|busque)\s+(?:(?:por|pelo|pela|sobre)\s+)?(.+?)\s+no\s+(youtube|google)$/;
const SEARCH_BEFORE = /^(?:pesquisa|pesquise|pesquisar|procura|procure|busca|busque)\s+no\s+(youtube|google)\s+(?:(?:por|pelo|pela|sobre)\s+)?(.+)$/;
const DOMAIN = /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|br|net|org|io|dev|app|tv|gov|edu|ai|me|info)(?:\/\S*)?$/;

const VOLUME = "(?:o\\s+)?(?:volume|som)(?:\\s+(?:do|no)\\s+(?:pc|computador|windows))?";
const BRIGHTNESS = "(?:o\\s+)?brilho(?:\\s+(?:da\\s+tela|do\\s+(?:pc|computador|monitor)))?";
const LITTLE = "(?:\\s+(?:um\\s+)?(pouquinho|pouco|bastante|muito|mais))?";
const RULES = [
  [/^(?:me\s+(?:diz|diga|fala|fale|informa)\s+)?(?:que horas sao|que horas (?:tem|temos)|que hora e|qual (?:e )?a hora(?: atual)?|as horas)$/, () => ({ kind: "time" })],
  [/^(?:me\s+(?:diz|diga|fala|fale)\s+)?(?:que dia (?:e|da semana e) hoje|hoje e que dia|qual (?:e )?a data(?: de hoje)?|que dia e)$/, () => ({ kind: "date" })],
  [new RegExp(`^(?:aumenta|aumente|sobe|suba|levanta)${LITTLE}\\s+${VOLUME}${LITTLE}$`), (m) => ({ kind: "volume", change: amount(m) })],
  [new RegExp(`^(?:abaixa|abaixe|baixa|baixe|diminui|diminua|reduz|reduza)${LITTLE}\\s+${VOLUME}${LITTLE}$`), (m) => ({ kind: "volume", change: -amount(m) })],
  [
    new RegExp(`^(?:coloca|coloque|poe|bota|bote|deixa|deixe|ajusta|ajuste|muda|mude|aumenta|aumente|abaixa|abaixe|diminui|diminua)\\s+${VOLUME}\\s+(?:em|no|na|para|pra|a)\\s+(\\d{1,3}|maximo|minimo|metade)(?:\\s*(?:%|por cento))?$`),
    ([, level]) => ({ kind: "volume", set: Math.min(100, { maximo: 100, minimo: 5, metade: 50 }[level] ?? Number(level)) }),
  ],
  [/^(?:(?:muta|mute|silencia|silencie)(?:\s+o\s+(?:som|volume|pc|computador))?|(?:tira|tire|corta|corte|desliga|desligue)\s+o\s+som(?:\s+do\s+(?:pc|computador))?)$/, () => ({ kind: "volume", mute: true })],
  [/^(?:(?:desmuta|desmute)(?:\s+o\s+(?:som|volume|pc|computador))?|(?:volta|volte|liga|ligue|devolve)\s+(?:com\s+)?o\s+som|tira\s+do\s+mudo)$/, () => ({ kind: "volume", mute: false })],
  [/^volume\s+(?:em\s+|no\s+|a\s+)?(\d{1,3})(?:\s*(?:%|por cento))?$/, ([, level]) => ({ kind: "volume", set: Math.min(100, Number(level)) })],
  // Brightness (OpenUltron instant command)
  [new RegExp(`^(?:aumenta|aumente|sobe|suba)${LITTLE}\\s+${BRIGHTNESS}${LITTLE}$`), (m) => ({ kind: "brightness", change: amount(m) })],
  [new RegExp(`^(?:abaixa|abaixe|baixa|baixe|diminui|diminua|reduz|reduza)${LITTLE}\\s+${BRIGHTNESS}${LITTLE}$`), (m) => ({ kind: "brightness", change: -amount(m) })],
  [
    new RegExp(`^(?:(?:coloca|coloque|poe|bota|deixa|deixe|ajusta|ajuste|muda|mude)\\s+)?${BRIGHTNESS}\\s+(?:em|no|na|para|pra|a)?\\s*(\\d{1,3}|maximo|minimo|metade)(?:\\s*(?:%|por cento))?$`),
    ([, level]) => ({ kind: "brightness", level: Math.min(100, { maximo: 100, minimo: 10, metade: 50 }[level] ?? Number(level)) }),
  ],
  // Lock PC
  [/^(?:bloqueia|bloqueie|bloquear|trava|trave|travar)\s+(?:o\s+)?(?:pc|computador|tela|a\s+tela|windows)$/, () => ({ kind: "lock" })],
  // Media
  [/^(?:pausa|pause)$/, () => ({ kind: "media", want: "pause" })],
  [/^(?:pausa|pause|pausar|para|pare)\s+(?:a\s+|o\s+|essa\s+|esse\s+)?(?:musica|video|spotify|filme|podcast)$/, () => ({ kind: "media", want: "pause" })],
  [/^(?:continua|continue|retoma|retome|despausa|despause|da play|volta|volte)\s+(?:n?[ao]\s+|com a\s+|com o\s+|a tocar a\s+|a tocar\s+)?(?:musica|video|spotify|filme|podcast)$/, () => ({ kind: "media", want: "play" })],
  [/^(?:(?:pula|pule|passa|passe|avanca|troca|troque)\s+(?:para\s+|pra\s+)?(?:a\s+|de\s+|essa\s+)?(?:proxima\s+)?(?:musica|faixa)|proxima(?:\s+(?:musica|faixa))?|(?:toca|coloca)\s+a\s+proxima(?:\s+musica)?)$/, () => ({ kind: "media", want: "next" })],
  [/^(?:(?:volta|volte|toca|coloca)\s+(?:para\s+|pra\s+)?(?:a\s+)?)?(?:musica|faixa)\s+anterior$/, () => ({ kind: "media", want: "previous" })],
  // Browser quick navigation (OpenUltron)
  [/^(?:proxima\s+aba|muda\s+de\s+aba|avanca\s+(?:a\s+)?aba)$/, () => ({ kind: "browser_nav", key: "ctrl+tab", label: "Próxima aba" })],
  [/^(?:aba\s+anterior|volta\s+(?:a\s+|pra\s+)?aba(?:\s+anterior)?)$/, () => ({ kind: "browser_nav", key: "ctrl+shift+tab", label: "Aba anterior" })],
  [/^(?:volta|volte)\s+(?:a\s+|na\s+)?pagina(?:\s+anterior)?$/, () => ({ kind: "browser_nav", key: "alt+left", label: "Voltando página" })],
  [/^(?:avanca|avance)\s+(?:a\s+|na\s+)?pagina$/, () => ({ kind: "browser_nav", key: "alt+right", label: "Avançando página" })],
  [/^(?:rola|role|desce|desca)\s+(?:a\s+pagina\s+)?(?:pra|para)\s+baixo$/, () => ({ kind: "browser_nav", key: "pagedown", label: "Rolando para baixo" })],
  [/^(?:rola|role|sobe|suba)\s+(?:a\s+pagina\s+)?(?:pra|para)\s+cima$/, () => ({ kind: "browser_nav", key: "pageup", label: "Rolando para cima" })],
  // Weather, News, Morning Brief (zero-key!)
  [/^(?:qual\s+(?:e\s+)?a\s+previsao\s+do\s+tempo|como\s+esta\s+o\s+(?:tempo|clima)|vai\s+chover(?:\s+hoje)?|previsao\s+do\s+tempo)(?:\s+(?:em|no|na|para|pra)\s+(.+))?$/, (m) => ({ kind: "weather", city: m[1] ?? "" })],
  [/^(?:quais\s+(?:sao\s+)?as\s+noticias|noticias)(?:\s+(?:de\s+hoje|do\s+dia))?(?:\s+(?:sobre|de)\s+(.+))?$/, (m) => ({ kind: "news", topic: m[1] ?? "" })],
  [/^(?:resumo\s+do\s+dia|briefing(?:\s+matinal)?|morning\s+brief|bom\s+dia\s+resumo)$/, () => ({ kind: "brief" })],
  // Local Timers & Reminders list
  [/^(?:coloca|coloque|cria|crie|define|defina|inicia|inicie)?\s*(?:um\s+)?(?:timer|temporizador|cronometro)\s+(?:de|para|pra)\s+(.+)$/, (m) => ({ kind: "timer", when: m[1], text: `Timer de ${m[1]}` })],
  [/^(?:me\s+lembra|me\s+lembre|lembrete)\s+(?:em|daqui\s+a)\s+(.+?)\s+(?:de|para|pra|que)\s+(.+)$/, (m) => ({ kind: "timer", when: `em ${m[1]}`, text: m[2] })],
  [/^(?:quais\s+(?:sao\s+)?(?:os\s+)?meus\s+lembretes|meus\s+lembretes|lista\s+(?:os\s+)?lembretes)$/, () => ({ kind: "reminders_list" })],
  // Explicit Memory
  [/^(?:lembra|lembre|guarda(?:\s+na\s+memoria)?|anota)\s+que\s+(.+)$/, (m) => ({ kind: "memory_save", fact: m[1] })],
  [/^(?:o\s+que\s+voce\s+lembra(?:\s+sobre\s+mim)?|minha\s+memoria|quais\s+minhas\s+memorias)$/, () => ({ kind: "memory_list" })],
  [/^(?:esquece|esqueca|apaga\s+da\s+memoria)\s+(?:que\s+)?(.+)$/, (m) => ({ kind: "memory_forget", query: m[1] })],
  // System health, Private screen read, Vision mode, Visual core, Voice ID
  [/^(?:saude\s+do\s+(?:pc|computador|sistema)|como\s+esta\s+o\s+(?:pc|computador|sistema)|status\s+do\s+(?:pc|sistema))$/, () => ({ kind: "health" })],
  [/^(?:o\s+que\s+(?:tem|ha|esta)\s+na\s+(?:minha\s+)?tela|le\s+(?:a\s+)?(?:minha\s+)?tela|leia\s+(?:a\s+)?(?:minha\s+)?tela|descreve\s+(?:a\s+)?(?:minha\s+)?tela|olha\s+(?:a\s+)?(?:minha\s+)?tela)$/, () => ({ kind: "read_screen" })],
  [/^(?:(?:abre|abra|ativa|ative|liga|ligue|entra\s+no)\s+)?modo\s+(?:visao|camera)$/, () => ({ kind: "vision", enabled: true })],
  [/^(?:fecha|feche|desativa|desative|desliga|desligue|sai\s+do)\s+modo\s+(?:visao|camera)$/, () => ({ kind: "vision", enabled: false })],
  [/^(?:modo\s+)?(?:humanoide|sentinel|holograma)$/, () => ({ kind: "look", core: "sentinel" })],
  [/^(?:modo\s+)?(?:orbe(?:\s+neural)?|neural|ultron)$/, () => ({ kind: "look", core: "neural" })],
  [/^(?:modo\s+)?(?:eclipse|classico|padrao)$/, () => ({ kind: "look", core: "eclipse" })],
  [/^(?:aprender|aprenda|cadastrar|cadastre|treinar|gravar)\s+(?:a\s+)?minha\s+voz$/, () => ({ kind: "voice_id", action: "enroll" })],
  [/^(?:esquecer|esqueca|apagar|apague|resetar)\s+(?:a\s+)?minha\s+voz$/, () => ({ kind: "voice_id", action: "forget" })],
];

const amount = (match) => ({ pouquinho: 5, pouco: 10, bastante: 30, muito: 30 })[match[1] ?? match[2]] ?? 10;

/** What the sentence asks for, or null when the AI should take it. */
export function understand(sentence, wakeWord = "") {
  let text = sentence.trim().replace(/[.!?…]+$/, "").replace(/\s+/g, " ");
  let plain = flat(text);
  const cut = (start, end = plain.length) => {
    text = text.slice(start, end);
    plain = plain.slice(start, end);
  };
  const wake = flat(wakeWord).trim();
  if (wake && plain.startsWith(wake) && !/[a-z0-9]/.test(plain[wake.length] ?? " ")) {
    cut(plain.slice(wake.length).search(/[a-z0-9]/) + wake.length);
  }
  cut(plain.match(POLITE_START)?.[0].length ?? 0);
  cut(0, plain.length - (plain.match(POLITE_END)?.[0].length ?? 0));
  if (!plain || plain.length > 140) return null;
  /** The words of a group as they were said, with accents. */
  const original = (match, group) => {
    const start = match[0].lastIndexOf(match[group]);
    return text.slice(start, start + match[group].length).trim();
  };

  // "Easy On Me, da Adele" is one song, not two orders.
  const song = plain.replace(/,/g, " ").match(SPOTIFY);
  if (song && !COMPOUND.test(plain.replace(/,/g, " ")) && !NOT_A_SONG.test(song[1])) {
    const start = plain.replace(/,/g, " ").indexOf(song[1]);
    const query = text.slice(start, start + song[1].length).replace(/,/g, " ").replace(/^(?:d[aeo]s?)\s+/i, "").replace(/\s+/g, " ").trim();
    return { kind: "spotify", query };
  }
  // Sending a WhatsApp message is one whole order, even with the comma it usually has.
  for (const pattern of WHATSAPP) {
    const match = plain.match(pattern);
    if (!match) continue;
    const to = original(match, 1).trim();
    const message = original(match, 2).trim();
    if (to && message) return { kind: "whatsapp", to, message };
  }
  if (COMPOUND.test(plain)) return null;

  for (const [pattern, build] of RULES) {
    const match = plain.match(pattern);
    if (match) {
      const built = build(match);
      // Restore accented original text for free-text captures
      if (built.city) built.city = original(match, 1);
      if (built.topic) built.topic = original(match, 1);
      if (built.fact) built.fact = original(match, 1);
      if (built.query) built.query = original(match, 1);
      if (built.kind === "timer" && match[2]) built.text = original(match, 2);
      return built;
    }
  }

  const after = plain.match(SEARCH_AFTER);
  const before = plain.match(SEARCH_BEFORE);
  if (after || before) {
    const query = after ? original(after, 1) : original(before, 2);
    // A question wants an answer, not a page of results.
    return QUESTION.test(flat(query)) ? null : { kind: "search", where: after ? after[2] : before[1], query };
  }

  const open = plain.match(OPEN);
  if (!open) return null;
  // "abre a calculadora do Windows"
  const target = open[1].replace(/\s+(?:do|no)\s+(?:windows|pc|computador)$/, "");
  const visit = /^(?:entr|acess|v)/.test(plain);
  const site = target.replace(/^(?:site|pagina)\s+(?:d[aeo]\s+)?/, "");
  const address = site.replace(/\s*\bponto\s+/g, ".");
  if (DOMAIN.test(address)) return { kind: "site", name: address, url: `https://${address}` };
  const folder = target.replace(/^pasta\s+(?:d[aeo]s?\s+)?/, "");
  if (folder !== target && FOLDERS[folder]) return { kind: "folder", name: original(open, 1), path: FOLDERS[folder] };
  const program = target.replace(/^(?:programa|aplicativo|app)\s+(?:d[aeo]\s+)?/, "");
  return {
    kind: "open",
    name: original(open, 1).replace(/^(?:site|p[aá]gina|programa|aplicativo|app)\s+(?:d[aeo]\s+)?/i, ""),
    programs: site === target ? (PROGRAMS[program] ?? [program]) : [],
    url: SITES[site] ?? null,
    siteFirst: visit || site !== target,
  };
}

const speakTime = (date) => {
  const [hours, minutes] = [date.getHours(), date.getMinutes()];
  const hour = hours === 0 ? "meia-noite" : hours === 12 ? "meio-dia" : `${hours} ${hours === 1 ? "hora" : "horas"}`;
  const verb = [0, 1, 12].includes(hours) ? "É" : "São";
  return `${verb} ${hour}${minutes ? ` e ${minutes} ${minutes === 1 ? "minuto" : "minutos"}` : ""}.`;
};

const LABELS = {
  time: () => "Vendo as horas",
  date: () => "Vendo a data",
  volume: ({ set, mute }) => (set !== undefined ? `Volume em ${set}%` : mute ? "Tirando o som" : mute === false ? "Voltando o som" : "Ajustando o volume"),
  brightness: ({ level }) => (level !== undefined ? `Brilho em ${level}%` : "Ajustando o brilho"),
  lock: () => "Bloqueando o computador",
  media: ({ want }) => ({ next: "Próxima música", previous: "Música anterior", play: "Continuando", pause: "Pausando" })[want],
  browser_nav: ({ label }) => label,
  spotify: ({ query }) => `Tocando no Spotify: ${query}`,
  whatsapp: ({ to }) => `Enviando no WhatsApp para ${to}`,
  search: ({ where, query }) => `Pesquisando no ${where === "youtube" ? "YouTube" : "Google"}: ${query}`,
  site: ({ name }) => `Abrindo ${name}`,
  folder: ({ name }) => `Abrindo ${name}`,
  open: ({ name }) => `Abrindo ${name}`,
  weather: ({ city }) => `Consultando o tempo${city ? ` em ${city}` : ""}`,
  news: ({ topic }) => (topic ? `Notícias sobre ${topic}` : "Buscando notícias"),
  brief: () => "Preparando o resumo do dia",
  timer: ({ text }) => `Agendando: ${text}`,
  reminders_list: () => "Vendo lembretes",
  memory_save: () => "Salvando na memória",
  memory_list: () => "Consultando memória",
  memory_forget: () => "Esquecendo da memória",
  routine_manage: ({ action }) => ({ create: "Criando rotina", list: "Listando rotinas", delete: "Apagando rotina" })[action],
  routine_run: ({ trigger }) => `Executando rotina: ${trigger}`,
  health: () => "Verificando saúde do PC",
  read_screen: () => "Lendo a tela localmente",
  vision: ({ enabled }) => (enabled ? "Abrindo modo visão" : "Fechando modo visão"),
  look: ({ core }) => `Alterando visual para ${core}`,
  voice_id: ({ action }) => (action === "enroll" ? "Abrindo cadastro de Voice ID" : "Apagando Voice ID"),
};

const ON_SCREEN = new Set(["open", "site", "folder", "search", "spotify", "whatsapp", "browser_nav"]);
const NEEDS_SERVICES = new Set([
  "brightness",
  "weather",
  "news",
  "brief",
  "timer",
  "reminders_list",
  "memory_save",
  "memory_list",
  "memory_forget",
  "health",
  "read_screen",
  "vision",
  "look",
  "voice_id",
]);

export class QuickActions {
  #programs = new Map();

  /** `hands` controls Windows, `browse(url)` opens a page, `services` wires OpenUltron features. */
  constructor({ hands, browse, wakeWord = () => "", now = () => new Date(), services = null }) {
    Object.assign(this, { hands, browse, wakeWord, now, services });
  }

  /** Reads the Start menu ahead of time: the first request should be fast too. */
  async prepare() {
    const names = await this.hands.ask("apps").catch(() => []);
    this.#programs = new Map(names.map((name) => [flat(name), name]));
  }

  /** The request, when it is one that can be done here, or null. */
  understand(sentence) {
    // 1. Check voice routine management or saved routine trigger first (when services.routines is present)
    if (this.services?.routines) {
      const intent = parseRoutineIntent(sentence);
      if (intent) return { kind: "routine_manage", ...intent, label: LABELS.routine_manage(intent), screen: false };
      const saved = this.services.routines.find(sentence);
      if (saved) return { kind: "routine_run", trigger: saved.trigger, steps: saved.steps, label: LABELS.routine_run(saved), screen: true };
    }

    let request = understand(sentence, this.wakeWord());
    if (!request) return null;
    if (NEEDS_SERVICES.has(request.kind) && !this.services) return null;
    if (request.kind === "spotify" && !this.#programs.has("spotify")) return null;
    if (request.kind === "open") {
      const { programs, url, siteFirst } = request;
      const program = programs.map((name) => this.#programs.get(flat(name))).find(Boolean);
      if (url && (siteFirst || !program)) request = { kind: "site", name: request.name, url };
      else if (program) request = { kind: "open", name: program };
      else return null;
    }
    return { ...request, label: LABELS[request.kind](request), screen: ON_SCREEN.has(request.kind) };
  }

  /** Returns what to say, which may be nothing, or null if it did not work. */
  async run(request) {
    return this[`_${request.kind}`](request);
  }

  cancel() {
    this.hands.cancel();
  }

  _time() {
    return speakTime(this.now());
  }

  _date() {
    const date = this.now().toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    return `Hoje é ${date}.`;
  }

  async _volume({ change, set, mute: silence }) {
    const { level, mute } = await this.hands.ask("volume", { change, set, mute: silence });
    if (mute) return "";
    return silence === false ? "O som voltou." : `Volume em ${level} por cento.`;
  }

  async _brightness({ level, change }) {
    return this.services.brightness({ level, change });
  }

  async _lock() {
    await this.hands.ask("lock");
    return "Computador bloqueado.";
  }

  async _media({ want }) {
    const answer = await this.hands.ask("media", { want });
    if (answer === "none") return "Não há nada tocando.";
    if (answer === "already") return want === "play" ? "Já está tocando." : "Já está pausado.";
    return "";
  }

  async _browser_nav({ key }) {
    const { complete } = await this.hands.ask("do", { steps: [{ key }] });
    return complete ? "" : null;
  }

  async _spotify({ query }) {
    const { complete, title } = await this.hands.ask("do", { steps: [{ spotify: query }] });
    if (!complete) return null;
    const [artist, ...song] = title.split(" - ");
    return song.length ? `Tocando ${song.join(" - ")}, de ${artist}.` : "Está tocando.";
  }

  async _whatsapp({ to, message }) {
    try {
      const { complete, text } = await this.hands.ask("do", { steps: [{ whatsapp: { to, message } }] });
      if (complete || /\bmandei\b/.test(text ?? "")) return `Mensagem enviada para ${to}.`;
      // Never hand this to the AI: it could send the same message twice.
      return `Não consegui confirmar se a mensagem para ${to} saiu.`;
    } catch {
      return `Não consegui confirmar se a mensagem para ${to} saiu.`;
    }
  }

  async _search({ where, query }) {
    await this.browse(SEARCH[where] + encodeURIComponent(query));
    return "Aqui estão os resultados.";
  }

  async _site({ url }) {
    await this.browse(url);
    return "Pronto.";
  }

  async _folder({ path }) {
    const { complete } = await this.hands.ask("do", { steps: [{ open: path }] });
    return complete ? "Pronto." : null;
  }

  async _open({ name }) {
    const { complete } = await this.hands.ask("do", { steps: [{ open: name }] });
    return complete ? "Pronto." : null;
  }

  async _weather({ city }) {
    return this.services.weather({ city });
  }

  async _news({ topic }) {
    return this.services.news({ topic, limit: 4 });
  }

  async _brief() {
    return this.services.brief({});
  }

  async _timer({ text, when }) {
    return this.services.remind({ action: "create", text, when });
  }

  async _reminders_list() {
    return this.services.remind({ action: "list" });
  }

  async _memory_save({ fact }) {
    return this.services.memory({ action: "save", fact });
  }

  async _memory_list() {
    return this.services.memory({ action: "list" });
  }

  async _memory_forget({ query }) {
    return this.services.memory({ action: "forget", query });
  }

  async _routine_manage({ action, trigger, steps }) {
    if (action === "list") {
      const list = this.services.routines.list();
      return list.length
        ? `Suas rotinas: ${list.map((r) => `"${r.trigger}" (${r.steps.join(" e ")})`).join("; ")}.`
        : "Você ainda não tem rotinas salvas.";
    }
    if (action === "delete") {
      return this.services.routines.remove(trigger)
        ? `Apaguei a rotina "${trigger}".`
        : `Não encontrei a rotina "${trigger}".`;
    }
    const created = this.services.routines.create(trigger, steps, (phrase) => this.understand(phrase));
    return `Rotina "${created.trigger}" salva com ${created.steps.length} ${created.steps.length === 1 ? "passo" : "passos"}: ${created.steps.join(", ")}.`;
  }

  async _routine_run({ steps }) {
    const replies = [];
    for (const phrase of steps) {
      const req = this.understand(phrase);
      if (!req || req.kind === "routine_run") continue;
      const said = await this.run(req).catch(() => null);
      if (said) replies.push(said);
    }
    return replies.length ? replies[replies.length - 1] : "Rotina concluída.";
  }

  async _health() {
    return this.services.health();
  }

  async _read_screen() {
    return this.services.readScreen({});
  }

  async _vision({ enabled }) {
    return this.services.hud({ vision: enabled });
  }

  async _look({ core }) {
    return this.services.hud({ core });
  }

  async _voice_id({ action }) {
    return this.services.voiceId(action);
  }
}
