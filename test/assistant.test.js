import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { Assistant } from "../src/main/assistant.js";
import { describeTool, needsScreen } from "../src/main/labels.js";
import { parseEventStream } from "../src/main/http.js";

function setup() {
  const calls = [];
  const client = Object.assign(new EventEmitter(), {
    online: true,
    createSession: async () => "ses_1",
    sessionExists: async () => false,
    owns: async (id) => id === "ses_lembrete",
    prompt: async (id, text) => calls.push(["prompt", id, text]),
    interrupt: async (id) => calls.push(["interrupt", id]),
    note: async (id, entry) => calls.push(["note", entry]),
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
    store: { get: (key) => values[key] ?? null, set: (key, value) => (values[key] = value) },
    cancelBrowser: () => calls.push(["cancel-browser"]),
    startTurn: ({ preroll }) => {
      const turn = Object.assign(new EventEmitter(), {
        preroll,
        written: [],
        heardWakeWord: true,
        write: (chunk) => turn.written.push(chunk),
        finish: () => turn.emit("done", "texto"),
        cancel: () => turn.emit("done", ""),
      });
      turns.push(turn);
      return turn;
    },
  });
  assistant.wakeWord = { detect: (chunk) => chunk[0] === 9 };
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

test("ignora a frase quando a transcrição não confirma a palavra de ativação", async () => {
  const { assistant, turns, calls, ui } = setup();
  assistant.microphone(Buffer.from([9]));
  turns[0].heardWakeWord = false;
  turns[0].emit("done", "já vi esse filme");
  await tick();
  assert.ok(!calls.some(([name]) => name === "prompt"));
  assert.equal(ui.at(-1).type, "ignored");

  assistant.toggleTalk();
  turns[1].heardWakeWord = false;
  turns[1].emit("done", "que horas são");
  await tick();
  assert.deepEqual(calls.at(-1), ["prompt", "ses_1", "que horas são"], "pelo atalho não precisa da palavra");
});

test("com a escuta desligada, a palavra de ativação não faz nada", () => {
  const { assistant, turns } = setup();
  assistant.wakeEnabled = false;
  assistant.microphone(Buffer.from([9]));
  assert.equal(turns.length, 0);
});

test("o teste da palavra de ativação só avisa, sem abrir a escuta", () => {
  const { assistant, turns, ui } = setup();
  assistant.testingWake = true;
  assistant.microphone(Buffer.from([9]));
  assert.equal(turns.length, 0);
  assert.equal(ui.at(-1).type, "wake-heard");
});

test("acompanha pensamento, ação e resposta", async () => {
  const { assistant, ui, fire, calls } = setup();
  await assistant.send("oi");
  let screen = 0;
  assistant.on("needs-screen", () => screen++);
  await fire("session.execution.started");
  assert.equal(assistant.state, "thinking");
  await fire("session.tool.input.started", { id: "t1", name: "pc_point" });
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

// Taken from a real reply of DeepSeek.
const LEAKED = '<tool_call name="shell">\n{"command": "Start-Process chrome. Feito"}</｜DSML｜parameter>\n</｜DSML｜invoke';

test("não mostra nem fala uma chamada de ferramenta que vazou, e refaz o pedido", async () => {
  const { assistant, ui, fire, calls } = setup();
  await assistant.send("abre o Chrome");
  await fire("session.execution.started");
  const reply = `Vou abrir. ${LEAKED}`;
  for (let i = 0; i < reply.length; i += 5) {
    await fire("session.text.delta", { assistantMessageID: "m", ordinal: 0, delta: reply.slice(i, i + 5) });
  }
  await fire("session.text.ended", { assistantMessageID: "m", ordinal: 0, text: reply });
  assert.equal(calls.filter(([name]) => name === "feed").map(([, text]) => text).join("").trim(), "Vou abrir.");
  assert.equal(ui.findLast((m) => m.type === "message").text, "Vou abrir.");
  assert.ok(!JSON.stringify(ui).includes("DSML"));

  await fire("session.execution.succeeded");
  assert.match(calls.at(-1)[2], /não foi executada/);
  assert.ok(!ui.some((m) => m.type === "settled"));
  await fire("session.inbox.enqueued", { inboxID: "i", item: { type: "user", payload: { text: calls.at(-1)[2] } } });
  assert.ok(!ui.some((m) => m.role === "user"));
});

test("desiste de refazer depois de duas tentativas", async () => {
  const { assistant, ui, fire, calls } = setup();
  await assistant.send("abre o Chrome");
  for (let i = 0; i < 3; i++) {
    await fire("session.execution.started");
    await fire("session.text.ended", { assistantMessageID: `m${i}`, ordinal: 0, text: LEAKED });
    await fire("session.execution.succeeded");
  }
  assert.equal(calls.filter(([name]) => name === "prompt").length, 3);
  assert.ok(ui.some((m) => m.type === "problem" && /troque de modelo/.test(m.message)));
  assert.equal(ui.at(-1).type, "state");
});

test("sinais de menor e maior comuns continuam aparecendo", async () => {
  const { ui, fire, assistant } = setup();
  await assistant.send("oi");
  await fire("session.text.delta", { assistantMessageID: "m", ordinal: 0, delta: "2 < 3 e a<b" });
  await fire("session.text.ended", { assistantMessageID: "m", ordinal: 0, text: "2 < 3 e a<b" });
  assert.equal(ui.filter((m) => m.type === "delta").map((m) => m.delta).join(""), "2 < 3 e a<b");
});

test("pede autorização mostrando o comando inteiro", async () => {
  const { ui, fire, assistant } = setup();
  await assistant.send("oi");
  const command = `Remove-Item ${"x".repeat(200)}`;
  await fire("session.tool.input.started", { id: "call_1", name: "shell" });
  await fire("session.tool.called", { id: "call_1", input: { command } });
  await fire("permission.asked", { id: "p", action: "shell", resources: ["Remove-Item"], source: { type: "tool", messageID: "m", id: "call_1" } });
  const [request] = ui.findLast((m) => m.type === "permissions").requests;
  assert.equal(request.question, "Posso executar este comando no terminal?");
  assert.equal(request.detail, command);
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

test("trocar o modelo vale para a conversa atual", async () => {
  const { assistant, calls } = setup();
  await assistant.send("oi");
  await assistant.setModel({ providerID: "apx", id: "crux-alpha" });
  assert.deepEqual(calls.at(-1), ["model", { providerID: "apx", id: "crux-alpha" }, "ses_1"]);
});

test("interpreta eventos quebrados em pedaços", async () => {
  const encoder = new TextEncoder();
  const parts = ['data: {"type":"a"}\n', '\n: ping\n\nda', 'ta: {"type":"é"}\n\ndata: [DONE]\n\n'].map((p) => encoder.encode(p));
  const events = [];
  for await (const event of parseEventStream((async function* () { yield* parts; })())) events.push(event.type);
  assert.deepEqual(events, ["a", "é"]);
});

test("descreve as ações", () => {
  const steps = [{ open: "https://www.youtube.com/x" }, { click: "/watch" }, { wait: "Assistir" }];
  assert.equal(describeTool("chrome_do", { steps }), "Abrindo youtube.com, Clicando em /watch");
  assert.equal(describeTool("pc_do", { app: "Notepad", steps: [{ wait: 1 }] }), "Trabalhando em Notepad");
  assert.equal(describeTool("pc_do", { app: "WhatsApp", steps: [{ whatsapp: { to: "Stalin", message: "oi" } }] }), "Enviando no WhatsApp para Stalin");
  assert.equal(describeTool("pc_do", {}), "Trabalhando em um programa");
  assert.equal(describeTool("ferramenta_nova", {}), "ferramenta nova");
  const code = `return await tools.pc_read({app:"Notepad"})`;
  assert.equal(describeTool("execute", { code }), "Lendo Notepad");
  assert.equal(describeTool("execute", { code: 'tools.automation.create({name:"x"})' }), "Cuidando dos lembretes");
  assert.equal(describeTool("execute", { code: "return 1" }), "Executando uma rotina");
  assert.equal(needsScreen("pc_read"), false);
  assert.equal(needsScreen("pc_do"), true);
  assert.equal(needsScreen("chrome_do"), true);
});

test("fala a frase pronta e encerra sem voltar ao modelo", async () => {
  const { assistant, calls, fire } = setup();
  await assistant.send("abre a calculadora e soma");
  await fire("session.execution.started");
  await fire("session.tool.input.started", { id: "t1", name: "pc_do" });
  await fire("session.tool.called", { id: "t1", input: { steps: [], say: "Deu noventa e seis." } });
  await fire("session.tool.success", { id: "t1" });
  assert.deepEqual(calls.slice(-3), [["say", "Deu noventa e seis."], ["interrupt", "ses_1"], ["note", { said: "Deu noventa e seis." }]]);

  await fire("session.tool.input.started", { id: "t2", name: "pc_do" });
  await fire("session.tool.called", { id: "t2", input: { steps: [], say: "Pronto." } });
  await fire("session.tool.failed", { id: "t2" });
  assert.ok(!calls.some(([, text]) => text === "Pronto."), "não diz que fez o que falhou");

  await assistant.send("abre as configurações de som e me diz qual é a saída");
  await fire("session.tool.input.started", { id: "t3", name: "pc_do" });
  await fire("session.tool.called", { id: "t3", input: { steps: [], say: "Abri." } });
  await fire("session.tool.success", { id: "t3" });
  assert.ok(!calls.some(([, text]) => text === "Abri."), "quem fez uma pergunta espera a resposta");
});

test("o atalho resolve sem a IA, e o que falha vai para ela", async () => {
  const { assistant, calls, ui, fire } = setup();
  let said = "São 9 horas.";
  assistant.quick = {
    understand: (text) => (text === "que horas são" ? { kind: "time", label: "Vendo as horas" } : null),
    run: async () => said,
    cancel: () => {},
  };
  await assistant.send("que horas são");
  await tick();
  assert.ok(calls.some(([name, text]) => name === "say" && text === "São 9 horas."));
  assert.ok(calls.some(([name, note]) => name === "note" && note.asked === "que horas são"));
  assert.ok(!calls.some(([name]) => name === "prompt"));

  said = null;
  await assistant.send("que horas são");
  assert.deepEqual(calls.at(-1), ["prompt", "ses_1", "que horas são"]);
  const shown = () => ui.filter((m) => m.type === "message" && m.role === "user").length;
  const before = shown();
  const item = { type: "user", payload: { text: "que horas são" } };
  await fire("session.inbox.enqueued", { inboxID: "i1", item });
  assert.equal(shown(), before, "o pedido não aparece duas vezes");

  assistant.quickEnabled = false;
  await assistant.send("que horas são");
  await fire("session.inbox.enqueued", { inboxID: "i2", item });
  assert.equal(shown(), before + 1);
});
