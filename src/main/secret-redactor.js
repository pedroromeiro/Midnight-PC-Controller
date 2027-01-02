// Secret redaction & privacy guard ported from OpenUltron (ultron_safety.py).
// Scrubs API keys, tokens, cookies, PEM private keys, OTP codes, passwords,
// and Luhn-validated payment card numbers before text reaches a cloud LLM,
// memory store, or audit log.

const HIDDEN = "[oculto]";

const PATTERNS = [
  // PEM private keys
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  // Well-known provider API keys & tokens
  /\b(?:sk|rk|pk)-(?:proj-|live-|test-|ant-|or-v1-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bnvapi-[A-Za-z0-9_-]{20,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\bxox[abprs]-[0-9A-Za-z-]{15,}\b/g,
  /\b\d{8,11}:AA[A-Za-z0-9_-]{25,}\b/g, // Telegram bot tokens
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, // JWTs
  // JSON secret fields
  /("(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|session[_-]?id|password|passwd|senha|secret|private[_-]?key|cookie|authorization|bearer|token)"\s*:\s*")([^"\r\n]{4,})(")/gi,
  // HTTP Cookie / Authorization headers
  /^((?:set-)?cookie\s*:\s*)(.+)$/gim,
  /^(authorization\s*:\s*(?:bearer|basic|token)\s+)(\S+)$/gim,
  // Secret URL query params
  /([?&](?:api[_-]?key|key|token|access_token|auth|secret|password|sig|signature)=)([^&\s#]+)/gi,
  // Labelled secrets in natural text / logs
  /(\b(?:password|passwd|passcode|senha|pin|cvv|cvc|api[ _-]?key|secret[ _-]?key|access[ _-]?token|app[ _-]?password)\s*(?:is|é|:|=)\s*['"]?)([^\s'",;]{3,})/gi,
];

const BEARER_RE = /\b(Bearer\s+)([A-Za-z0-9._~+/=-]{16,})\b/g;
const COOKIE_PAIR_RE = /\b(sid|xs|c_user|connect\.sid|sessionid|csrftoken|csrf_token|auth_token|__Secure-[A-Za-z0-9_-]+)=([^\s;,]{8,})/gi;
const OTP_CONTEXT_RE =
  /((?:\botp\b|one[- ]time|c[óo]digo(?:\s+de)?\s+(?:verifica[çc][ãa]o|seguran[çc]a|acesso|confirma[çc][ãa]o|login)|verification\s+code|security\s+code|auth(?:entication)?\s+code|2fa|token\s+de\s+acesso)[^\d\r\n]{0,40})(\b\d{4,8}\b)/gi;
const CARD_RE = /\b(?:\d[ -]?){13,19}\b/g;

const STRONG_KEY_PARTS = new Set([
  "secret",
  "token",
  "password",
  "passwd",
  "pwd",
  "senha",
  "apikey",
  "privatekey",
  "passphrase",
  "credential",
  "credentials",
  "cookie",
  "jwt",
  "ics",
]);

const KEY_QUALIFIERS = new Set([
  "api",
  "auth",
  "access",
  "refresh",
  "client",
  "private",
  "signing",
  "encryption",
  "storage",
  "master",
  "app",
  "bot",
  "webhook",
  "openai",
  "anthropic",
  "gemini",
  "google",
  "nvidia",
  "openrouter",
  "groq",
  "deepseek",
  "mistral",
  "xai",
  "fish",
  "elevenlabs",
  "deepgram",
  "cartesia",
  "azure",
  "telegram",
  "gmail",
  "github",
  "aws",
  "stripe",
  "midnight",
]);

/** Luhn checksum validator for 13-19 digit payment cards. */
export function isLuhnCard(raw) {
  const digits = String(raw).replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  if (/^(\d)\1+$/.test(digits)) return false; // reject 0000000000000000
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function isSecretVarName(name) {
  const parts = name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (!parts.length) return false;
  if (parts.some((p) => STRONG_KEY_PARTS.has(p))) return true;
  if (parts.includes("key") && parts.some((p) => KEY_QUALIFIERS.has(p))) return true;
  return false;
}

function looksLikeCredential(value) {
  if (!value || value.length < 16) return false;
  const classes =
    (/[a-z]/.test(value) ? 1 : 0) +
    (/[A-Z]/.test(value) ? 1 : 0) +
    (/\d/.test(value) ? 1 : 0) +
    (/[^A-Za-z0-9]/.test(value) ? 1 : 0);
  return classes >= 2;
}

function redactEnvLines(text) {
  return text
    .split("\n")
    .map((line) => {
      const m = line.match(/^(\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]{1,64})\s*=\s*)(.+)$/);
      if (!m) return line;
      const [, prefix, name, val] = m;
      const trimmed = val.trim().replace(/^['"]|['"]$/g, "");
      if (trimmed.length >= 4 && trimmed !== HIDDEN && isSecretVarName(name)) {
        return `${prefix}${HIDDEN}`;
      }
      return line;
    })
    .join("\n");
}

/**
 * Scrubs known literal secrets plus common credential/PII patterns from text.
 * @param {string} input
 * @param {Iterable<string>} [literals] Exact secret values (len >= 8) to hide.
 */
export function redact(input, literals = []) {
  if (typeof input !== "string" || !input) return input ?? "";
  let out = input;

  // 1. Exact known secret literals (longest first to avoid partial leftovers)
  const exact = [...new Set([...literals].filter((v) => typeof v === "string" && v.length >= 8))].sort(
    (a, b) => b.length - a.length,
  );
  for (const secret of exact) {
    if (out.includes(secret)) out = out.split(secret).join(HIDDEN);
  }

  // 2. Regex patterns
  for (const pattern of PATTERNS) {
    out = out.replace(pattern, (...args) => {
      // Group-preserving patterns have 2 or 3 capture groups before offset/string
      if (args.length >= 6 && typeof args[3] === "string") return `${args[1]}${HIDDEN}${args[3]}`;
      if (args.length >= 5 && typeof args[2] === "string") return `${args[1]}${HIDDEN}`;
      return HIDDEN;
    });
  }

  // 3. Bearer tokens (guarded to avoid redacting prose)
  out = out.replace(BEARER_RE, (full, prefix, token) => (looksLikeCredential(token) ? `${prefix}${HIDDEN}` : full));

  // 4. Inline session cookie pairs
  out = out.replace(COOKIE_PAIR_RE, (full, name, val) => (val.length >= 8 ? `${name}=${HIDDEN}` : full));

  // 5. Env/config KEY=value lines
  out = redactEnvLines(out);

  // 6. OTP / verification codes
  out = out.replace(OTP_CONTEXT_RE, (_, prefix) => `${prefix}${HIDDEN}`);

  // 7. Luhn-validated payment cards
  out = out.replace(CARD_RE, (match) => (isLuhnCard(match) ? HIDDEN : match));

  return out;
}

/** Recursively redacts all strings inside an object/array (safe for logs & error reports). */
export function redactDeep(value, literals = [], seen = new WeakSet()) {
  if (typeof value === "string") return redact(value, literals);
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return "[circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, literals, seen));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "string" && isSecretVarName(k) && v.length >= 4) out[k] = HIDDEN;
    else out[k] = redactDeep(v, literals, seen);
  }
  return out;
}

const SECRET_MEMORY_RE =
  /\b(?:senha|password|passcode|pin|cvv|cvc|otp|token|chave\s+(?:de\s+api|privada|secreta)|api\s*key|c[óo]digo\s+de\s+seguran[çc]a|cart[ãa]o\s+de\s+cr[ée]dito|n[úu]mero\s+do\s+cart[ãa]o|seed\s+phrase|frase\s+semente|cpf|rg)\b/i;

/** Returns true if a fact/note looks like a password, card, token, or secret that must never be memorized. */
export function looksSecret(text) {
  if (!text || typeof text !== "string") return false;
  if (SECRET_MEMORY_RE.test(text)) return true;
  if (redact(text) !== text) return true;
  return false;
}

const SECRET_SCREEN_RE =
  /\b(?:password|passcode|passwd|senha|palavra[- ]passe|pin|cvv|cvc|security\s*code|c[óo]digo\s+de\s+seguran[çc]a|two[- ]factor|2fa|authenticator|otp|parola|sifre|पासवर्ड)\b/i;

/** Returns true if screen OCR/UIA text indicates a password or payment secret prompt is visible. */
export function asksForSecret(text) {
  return typeof text === "string" && SECRET_SCREEN_RE.test(text);
}

/** Collects non-empty saved secret strings from Settings for exact-match scrubbing. */
export function collectSecrets(settings) {
  if (!settings) return [];
  const list = [];
  for (const id of settings.savedKeys?.() ?? []) {
    const val = settings.key(id);
    if (val && val.length >= 8) list.push(val);
  }
  for (const field of ["integrations.calendarIcs", "integrations.gmailPassword", "integrations.telegramToken"]) {
    const val = settings.key?.(field) ?? settings.get?.(field);
    if (typeof val === "string" && val.length >= 8) list.push(val);
  }
  return list;
}
