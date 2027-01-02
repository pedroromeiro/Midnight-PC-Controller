import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { Assistant } from "../src/main/assistant.js";
import { EchoGuard, isBargeIn, isIncompleteEnding, isStopWord, stripEcho } from "../src/main/voice/echo.js";
import { createMetallicFilter } from "../src/main/voice/fx.js";
import { activeSpeechSeconds, cosineSimilarity, l2Normalize } from "../src/main/voice/voice-id.js";

test("EchoGuard rejeita eco próprio, remove eco parcial e detecta stop words / hesitações", () => {
  const guard = new EchoGuard();
  guard.noteSpoken("O tempo em São Paulo hoje está parcialmente nublado com vinte e cinco graus.");

  assert.equal(guard.isOwnEcho("tempo em são paulo hoje está parcialmente nublado", { speaking: true }), true);
  assert.equal(guard.isOwnEcho("abre a calculadora por favor", { speaking: false }), false);
  assert.equal(guard.isOwnEcho("sim", { speaking: false }), false);

  const cleaned = stripEcho(
    "tempo em são paulo hoje abre o spotify",
    "O tempo em São Paulo hoje está ótimo",
  );
  assert.equal(cleaned, "abre o spotify");

  assert.equal(isStopWord("para tudo"), true);
  assert.equal(isStopWord("Midnight, espera!"), true);
  assert.equal(isStopWord("stop please"), true);
  assert.equal(isStopWord("para o download depois me avisa"), false);

  assert.equal(isBargeIn("abre a calculadora agora mesmo", "O tempo em São Paulo está ensolarado"), true);
  assert.equal(isBargeIn("tempo em são paulo ensolarado", "O tempo em São Paulo está ensolarado"), false);

  assert.equal(isIncompleteEnding("abre o navegador e"), true);
  assert.equal(isIncompleteEnding("quero pesquisar sobre mas"), true);
  assert.equal(isIncompleteEnding("abre o navegador."), false);
});

test("Filtro metálico DSP preserva tamanho PCM e mantém amostras sem clipping", () => {
  const filter = createMetallicFilter(24000, 1);
  const pcm = Buffer.alloc(4800 * 2);
  for (let i = 0; i < 4800; i++) {
    const val = Math.round(Math.sin((2 * Math.PI * 220 * i) / 24000) * 28000);
    pcm.writeInt16LE(val, i * 2);
  }
  const out = filter(pcm);
  assert.equal(out.length, pcm.length);
  let maxAbs = 0;
  for (let i = 0; i < 4800; i++) maxAbs = Math.max(maxAbs, Math.abs(out.readInt16LE(i * 2)));
  assert.ok(maxAbs > 5000 && maxAbs <= 32767, `amplitude inesperada: ${maxAbs}`);
});

test("Voice ID normaliza vetores, mede cosseno e calcula segundos de fala ativa", () => {
  const a = l2Normalize(Float32Array.from([3, 4, 0]));
  const b = l2Normalize(Float32Array.from([3, 4, 0]));
  const c = l2Normalize(Float32Array.from([0, 0, 1]));
  assert.ok(Math.abs(cosineSimilarity(a, b) - 1) < 1e-5);
  assert.ok(Math.abs(cosineSimilarity(a, c)) < 1e-5);

  // 1s of sine wave + 1s of silence at 16 kHz -> ~1.0s active speech
  const samples = new Float32Array(32000);
  for (let i = 0; i < 16000; i++) samples[i] = Math.sin((2 * Math.PI * 300 * i) / 16000) * 0.4;
  const secs = activeSpeechSeconds(samples, 16000);
  assert.ok(secs >= 0.9 && secs <= 1.1, `esperava ~1s, obtive ${secs}`);
});

test("Autonomia smart aprova ações seguras automaticamente e pede confirmação por voz para risco alto", async () => {
  const client = Object.assign(new EventEmitter(), {
    online: true,
    replied: [],
    owns: async () => true,
    createSession: async () => "s1",
    prompt: async () => {},
    interrupt: async () => {},
    replyPermission: async (sid, id, decision) => client.replied.push({ sid, id, decision }),
  });
  const speech = Object.assign(new EventEmitter(), { active: false, said: [], say(t) { this.said.push(t); }, stop() {}, feed() {}, finish() {} });
  const assistant = new Assistant({
    client,
    speech,
    store: { get: () => null, set: () => {} },
    cancelBrowser: () => {},
    startTurn: () => new EventEmitter(),
  });
  assistant.sessionID = "s1";
  assistant.autonomy = "smart";

  // 1. Safe tool -> auto-approved silently
  client.emit("event", { type: "session.tool.input.started", data: { sessionID: "s1", id: "t1", name: "pc_do" } });
  client.emit("event", { type: "session.tool.called", data: { sessionID: "s1", id: "t1", input: { app: "Calc", steps: [{ click: "2" }] } } });
  client.emit("event", { type: "permission.asked", data: { sessionID: "s1", id: "p1", action: "pc_do", source: { id: "t1" }, resources: [] } });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(client.replied, [{ sid: "s1", id: "p1", decision: "once" }]);
  assert.equal(assistant.permissions.length, 0);

  // 2. Risky tool -> paused for user confirmation, then approved by saying "sim"
  client.emit("event", { type: "session.tool.input.started", data: { sessionID: "s1", id: "t2", name: "pc_do" } });
  client.emit("event", { type: "session.tool.called", data: { sessionID: "s1", id: "t2", input: { app: "Explorer", steps: [{ click: "Apagar tudo" }] } } });
  client.emit("event", { type: "permission.asked", data: { sessionID: "s1", id: "p2", action: "pc_do", source: { id: "t2" }, resources: [] } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(assistant.permissions.length, 1);
  assert.equal(assistant.permissions[0].risk, "high");

  await assistant.send("sim", { spoken: true });
  assert.deepEqual(client.replied[1], { sid: "s1", id: "p2", decision: "once" });
});
