// 100% Local Voice ID (Speaker Verification) ported from OpenUltron (voice_id.py),
// powered natively by sherpa-onnx-node's built-in SpeakerEmbeddingExtractor + WeSpeaker ResNet34-LM!
// Audio and voiceprint NEVER leave the user's PC.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { toFloat32 } from "./wake-word.js";

const sherpa = createRequire(import.meta.url)("sherpa-onnx-node");

const MODEL_NAME = "wespeaker_en_voxceleb_resnet34_LM.onnx";
const MODEL_URL =
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx";
const MODEL_MIN_BYTES = 10_000_000;

export const ENROLL_PHRASES = [
  "Midnight, verificar a saúde do computador e me dizer as horas.",
  "O tempo hoje está ótimo para organizar minhas tarefas e compromissos.",
  "Reconheça apenas a minha voz quando eu pedir para agir no sistema.",
];

const SAMPLE_RATE = 16000;
const MIN_SPEECH_S = 0.8;

/** Computes L2-normalized Float32Array. */
export function l2Normalize(vec) {
  let norm = 0;
  for (let i = 0; i < vec.length; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

export function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

/** Measures active speech seconds using 20 ms RMS frames above 15% of peak. */
export function activeSpeechSeconds(samples, rate = SAMPLE_RATE) {
  const frame = Math.round(rate * 0.02);
  if (samples.length < frame) return 0;
  const rms = [];
  let peak = 0;
  for (let i = 0; i + frame <= samples.length; i += frame) {
    let sum = 0;
    for (let j = 0; j < frame; j++) sum += samples[i + j] * samples[i + j];
    const r = Math.sqrt(sum / frame);
    rms.push(r);
    if (r > peak) peak = r;
  }
  if (peak < 0.008) return 0;
  const thresh = peak * 0.15;
  const activeFrames = rms.filter((r) => r >= thresh).length;
  return activeFrames * 0.02;
}

export class VoiceID {
  #dir;
  #modelPath;
  #profilePath;
  #extractor = null;
  #owner = null;
  #downloading = null;

  constructor(dataDir) {
    this.#dir = path.join(dataDir, "voiceid");
    this.#modelPath = path.join(this.#dir, MODEL_NAME);
    this.#profilePath = path.join(this.#dir, "owner.json");
    this.#loadProfile();
  }

  get enrolled() {
    return Boolean(this.#owner?.length);
  }

  get modelReady() {
    return fs.existsSync(this.#modelPath) && fs.statSync(this.#modelPath).size >= MODEL_MIN_BYTES;
  }

  status() {
    return {
      enrolled: this.enrolled,
      modelReady: this.modelReady,
      phrases: ENROLL_PHRASES,
    };
  }

  #loadProfile() {
    try {
      if (!fs.existsSync(this.#profilePath)) return;
      const data = JSON.parse(fs.readFileSync(this.#profilePath, "utf8"));
      if (Array.isArray(data?.embedding) && data.embedding.length >= 64) {
        this.#owner = l2Normalize(Float32Array.from(data.embedding));
      }
    } catch {}
  }

  /** Downloads WeSpeaker ResNet34-LM ONNX model on demand if not yet cached locally. */
  async ensureModel(onProgress = () => {}) {
    if (this.modelReady) return this.#modelPath;
    if (this.#downloading) return this.#downloading;

    this.#downloading = (async () => {
      fs.mkdirSync(this.#dir, { recursive: true });
      const tmp = `${this.#modelPath}.part`;
      onProgress("Baixando modelo local de Voice ID (~25 MB)...");
      const res = await fetch(MODEL_URL, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`Falha ao baixar modelo de Voice ID (HTTP ${res.status}).`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < MODEL_MIN_BYTES) throw new Error("Arquivo de modelo incompleto.");
      const sha256 = createHash("sha256").update(buf).digest("hex");
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, this.#modelPath);
      onProgress(`Modelo pronto (SHA-256 ${sha256.slice(0, 12)}…).`);
      return this.#modelPath;
    })().finally(() => {
      this.#downloading = null;
    });

    return this.#downloading;
  }

  #getExtractor() {
    if (this.#extractor) return this.#extractor;
    if (!this.modelReady) throw new Error("Modelo de Voice ID ainda não foi baixado.");
    this.#extractor = new sherpa.SpeakerEmbeddingExtractor({
      model: this.#modelPath,
      numThreads: 1,
      debug: 0,
      provider: "cpu",
    });
    return this.#extractor;
  }

  /** Extracts an L2-normalized speaker embedding from 16 kHz Int16 PCM Buffer or Float32Array. */
  embed(pcmOrFloat) {
    const samples = pcmOrFloat instanceof Float32Array ? pcmOrFloat : toFloat32(pcmOrFloat);
    const extractor = this.#getExtractor();
    const stream = extractor.createStream();
    stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
    stream.inputFinished();
    if (!extractor.isReady(stream)) throw new Error("Áudio curto demais para extrair a assinatura vocal.");
    const raw = extractor.compute(stream);
    return l2Normalize(raw);
  }

  /** Enrolls the owner's voice from 3 PCM recordings (each >= 1.2 s of speech). */
  async enroll(clips, onProgress) {
    if (!Array.isArray(clips) || clips.length < 3) {
      throw new Error("Grave as 3 frases para cadastrar sua voz.");
    }
    await this.ensureModel(onProgress);
    const embeddings = [];
    for (let i = 0; i < clips.length; i++) {
      const samples = clips[i] instanceof Float32Array ? clips[i] : toFloat32(clips[i]);
      const secs = activeSpeechSeconds(samples);
      if (secs < 1.0) throw new Error(`A gravação ${i + 1} ficou curta ou silenciosa demais. Fale mais perto do microfone.`);
      embeddings.push(this.embed(samples));
    }
    const dim = embeddings[0].length;
    const avg = new Float32Array(dim);
    for (const vec of embeddings) {
      for (let i = 0; i < dim; i++) avg[i] += vec[i] / embeddings.length;
    }
    this.#owner = l2Normalize(avg);
    fs.mkdirSync(this.#dir, { recursive: true });
    const tmp = `${this.#profilePath}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({ model: MODEL_NAME, dim, createdAt: new Date().toISOString(), embedding: [...this.#owner] }),
    );
    fs.renameSync(tmp, this.#profilePath);
    return this.status();
  }

  forget() {
    this.#owner = null;
    try {
      if (fs.existsSync(this.#profilePath)) fs.unlinkSync(this.#profilePath);
    } catch {}
    return this.status();
  }

  /**
   * Verifies whether a 16 kHz PCM utterance matches the enrolled owner.
   * Mirrors OpenUltron's security policy:
   * - Fail-open on clips < 0.8s during normal conversation (so short commands work)
   * - Fail-CLOSED on clips < 0.8s when a risky confirmation is pending!
   */
  verify(pcmBuffer, { threshold = 0.35, strict = false } = {}) {
    if (!this.enrolled || !this.modelReady) return { owner: true, skipped: true, score: 1 };
    if (!pcmBuffer || pcmBuffer.length < 3200) {
      return strict ? { owner: false, tooShort: true, score: 0 } : { owner: true, tooShort: true, score: 0 };
    }
    try {
      const samples = toFloat32(pcmBuffer);
      const speechSecs = activeSpeechSeconds(samples);
      if (speechSecs < MIN_SPEECH_S) {
        return strict ? { owner: false, tooShort: true, score: 0 } : { owner: true, tooShort: true, score: 0 };
      }
      const vec = this.embed(samples);
      const score = cosineSimilarity(vec, this.#owner);
      return { owner: score >= threshold, score: Number(score.toFixed(3)), speechSecs: Number(speechSecs.toFixed(2)) };
    } catch {
      return strict ? { owner: false, error: true, score: 0 } : { owner: true, error: true, score: 0 };
    }
  }
}
