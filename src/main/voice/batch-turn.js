// One spoken turn for services that transcribe a finished recording. The end of
// the sentence is found locally, so silence is never sent.

import { EventEmitter } from "node:events";
import { splitWakeWord } from "./keywords.js";

const RATE = 16000;
const NO_SPEECH_MS = 8000;
const MAX_TURN_MS = 60000;

export function toWav(chunks, rate = RATE) {
  const data = Buffer.concat(chunks);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** Emits "working", then "done" (text) or "failed" (message) once. */
export class BatchTurn extends EventEmitter {
  #chunks = [];
  #heard = false;
  #silence = 0;
  #recorded = 0;
  #working = false;
  #closing = false;
  #abort = new AbortController();

  heardWakeWord = false;
  lastAudio = null;

  constructor({ transcribe, hasSpeech, preroll = [], wakeWord, pauseMs }) {
    super();
    Object.assign(this, { transcribe, hasSpeech, wakeWord, pauseMs });
    for (const chunk of preroll) this.write(chunk);
  }

  write(chunk) {
    if (this.#abort.signal.aborted || this.#closing) return;
    const duration = chunk.length / 2 / (RATE / 1000);
    const speech = this.hasSpeech(chunk);
    this.#chunks.push(chunk);
    this.#recorded += duration;
    this.#silence = speech ? 0 : this.#silence + duration;
    this.#heard ||= speech;
    if (this.#working) return;
    if (this.#heard && (this.#silence >= this.pauseMs || this.#recorded >= MAX_TURN_MS)) void this.#send();
    else if (!this.#heard && this.#silence >= NO_SPEECH_MS) this.#end("");
  }

  finish() {
    if (this.#closing) return;
    this.#closing = true;
    if (this.#working) return;
    if (this.#heard) void this.#send();
    else this.#end("");
  }

  cancel() {
    this.#end("");
  }

  async #send() {
    this.#working = true;
    this.emit("working");
    const pcm = Buffer.concat(this.#chunks);
    this.lastAudio = pcm;
    const wav = toWav([pcm]);
    this.#chunks = [];
    this.#heard = false;
    this.#silence = 0;
    this.#recorded = 0;
    try {
      const { found, text } = splitWakeWord(await this.transcribe(wav, this.#abort.signal), this.wakeWord);
      this.heardWakeWord ||= found;
      this.#working = false;
      if (text || this.#closing) this.#end(text);
      // Only the wake word so far: what was said meanwhile is already recorded.
    } catch (err) {
      if (this.#abort.signal.aborted) return;
      this.#abort.abort();
      this.emit("failed", err.message);
    }
  }

  #end(text) {
    if (this.#abort.signal.aborted) return;
    this.#abort.abort();
    this.emit("done", text);
  }
}
