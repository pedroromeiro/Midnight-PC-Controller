// Live transcription with Gemini. The protocol part is adapted from
// opencode-voice (lib/gemini-live.js, MIT); audio comes from the HUD microphone
// instead of a recorder process, and the end of the sentence is detected here.

import { EventEmitter } from "node:events";
import WebSocket from "ws";
import { isIncompleteEnding } from "./echo.js";
import { splitWakeWord } from "./keywords.js";

const HOST = "generativelanguage.googleapis.com";
const CONNECT_TIMEOUT_MS = 10000;
const NO_SPEECH_MS = 8000;
const STALLED_EXTRA_MS = 1400;
const HESITATION_EXTRA_MS = 900;
const FLUSH_MS = 3000;
const MAX_TURN_MS = 90000;
const MAX_AUDIO_BYTES = 16000 * 2 * 25;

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

/** One spoken turn. Emits "interim" (text), then "done" (text) or "failed" (message) once. */
export class LiveTurn extends EventEmitter {
  #socket;
  #ready = false;
  #ended = false;
  #flushing = false;
  #queue = [];
  #pcm = [];
  #pcmBytes = 0;
  #final = [];
  #interim = "";
  #timer = null;
  #limits = [];

  constructor({ url, setup, preroll = [], wakeWord, pauseMs, WebSocketImpl = WebSocket }) {
    super();
    this.wakeWord = wakeWord;
    this.pauseMs = pauseMs;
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
    return this.#split().text;
  }

  get heardWakeWord() {
    return this.#split().found;
  }

  get lastAudio() {
    return this.#pcm.length ? Buffer.concat(this.#pcm) : null;
  }

  #split() {
    return splitWakeWord([...this.#final, this.#interim].filter(Boolean).join(" "), this.wakeWord);
  }

  #recordPcm(chunk) {
    const buf = Buffer.from(chunk);
    this.#pcm.push(buf);
    this.#pcmBytes += buf.length;
    while (this.#pcmBytes > MAX_AUDIO_BYTES && this.#pcm.length > 1) {
      this.#pcmBytes -= this.#pcm.shift().length;
    }
  }

  write(chunk) {
    if (this.#ended || this.#flushing) return;
    this.#recordPcm(chunk);
    if (this.#ready) this.#sendAudio(chunk);
    else this.#queue.push(chunk);
  }

  finish() {
    if (this.#ended || this.#flushing) return;
    this.#flushing = true;
    if (!this.#ready) return clearTimeout(this.#timer);
    this.#flush();
  }

  #flush() {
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
      if (this.#flushing) this.#flush();
      return;
    }
    const content = message.serverContent;
    const interim = content?.interimInputTranscription?.text?.trim();
    if (interim) {
      this.#interim = interim;
      this.emit("interim", this.text);
      if (!this.#flushing) this.#wait(this.pauseMs + STALLED_EXTRA_MS, () => this.finish());
    }
    if (content?.inputTranscription) {
      const text = (content.inputTranscription.text || "").trim();
      if (text) this.#final.push(text);
      this.#interim = "";
      if (this.#flushing) return this.#end();
      this.emit("interim", this.text);
      // Only the wake word so far: keep waiting for the request itself.
      // Hesitation-aware endpointing (OpenUltron): wait slightly longer on trailing conjunctions.
      const waitMs = !this.text ? NO_SPEECH_MS : this.pauseMs + (isIncompleteEnding(this.text) ? HESITATION_EXTRA_MS : 0);
      this.#wait(waitMs, () => this.#end());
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
