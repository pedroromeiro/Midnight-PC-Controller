import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildCalendarAddLink, parseIcsEvents, parseRssItems } from "../src/main/daily-services.js";
import { MemoryStore } from "../src/main/memory.js";
import { QuickActions } from "../src/main/quick.js";
import { Reminders, parseWhen } from "../src/main/reminders.js";
import { Routines, normalizeTrigger, parseRoutineIntent, splitSteps } from "../src/main/routines.js";
import { findOcrText, parseOcrOutput } from "../mcp/ocr.mjs";

test("parseWhen interpreta horários relativos, relógio e virada de dia", () => {
  const base = new Date(2027, 0, 2, 14, 0, 0);
  const in15 = parseWhen("em 15 minutos", base);
  assert.equal(in15.getTime() - base.getTime(), 15 * 60_000);

  const half = parseWhen("meia hora", base);
  assert.equal(half.getTime() - base.getTime(), 30 * 60_000);

  const at19 = parseWhen("às 19:30", base);
  assert.equal(at19.getDate(), 2);
  assert.equal(at19.getHours(), 19);
  assert.equal(at19.getMinutes(), 30);

  // Earlier hour today rolls over cleanly to tomorrow
  const at8 = parseWhen("às 8:00", base);
  assert.equal(at8.getDate(), 3);
  assert.equal(at8.getHours(), 8);
});

test("Reminders cria, dispara no tick e cancela lembretes", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "midnight-rem-"));
  try {
    let clock = new Date(2027, 0, 2, 10, 0, 0);
    const rem = new Reminders(path.join(dir, "reminders.json"), { now: () => clock });
    const fired = [];
    rem.on("due", (item) => fired.push(item));

    const { item } = rem.create({ text: "Tomar café", when: "em 10 minutos" });
    assert.equal(rem.active().length, 1);
    assert.equal(rem.tick().length, 0);

    clock = new Date(2027, 0, 2, 10, 11, 0);
    rem.tick();
    assert.equal(fired.length, 1);
    assert.equal(fired[0].id, item.id);
    assert.equal(rem.active().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("MemoryStore bloqueia segredos e lembra/esquece fatos legítimos", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "midnight-mem-"));
  try {
    const mem = new MemoryStore(path.join(dir, "memory.json"));
    assert.throws(() => mem.remember("minha senha do Wi-Fi é 123456"), /Bloqueado por segurança/);
    assert.throws(() => mem.remember("chave sk-proj-abc12345678901234567890"), /Bloqueado por segurança/);

    const saved = mem.remember("estaciono no andar 3");
    assert.equal(saved.saved, true);
    assert.equal(mem.list().length, 1);
    assert.match(mem.asPromptSection(), /estaciono no andar 3/);

    const del = mem.forget("andar 3");
    assert.equal(del.removed, 1);
    assert.equal(mem.list().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Routines divide passos sem vírgula via DP e reordena abertura de site pro final", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "midnight-rot-"));
  try {
    const quick = new QuickActions({ hands: { ask: async () => [], cancel: () => {} }, browse: async () => {} });
    const parse = (p) => quick.understand(p);

    const steps = splitSteps("abre a Netflix volume 40 pausa a música", parse);
    assert.deepEqual(steps, ["abre a Netflix", "volume 40", "pausa a música"]);

    const routines = new Routines(path.join(dir, "routines.json"));
    const created = routines.create("modo cinema", "abre a Netflix e volume 40", parse);
    // Leaf action ("abre a Netflix") must be ordered last!
    assert.deepEqual(created.steps, ["volume 40", "abre a Netflix"]);
    assert.equal(routines.find("Modo Cinema")?.trigger, "modo cinema");

    assert.equal(normalizeTrigger("quando eu acordar"), "bom dia");
    const intent = parseRoutineIntent("quando eu disser modo cinema, volume 40 e abre a Netflix");
    assert.equal(intent?.action, "create");
    assert.equal(intent?.trigger, "modo cinema");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("RSS de notícias, iCal com RRULE e OCR parser funcionam corretamente", () => {
  const rss = `<rss><channel><item><title>Nova versão lançada - TechNews</title><pubDate>Sat, 02 Jan 2027</pubDate></item></channel></rss>`;
  const news = parseRssItems(rss, 5);
  assert.equal(news.length, 1);
  assert.equal(news[0].title, "Nova versão lançada");
  assert.equal(news[0].source, "TechNews");

  const ics = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "SUMMARY:Reunião Diária",
    "DTSTART:20270101T090000",
    "RRULE:FREQ=DAILY;COUNT=5",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const events = parseIcsEvents(ics, { now: new Date(2027, 0, 2, 8, 0, 0), days: 2 });
  assert.equal(events.length, 2);
  assert.equal(events[0].summary, "Reunião Diária");

  const link = buildCalendarAddLink({ title: "Dentista", start: "2027-01-03T15:00:00Z" });
  assert.match(link, /calendar\.google\.com\/calendar\/render\?action=TEMPLATE/);

  const ocrRaw = JSON.stringify([["Enviar", 200, 100, 80, 30], ["Mensagem", 290, 100, 110, 30]]);
  const lines = parseOcrOutput(ocrRaw, 2);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].text, "Enviar Mensagem");
  const hits = findOcrText(lines, "botão enviar mensagem");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].cx, 150);
  assert.equal(hits[0].cy, 58);
});
