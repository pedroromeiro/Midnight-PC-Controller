import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import { mock, test } from "node:test";
import { Speech, cleanForSpeech, takeSentences } from "../src/main/voice/speech.js";
import { BatchTurn } from "../src/main/voice/batch-turn.js";
import { encodeKeyword, isWakeWord, keywordLines, splitWakeWord } from "../src/main/voice/keywords.js";
import { LiveTurn } from "../src/main/voice/live-turn.js";
import { wholeSamples } from "../src/main/voice/tts.js";

class FakeSocket {
  static last;
  readyState = 1;
  sent = [];
  constructor() {
    FakeSocket.last = this;
  }
  send(data) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
  receive(message) {
    this.onmessage({ data: JSON.stringify(message) });
  }
}

const interim = (text) => ({ serverContent: { interimInputTranscription: { text } } });
const final = (text) => ({ serverContent: { inputTranscription: { text } } });

function startTurn(options = {}) {
  const turn = new LiveTurn({
    url: "ws://teste",
    setup: { setup: {} },
    wakeWord: "Midnight",
    pauseMs: 1100,
    WebSocketImpl: FakeSocket,
    ...options,
  });
  FakeSocket.last.onopen();
  return { turn, socket: FakeSocket.last };
}

const strip = (text, word = "Midnight") => splitWakeWord(text, word).text;

test("remove a palavra de ativação do começo do pedido", () => {
  assert.equal(strip("Midnight, abre o Chrome"), "abre o Chrome");
  assert.equal(strip("Ei, Mid Night! Que horas são?"), "Que horas são?");
  assert.equal(strip("Midnaight que horas são?"), "que horas são?");
  assert.equal(strip("Hey Midnight"), "");
  assert.equal(strip("Toca Midnight City"), "Toca Midnight City");
  assert.equal(strip("Que horas são?"), "Que horas são?");
  assert.equal(splitWakeWord("Midnight.", "Midnight").found, true);
  assert.equal(splitWakeWord("Eu já vi esse filme", "Jarvis").found, false);
  assert.equal(splitWakeWord("Já avisei o Jairo", "Jarvis").found, false);
  assert.equal(strip("Járvis, toca uma música", "Jarvis"), "toca uma música");
  assert.equal(strip("Já vi esse filme", "Jarvis"), "Já vi esse filme");
  assert.equal(strip("Sexta-feira, abre o e-mail", "Sexta-feira"), "abre o e-mail");
});

test("divide palavras como o modelo original", () => {
  const scores = JSON.parse(fs.readFileSync(new URL("../models/scores.json", import.meta.url)));
  // From the examples that come with the model.
  for (const [phrase, pieces] of [
    ["hello world", "▁HE LL O ▁WORLD"],
    ["Alexa", "▁A LE X A"],
    ["Merry Christmas", "▁ME R RY ▁ CH R IST MA S"],
  ]) {
    assert.equal(encodeKeyword(phrase, scores), pieces);
  }
  assert.match(keywordLines("Atená", scores), /^▁AT EN A @WAKE\n/);
  for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") assert.ok(letter in scores, letter);
  assert.deepEqual(["Jarvis", "Sexta-feira", "Oi", "R2D2", ""].map(isWakeWord), [true, true, false, false, false]);
});

test("envia o áudio guardado antes da conexão e termina após a pausa", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { turn, socket } = startTurn({ preroll: [Buffer.from([1, 0])] });
  turn.write(Buffer.from([2, 0]));
  assert.equal(socket.sent.length, 1);
  socket.receive({ setupComplete: {} });
  assert.equal(socket.sent.length, 3);

  const done = mock.fn();
  turn.on("done", done);
  socket.receive(interim("Midnight, abre"));
  socket.receive(final("Midnight, abre o Chrome."));
  t.mock.timers.tick(900);
  socket.receive(interim("E vai no YouTube"));
  t.mock.timers.tick(1200);
  assert.equal(done.mock.callCount(), 0, "não corta quem continuou falando");
  socket.receive(final("E vai no YouTube."));
  t.mock.timers.tick(1100);
  assert.deepEqual(done.mock.calls.map((call) => call.arguments), [["abre o Chrome. E vai no YouTube."]]);
});

test("só a palavra de ativação não encerra a escuta", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { turn, socket } = startTurn();
  socket.receive({ setupComplete: {} });
  const done = mock.fn();
  turn.on("done", done);
  socket.receive(final("Midnight."));
  t.mock.timers.tick(3000);
  assert.equal(done.mock.callCount(), 0);
  socket.receive(final("Que horas são?"));
  t.mock.timers.tick(1100);
  assert.deepEqual(done.mock.calls[0].arguments, ["Que horas são?"]);
});

test("cancelar descarta o que foi ouvido", () => {
  const { turn, socket } = startTurn();
  socket.receive({ setupComplete: {} });
  socket.receive(interim("apaga tudo"));
  const done = mock.fn();
  turn.on("done", done);
  turn.cancel();
  assert.deepEqual(done.mock.calls[0].arguments, [""]);
});

test("avisa quando a conexão cai sem ter ouvido nada", () => {
  const { turn, socket } = startTurn();
  const failed = mock.fn();
  turn.on("failed", failed);
  socket.onclose({ code: 1008, reason: "chave inválida" });
  assert.match(failed.mock.calls[0].arguments[0], /chave inválida/);
});

