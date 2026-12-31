import assert from "node:assert/strict";
import { once } from "node:events";
import { mock, test } from "node:test";
import { Speech, cleanForSpeech, takeSentences } from "../src/main/voice/speech.js";
import { Turn, stripWakeWord } from "../src/main/voice/transcriber.js";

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
  const turn = new Turn({ url: "ws://teste", setup: { setup: {} }, WebSocketImpl: FakeSocket, ...options });
  FakeSocket.last.onopen();
  return { turn, socket: FakeSocket.last };
}

test("remove a palavra de ativação do começo do pedido", () => {
  assert.equal(stripWakeWord("Midnight, abre o Chrome"), "abre o Chrome");
  assert.equal(stripWakeWord("Ei, Mid Night! Que horas são?"), "Que horas são?");
  assert.equal(stripWakeWord("Hey Midnight"), "");
  assert.equal(stripWakeWord("Toca Midnight City"), "Toca Midnight City");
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

const audio = (...parts) => async () => ({ ok: true, body: (async function* () { yield* parts; })() });

test("fala por frases, sem partir amostras de áudio ao meio", async () => {
  const spoken = [];
  const request = async ({ text }) => {
    spoken.push(text);
    return audio(Buffer.from([1, 2, 3]), Buffer.from([4]))();
  };
  const speech = new Speech({ apiKey: "x", voice: {}, request });
  const chunks = [];
  speech.on("audio", (chunk) => chunks.push([...chunk]));
  speech.feed("a", "Abri o Chrome. Agora vou");
  speech.feed("a", " pesquisar");
  speech.finish("a");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(spoken, ["Abri o Chrome.", "Agora vou pesquisar"]);
  assert.deepEqual(chunks, [[1, 2], [3, 4], [1, 2], [3, 4]]);
  assert.equal(speech.active, true, "continua ativo até o som acabar");
  speech.drained();
  assert.equal(speech.active, false);
});

test("usa a voz do Windows se o Fish Audio falhar", async () => {
  const speech = new Speech({ apiKey: "x", voice: {}, request: async () => ({ ok: false, status: 402 }) });
  speech.on("problem", () => {});
  const fallback = once(speech, "fallback");
  speech.say("Olá.");
  assert.deepEqual(await fallback, ["Olá."]);
});

test("parar a fala limpa a fila", async () => {
  const request = mock.fn(({ signal }) =>
    new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new Error("abort")))),
  );
  const speech = new Speech({ apiKey: "x", voice: {}, request });
  speech.say("Uma.");
  speech.say("Duas.");
  speech.stop();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(request.mock.callCount(), 1);
  assert.equal(speech.active, false);
});
