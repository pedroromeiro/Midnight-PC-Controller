// Speech output: text is spoken sentence by sentence while the model is still
// writing.

import { EventEmitter } from "node:events";

const REPEAT_PROBLEM_MS = 60000;
const SENTENCE_END = /[.!?…]+["')\]]*\s+|\n+/g;

export function cleanForSpeech(text) {
  return text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/(?:www\.)?([^\s/)]+)\S*/g, "$1")
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, " ")
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/[*_`~|#]+/g, " ")
    .replace(/\p{Extended_Pictographic}\uFE0F?/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function takeSentences(buffer) {
  const sentences = [];
  let start = 0;
  for (const match of buffer.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length;
    sentences.push(buffer.slice(start, end));
    start = end;
  }
  return { sentences, rest: buffer.slice(start) };
}

/** Emits "audio" (Buffer), "fallback" (text), "problem" (message), "stopped" and "active" (boolean). */
export class Speech extends EventEmitter {
  #buffers = new Map();
  #queue = [];
  #working = false;
  #awaitingDrain = false;
  #abort = null;
  #active = false;

  #lastProblem = { message: "", at: 0 };

  /** synthesize(text, signal) returns PCM chunks, or null to use the voice of Windows. */
  constructor({ synthesize }) {
    super();
    this.synthesize = synthesize;
    this.muted = false;
  }

  get active() {
    return this.#active;
  }

  feed(id, delta) {
    const { sentences, rest } = takeSentences((this.#buffers.get(id) ?? "") + delta);
    // An open code block must not be split into spoken sentences.
    if (((sentences.join("") + rest).match(/```/g)?.length ?? 0) % 2) {
      this.#buffers.set(id, sentences.join("") + rest);
      return;
    }
    this.#buffers.set(id, rest);
    if (sentences.length) this.say(sentences.join(""));
  }

  finish(id) {
    const rest = this.#buffers.get(id);
    this.#buffers.delete(id);
    if (rest) this.say(rest);
  }

  say(text) {
    const line = cleanForSpeech(text);
    if (this.muted || !/[\p{L}\p{N}]/u.test(line)) return;
    this.emit("spoken", line);
    this.#queue.push(line);
    this.#update();
    void this.#work();
  }

  stop() {
    this.#queue = [];
    this.#buffers.clear();
    this.#abort?.abort();
    this.#awaitingDrain = false;
    this.emit("stopped");
    this.#update();
  }

  drained() {
    this.#awaitingDrain = false;
    this.#update();
  }

  async #work() {
    if (this.#working) return;
    this.#working = true;
    while (this.#queue.length) {
      const line = this.#queue.shift();
      this.#abort = new AbortController();
      const { signal } = this.#abort;
      let sent = false;
      try {
        const chunks = this.synthesize(line, signal);
        if (!chunks) {
          this.#awaitingDrain = true;
          this.emit("fallback", line);
          continue;
        }
        for await (const chunk of chunks) {
          if (signal.aborted) break;
          sent = true;
          this.#awaitingDrain = true;
          this.emit("audio", chunk);
        }
      } catch (err) {
        if (signal.aborted) continue;
        this.#report(err.message);
        if (!sent) {
          this.#awaitingDrain = true;
          this.emit("fallback", line);
        }
      }
    }
    this.#working = false;
    this.#update();
  }

  // Every sentence would fail for the same reason.
  #report(message) {
    const now = Date.now();
    if (message === this.#lastProblem.message && now - this.#lastProblem.at < REPEAT_PROBLEM_MS) return;
    this.#lastProblem = { message, at: now };
    this.emit("problem", `Voz: ${message}`);
  }

  #update() {
    const active = this.#queue.length > 0 || this.#working || this.#awaitingDrain;
    if (active === this.#active) return;
    this.#active = active;
    this.emit("active", active);
  }
}
