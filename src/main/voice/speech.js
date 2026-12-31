// Speech output with Fish Audio. The request format comes from opencode-voice
// (lib/fish-audio.js, MIT). Text is spoken sentence by sentence while the model
// is still writing.

import { EventEmitter } from "node:events";

export const SPEECH_RATE = 24000;
const ENDPOINT = "https://api.fish.audio/v1/tts";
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

export function requestSpeech({ apiKey, voice, text, signal }) {
  return fetch(ENDPOINT, {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
      model: voice.model,
    },
    body: JSON.stringify({
      text,
      format: "pcm",
      sample_rate: SPEECH_RATE,
      latency: "balanced",
      reference_id: voice.id,
    }),
  });
}

/** Emits "audio" (Buffer), "fallback" (text), "problem" (message), "stopped" and "active" (boolean). */
export class Speech extends EventEmitter {
  #buffers = new Map();
  #queue = [];
  #working = false;
  #awaitingDrain = false;
  #abort = null;
  #active = false;

  constructor({ apiKey, voice, request = requestSpeech }) {
    super();
    this.apiKey = apiKey;
    this.voice = voice;
    this.request = request;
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
        if (!this.apiKey) throw new Error("chave FISHAUDIO_API_KEY não encontrada");
        const response = await this.request({ apiKey: this.apiKey, voice: this.voice, text: line, signal });
        if (!response.ok) throw new Error(`Fish Audio respondeu ${response.status}`);
        let odd = Buffer.alloc(0);
        for await (const part of response.body) {
          const chunk = Buffer.concat([odd, part]);
          const usable = chunk.length - (chunk.length % 2);
          odd = chunk.subarray(usable);
          if (!usable || signal.aborted) continue;
          sent = true;
          this.#awaitingDrain = true;
          this.emit("audio", chunk.subarray(0, usable));
        }
      } catch (err) {
        if (signal.aborted) continue;
        this.emit("problem", `Voz: ${err.message}`);
        if (!sent) {
          this.#awaitingDrain = true;
          this.emit("fallback", line);
        }
      }
    }
    this.#working = false;
    this.#update();
  }

  #update() {
    const active = this.#queue.length > 0 || this.#working || this.#awaitingDrain;
    if (active === this.#active) return;
    this.#active = active;
    this.emit("active", active);
  }
}
