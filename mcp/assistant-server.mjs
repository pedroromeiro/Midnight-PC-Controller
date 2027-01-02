// MCP server exposing all OpenUltron-ported daily, productivity, PC-care,
// memory, routines, calendar, Gmail, local private screen-reading, and HUD tools.
// Talks to Midnight APX's authenticated loopback API so state is shared atomically
// with quick commands, scheduler, Telegram bridge, and UI.

import { redactText } from "./redact.mjs";
import { failure, serve, text, tool } from "./server.mjs";

const API_URL = process.env.MIDNIGHT_API_URL || "";
const API_TOKEN = process.env.MIDNIGHT_API_TOKEN || "";

async function invoke(endpoint, payload = {}) {
  if (!API_URL) throw new Error("API interna do Midnight APX indisponível.");
  const response = await fetch(`${API_URL}/tool/${endpoint}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${API_TOKEN}`,
    },
    body: JSON.stringify(payload),
  });
  const body = await response.json().catch(() => ({ ok: false, error: `Erro HTTP ${response.status}` }));
  if (!response.ok || body.ok === false) {
    throw new Error(body.error || `Falha em ${endpoint} (${response.status})`);
  }
  return body.result;
}

const TOOLS = [
  tool("weather", "Consulta a previsão do tempo atual e próximos dias (grátis via Open-Meteo, sem chave). Se city não for informada, usa a cidade padrão configurada.", {
    city: { type: "string", description: "Nome da cidade, ex: São Paulo, Curitiba." },
    days: { type: "integer", description: "Quantidade de dias (1 a 5, padrão 2)." },
  }),
  tool("news", "Busca as principais notícias recentes do Google News em português (grátis, sem chave).", {
    topic: { type: "string", description: "Assunto opcional para filtrar notícias." },
    limit: { type: "integer", description: "Máximo de manchetes (1 a 10, padrão 5)." },
  }),
  tool("web_search", "Pesquisa rápida na web sem chave (DuckDuckGo + fallback Wikipédia em português).", {
    query: { type: "string", description: "Termo ou pergunta para pesquisar." },
    limit: { type: "integer", description: "Máximo de resultados (1 a 8, padrão 5)." },
  }, ["query"]),
  tool("morning_brief", "Gera o resumo completo do dia: clima, manchetes, lembretes de hoje, agenda do Google Calendar e e-mails não lidos do Gmail (se configurados).", {
    city: { type: "string", description: "Cidade opcional." },
  }),
  tool("reminders", "Gerencia lembretes, alarmes e timers locais persistentes (funcionam mesmo sem IA).", {
    action: { type: "string", enum: ["create", "list", "cancel"], description: "Criar, listar ou cancelar lembrete/timer." },
    text: { type: "string", description: "Com create: o que lembrar." },
    when: { type: "string", description: 'Com create: quando disparar, ex: "em 15 minutos", "às 19:30", "amanhã às 8", ou ISO 8601.' },
    id_or_text: { type: "string", description: "Com cancel: ID ou trecho do lembrete a cancelar." },
  }, ["action"]),
  tool("memory", "Salva, lista ou esquece fatos explícitos sobre o usuário (bloqueia automaticamente senhas, cartões, PINs e chaves).", {
    action: { type: "string", enum: ["save", "list", "forget"] },
    fact: { type: "string", description: "Com save: fato curto para lembrar." },
    query: { type: "string", description: "Com forget: palavra ou trecho do fato a apagar." },
  }, ["action"]),
  tool("routines", "Gerencia rotinas por voz que executam múltiplos comandos instantâneos sem chamar a IA.", {
    action: { type: "string", enum: ["create", "list", "run", "delete"] },
    trigger: { type: "string", description: 'Frase que dispara a rotina, ex: "modo cinema".' },
    steps: { type: "string", description: 'Com create: passos separados por "e" ou vírgula, ex: "volume 40 e abre a Netflix".' },
  }, ["action"]),
  tool("calendar", "Lê compromissos do Google Calendar (via URL secreta iCal configurada) ou gera link pré-preenchido para adicionar evento.", {
    action: { type: "string", enum: ["events", "add_link"] },
    days: { type: "integer", description: "Com events: quantos dias à frente (1 a 14, padrão 3)." },
    title: { type: "string", description: "Com add_link: título do compromisso." },
    start: { type: "string", description: "Com add_link: data/hora ISO ou YYYY-MM-DD HH:MM." },
    end: { type: "string", description: "Com add_link: fim opcional." },
    description: { type: "string" },
    location: { type: "string" },
  }, ["action"]),
  tool("gmail", "Lê e-mails recentes do Gmail (somente leitura via IMAP), cria rascunhos ou envia um rascunho já confirmado pelo usuário.", {
    action: { type: "string", enum: ["check", "draft", "send"] },
    limit: { type: "integer", description: "Com check: até 10 e-mails (padrão 5)." },
    query: { type: "string", description: "Com check: filtrar por remetente ou assunto." },
    to: { type: "string", description: "Com draft: endereço de e-mail destinatário." },
    subject: { type: "string", description: "Com draft: assunto." },
    body: { type: "string", description: "Com draft: corpo da mensagem." },
    draft_id: { type: "string", description: "Com send: ID retornado por draft (só chame após o usuário confirmar)." },
  }, ["action"]),
  tool("pc_care", "Cuida e monitora o Windows: saúde geral 0-100, tempo de uso dos apps, apps na inicialização, limpeza de temporários, fechar app, brilho da tela, bloquear PC e energia.", {
    action: {
      type: "string",
      enum: ["health", "app_usage", "startup_list", "startup_toggle", "clean_temp", "close_app", "brightness", "lock", "power"],
    },
    name: { type: "string", description: "Nome do app (startup_toggle ou close_app)." },
    enabled: { type: "boolean", description: "Com startup_toggle: true para ativar, false para desativar." },
    execute: { type: "boolean", description: "Com clean_temp: false apenas mostra prévia; true apaga arquivos com mais de 24h." },
    level: { type: "integer", description: "Com brightness: brilho absoluto de 0 a 100." },
    change: { type: "integer", description: "Com brightness: ajuste relativo, ex: +15 ou -15." },
    power_action: { type: "string", enum: ["sleep", "restart", "shutdown"], description: "Com power: suspender, reiniciar ou desligar." },
    days: { type: "integer", description: "Com app_usage: 1 (hoje) a 7 dias." },
  }, ["action"]),
  tool("clipboard", "Lê a área de transferência do Windows (com segredos ocultados automaticamente) ou copia um texto para ela.", {
    action: { type: "string", enum: ["read", "write"] },
    text: { type: "string", description: "Com write: texto para copiar." },
  }, ["action"]),
  tool("files", "Procura arquivos nas pastas do usuário (ignorando arquivos secretos como .env/.key/.kdbx) ou abre um arquivo encontrado.", {
    action: { type: "string", enum: ["find", "open"] },
    query: { type: "string", description: "Com find: parte do nome do arquivo." },
    folder: { type: "string", description: "Pasta opcional: downloads, documentos, imagens, videos, musicas, desktop." },
    index_or_path: { type: "string", description: "Com open: número do resultado anterior ou caminho completo." },
  }, ["action"]),
  tool("read_screen", "Descreve o que está na tela de forma 100% PRIVADA usando Ollama local (visão) ou OCR local do Windows — a captura nunca sai do computador.", {
    question: { type: "string", description: "Pergunta específica sobre o que está na tela." },
    monitor: { type: "integer", description: "Número do monitor (1 = principal)." },
  }),
  tool("hud", "Altera o visual do Midnight APX ou ativa/desativa o modo visão pela webcam.", {
    core: { type: "string", enum: ["eclipse", "neural", "sentinel"], description: "Visual do núcleo: eclipse, neural (orbe WebGL2) ou sentinel (holograma humanoide)." },
    accent: { type: "string", description: "Tema de cor: midnight, ultron, neon, arc, crimson, gold, emerald, violet ou hex #rrggbb." },
    vision: { type: "boolean", description: "Liga (true) ou desliga (false) o modo visão pela webcam." },
  }),
];

async function call(name, args) {
  const result = await invoke(name, args);
  return text(redactText(typeof result === "string" ? result : JSON.stringify(result, null, 2)));
}

serve({ name: "midnight-assistant", tools: TOOLS, call });
