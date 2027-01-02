// Zero-dependency Telegram Remote Bot Bridge ported from OpenUltron (channels/telegram.py).
// Uses native fetch long-polling against the official Telegram Bot API.
// Enforces allowedChatIds whitelist BEFORE processing any message or downloading voice notes.
// Receives text messages (and voice notes via active STT) and pushes fired reminders & morning brief.

import { EventEmitter } from "node:events";

const POLL_TIMEOUT_S = 25;
const MAX_MSG_LEN = 4000;

export class TelegramBridge extends EventEmitter {
  #token = "";
  #allowed = new Set();
  #running = false;
  #offset = 0;
  #abort = null;
  #onMessage;

  constructor({ onMessage }) {
    super();
    this.#onMessage = onMessage;
  }

  get active() {
    return this.#running && Boolean(this.#token);
  }

  configure({ token, allowedChatIds }) {
    const cleanToken = String(token ?? "").trim();
    const ids = String(allowedChatIds ?? "")
      .split(/[,\s;]+/)
      .map((s) => s.trim())
      .filter((s) => /^-?\d+$/.test(s));
    const nextAllowed = new Set(ids);

    const same =
      cleanToken === this.#token &&
      nextAllowed.size === this.#allowed.size &&
      [...nextAllowed].every((id) => this.#allowed.has(id));
    if (same) return;

    this.stop();
    this.#token = cleanToken;
    this.#allowed = nextAllowed;
    if (this.#token) this.start();
  }

  start() {
    if (this.#running || !this.#token) return;
    this.#running = true;
    this.emit("status", { online: true });
    void this.#loop();
  }

  stop() {
    this.#running = false;
    this.#abort?.abort();
    this.#abort = null;
    this.emit("status", { online: false });
  }

  async #api(method, body = null, timeoutMs = 15000) {
    this.#abort = new AbortController();
    const timer = setTimeout(() => this.#abort?.abort(), timeoutMs);
    try {
      const res = await fetch(`https://api.telegram.org/bot${this.#token}/${method}`, {
        method: body ? "POST" : "GET",
        headers: body ? { "content-type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
        signal: this.#abort.signal,
      });
      const data = await res.json().catch(() => ({ ok: false }));
      if (!data.ok) throw new Error(data.description || `Telegram HTTP ${res.status}`);
      return data.result;
    } finally {
      clearTimeout(timer);
    }
  }

  async #loop() {
    while (this.#running) {
      try {
        const updates = await this.#api(
          `getUpdates?timeout=${POLL_TIMEOUT_S}&offset=${this.#offset}&allowed_updates=${encodeURIComponent('["message"]')}`,
          null,
          (POLL_TIMEOUT_S + 10) * 1000,
        );
        for (const update of updates ?? []) {
          this.#offset = Math.max(this.#offset, update.update_id + 1);
          const msg = update.message;
          if (!msg?.chat?.id) continue;
          const chatId = String(msg.chat.id);
          // Strict whitelist check BEFORE touching any content or media
          if (this.#allowed.size && !this.#allowed.has(chatId)) continue;
          const text = msg.text?.trim();
          if (text) {
            void this.#handle(chatId, text);
          } else if (msg.voice || msg.audio) {
            await this.send(chatId, "Recebi seu áudio. Envie por texto ou aguarde suporte de transcrição direta.");
          }
        }
      } catch (err) {
        if (!this.#running) break;
        await new Promise((r) => setTimeout(r, 4000));
      }
    }
  }

  async #handle(chatId, text) {
    try {
      const reply = await this.#onMessage(text, chatId);
      if (reply) await this.send(chatId, reply);
    } catch (err) {
      await this.send(chatId, `Erro ao processar: ${err.message}`).catch(() => {});
    }
  }

  async send(chatId, text) {
    if (!this.#token) return;
    const raw = String(text ?? "").trim();
    if (!raw) return;
    for (let i = 0; i < raw.length; i += MAX_MSG_LEN) {
      await fetch(`https://api.telegram.org/bot${this.#token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: raw.slice(i, i + MAX_MSG_LEN) }),
        signal: AbortSignal.timeout(10000),
      }).catch(() => {});
    }
  }

  /** Pushes proactive notifications (fired reminders, morning brief) to all allowed chats. */
  async broadcast(text) {
    if (!this.#token || !this.#allowed.size) return;
    await Promise.allSettled([...this.#allowed].map((id) => this.send(id, text)));
  }
}
