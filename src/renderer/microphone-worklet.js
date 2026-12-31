// Groups microphone samples into 80 ms blocks of 16-bit PCM at 16 kHz.

const BLOCK = 1280;

registerProcessor(
  "microphone",
  class extends AudioWorkletProcessor {
    #block = new Int16Array(BLOCK);
    #filled = 0;

    process([input]) {
      for (const sample of input[0] ?? []) {
        this.#block[this.#filled++] = Math.max(-1, Math.min(1, sample)) * 32767;
        if (this.#filled < BLOCK) continue;
        this.port.postMessage(this.#block.buffer, [this.#block.buffer]);
        this.#block = new Int16Array(BLOCK);
        this.#filled = 0;
      }
      return true;
    }
  },
);
