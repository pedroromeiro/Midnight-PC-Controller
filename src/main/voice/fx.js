// Metallic AI voice DSP processor ported from OpenUltron (ultron_voice.py:fx).
// Operates directly on streaming 16-bit signed mono PCM at 24 kHz:
//   - Feedback comb filter (8.5 ms ~ 118 Hz resonance, feedback -0.5)
//   - 21 ms subtle voice doubling
//   - 2nd-order 260 Hz Butterworth low-pass bass warmth boost
//   - 46 Hz sine ring modulation
//   - Soft tanh peak limiter (keeps speech clean & distortion-free)

import { SPEECH_RATE } from "./tts.js";

/** Creates a stateful streaming metallic DSP processor for 16-bit mono PCM chunks. */
export function createMetallicFilter(sampleRate = SPEECH_RATE, intensity = 1) {
  const level = Math.max(0, Math.min(2, Number(intensity) || 1));
  const combLen = Math.max(1, Math.round(sampleRate * 0.0085)); // 8.5 ms
  const dblLen = Math.max(1, Math.round(sampleRate * 0.021)); // 21 ms
  const combBuf = new Float32Array(combLen);
  const dblBuf = new Float32Array(dblLen);
  let combIdx = 0;
  let dblIdx = 0;
  let phase = 0;
  const ringStep = (2 * Math.PI * 46) / sampleRate;

  // 2nd-order Butterworth low-pass at 260 Hz
  const omega = (2 * Math.PI * 260) / sampleRate;
  const sn = Math.sin(omega);
  const cs = Math.cos(omega);
  const alpha = sn / Math.SQRT2;
  const a0 = 1 + alpha;
  const b0 = ((1 - cs) / 2) / a0;
  const b1 = (1 - cs) / a0;
  const b2 = b0;
  const a1 = (-2 * cs) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;

  return function processChunk(pcmBuffer) {
    if (!level || !pcmBuffer?.length) return pcmBuffer;
    const count = pcmBuffer.length >> 1;
    const out = Buffer.allocUnsafe(count * 2);

    const combMix = 0.28 * level;
    const dblMix = 0.22 * level;
    const bassMix = 0.45 * level;
    const ringMix = 0.1 * level;

    for (let i = 0; i < count; i++) {
      const x = pcmBuffer.readInt16LE(i * 2) / 32768;

      // Feedback comb filter (-0.5 feedback)
      const delayedComb = combBuf[combIdx];
      const combOut = x - 0.5 * delayedComb;
      combBuf[combIdx] = combOut;
      combIdx = (combIdx + 1) % combLen;

      // 21 ms doubling delay
      const delayedDbl = dblBuf[dblIdx];
      dblBuf[dblIdx] = x;
      dblIdx = (dblIdx + 1) % dblLen;

      // 260 Hz low-pass bass
      const bass = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = bass;

      // 46 Hz ring modulation
      const ring = x * Math.sin(phase);
      phase += ringStep;
      if (phase > Math.PI * 2) phase -= Math.PI * 2;

      // Sum and soft-limit to [-0.92, 0.92]
      const mixed = (x + combMix * combOut + dblMix * delayedDbl + bassMix * bass + ringMix * ring) * 0.68;
      const limited = Math.tanh(mixed * 1.15) * 0.92;
      out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(limited * 32767))), i * 2);
    }
    return out;
  };
}

/** Wraps an async iterable of PCM chunks through the metallic DSP filter. */
export async function* applyMetallic(chunks, intensity = 1) {
  const filter = createMetallicFilter(SPEECH_RATE, intensity);
  for await (const chunk of chunks) yield filter(chunk);
}
