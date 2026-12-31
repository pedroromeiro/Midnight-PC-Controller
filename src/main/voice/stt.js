// Services that turn speech into text. `transcribe` receives a WAV recording
// (16 kHz mono) and returns the text. Gemini Live has its own, faster path.

import { askJson } from "../http.js";
import { findProvider } from "../ai.js";
import { missingFor } from "./tts.js";
import { BatchTurn } from "./batch-turn.js";
import { LiveTurn, buildLiveSetup, buildLiveUrl } from "./live-turn.js";

const bearer = (key) => (key ? { authorization: `Bearer ${key}` } : {});
const base = (language) => language.split("-")[0];

function form(audioField, wav, fields, { audioLast = false } = {}) {
  const body = new FormData();
  const audio = () => body.append(audioField, new Blob([wav], { type: "audio/wav" }), "fala.wav");
  if (!audioLast) audio();
  for (const [name, value] of Object.entries(fields)) body.append(name, value);
  if (audioLast) audio();
  return body;
}

const upload = (name, url, headers, body, signal) => askJson(name, url, { method: "POST", headers, body, signal });

export const STT_PROVIDERS = [
  {
    id: "gemini-live",
    name: "Google Gemini ao vivo (mais rápido)",
    key: "google",
    keyPage: "https://aistudio.google.com/apikey",
    models: ["gemini-transcribe-live-1"],
  },
  {
    id: "google",
    name: "Google Gemini",
    key: "google",
    keyPage: "https://aistudio.google.com/apikey",
    models: ["gemini-transcribe-1"],
    async transcribe({ key, model, wav, language, signal }) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const body = JSON.stringify({
        contents: [{ parts: [{ inlineData: { mimeType: "audio/wav", data: wav.toString("base64") } }] }],
        generationConfig: { audioTranscriptionConfig: { languageCodes: [language] } },
      });
      const headers = { "x-goog-api-key": key, "content-type": "application/json" };
      const reply = await upload("Google Gemini", url, headers, body, signal);
      const parts = reply.candidates?.[0]?.content?.parts ?? [];
      return parts.map((part) => part.text ?? part.audioTranscription?.text ?? "").join("");
    },
  },
  {
    id: "openai",
    name: "OpenAI",
    key: "openai",
    keyPage: "https://platform.openai.com/api-keys",
    models: ["gpt-transcribe"],
    async transcribe({ key, model, wav, language, signal }) {
      const body = form("file", wav, { model, "languages[]": base(language) });
      return (await upload("OpenAI", "https://api.openai.com/v1/audio/transcriptions", bearer(key), body, signal)).text;
    },
  },
  {
    id: "groq",
    name: "Groq",
    key: "groq",
    keyPage: "https://console.groq.com/keys",
    models: ["whisper-large-v3-turbo", "whisper-large-v3"],
    async transcribe({ key, model, wav, language, signal }) {
      const body = form("file", wav, { model, language: base(language) });
      return (await upload("Groq", "https://api.groq.com/openai/v1/audio/transcriptions", bearer(key), body, signal)).text;
    },
  },
  {
    id: "deepgram",
    name: "Deepgram",
    key: "deepgram",
    keyPage: "https://console.deepgram.com",
    models: ["nova-3", "nova-2"],
    async transcribe({ key, model, wav, language, signal }) {
      const query = new URLSearchParams({ model, language, smart_format: "true" });
      const headers = { authorization: `Token ${key}`, "content-type": "audio/wav" };
      const reply = await upload("Deepgram", `https://api.deepgram.com/v1/listen?${query}`, headers, wav, signal);
      return reply.results?.channels?.[0]?.alternatives?.[0]?.transcript;
    },
  },
  {
    id: "elevenlabs",
    name: "ElevenLabs Scribe",
    key: "elevenlabs",
    keyPage: "https://elevenlabs.io/app/settings/api-keys",
    models: ["scribe_v3", "scribe_v2"],
    async transcribe({ key, model, wav, language, signal }) {
      const body = form("file", wav, { model_id: model, language_code: base(language), tag_audio_events: "false" });
      return (await upload("ElevenLabs", "https://api.elevenlabs.io/v1/speech-to-text", { "xi-api-key": key }, body, signal)).text;
    },
  },
  {
    id: "assemblyai",
    name: "AssemblyAI",
    key: "assemblyai",
    keyPage: "https://www.assemblyai.com/app/api-keys",
    models: ["universal-3-6-pro"],
    async transcribe({ key, model, wav, language, signal }) {
      const config = new Blob([JSON.stringify({ language_codes: [base(language)] })], { type: "application/json" });
      const body = form("audio", wav, { config }, { audioLast: true });
      const headers = { authorization: key, "x-aai-model": model };
      return (await upload("AssemblyAI", "https://sync.assemblyai.com/v1/transcribe", headers, body, signal)).text;
    },
  },
  {
    id: "mistral",
    name: "Mistral Voxtral",
    key: "mistral",
    keyPage: "https://console.mistral.ai/api-keys",
    models: ["voxtral-mini-transcribe-3-1", "voxtral-small-transcribe-3-1"],
    async transcribe({ key, model, wav, language, signal }) {
      const body = form("file", wav, { model, language: base(language) });
      return (await upload("Mistral", "https://api.mistral.ai/v1/audio/transcriptions", bearer(key), body, signal)).text;
    },
  },
  {
    id: "azure",
    name: "Microsoft Azure",
    key: "azure",
    keyPage: "https://portal.azure.com",
    fields: ["region"],
    models: [],
    async transcribe({ key, region, wav, language, signal }) {
      const url = `https://${region}.api.cognitive.microsoft.com/speechtotext/transcriptions:transcribe?api-version=2025-10-15`;
      const body = form("audio", wav, { definition: JSON.stringify({ locales: [language] }) });
      const reply = await upload("Azure", url, { "ocp-apim-subscription-key": key }, body, signal);
      return reply.combinedPhrases?.[0]?.text;
    },
  },
  {
    id: "google-cloud",
    name: "Google Cloud Speech-to-Text",
    key: "google-cloud",
    keyPage: "https://console.cloud.google.com/apis/credentials",
    models: ["latest_long", "latest_short"],
    async transcribe({ key, model, wav, language, signal }) {
      const body = JSON.stringify({
        config: {
          encoding: "LINEAR16",
          sampleRateHertz: 16000,
          languageCode: language,
          model,
          enableAutomaticPunctuation: true,
        },
        audio: { content: wav.toString("base64") },
      });
      const headers = { "x-goog-api-key": key, "content-type": "application/json" };
      const reply = await upload("Google Cloud", "https://speech.googleapis.com/v1/speech:recognize", headers, body, signal);
      return (reply.results ?? []).map((result) => result.alternatives?.[0]?.transcript ?? "").join(" ");
    },
  },
  {
    id: "cartesia",
    name: "Cartesia",
    key: "cartesia",
    keyPage: "https://play.cartesia.ai/keys",
    models: ["ink-whisper"],
    async transcribe({ key, model, wav, language, signal }) {
      const headers = { ...bearer(key), "cartesia-version": "2026-08-14" };
      const body = form("file", wav, { model, language: base(language) });
      return (await upload("Cartesia", "https://api.cartesia.ai/stt", headers, body, signal)).text;
    },
  },
  {
    id: "fish",
    name: "Fish Audio",
    key: "fish",
    keyPage: "https://fish.audio/app/api-keys",
    models: ["transcribe-2-pro"],
    async transcribe({ key, model, wav, language, signal }) {
      const body = form("audio", wav, { language, diarize: "false", tag_audio_events: "false" });
      return (await upload("Fish Audio", "https://api.fish.audio/v1/asr", { ...bearer(key), model }, body, signal)).text;
    },
  },
  {
    id: "custom",
    name: "Outro, compatível com OpenAI",
    key: "custom-stt",
    keyOptional: true,
    fields: ["baseURL"],
    models: ["whisper-1"],
    async transcribe({ key, baseURL, model, wav, language, signal }) {
      const body = form("file", wav, { model, language: base(language) });
      return (await upload("A transcrição", `${baseURL}/audio/transcriptions`, bearer(key), body, signal)).text;
    },
  },
];

