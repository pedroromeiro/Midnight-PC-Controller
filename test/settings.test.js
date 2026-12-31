import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AI_PROVIDERS, checkAI, missingForAI, openCodeConfig, pickModel } from "../src/main/ai.js";
import { ORB_WINDOW, cornerBox, orbBox, placeOrb } from "../src/main/orb-place.js";
import { Settings } from "../src/main/settings.js";

const cipher = {
  encrypt: (value) => Buffer.from(value).toString("base64"),
  decrypt: (value) => Buffer.from(value, "base64").toString(),
};
function create() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "midnight-")), "settings.json");
  return { file, settings: new Settings(file, cipher) };
}

test("guarda valores e recusa os inválidos", () => {
  const { file, settings } = create();
  settings.set("wake.word", "Jarvis");
  settings.set("tts.fish.voice", "abc");
  assert.throws(() => settings.set("tts.speed", 9));
  assert.throws(() => settings.set("wake.word", "x1"));
  assert.throws(() => settings.set("__proto__", "x"));
  assert.throws(() => settings.set("key.apx", "x"));
  const reopened = new Settings(file, cipher);
  assert.equal(reopened.get("wake.word"), "Jarvis");
  assert.equal(reopened.values()["tts.fish.voice"], "abc");
  assert.equal(reopened.get("tts.speed"), 1);
});

test("a chave fica criptografada no disco e fora dos valores", () => {
  const { file, settings } = create();
  settings.setKey("apx", "  chave-secreta\n");
  assert.equal(settings.key("apx"), "chave-secreta");
  assert.ok(!fs.readFileSync(file, "utf8").includes("chave-secreta"));
  assert.ok(!JSON.stringify(settings.values()).includes("apx.key"));
  assert.throws(() => settings.setKey("apx", "chave com espaço"));
  settings.setKey("apx", "");
  assert.deepEqual(settings.savedKeys(), []);
});

test("exporta e importa em outro computador", () => {
  const { settings: from } = create();
  from.set("wake.word", "Jarvis");
  from.set("listen.microphone", "id-deste-pc");
  from.set("ai.apx.model", "crux-alpha");
  from.setKey("apx", "segredo");
  assert.ok(!JSON.stringify(from.export({ withKeys: false })).includes("segredo"));

  const { settings: to } = create();
  let replaced = 0;
  to.on("replaced", () => replaced++);
  const result = to.import(`\uFEFF${JSON.stringify(from.export({ withKeys: true }))}`);
  assert.equal(result.keys, 1);
  assert.equal(result.skipped, 0);
  assert.equal(replaced, 1);
  assert.equal(to.get("wake.word"), "Jarvis");
  assert.equal(to.get("ai.apx.model"), "crux-alpha");
  assert.equal(to.get("listen.microphone"), "");
  assert.equal(to.key("apx"), "segredo");
});

test("a importação ignora o que não é válido e recusa outros arquivos", () => {
  const { settings } = create();
  const values = { "wake.word": 5, "tts.volume": 0.4, "coisa.estranha": true };
  assert.deepEqual(settings.import(JSON.stringify({ app: "midnight-apx", values })), { imported: 1, keys: 0, skipped: 2 });
  assert.equal(settings.get("tts.volume"), 0.4);
  assert.throws(() => settings.import("{}"), /não é uma exportação/);
  assert.throws(() => settings.import("oi"), /não é uma exportação/);
});

test("explica o que falta e reconhece chave recusada", async () => {
  const { settings } = create();
  assert.match(missingForAI(settings), /Falta a chave de APX AI/);
  settings.setKey("apx", "ruim");
  assert.equal(missingForAI(settings), null);
  const refuse = async () => new Response('{"error":{"message":"Invalid API key"}}', { status: 401 });
  await assert.rejects(checkAI(settings, refuse), /APX AI recusou a chave. Invalid API key/);
  const accept = async (url, { headers }) => {
    assert.equal(url, "https://ai.raisetech.online/v1/models");
    assert.equal(headers.authorization, "Bearer ruim");
    return Response.json({ data: [{ id: "a" }, { id: "b" }] });
  };
  assert.deepEqual([...(await checkAI(settings, accept))], ["a", "b"]);
});

test("mantém o modelo salvo, ou começa por um rápido que veja a tela", () => {
  const apx = AI_PROVIDERS[0];
  const options = [
    { id: "iceman", vision: false },
    { id: "crux-alpha", vision: true },
    { id: "deepseek-v4.1-flash", vision: true },
  ];
  assert.equal(pickModel(apx, options, "iceman"), "iceman");
  assert.equal(pickModel(apx, options, "sumiu"), "deepseek-v4.1-flash");
  assert.equal(pickModel(apx, options.slice(0, 2), ""), "crux-alpha");
  assert.equal(pickModel(apx, [], ""), "");
});

test("a chave não é escrita na configuração do OpenCode", () => {
  const { settings } = create();
  settings.setKey("apx", "segredo");
  const make = () => openCodeConfig({ settings, node: "node", resources: "r", agentDir: "a", pairingFile: "p" });
  assert.ok(!JSON.stringify(make()).includes("segredo"));
  assert.deepEqual(make().permissions, []);
  settings.set("ai.autonomy", "ask");
  assert.ok(make().permissions.some((rule) => rule.action === "shell" && rule.effect === "ask"));
});

test("o núcleo arrastado fica inteiro na tela, com a legenda para dentro", () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  const corner = placeOrb(cornerBox(area, "right"), area);
  assert.equal(corner.side, "right");
  assert.equal(corner.bounds.x + ORB_WINDOW.width, 1920);
  assert.equal(corner.bounds.y + ORB_WINDOW.height, 1040);

  const outside = placeOrb({ x: -500, y: 5000 }, area);
  assert.equal(outside.side, "left");
  assert.equal(outside.bounds.x, 0);
  assert.equal(outside.box.y, 840);

  const second = { x: -1920, y: 0, width: 1920, height: 1080 };
  const moved = placeOrb({ x: -900, y: 300 }, second);
  assert.equal(moved.side, "right");
  assert.deepEqual(orbBox(moved.bounds, moved.side), moved.box);
});
