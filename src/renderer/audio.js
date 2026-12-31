const MIC_RATE = 16000;
const SPEECH_RATE = 24000;
const LEAD_S = 0.06;

/** The analyser gives the level; close() releases the device. */
export async function openMicrophone({ deviceId, cleanup }, onBlock) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      channelCount: 1,
      // Always on, or the assistant would hear itself through the speakers.
      echoCancellation: true,
      noiseSuppression: cleanup,
      autoGainControl: cleanup,
    },
  });
  const context = new AudioContext({ sampleRate: MIC_RATE });
  await context.audioWorklet.addModule("microphone-worklet.js");
  const source = context.createMediaStreamSource(stream);
  const worklet = new AudioWorkletNode(context, "microphone", { numberOfOutputs: 0 });
  worklet.port.onmessage = ({ data }) => onBlock(data);
  const analyser = context.createAnalyser();
  analyser.fftSize = 256;
  source.connect(worklet);
  source.connect(analyser);
  const [track] = stream.getAudioTracks();
  return {
    analyser,
    track,
    close() {
      track.onended = null;
      track.stop();
      void context.close();
    },
  };
}

export class Player {
  #context = new AudioContext({ sampleRate: SPEECH_RATE });
  #sources = new Set();
  #nextStart = 0;
  #speaking = 0;
  #gain;

  constructor(onDrained) {
    this.onDrained = onDrained;
    this.analyser = this.#context.createAnalyser();
    this.analyser.fftSize = 256;
    this.#gain = this.#context.createGain();
    this.analyser.connect(this.#gain).connect(this.#context.destination);
  }

  set volume(value) {
    this.#gain.gain.value = value;
  }

  /** An empty id is the default device. */
  setOutput(deviceId) {
    return this.#context.setSinkId(deviceId);
  }

  play(chunk) {
    const bytes = new Uint8Array(chunk);
    const samples = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
    const buffer = this.#context.createBuffer(1, samples.length, SPEECH_RATE);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;
    const source = this.#context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser);
    this.#nextStart = Math.max(this.#nextStart, this.#context.currentTime + LEAD_S);
    source.start(this.#nextStart);
    this.#nextStart += buffer.duration;
    this.#sources.add(source);
    source.onended = () => {
      this.#sources.delete(source);
      this.#checkDrained();
    };
  }

  /** Voice of Windows. It always uses the default output device. */
  speak(text, { voice, speed }) {
    const utterance = new SpeechSynthesisUtterance(text);
    const voices = speechSynthesis.getVoices();
    utterance.voice =
      voices.find(({ voiceURI }) => voiceURI === voice) ?? voices.find(({ lang }) => lang === "pt-BR") ?? null;
    utterance.lang = utterance.voice?.lang ?? "pt-BR";
    utterance.rate = speed;
    utterance.volume = this.#gain.gain.value;
    this.#speaking++;
    utterance.onend = utterance.onerror = () => {
      this.#speaking--;
      this.#checkDrained();
    };
    speechSynthesis.speak(utterance);
  }

  silence() {
    for (const source of this.#sources) {
      source.onended = null;
      source.stop();
    }
    this.#sources.clear();
    this.#nextStart = 0;
    speechSynthesis.cancel();
  }

  chime(rising) {
    const now = this.#context.currentTime;
    const notes = rising ? [587, 880] : [880, 587];
    notes.forEach((frequency, index) => {
      const oscillator = this.#context.createOscillator();
      const gain = this.#context.createGain();
      const start = now + index * 0.09;
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.07, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.32);
      oscillator.connect(gain).connect(this.#gain);
      oscillator.start(start);
      oscillator.stop(start + 0.34);
    });
  }

  #checkDrained() {
    if (!this.#sources.size && !this.#speaking) this.onDrained();
  }
}

export function readLevel(analyser) {
  if (!analyser) return 0;
  const samples = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(samples);
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.min(1, Math.sqrt(sum / samples.length) * 5);
}
