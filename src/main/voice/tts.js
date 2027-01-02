// Services that turn text into speech. `speak` yields 16-bit mono PCM at
// 24 kHz. `voices` lists what the account can use; `defaults` works without it.

import { ask, askJson, parseEventStream } from "../http.js";
import { findProvider } from "../ai.js";
import { applyMetallic } from "./fx.js";

export const SPEECH_RATE = 24000;

const JSON_TYPE = { "content-type": "application/json" };
const bearer = (key) => (key ? { authorization: `Bearer ${key}` } : {});
const base = (language) => language.split("-")[0];
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const post = (name, url, headers, body, signal) =>
  ask(name, url, { method: "POST", headers: { ...JSON_TYPE, ...headers }, body: JSON.stringify(body), signal });
const fixed = (...names) => names.map((name) => ({ id: name.toLowerCase(), name }));

const CARTESIA = (key) => ({ ...bearer(key), "cartesia-version": "2026-08-14" });
const FLUX = "Bianca Claudia Marcia Mariana Marta Bruno Leandro Mateus Miguel Renato Roberto Rodrigo".split(" ");

export const TTS_PROVIDERS = [
  { id: "windows", name: "Voz do Windows (grátis)", keyOptional: true, models: [] },
  {
    id: "fish",
    name: "Fish Audio",
    key: "fish",
    keyPage: "https://fish.audio/app/api-keys",
    models: ["s2-pro", "s2.1-pro", "s3-pro"],
    defaults: [{ id: "78d40157e19a43ebb725f09fc6125585", name: "Jarvis" }],
    async voices({ key }) {
      const url = "https://api.fish.audio/model?self=true&page_size=100";
      const { items } = await askJson("Fish Audio", url, { headers: bearer(key) });
      return items.map((voice) => ({ id: voice._id, name: voice.title }));
    },
    async *speak({ key, model, voice, text, speed, language, signal }) {
      const body = {
        text,
        reference_id: voice,
        language,
        format: "pcm",
        sample_rate: SPEECH_RATE,
        latency: "low",
        prosody: { speed },
      };
      yield* (await post("Fish Audio", "https://api.fish.audio/v1/tts", { ...bearer(key), model }, body, signal)).body;
    },
  },
  {
    id: "elevenlabs",
    name: "ElevenLabs",
    key: "elevenlabs",
    keyPage: "https://elevenlabs.io/app/settings/api-keys",
    models: ["eleven_flash_v2_5", "eleven_multilingual_v2", "eleven_v3"],
    defaults: [
      { id: "33B4UnXyTNbgLmdEDh5P", name: "Keren" },
      { id: "CstacWqMhJQlnfLPxRG4", name: "Will" },
    ],
    async voices({ key }) {
      const url = "https://api.elevenlabs.io/v2/voices?page_size=100";
      const { voices } = await askJson("ElevenLabs", url, { headers: { "xi-api-key": key } });
      return voices.map((voice) => ({ id: voice.voice_id, name: voice.name }));
    },
    async *speak({ key, model, voice, text, speed, language, signal }) {
      const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}/stream?output_format=pcm_24000`;
      const body = {
        text,
        model_id: model,
        ...(model.includes("multilingual_v2") ? {} : { language_code: base(language) }),
        ...(model.includes("v3") ? {} : { voice_settings: { speed: clamp(speed, 0.7, 1.2) } }),
      };
      yield* (await post("ElevenLabs", url, { "xi-api-key": key }, body, signal)).body;
    },
  },
  {
    id: "openai",
    name: "OpenAI",
    key: "openai",
    keyPage: "https://platform.openai.com/api-keys",
    models: ["gpt-audio-1.5"],
    defaults: fixed("Marin", "Cedar", "Coral", "Nova", "Sage", "Shimmer", "Alloy", "Ash", "Ballad", "Echo", "Fable", "Onyx", "Verse"),
    // OpenAI retires its dedicated speech endpoint on January 6, 2027.
    async *speak({ key, model, voice, text, signal }) {
      const body = {
        model,
        modalities: ["text", "audio"],
        audio: { voice, format: "pcm16" },
        stream: true,
        messages: [
          { role: "system", content: "Leia em voz alta exatamente o texto do usuário, sem responder, mudar nem acrescentar nada." },
          { role: "user", content: text },
        ],
      };
      const response = await post("OpenAI", "https://api.openai.com/v1/chat/completions", bearer(key), body, signal);
      for await (const event of parseEventStream(response.body)) {
        const data = event.choices?.[0]?.delta?.audio?.data;
        if (data) yield Buffer.from(data, "base64");
      }
    },
  },
  {
    id: "google",
    name: "Google Gemini",
    key: "google",
    keyPage: "https://aistudio.google.com/apikey",
    models: ["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"],
    defaults: ["Kore", "Puck", "Charon", "Aoede", "Fenrir", "Leda", "Orus", "Zephyr"].map((id) => ({ id, name: id })),
    async voices({ key, language }) {
      const url = `https://generativelanguage.googleapis.com/v1beta/voices?language_code=${encodeURIComponent(language)}`;
      const { voices } = await askJson("Google Gemini", url, { headers: { "x-goog-api-key": key } });
      return voices.map((voice) => ({ id: voice.id, name: voice.display_name }));
    },
    async *speak({ key, model, voice, text, signal }) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`;
      const body = {
        contents: [{ role: "user", parts: [{ text }] }],
        generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { voice } } },
      };
      const response = await post("Google Gemini", url, { "x-goog-api-key": key }, body, signal);
      for await (const event of parseEventStream(response.body)) {
        for (const part of event.candidates?.[0]?.content?.parts ?? []) {
          if (part.inlineData) yield Buffer.from(part.inlineData.data, "base64");
        }
      }
    },
  },
  {
    id: "google-cloud",
    name: "Google Cloud Text-to-Speech",
    key: "google-cloud",
    keyPage: "https://console.cloud.google.com/apis/credentials",
    models: [],
    defaults: ["pt-BR-Chirp3-HD-Kore", "pt-BR-Neural2-A", "pt-BR-Neural2-B"].map((id) => ({ id, name: id })),
    async voices({ key, language }) {
      const url = `https://texttospeech.googleapis.com/v1/voices?languageCode=${encodeURIComponent(language)}`;
      const { voices = [] } = await askJson("Google Cloud", url, { headers: { "x-goog-api-key": key } });
      return voices.map((voice) => ({ id: voice.name, name: voice.name }));
    },
    async *speak({ key, voice, text, speed, signal }) {
      const body = {
        input: { text },
        voice: { languageCode: voice.split("-").slice(0, 2).join("-"), name: voice },
        audioConfig: { audioEncoding: "PCM", sampleRateHertz: SPEECH_RATE, speakingRate: speed },
      };
      const url = "https://texttospeech.googleapis.com/v1/text:synthesize";
      const response = await post("Google Cloud", url, { "x-goog-api-key": key }, body, signal);
      yield Buffer.from((await response.json()).audioContent, "base64");
    },
  },
  {
    id: "azure",
    name: "Microsoft Azure",
    key: "azure",
    keyPage: "https://portal.azure.com",
    fields: ["region"],
    models: [],
    defaults: [
      { id: "pt-BR-FranciscaNeural", name: "Francisca" },
      { id: "pt-BR-AntonioNeural", name: "Antônio" },
    ],
    async voices({ key, region, language }) {
      const url = `https://${region}.tts.speech.microsoft.com/cognitiveservices/voices/list`;
      const voices = await askJson("Azure", url, { headers: { "ocp-apim-subscription-key": key } });
      return voices
        .filter((voice) => voice.Locale === language)
        .map((voice) => ({ id: voice.ShortName, name: voice.LocalName ?? voice.DisplayName }));
    },
    async *speak({ key, region, voice, text, speed, language, signal }) {
      const escape = (value) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
      const response = await ask("Azure", `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
        method: "POST",
        signal,
        headers: {
          "ocp-apim-subscription-key": key,
          "content-type": "application/ssml+xml",
          "x-microsoft-outputformat": "raw-24khz-16bit-mono-pcm",
          "user-agent": "midnight-apx",
        },
        body: `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${escape(language)}"><voice name="${escape(voice)}"><prosody rate="${speed}">${escape(text)}</prosody></voice></speak>`,
      });
      yield* response.body;
    },
  },
  {
    id: "deepgram",
    name: "Deepgram",
    key: "deepgram",
    keyPage: "https://console.deepgram.com",
    models: [],
    defaults: FLUX.map((name) => ({ id: `flux-${name.toLowerCase()}-pt`, name })),
    async *speak({ key, voice, text, speed, signal }) {
      const query = new URLSearchParams({
        model: voice,
        encoding: "linear16",
        sample_rate: SPEECH_RATE,
        container: "none",
        speed: (Math.round(clamp(speed, 0.85, 1.15) * 20) / 20).toFixed(2),
      });
      const url = `https://api.deepgram.com/v2/speak?${query}`;
      yield* (await post("Deepgram", url, { authorization: `Token ${key}` }, { text }, signal)).body;
    },
  },
  {
    id: "cartesia",
    name: "Cartesia",
    key: "cartesia",
    keyPage: "https://play.cartesia.ai/keys",
    models: ["sonic-3.6", "sonic-3.5", "sonic-3"],
    defaults: [],
    async voices({ key, language }) {
      const url = `https://api.cartesia.ai/voices?language=${encodeURIComponent(language)}&limit=100`;
      const { data } = await askJson("Cartesia", url, { headers: CARTESIA(key) });
      return data.map((voice) => ({ id: voice.id, name: voice.name }));
    },
    async *speak({ key, model, voice, text, speed, language, signal }) {
      const body = {
        model_id: model,
        transcript: text,
        voice,
        language: base(language),
        output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: SPEECH_RATE },
        generation_config: { speed: clamp(speed, 0.6, 1.5) },
      };
      yield* (await post("Cartesia", "https://api.cartesia.ai/tts/bytes", CARTESIA(key), body, signal)).body;
    },
  },
  {
    id: "mistral",
    name: "Mistral",
    key: "mistral",
    keyPage: "https://console.mistral.ai/api-keys",
    models: ["voxtral-mini-tts-3-1", "voxtral-mini-tts-3-0"],
    defaults: [{ id: "voice_480", name: "Gabriela" }],
    async *speak({ key, model, voice, text, language, signal }) {
      const body = { model, input: text, voice_id: voice, language: base(language), response_format: "wav", stream: false };
      const response = await post("Mistral", "https://api.mistral.ai/v1/audio/speech", bearer(key), body, signal);
      yield Buffer.from((await response.json()).audio_data, "base64");
    },
  },
  {
    id: "minimax",
    name: "MiniMax",
    key: "minimax",
    keyPage: "https://platform.minimax.io/user-center/basic-information/interface-key",
    models: ["speech-2.8-turbo", "speech-2.8-hd", "speech-2.6-turbo", "speech-2.6-hd"],
    defaults: ["ConfidentWoman", "Narrator", "ThoughtfulMan", "SereneWoman"].map((name) => ({
      id: `Portuguese_${name}`,
      name: name.replace(/(?<=[a-z])(?=[A-Z])/g, " "),
    })),
    async *speak({ key, model, voice, text, speed, signal }) {
      const body = {
        model,
        text,
        stream: true,
        stream_options: { exclude_aggregated_audio: true },
        voice_setting: { voice_id: voice, speed },
        audio_setting: { format: "pcm", sample_rate: SPEECH_RATE, channel: 1 },
      };
      const response = await post("MiniMax", "https://api.minimax.io/v1/t2a_v2", bearer(key), body, signal);
      // Errors come with status 200, as plain JSON instead of events.
      if (!/event-stream/.test(response.headers.get("content-type") ?? "")) throw miniMaxError(await response.json());
      for await (const event of parseEventStream(response.body)) {
        if (event.base_resp?.status_code) throw miniMaxError(event);
        if (event.data?.audio) yield Buffer.from(event.data.audio, "hex");
      }
    },
  },
  {
    id: "inworld",
    name: "Inworld",
    key: "inworld",
    keyPage: "https://platform.inworld.ai",
    models: ["inworld-tts-2-flash", "inworld-tts-2"],
    defaults: [],
    async voices({ key, language }) {
      const query = new URLSearchParams({ pageSize: "100", filter: `lang_code="${base(language)}"` });
      const url = `https://api.inworld.ai/voices/v1/voices?${query}`;
      const { voices = [] } = await askJson("Inworld", url, { headers: { authorization: `Basic ${key}` } });
      return voices.map((voice) => ({ id: voice.voiceId, name: voice.displayName }));
    },
    async *speak({ key, model, voice, text, speed, signal }) {
      const body = { model, voice, input: text, response_format: "pcm", speed: clamp(speed, 0.5, 1.5) };
      const url = "https://api.inworld.ai/v1/audio/speech";
      yield* (await post("Inworld", url, { authorization: `Basic ${key}` }, body, signal)).body;
    },
  },
  {
    id: "custom",
    name: "Outro, compatível com OpenAI",
    key: "custom-tts",
    keyOptional: true,
    fields: ["baseURL"],
    models: ["tts-1"],
    defaults: [{ id: "alloy", name: "alloy" }],
    async *speak({ key, baseURL, model, voice, text, speed, signal }) {
      const body = { model, voice, input: text, response_format: "pcm", speed };
      yield* (await post("A voz", `${baseURL}/audio/speech`, bearer(key), body, signal)).body;
    },
  },
];

