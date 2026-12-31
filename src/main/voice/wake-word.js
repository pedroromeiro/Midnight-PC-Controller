// Offline "Midnight" detector (sherpa-onnx keyword spotting). Audio never leaves
// the computer here.

import path from "node:path";
import { createRequire } from "node:module";

const sherpa = createRequire(import.meta.url)("sherpa-onnx-node");

export function toFloat32(pcm) {
  const input = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength >> 1);
  const output = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) output[i] = input[i] / 32768;
  return output;
}

export function createWakeWord({ modelsDir, boost, threshold }) {
  const model = (name) => path.join(modelsDir, name);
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
    keywordsFile: model("keywords.txt"),
    keywordsScore: boost,
    keywordsThreshold: threshold,
  });
  const stream = spotter.createStream();
  return {
    detect(pcm) {
      stream.acceptWaveform({ sampleRate: 16000, samples: toFloat32(pcm) });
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
