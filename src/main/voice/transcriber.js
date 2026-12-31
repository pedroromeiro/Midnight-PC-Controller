// Live transcription with Gemini. The protocol part is adapted from
// opencode-voice (lib/gemini-live.js, MIT); audio comes from the HUD microphone
// instead of a recorder process, and the end of the sentence is detected here.

import { EventEmitter } from "node:events";
import WebSocket from "ws";

const HOST = "generativelanguage.googleapis.com";
const CONNECT_TIMEOUT_MS = 10000;
const NO_SPEECH_MS = 8000;
const SETTLE_MS = 1100;
const STALLED_MS = 2500;
const FLUSH_MS = 3000;
const MAX_TURN_MS = 90000;

const WAKE_PREFIX = /^\s*(?:(?:hey|ei|oi|ok|okay|olá)[\s,]*)?mid\s?night\b[\s,.!?:;-]*/i;

export function buildLiveUrl(apiKey) {
  return `wss://${HOST}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(apiKey)}`;
}

export function buildLiveSetup(model, language) {
  return {
    setup: {
      model: `models/${model}`,
      generationConfig: { responseModalities: ["TEXT"] },
      inputAudioTranscription: { languageCodes: [language] },
    },
  };
}

export function stripWakeWord(text) {
  return text.replace(WAKE_PREFIX, "").trim();
}

/** One spoken turn. Emits "interim" (text), then "done" (text) or "failed" (message) once. */
export class Turn extends EventEmitter {
  #socket;
  #ready = false;
  #ended = false;
  #flushing = false;
  #queue = [];
  #final = [];
  #interim = "";
  #timer = null;
  #limits = [];

  constructor({ url, setup, preroll = [], WebSocketImpl = WebSocket }) {
    super();
    this.#queue.push(...preroll);
    this.#socket = new WebSocketImpl(url);
    this.#socket.binaryType = "arraybuffer";
    this.#socket.onopen = () => this.#send(setup);
    this.#socket.onmessage = (event) => this.#receive(event.data);
    this.#socket.onerror = () => this.#fail("Não consegui conectar à transcrição.");
    this.#socket.onclose = (event) =>
      this.#fail(`A transcrição foi encerrada (${event.reason || event.code}).`);
    this.#limits.push(
      setTimeout(() => {
        if (!this.#ready) this.#fail("A transcrição demorou para responder.");
      }, CONNECT_TIMEOUT_MS),
      setTimeout(() => this.finish(), MAX_TURN_MS),
    );
    this.#wait(NO_SPEECH_MS, () => this.#end());
  }

  get text() {
    return stripWakeWord([...this.#final, this.#interim].filter(Boolean).join(" "));
  }

  write(chunk) {
    if (this.#ended || this.#flushing) return;
    if (this.#ready) this.#sendAudio(chunk);
    else this.#queue.push(chunk);
  }

  finish() {
    if (this.#ended || this.#flushing) return;
    this.#flushing = true;
    this.#send({ realtimeInput: { audioStreamEnd: true } });
    this.#wait(FLUSH_MS, () => this.#end());
  }

  cancel() {
    this.#final = [];
    this.#interim = "";
    this.#end();
  }

  #receive(data) {
    if (this.#ended) return;
    let message;
    try {
      message = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
    } catch {
      return;
    }
    if (message.setupComplete) {
      this.#ready = true;
      for (const chunk of this.#queue.splice(0)) this.#sendAudio(chunk);
      if (this.#flushing) this.#send({ realtimeInput: { audioStreamEnd: true } });
      return;
    }
    const content = message.serverContent;
    const interim = content?.interimInputTranscription?.text?.trim();
    if (interim) {
      this.#interim = interim;
      this.emit("interim", this.text);
      if (!this.#flushing) this.#wait(STALLED_MS, () => this.finish());
    }
    if (content?.inputTranscription) {
      const text = (content.inputTranscription.text || "").trim();
      if (text) this.#final.push(text);
      this.#interim = "";
      if (this.#flushing) return this.#end();
      this.emit("interim", this.text);
      // Only the wake word so far: keep waiting for the request itself.
      this.#wait(this.text ? SETTLE_MS : NO_SPEECH_MS, () => this.#end());
    }
  }

  #send(message) {
    if (this.#socket.readyState === 1) this.#socket.send(JSON.stringify(message));
  }

  #sendAudio(chunk) {
    this.#send({
      realtimeInput: {
        audio: { data: Buffer.from(chunk).toString("base64"), mimeType: "audio/pcm;rate=16000" },
      },
    });
  }

  #wait(ms, action) {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(action, ms);
  }

  #fail(message) {
    if (this.#ended) return;
    if (this.text) return this.#end();
    this.#close();
    this.emit("failed", message);
  }

  #end() {
    if (this.#ended) return;
    const text = this.text;
    this.#close();
    this.emit("done", text);
  }

  #close() {
    this.#ended = true;
    clearTimeout(this.#timer);
    for (const timer of this.#limits) clearTimeout(timer);
    try {
      this.#socket.close(1000);
    } catch {}
  }
}