// Each block lasts 100 ms: 1 is speech, 0 is silence.
const block = (speech) => Buffer.alloc(3200, speech);
function startBatch(replies, options = {}) {
  const transcribe = mock.fn(async () => {
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  });
  const turn = new BatchTurn({
    transcribe,
    hasSpeech: (chunk) => chunk[0] === 1,
    wakeWord: "Midnight",
    pauseMs: 1000,
    ...options,
  });
  const done = mock.fn();
  const failed = mock.fn();
  turn.on("done", done);
  turn.on("failed", failed);
  const say = (speech, blocks) => Array.from({ length: blocks }, () => turn.write(block(speech)));
  return { turn, transcribe, done, failed, say };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("grava até a pausa e só então transcreve", async () => {
  const { transcribe, done, say } = startBatch(["Midnight, abre o Chrome."], { preroll: [block(1)] });
  say(1, 5);
  say(0, 9);
  say(1, 3);
  say(0, 9);
  assert.equal(transcribe.mock.callCount(), 0, "não corta quem continuou falando");
  say(0, 1);
  await settle();
  const [wav] = transcribe.mock.calls[0].arguments;
  assert.equal(wav.toString("latin1", 0, 4), "RIFF");
  assert.equal(wav.length, 44 + 28 * 3200);
  assert.deepEqual(done.mock.calls.map((call) => call.arguments), [["abre o Chrome."]]);
});

test("continua ouvindo depois de só a palavra de ativação", async () => {
  const { done, say } = startBatch(["Midnight.", "Que horas são?"]);
  say(1, 4);
  say(0, 10);
  await settle();
  assert.equal(done.mock.callCount(), 0);
  say(1, 4);
  say(0, 10);
  await settle();
  assert.deepEqual(done.mock.calls[0].arguments, ["Que horas são?"]);
});

test("não envia silêncio para transcrever", () => {
  const { transcribe, done, say } = startBatch([]);
  say(0, 80);
  assert.equal(transcribe.mock.callCount(), 0);
  assert.deepEqual(done.mock.calls[0].arguments, [""]);
});

test("avisa quando o serviço de transcrição falha", async () => {
  const { done, failed, say } = startBatch([new Error("Groq recusou a chave.")]);
  say(1, 4);
  say(0, 10);
  await settle();
  assert.deepEqual(failed.mock.calls[0].arguments, ["Groq recusou a chave."]);
  assert.equal(done.mock.callCount(), 0);
});

test("limpa marcações antes de falar", () => {
  assert.equal(
    cleanForSpeech("## Pronto\n- Abri o **Chrome** em [YouTube](https://youtube.com/x) 🎉\n```js\nx()\n```"),
    "Pronto Abri o Chrome em YouTube",
  );
  assert.equal(cleanForSpeech("Veja https://www.exemplo.com.br/a/b?c=1 agora"), "Veja exemplo.com.br agora");
});

test("separa frases sem quebrar números", () => {
  assert.deepEqual(takeSentences("São 3.5 graus. Leve um casaco! Se"), {
    sentences: ["São 3.5 graus. ", "Leve um casaco! "],
    rest: "Se",
  });
});

async function* stream(...parts) {
  yield* parts;
}
const collect = async (chunks) => {
  const parts = [];
  for await (const chunk of wholeSamples(chunks)) parts.push(chunk);
  return parts;
};

test("não parte amostras de áudio ao meio e descarta cabeçalhos WAV", async () => {
  const pcm = Buffer.from(Array.from({ length: 20 }, (_, i) => i));
  const raw = await collect(stream(pcm.subarray(0, 13), pcm.subarray(13)));
  assert.ok(raw.every((chunk) => chunk.length % 2 === 0));
  assert.deepEqual(Buffer.concat(raw), pcm);

  const header = Buffer.concat([
    Buffer.from("RIFF\0\0\0\0WAVEfmt \x10\0\0\0"),
    Buffer.alloc(16),
    Buffer.from("LIST\x04\0\0\0abcddata\x14\0\0\0"),
  ]);
  const wav = Buffer.concat([header, pcm]);
  assert.deepEqual(Buffer.concat(await collect(stream(wav.subarray(0, 30), wav.subarray(30, 50), wav.subarray(50)))), pcm);
});

test("fala frase por frase e fica ativo até o som acabar", async () => {
  const spoken = [];
  const speech = new Speech({
    synthesize: (text) => {
      spoken.push(text);
      return stream(Buffer.from([1, 2]));
    },
  });
  const chunks = [];
  speech.on("audio", (chunk) => chunks.push([...chunk]));
  speech.feed("a", "Abri o Chrome. Agora vou");
  speech.feed("a", " pesquisar");
  speech.finish("a");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(spoken, ["Abri o Chrome.", "Agora vou pesquisar"]);
  assert.deepEqual(chunks, [[1, 2], [1, 2]]);
  assert.equal(speech.active, true);
  speech.drained();
  assert.equal(speech.active, false);
});

test("usa a voz do Windows se o serviço falhar, e reclama uma vez só", async () => {
  const speech = new Speech({
    synthesize: () => {
      throw new Error("Falta a chave de Fish Audio.");
    },
  });
  const problem = mock.fn();
  const fallback = mock.fn();
  speech.on("problem", problem);
  speech.on("fallback", fallback);
  speech.say("Olá.");
  speech.say("Tudo bem?");
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(fallback.mock.calls.map((call) => call.arguments[0]), ["Olá.", "Tudo bem?"]);
  assert.equal(problem.mock.callCount(), 1);
});

test("parar a fala limpa a fila", async () => {
  const synthesize = mock.fn((text, signal) =>
    (async function* () {
      await once(signal, "abort");
      throw new Error("abort");
    })(),
  );
  const speech = new Speech({ synthesize });
  speech.say("Uma.");
  speech.say("Duas.");
  speech.stop();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(synthesize.mock.callCount(), 1);
  assert.equal(speech.active, false);
});
