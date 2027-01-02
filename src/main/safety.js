// Risk classification, voice confirmation matching, sensitive-app/password guards,
// and redacted persistent audit log — ported from OpenUltron (ultron_safety.py + desktop_control.py).

import fs from "node:fs";
import path from "node:path";
import { redact, redactDeep } from "./secret-redactor.js";

const RISKY_CLICK_RE =
  /(?:^|\b)(?:apagar|deletar|excluir|remover|limpar|esvaziar\s+lixeira|formatar|desinstalar|instalar|enviar|publicar|postar|comprar|pagar|finalizar\s+compra|transferir|confirmar\s+pagamento|desligar|reiniciar|sair\s+da\s+conta|encerrar\s+sess[ãa]o|permitir|autorizar|aceitar|delete|remove|erase|format|uninstall|install|send|post|publish|submit|buy|pay|purchase|order|checkout|transfer|empty\s+recycle|reset|sign\s*out|log\s*out|shut\s*down|restart|turn\s*off|allow|grant|accept|agree)(?:\b|$)/i;

const RISKY_KEYS = new Set([
  "alt+f4",
  "shift+delete",
  "shift+del",
  "ctrl+shift+delete",
  "ctrl+shift+del",
  "ctrl+alt+delete",
  "ctrl+alt+del",
  "win+l",
  "meta+l",
]);

const RISKY_SHELL_RE =
  /\b(?:remove-item|rm\s|del\s|rmdir|rd\s|format-|clear-disk|stop-computer|restart-computer|shutdown|reg\s+delete|taskkill|stop-process|netsh|bcdedit|diskpart|cipher|icacls|takeown|set-executionpolicy|invoke-expression|\biex\b|curl\b.*\|\s*iex|irm\b.*\|\s*iex)\b/i;

const SENSITIVE_APP_RE =
  /\b(?:1password|bitwarden|keepass|lastpass|dashlane|proton\s*pass|enpass|roboform|nordpass|authenticator|metamask|exodus|ledger\s*live|trezor|coinbase|binance|nubank|ita[úu]|bradesco|santander|banco\s+do\s+brasil|caixa|inter|btg|xp\s+investimentos|mercado\s+pago|picpay|paypal|revolut)\b/i;

export function normalizeKeyCombo(combo) {
  const parts = String(combo ?? "")
    .toLowerCase()
    .replace(/\s+/g, "")
    .split("+")
    .filter(Boolean)
    .map((p) => ({ control: "ctrl", del: "delete", esc: "escape", meta: "win", super: "win" })[p] ?? p);
  const mods = ["ctrl", "alt", "shift", "win"].filter((m) => parts.includes(m));
  const rest = parts.filter((p) => !mods.includes(p));
  return [...mods, ...rest].join("+");
}

export function isSensitiveTarget(name) {
  return typeof name === "string" && SENSITIVE_APP_RE.test(name);
}

/**
 * Classifies an action/tool call into trivial / low / medium / high risk.
 * In "smart" autonomy mode, medium and high risk actions pause for confirmation.
 */
export function classifyRisk(toolName, input = {}) {
  const name = String(toolName ?? "");
  const args = input ?? {};

  // Read-only tools are trivial
  if (
    /^(?:pc_read|pc_ocr|chrome_tabs|chrome_read|assistant_(?:weather|news|search|brief|reminders_list|memory_list|calendar_events|system_health|app_usage|startup_apps|find_files|read_screen)|read|glob|grep|websearch)$/.test(
      name,
    )
  ) {
    return { risk: "trivial", label: "Leitura", reason: "", requiresConfirm: false };
  }

  // Always high-risk tools
  if (name === "assistant_power" || (name === "assistant_pc_care" && args.action === "power")) {
    return { risk: "high", label: "Alto", reason: `Energia do PC: ${args.power_action ?? args.action ?? "alterar estado"}`, requiresConfirm: true };
  }
  if (name === "assistant_gmail_send" || (name === "assistant_gmail" && args.action === "send")) {
    return { risk: "high", label: "Alto", reason: `Enviar e-mail${args.to ? ` para ${args.to}` : ""}`, requiresConfirm: true };
  }

  if ((name === "assistant_clean_temp" || (name === "assistant_pc_care" && args.action === "clean_temp")) && args.execute) {
    return { risk: "medium", label: "Médio", reason: "Apagar arquivos temporários antigos do Windows", requiresConfirm: true };
  }

  if (name === "assistant_close_app" || (name === "assistant_pc_care" && args.action === "close_app")) {
    return { risk: "medium", label: "Médio", reason: `Fechar o aplicativo "${args.name ?? ""}"`, requiresConfirm: true };
  }

  if (name === "assistant_set_startup_app" || (name === "assistant_pc_care" && args.action === "startup_toggle")) {
    return {
      risk: "medium",
      label: "Médio",
      reason: `${args.enabled ? "Ativar" : "Desativar"} "${args.name ?? ""}" na inicialização do Windows`,
      requiresConfirm: true,
    };
  }

  if (name === "shell") {
    const cmd = String(args.command ?? "");
    if (RISKY_SHELL_RE.test(cmd)) {
      return { risk: "high", label: "Alto", reason: `Comando destrutivo ou de sistema no terminal`, requiresConfirm: true };
    }
    return { risk: "low", label: "Baixo", reason: "Comando no terminal", requiresConfirm: false };
  }

  // Inspect multi-step desktop & browser sequences
  if (name === "pc_do" || name === "chrome_do") {
    const steps = Array.isArray(args.steps) ? args.steps : [];
    if (isSensitiveTarget(args.app)) {
      return {
        risk: "high",
        label: "Alto",
        reason: `Ação em aplicativo sensível/financeiro (${args.app})`,
        requiresConfirm: true,
      };
    }
    for (const step of steps) {
      if (!step || typeof step !== "object") continue;
      if (step.whatsapp) {
        return {
          risk: "high",
          label: "Alto",
          reason: `Enviar mensagem no WhatsApp para ${step.whatsapp.to ?? "contato"}`,
          requiresConfirm: true,
        };
      }
      if (typeof step.click === "string" && RISKY_CLICK_RE.test(step.click)) {
        return {
          risk: "high",
          label: "Alto",
          reason: `Clicar em ação sensível: "${step.click}"`,
          requiresConfirm: true,
        };
      }
      if (typeof step.key === "string" && RISKY_KEYS.has(normalizeKeyCombo(step.key))) {
        return {
          risk: "medium",
          label: "Médio",
          reason: `Pressionar atalho sensível: ${step.key}`,
          requiresConfirm: true,
        };
      }
      if (typeof step.open === "string" && isSensitiveTarget(step.open)) {
        return {
          risk: "medium",
          label: "Médio",
          reason: `Abrir aplicativo/site sensível: ${step.open}`,
          requiresConfirm: true,
        };
      }
    }
    return { risk: "low", label: "Baixo", reason: "", requiresConfirm: false };
  }

  if (name === "edit" || name === "write") {
    return { risk: "low", label: "Baixo", reason: "Alterar arquivo", requiresConfirm: false };
  }

  return { risk: "low", label: "Baixo", reason: "", requiresConfirm: false };
}