function miniMaxError(reply) {
  const { status_code: code, status_msg: message } = reply.base_resp ?? {};
  return new Error([1004, 2049].includes(code) ? "MiniMax recusou a chave." : `MiniMax: ${message ?? "resposta inesperada"}`);
}

export function ttsOptions(settings) {
  const provider = findProvider(TTS_PROVIDERS, settings.get("tts.provider"));
  const option = (name) => settings.get(`tts.${provider.id}.${name}`).trim();
  return {
    provider,
    key: provider.key ? settings.key(provider.key) : null,
    model: option("model") || provider.models[0] || "",
    voice: option("voice") || provider.defaults?.[0]?.id || "",
    baseURL: option("baseURL").replace(/\/+$/, ""),
    region: option("region").toLowerCase(),
    language: settings.get("stt.language"),
    speed: settings.get("tts.speed"),
  };
}

export function missingFor(options) {
  const { provider } = options;
  if (!provider.keyOptional && !options.key) return `Falta a chave de ${provider.name}.`;
  if (provider.fields?.includes("region") && !/^[a-z0-9-]+$/.test(options.region)) return "Falta a região, como brazilsouth.";
  if (provider.fields?.includes("baseURL") && !/^https?:\/\//.test(options.baseURL)) return "Falta o endereço do serviço.";
  return null;
}

/** Voices to choose from. Services without a default start with the first voice of the account. */
export async function listVoices(settings) {
  const options = ttsOptions(settings);
  const { provider } = options;
  const defaults = provider.defaults ?? [];
  let voices = defaults;
  let problem = missingFor(options);
  if (!problem && provider.voices) {
    try {
      const found = await provider.voices(options);
      const known = new Set(found.map((voice) => voice.id));
      voices = [...found, ...defaults.filter((voice) => !known.has(voice.id))];
    } catch (err) {
      problem = err.message;
    }
  }
  if (!options.voice && voices.length) settings.set(`tts.${provider.id}.voice`, voices[0].id);
  return { voices, current: options.voice || voices[0]?.id || "", problem };
}

/** Returns null when the voice of Windows should be used. */
export function synthesize(settings, text, signal) {
  const options = ttsOptions(settings);
  if (options.provider.id === "windows") return null;
  const missing = missingFor(options) ?? (options.voice ? null : "Escolha uma voz nas configurações.");
  if (missing) throw new Error(missing);
  const raw = wholeSamples(options.provider.speak({ ...options, text, signal }));
  return settings.get("tts.metallic") ? applyMetallic(raw, 1) : raw;
}

// Samples can be split between network chunks, and some services add a WAV
// header even when asked not to.
export async function* wholeSamples(chunks) {
  let pending = Buffer.alloc(0);
  let started = false;
  for await (const chunk of chunks) {
    pending = Buffer.concat([pending, chunk]);
    if (!started) {
      if (pending.length < 12) continue;
      if (pending.toString("latin1", 0, 4) === "RIFF") {
        const start = findWavData(pending);
        if (start === null) continue;
        pending = pending.subarray(start);
      }
      started = true;
    }
    const usable = pending.length - (pending.length % 2);
    if (!usable) continue;
    yield pending.subarray(0, usable);
    pending = pending.subarray(usable);
  }
}

function findWavData(buffer) {
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    if (buffer.toString("latin1", offset, offset + 4) === "data") return offset + 8;
    offset += 8 + buffer.readUInt32LE(offset + 4);
  }
  return null;
}
