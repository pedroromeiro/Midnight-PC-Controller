import { EventEmitter } from "node:events";
import { createStore } from "./store.js";
import { isWakeWord } from "./voice/keywords.js";

const bool = (value) => typeof value === "boolean";
const text = (max) => (value) => typeof value === "string" && value.length <= max;
const oneOf = (...options) => (value) => options.includes(value);
const between = (min, max) => (value) => Number.isFinite(value) && value >= min && value <= max;
const shortcut = (value) => value === "" || /^((Control|Alt|Shift|Super)\+)+([A-Z0-9]|F\d{1,2}|Space)$/.test(value);

const hexOrPreset = (value) =>
  typeof value === "string" &&
  (["midnight", "ultron", "neon", "arc", "crimson", "gold", "emerald", "violet"].includes(value) ||
    /^#[0-9a-f]{6}$/i.test(value));

const FIELDS = {
  "user.name": ["", (value) => text(60)(value) && !/\p{C}/u.test(value)],
  "user.city": ["", (value) => text(80)(value) && !/\p{C}/u.test(value)],
  "wake.enabled": [true, bool],
  "wake.word": ["Midnight", isWakeWord],
  "wake.sensitivity": ["normal", oneOf("low", "normal", "high")],
  "wake.confirm": [true, bool],
  "listen.microphone": ["", text(300)],
  "listen.cleanup": [true, bool],
  "listen.pause": [1.1, between(0.5, 4)],
  "listen.followUp": [true, bool],
  "listen.chimes": [true, bool],
  "stt.provider": ["gemini-live", text(40)],
  "stt.language": ["pt-BR", text(20)],
  "ai.provider": ["apx", text(40)],
  "ai.autonomy": ["full", oneOf("full", "smart", "ask")],
  "ai.effort": ["fast", oneOf("fast", "default", "deep")],
  "ai.quick": [true, bool],
  "ai.adhd": [false, bool],
  "ai.fallbackOllama": [false, bool],
  "ai.instructions": ["", (value) => typeof value === "string"],
  "tts.enabled": [true, bool],
  "tts.provider": ["windows", text(40)],
  "tts.speed": [1, between(0.5, 2)],
  "tts.volume": [1, between(0, 1)],
  "tts.output": ["", text(300)],
  "tts.fillers": [true, bool],
  "tts.metallic": [false, bool],
  "voiceId.enabled": [false, bool],
  "voiceId.threshold": [0.35, between(0.15, 0.7)],
  "safety.guardPasswords": [true, bool],
  "safety.pilotOverlay": [true, bool],
  "visual.core": ["eclipse", oneOf("eclipse", "neural", "sentinel")],
  "visual.accent": ["midnight", hexOrPreset],
  "visual.glow": [true, bool],
  "visual.grid": [false, bool],
  "visual.pulse": [true, bool],
  "brief.time": ["", (v) => v === "" || /^([01]\d|2[0-3]):[0-5]\d$/.test(v)],
  "integrations.gmailEmail": ["", text(120)],
  "integrations.telegramChats": ["", text(200)],
  "integrations.ollamaUrl": ["http://127.0.0.1:11434", text(200)],
  "integrations.ollamaVisionModel": ["qwen3.5:2b", text(100)],
  "window.start": ["panel", oneOf("panel", "orb")],
  "window.corner": ["right", oneOf("left", "right")],
  "window.onTop": [true, bool],
  "update.auto": [true, bool],
  "shortcut.talk": ["Control+Alt+J", shortcut],
  "shortcut.panel": ["Control+Alt+H", shortcut],
  "shortcut.stop": ["Control+Alt+X", shortcut],
};

const FORMAT = "midnight-apx";
// Device ids only make sense on the computer that created them.
const LOCAL_ONLY = new Set(["listen.microphone", "tts.output"]);

// HTTP headers reject anything else, with an error that would be hard to understand.
const isKey = (value) => /^[\x21-\x7e]*$/.test(value);

const isValid = (name, value) =>
  Object.hasOwn(FIELDS, name) ? FIELDS[name][1](value) : PER_PROVIDER.test(name) && text(500)(value);

// Choices kept separately for each provider, so switching back restores them.
const PER_PROVIDER = /^(ai|stt|tts)\.[a-z0-9-]+\.(model|voice|baseURL|region)$/;

/** Emits "change" (name, value), or "replaced" after an import. Keys are encrypted and never leave the main process. */
export class Settings extends EventEmitter {
  #store;
  #cipher;

  constructor(file, cipher) {
    super();
    this.#store = createStore(file);
    this.#cipher = cipher;
  }

  get(name) {
    const saved = this.#store.get(name);
    const field = FIELDS[name];
    if (!field) return saved ?? "";
    return saved !== null && field[1](saved) ? saved : field[0];
  }

  set(name, value) {
    if (!isValid(name, value)) throw new Error("Esse valor não é válido.");
    if (this.get(name) === value) return;
    this.#store.set(name, value);
    this.emit("change", name, value);
  }

  /** Setting of the provider in use, such as ("tts", "voice"). */
  option(kind, name) {
    return this.get(`${kind}.${this.get(`${kind}.provider`)}.${name}`);
  }

  values() {
    const saved = Object.fromEntries(this.#store.entries().filter(([name]) => PER_PROVIDER.test(name)));
    return { ...saved, ...Object.fromEntries(Object.keys(FIELDS).map((name) => [name, this.get(name)])) };
  }

  key(id) {
    const encrypted = this.#store.get(`key.${id}`);
    if (!encrypted) return null;
    try {
      return this.#cipher.decrypt(encrypted);
    } catch {
      return null;
    }
  }

  setKey(id, value) {
    const key = value.trim();
    if (!isKey(key)) throw new Error("A chave tem espaços ou caracteres inválidos. Copie de novo.");
    this.#store.set(`key.${id}`, key ? this.#cipher.encrypt(key) : undefined);
    this.emit("change", `key.${id}`);
  }

  /** Plain object to be saved in a file. Keys are readable there, so they are optional. */
  export({ withKeys }) {
    const values = Object.fromEntries(Object.entries(this.values()).filter(([name]) => !LOCAL_ONLY.has(name)));
    const keys = Object.fromEntries(this.savedKeys().map((id) => [id, this.key(id)]).filter(([, key]) => key));
    return { app: FORMAT, version: 1, values, ...(withKeys ? { keys } : {}) };
  }

  import(content) {
    let data = null;
    try {
      data = JSON.parse(content.replace(/^\uFEFF/, ""));
    } catch {}
    if (data?.app !== FORMAT || typeof data.values !== "object") {
      throw new Error("Esse arquivo não é uma exportação do Midnight APX.");
    }
    const values = Object.entries(data.values ?? {});
    const valid = values.filter(([name, value]) => isValid(name, value) && !LOCAL_ONLY.has(name));
    const keys = Object.entries(data.keys ?? {}).filter(
      ([id, key]) => /^[a-z-]{2,40}$/.test(id) && typeof key === "string" && key && isKey(key),
    );
    for (const [name, value] of valid) this.#store.set(name, value);
    for (const [id, key] of keys) this.#store.set(`key.${id}`, this.#cipher.encrypt(key));
    this.emit("replaced");
    return { imported: valid.length, keys: keys.length, skipped: values.length - valid.length };
  }

  savedKeys() {
    return this.#store
      .entries()
      .filter(([name]) => name.startsWith("key."))
      .map(([name]) => name.slice(4));
  }
}
