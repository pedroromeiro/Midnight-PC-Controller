// Persistent local reminders, alarms, and timers with PT-BR + EN natural time parsing.
// Ported and adapted from OpenUltron (assistant_tools.py + commands.ts).

import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { createStore } from "./store.js";

const CHECK_MS = 5000;
const MAX_ITEMS = 100;

const WORD_NUMBERS = {
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  onze: 11,
  doze: 12,
  quinze: 15,
  vinte: 20,
  trinta: 30,
  quarenta: 40,
  cinquenta: 50,
  meia: 30,
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
  half: 30,
};

const flat = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

function parseNum(token) {
  const clean = flat(token);
  if (/^\d+$/.test(clean)) return Number(clean);
  return WORD_NUMBERS[clean] ?? null;
}

/**
 * Parses PT-BR / EN relative or clock time expressions into a Date, or null if unrecognized.
 * Supports: "em 15 minutos", "daqui a 2 horas", "in 30 seconds", "às 19:30", "amanhã às 8",
 * "meia hora", "ao meio-dia", ISO 8601 strings.
 */
export function parseWhen(expr, now = new Date()) {
  const raw = String(expr ?? "").trim();
  if (!raw) return null;

  // ISO 8601 / explicit YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) return d;
  }

  const text = flat(raw);

  // "meia hora" / "half an hour"
  if (/\b(?:meia\s+hora|half\s+(?:an\s+)?hour)\b/.test(text)) {
    return new Date(now.getTime() + 30 * 60_000);
  }

  // Relative durations: "em 10 minutos", "daqui a 1 hora e 30 minutos", "in 20 mins", "5 minutos"
  const relParts = [...text.matchAll(/(\d+|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|quinze|vinte|trinta|quarenta|cinquenta|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|a|an)\s*(segundos?|seg|seconds?|secs?|s\b|minutos?|mins?|m\b|horas?|hrs?|hours?|h\b|dias?|days?)/g)];
  if (relParts.length && !/\b(?:as|at)\s+\d/.test(text)) {
    let ms = 0;
    for (const [, qty, unit] of relParts) {
      const n = parseNum(qty);
      if (n == null) continue;
      if (/^(?:seg|sec|s$)/.test(unit)) ms += n * 1000;
      else if (/^(?:min|m$)/.test(unit)) ms += n * 60_000;
      else if (/^(?:hora|hr|hour|h$)/.test(unit)) ms += n * 3_600_000;
      else if (/^(?:dia|day)/.test(unit)) ms += n * 86_400_000;
    }
    if (ms > 0) return new Date(now.getTime() + ms);
  }

  // Clock time: "amanha as 7:30", "as 19h", "at 7:30 pm", "meio-dia", "meia-noite"
  const tomorrow = /\b(?:amanha|tomorrow)\b/.test(text);
  let hours = null;
  let minutes = 0;

  if (/\b(?:meio[- ]dia|noon)\b/.test(text)) {
    hours = 12;
  } else if (/\b(?:meia[- ]noite|midnight)\b/.test(text)) {
    hours = 0;
  } else {
    const clock = text.match(/(?:^|\b(?:as|a|at|para|pra)\s+)(\d{1,2})(?:[:h](\d{2}))?(?:\s*h(?:oras?)?)?(?:\s*(am|pm|da\s+manha|da\s+tarde|da\s+noite))?(?:\b|$)/);
    if (clock) {
      hours = Number(clock[1]);
      minutes = clock[2] ? Number(clock[2]) : 0;
      const period = clock[3] ?? "";
      if (/pm|tarde|noite/.test(period) && hours >= 1 && hours <= 11) hours += 12;
      if (/am|manha/.test(period) && hours === 12) hours = 0;
    }
  }

  if (hours !== null && hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59) {
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0);
    if (tomorrow) {
      target.setDate(target.getDate() + 1);
    } else if (target.getTime() <= now.getTime()) {
      // DST-safe calendar day step (OpenUltron nextClock pattern)
      target.setDate(target.getDate() + 1);
    }
    return target;
  }

  return null;
}

export function formatWhen(iso, now = new Date()) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const sameDay =
    date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  const time = date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  if (sameDay) return `hoje às ${time}`;
  const tom = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (date.getFullYear() === tom.getFullYear() && date.getMonth() === tom.getMonth() && date.getDate() === tom.getDate()) {
    return `amanhã às ${time}`;
  }
  return `${date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} às ${time}`;
}

/** Emits "due" (reminder) and "change" (active list). */
export class Reminders extends EventEmitter {
  #store;
  #timer = null;
  #now;

  constructor(file, { now = () => new Date() } = {}) {
    super();
    this.#store = createStore(file);
    this.#now = now;
  }

  #all() {
    const list = this.#store.get("items", []);
    return Array.isArray(list) ? list : [];
  }

  #save(items) {
    this.#store.set("items", items.slice(-MAX_ITEMS));
    this.emit("change", this.active());
  }

  active() {
    return this.#all()
      .filter((item) => !item.fired)
      .sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime());
  }

  today() {
    const now = this.#now();
    return this.active().filter((item) => {
      const d = new Date(item.dueAt);
      return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    });
  }

  create({ text, when, kind = "reminder" }) {
    const clean = String(text ?? "").trim();
    if (!clean) throw new Error("Falta o texto do lembrete.");
    const due = when instanceof Date ? when : parseWhen(when, this.#now());
    if (!due) throw new Error(`Não entendi o horário "${when}". Tente algo como "em 15 minutos" ou "às 19:30".`);
    const item = {
      id: randomUUID().slice(0, 8),
      text: clean,
      kind,
      dueAt: due.toISOString(),
      createdAt: this.#now().toISOString(),
      fired: false,
    };
    const items = [...this.#all(), item];
    this.#save(items);
    return { item, formatted: formatWhen(item.dueAt, this.#now()) };
  }

  cancel(idOrText) {
    const needle = flat(idOrText);
    if (!needle) return { removed: 0 };
    const all = this.#all();
    const keep = [];
    const removed = [];
    for (const item of all) {
      if (!item.fired && (flat(item.id) === needle || flat(item.text).includes(needle))) {
        removed.push(item);
      } else {
        keep.push(item);
      }
    }
    if (removed.length) this.#save(keep);
    return { removed: removed.length, items: removed };
  }

  start() {
    if (this.#timer) return;
    this.#timer = setInterval(() => this.tick(), CHECK_MS);
    this.#timer.unref?.();
  }

  stop() {
    clearInterval(this.#timer);
    this.#timer = null;
  }

  tick() {
    const nowMs = this.#now().getTime();
    const all = this.#all();
    let changed = false;
    const firedNow = [];
    for (const item of all) {
      if (item.fired) continue;
      if (new Date(item.dueAt).getTime() <= nowMs) {
        item.fired = true;
        item.firedAt = new Date(nowMs).toISOString();
        changed = true;
        firedNow.push(item);
      }
    }
    if (changed) this.#save(all);
    for (const item of firedNow) this.emit("due", item);
    return firedNow;
  }
}