// Bilingual PT-BR + EN voice approval matchers (handles compound phrases like "sim, pode fazer")
const YES_PART =
  "(?:sim|s|pode(?:\\s+(?:ir|fazer|enviar|sim|continuar|confirmar))?|confirmo|confirma|confirmado|aprovo|aprovar|autorizo|autorizar|permito|permitir|manda(?:\\s+ver)?|vai(?:\\s+l[áa])?|ok|okay|beleza|tudo\\s+bem|claro|com\\s+certeza|yes|yeah|yep|sure|confirm|approve|allow|go\\s+ahead|do\\s+it|send\\s+it)";
const NO_PART =
  "(?:n[ãa]o|n|cancela|cancelar|negado|negar|recuso|recusar|para|pare|parar|esquece|deixa\\s+pra\\s+l[áa]|nem\\s+pensar|no|nope|cancel|deny|reject|stop|abort|don'?t(?:\\s+send|\\s+do\\s+it)?)";
const TAIL_OPT = "(?:[,\\s]+(?:por\\s+favor|please|midnight|ultron))*";

const YES_RE = new RegExp(`^${YES_PART}(?:[,\\s]+${YES_PART})*${TAIL_OPT}[.!?…]*$`, "i");
const NO_RE = new RegExp(`^${NO_PART}(?:[,\\s]+${NO_PART})*${TAIL_OPT}[.!?…]*$`, "i");

export function parseVoiceDecision(text) {
  const clean = String(text ?? "")
    .trim()
    .replace(/^[,.\s]+|[,.\s]+$/g, "");
  if (!clean) return null;
  if (NO_RE.test(clean)) return "reject";
  if (YES_RE.test(clean)) return "once";
  return null;
}

const MAX_AUDIT_ROWS = 2000;

/** Append-only redacted JSONL audit log of assistant actions. */
export class AuditLog {
  #file;
  #entries = [];

  constructor(file) {
    this.#file = file;
    this.#load();
  }

  #load() {
    try {
      if (!fs.existsSync(this.#file)) return;
      const lines = fs.readFileSync(this.#file, "utf8").split("\n").filter(Boolean);
      for (const line of lines.slice(-MAX_AUDIT_ROWS)) {
        try {
          this.#entries.push(JSON.parse(line));
        } catch {}
      }
    } catch {}
  }

  record(entry, secrets = []) {
    const clean = redactDeep(
      {
        at: new Date().toISOString(),
        tool: String(entry.tool ?? ""),
        label: String(entry.label ?? "").slice(0, 200),
        risk: entry.risk ?? "low",
        status: entry.status ?? "done",
        ms: entry.ms ?? null,
        detail: entry.detail ? redact(String(entry.detail).slice(0, 500), secrets) : "",
      },
      secrets,
    );
    this.#entries.push(clean);
    if (this.#entries.length > MAX_AUDIT_ROWS) {
      this.#entries = this.#entries.slice(-MAX_AUDIT_ROWS);
      this.#rewrite();
      return clean;
    }
    try {
      fs.mkdirSync(path.dirname(this.#file), { recursive: true });
      fs.appendFileSync(this.#file, JSON.stringify(clean) + "\n", "utf8");
    } catch {}
    return clean;
  }

  recent(limit = 60) {
    return this.#entries.slice(-limit).reverse();
  }

  clear() {
    this.#entries = [];
    this.#rewrite();
  }

  #rewrite() {
    try {
      fs.mkdirSync(path.dirname(this.#file), { recursive: true });
      const tmp = `${this.#file}.tmp`;
      fs.writeFileSync(tmp, this.#entries.map((e) => JSON.stringify(e)).join("\n") + (this.#entries.length ? "\n" : ""), "utf8");
      fs.renameSync(tmp, this.#file);
    } catch {}
  }
}