export function sttOptions(settings) {
  const provider = findProvider(STT_PROVIDERS, settings.get("stt.provider"));
  const option = (name) => settings.get(`stt.${provider.id}.${name}`).trim();
  return {
    provider,
    key: provider.key ? settings.key(provider.key) : null,
    model: option("model") || provider.models[0] || "",
    baseURL: option("baseURL").replace(/\/+$/, ""),
    region: option("region").toLowerCase(),
    language: settings.get("stt.language"),
  };
}

export function createTurn(settings, { preroll, createSpeechDetector }) {
  const options = sttOptions(settings);
  const missing = missingFor(options);
  if (missing) throw new Error(`Não consigo transcrever a sua voz. ${missing}`);
  const common = { preroll, wakeWord: settings.get("wake.word"), pauseMs: settings.get("listen.pause") * 1000 };
  if (options.provider.id === "gemini-live") {
    return new LiveTurn({
      ...common,
      url: buildLiveUrl(options.key),
      setup: buildLiveSetup(options.model, options.language),
    });
  }
  return new BatchTurn({
    ...common,
    hasSpeech: createSpeechDetector(),
    transcribe: async (wav, signal) => (await options.provider.transcribe({ ...options, wav, signal })) ?? "",
  });
}

/** Sends a known recording through the chosen service and returns what it understood. */
export function tryTranscription(settings, pcm, createSpeechDetector) {
  return new Promise((resolve, reject) => {
    const turn = createTurn(settings, { preroll: [], createSpeechDetector });
    turn.once("done", (text) => (text ? resolve(text) : reject(new Error("O serviço respondeu, mas não entendeu a gravação de teste."))));
    turn.once("failed", (message) => reject(new Error(message)));
    for (let i = 0; i < pcm.length; i += 2560) turn.write(pcm.subarray(i, i + 2560));
    turn.finish();
  });
}
