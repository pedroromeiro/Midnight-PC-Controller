// Offline detectors (sherpa-onnx): the wake word and the presence of speech.
// Audio never leaves the computer here.

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { SENSITIVITY, keywordLines } from "./keywords.js";

const sherpa = createRequire(import.meta.url)("sherpa-onnx-node");

export function toFloat32(pcm) {
  const input = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength >> 1);
  const output = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) output[i] = input[i] / 32768;
  return output;
}

// The model misses quiet voices. Raises them, quickly up and slowly down.
const LOUDNESS = 0.1;
const MAX_GAIN = 8;
function createLeveler() {
  let level = 0;
  return (samples) => {
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    const loudness = Math.sqrt(sum / samples.length);
    level = Math.max(loudness, level * 0.985);
    const gain = Math.min(MAX_GAIN, Math.max(1, LOUDNESS / Math.max(level, 1e-4)));
    return samples.map((sample) => Math.max(-1, Math.min(1, sample * gain)));
  };
}

export function createWakeWord({ modelsDir, keywordsFile, word, sensitivity }) {
  const model = (name) => path.join(modelsDir, name);
  const scores = JSON.parse(fs.readFileSync(model("scores.json"), "utf8"));
  fs.writeFileSync(keywordsFile, keywordLines(word, scores));
  const { boost, threshold, paths } = SENSITIVITY[sensitivity];
  const spotter = new sherpa.KeywordSpotter({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: model("encoder.int8.onnx"),
        decoder: model("decoder.onnx"),
        joiner: model("joiner.int8.onnx"),
      },
      tokens: model("tokens.txt"),
      numThreads: 1,
      provider: "cpu",
    },
    maxActivePaths: paths,
    keywordsFile,
    keywordsScore: boost,
    keywordsThreshold: threshold,
  });
  const stream = spotter.createStream();
  const levelOut = createLeveler();
  return {
    detect(pcm) {
      stream.acceptWaveform({ sampleRate: 16000, samples: levelOut(toFloat32(pcm)) });
      let detected = false;
      while (spotter.isReady(stream)) {
        spotter.decode(stream);
        if (!spotter.getResult(stream).keyword) continue;
        detected = true;
        spotter.reset(stream);
      }
      return detected;
    },
  };
}

/** Returns a function that tells whether each block of audio has speech. */
export function createSpeechDetector({ modelsDir }) {
  const vad = new sherpa.Vad(
    {
      sileroVad: {
        model: path.join(modelsDir, "silero_vad.onnx"),
        threshold: 0.5,
        minSpeechDuration: 0.15,
        minSilenceDuration: 0.2,
        windowSize: 512,
      },
      sampleRate: 16000,
      numThreads: 1,
      provider: "cpu",
    },
    30,
  );
  return (pcm) => {
    vad.acceptWaveform(toFloat32(pcm));
    while (!vad.isEmpty()) vad.pop();
    return vad.isDetected();
  };
}
