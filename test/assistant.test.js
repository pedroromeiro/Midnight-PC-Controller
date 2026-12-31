import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { Assistant } from "../src/main/assistant.js";
import { mergeConfig, toWslPath } from "../src/main/config.js";
import { describeTool, needsScreen } from "../src/main/labels.js";
import { parseEventStream, parseModel } from "../src/main/opencode.js";
import { parseEnv } from "../src/main/wsl.js";

function setup() {
  const calls = [];
  const client = Object.assign(new EventEmitter(), {
    online: true,
    createSession: async () => "ses_1",
    sessionExists: async () => false,
    owns: async (id) => id === "ses_lembrete",
    prompt: async (id, text) => calls.push(["prompt", id, text]),
    interrupt: async (id) => calls.push(["interrupt", id]),
    setModel: async (model, id) => calls.push(["model", model, id]),
  });
  const speech = Object.assign(new EventEmitter(), {
    active: false,
    feed: (id, delta) => calls.push(["feed", delta]),
    finish: () => {},
    say: (text) => calls.push(["say", text]),
    stop: () => calls.push(["silence"]),
  });
  const turns = [];
  const values = {};
  const assistant = new Assistant({
    client,
    speech,
    wakeWord: { detect: (chunk) => chunk[0] === 9 },
    store: { get: (key) => values[key] ?? null, set: (key, value) => (values[key] = value) },
    cancelBrowser: () => calls.push(["cancel-browser"]),
    startTurn: ({ preroll }) => {
      const turn = Object.assign(new EventEmitter(), {
        preroll,
        written: [],
        write: (chunk) => turn.written.push(chunk),
        finish: () => turn.emit("done", "texto"),
        cancel: () => turn.emit("done", ""),
      });
      turns.push(turn);
      return turn;
    },
  });
  const ui = [];
  assistant.on("ui", (message) => ui.push(message));
  client.emit("online", true);
  const fire = async (type, data) => {
    client.emit("event", { type, data: { sessionID: "ses_1", ...data } });
    await tick();
  };
  return { assistant, client, speech, calls, turns, ui, fire, values };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("a palavra de ativação abre a escuta com o áudio anterior", async () => {
  const { assistant, turns, calls } = setup();
  assistant.microphone(Buffer.from([1]));
  assert.equal(turns.length, 0);
  assistant.microphone(Buffer.from([9]));
  assert.equal(turns[0].preroll.length, 2);
  assert.equal(assistant.state, "listening");
  assistant.microphone(Buffer.from([2]));
  assert.equal(turns[0].written.length, 1);
  turns[0].emit("done", "abre o Chrome");
  await tick();
  assert.deepEqual(calls.at(-1), ["prompt", "ses_1", "abre o Chrome"]);
});

test("com a escuta desligada, a palavra de ativação não faz nada", () => {
  const { assistant, turns } = setup();
  assistant.wakeEnabled = false;
  assistant.microphone(Buffer.from([9]));
  assert.equal(turns.length, 0);
});

test("acompanha pensamento, ação e resposta", async () => {
  const { assistant, ui, fire, calls } = setup();
  await assistant.send("oi");
  let screen = 0;
  assistant.on("needs-screen", () => screen++);
  await fire("session.execution.started");
  assert.equal(assistant.state, "thinking");
  await fire("session.tool.input.started", { id: "t1", name: "pc_click" });
  await fire("session.tool.called", { id: "t1", input: { app: "Spotify" } });
  assert.equal(assistant.state, "acting");
  assert.equal(screen, 1);
  assert.ok(ui.some((m) => m.type === "action" && m.label === "Clicando em Spotify"));
  await fire("session.tool.success", { id: "t1" });
  assert.equal(ui.findLast((m) => m.type === "action").status, "done");
  await fire("session.text.delta", { assistantMessageID: "m", ordinal: 0, delta: "Pronto." });
  assert.deepEqual(calls.at(-1), ["feed", "Pronto."]);
  await fire("session.execution.succeeded");
  assert.equal(assistant.state, "idle");
});

test("ignora outras sessões, mas aceita lembretes de conversas antigas", async () => {
  const { assistant, fire } = setup();
  await assistant.send("oi");
  await fire("session.execution.started", { sessionID: "ses_de_outro_projeto" });
  assert.equal(assistant.state, "idle");
  await fire("session.execution.started", { sessionID: "ses_lembrete" });
  assert.equal(assistant.state, "thinking");
});

test("a parada de emergência corta voz, navegador e agente", async () => {
  const { assistant, calls, fire } = setup();
  await assistant.send("faz algo demorado");
  await fire("session.execution.started");
  await assistant.stop();
  const names = calls.map(([name]) => name);
  assert.ok(names.includes("silence") && names.includes("cancel-browser"));
  assert.deepEqual(calls.at(-1), ["interrupt", "ses_1"]);
});

test("pergunta feita por voz reabre o microfone; por texto, não", async () => {
  const spoken = setup();
  spoken.assistant.toggleTalk();
  spoken.turns[0].emit("done", "liga para o João");
  await tick();
  await spoken.fire("session.execution.started");
  await spoken.fire("session.text.ended", { assistantMessageID: "m", ordinal: 0, text: "Qual João?" });
  await spoken.fire("session.execution.succeeded");
  assert.equal(spoken.turns.length, 2);

  const typed = setup();
  await typed.assistant.send("liga para o João");
  await typed.fire("session.execution.started");
  await typed.fire("session.text.ended", { assistantMessageID: "m", ordinal: 0, text: "Qual João?" });
  await typed.fire("session.execution.succeeded");
  assert.equal(typed.turns.length, 0);
});

test("trocar o modelo vale para a conversa atual e fica salvo", async () => {
  const { assistant, calls, values } = setup();
  await assistant.send("oi");
  await assistant.setModel("apx/crux-alpha");
  assert.deepEqual(calls.at(-1), ["model", "apx/crux-alpha", "ses_1"]);
  assert.equal(values.model, "apx/crux-alpha");
});

test("interpreta eventos quebrados em pedaços", async () => {
  const encoder = new TextEncoder();
  const parts = ['data: {"type":"a"}\n', '\n: ping\n\nda', 'ta: {"type":"é"}\n\n'].map((p) => encoder.encode(p));
  const events = [];
  for await (const event of parseEventStream((async function* () { yield* parts; })())) events.push(event.type);
  assert.deepEqual(events, ["a", "é"]);
});

test("funções de apoio", () => {
  assert.deepEqual(parseModel("apx/deepseek-v4.1-flash"), { providerID: "apx", id: "deepseek-v4.1-flash" });
  assert.deepEqual(parseModel("a/b/c#high"), { providerID: "a", id: "b/c", variant: "high" });
  assert.equal(toWslPath("D:\\conta\\midnight controller\\agent"), "/mnt/d/conta/midnight controller/agent");
  assert.deepEqual(parseEnv('export A_KEY="x=1"\nB=\'y\'\n# C=z'), { A_KEY: "x=1", B: "y" });
  assert.deepEqual(mergeConfig({ a: { b: 1, c: 2 }, d: 3 }, { a: { c: 9 } }), { a: { b: 1, c: 9 }, d: 3 });
  assert.equal(describeTool("chrome_open", { url: "https://www.youtube.com/x" }), "Abrindo youtube.com");
  assert.equal(describeTool("ferramenta_nova", {}), "ferramenta nova");
  const code = `const s = await tools.pc_get_app_state({app:"Notepad"}); return await tools.pc_press_key({ app: 'Notepad', key: "ctrl+s" })`;
  assert.equal(describeTool("execute", { code }), "Lendo Notepad, Tecla ctrl+s em Notepad");
  assert.equal(needsScreen("execute", { code }), true);
  assert.equal(describeTool("execute", { code: 'tools.automation.create({name:"x"})' }), "Cuidando dos lembretes");
  assert.equal(describeTool("execute", { code: "return 1" }), "Executando uma rotina");
  assert.equal(needsScreen("pc_list_apps"), false);
  assert.equal(needsScreen("chrome_click"), true);
});
