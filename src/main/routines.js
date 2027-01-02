// Natural-language voice routines with memoized backtracking DP step splitter.
// Ported from OpenUltron (frontend/src/lib/routines.ts) with full PT-BR + EN support.
// Example: "Quando eu disser modo cinema, coloca o volume em 40 e abre a Netflix"

import { EventEmitter } from "node:events";
import { createStore } from "./store.js";

const MAX_ROUTINES = 30;
const MAX_WORDS = 45;
const MAX_STEP_WORDS = 24;

// App/site openers run last so background/focus changes don't interrupt volume/brightness steps.
const LEAF_KINDS = new Set(["open", "site", "folder", "search", "spotify", "whatsapp"]);

const CONNECTORS = new Set(["e", "depois", "entao", "tambem", "and", "then", "also"]);

const MOMENTS = [
  [/^(?:quando\s+eu\s+acordar|de\s+manha|when\s+i\s+wake\s+up)$/i, "bom dia"],
  [/^(?:quando\s+eu\s+for\s+dormir|na\s+hora\s+de\s+dormir|when\s+i\s+go\s+to\s+bed)$/i, "boa noite"],
  [/^(?:quando\s+eu\s+chegar\s+em\s+casa|when\s+i\s+get\s+home)$/i, "cheguei em casa"],
  [/^(?:quando\s+eu\s+sair|when\s+i\s+leave)$/i, "estou saindo"],
  [/^(?:quando\s+eu\s+comecar\s+a\s+trabalhar|hora\s+do\s+trabalho|when\s+i\s+start\s+work)$/i, "modo trabalho"],
];

const flat = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.,;!?…]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function normalizeTrigger(raw) {
  let t = flat(raw)
    .replace(/^(?:quando\s+(?:eu\s+)?(?:disser|falar)|when\s+i\s+say)\s+/i, "")
    .replace(/^["'“”]+|["'“”]+$/g, "")
    .trim();
  for (const [re, mapped] of MOMENTS) {
    if (re.test(t)) return mapped;
  }
  return t;
}

/**
 * Splits a natural-language step chain (even without punctuation/commas) into
 * executable quick commands using memoized backtracking DP.
 * @param {string} rawSteps
 * @param {(phrase: string) => object | null} parseStep
 * @returns {string[] | null}
 */
export function splitSteps(rawSteps, parseStep) {
  // First try explicit comma / semicolon split if every part parses cleanly
  const byPunct = String(rawSteps ?? "")
    .split(/[;,]|\s+(?:e\s+depois|depois|then)\s+/i)
    .map((s) => s.replace(/^(?:e|and|tamb[ée]m|also)\s+/i, "").trim())
    .filter(Boolean);
  if (byPunct.length >= 1 && byPunct.every((part) => parseStep(part))) {
    return byPunct;
  }

  // Fallback: memoized word-level DP (handles speech transcripts with no punctuation!)
  const words = String(rawSteps ?? "")
    .replace(/[,;]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length || words.length > MAX_WORDS) return null;

  const memo = new Map();
  function solve(i) {
    while (i < words.length && CONNECTORS.has(flat(words[i]))) i++;
    if (i >= words.length) return [];
    if (memo.has(i)) return memo.get(i);

    let best = null;
    const endMax = Math.min(words.length, i + MAX_STEP_WORDS);
    // Prefer longer coherent commands first
    for (let j = endMax; j > i; j--) {
      const candidate = words.slice(i, j).join(" ");
      if (!parseStep(candidate)) continue;
      const rest = solve(j);
      if (rest !== null) {
        const chain = [candidate, ...rest];
        if (!best || chain.length < best.length) best = chain;
        break;
      }
    }
    memo.set(i, best);
    return best;
  }

  return solve(0);
}

/** Reorders leaf app-launching steps to the end of the sequence. */
export function orderSteps(steps, parseStep) {
  const nonLeaf = [];
  const leaf = [];
  for (const phrase of steps) {
    const parsed = parseStep(phrase);
    if (parsed && LEAF_KINDS.has(parsed.kind)) leaf.push(phrase);
    else nonLeaf.push(phrase);
  }
  return [...nonLeaf, ...leaf];
}

// Voice management patterns (PT-BR + EN)
const CREATE_RE =
  /^(?:quando\s+(?:eu\s+)?(?:disser|falar)\s+(.+?)\s*(?:,|faz|faca|execute|executa|:)\s*(.+)|(?:cria|crie|salva|salve)\s+(?:a\s+|uma\s+)?rotina\s+(.+?)\s*(?:para|com|:|,)\s*(.+)|when\s+i\s+say\s+(.+?)\s*(?:,|do|:)\s*(.+))$/i;
const DELETE_RE =
  /^(?:(?:apaga|apague|remove|remova|deleta|delete|esquece|esqueca)\s+(?:a\s+)?rotina\s+(.+)|delete\s+(?:the\s+)?routine\s+(.+))$/i;
const LIST_RE =
  /^(?:quais\s+(?:sao\s+)?(?:as\s+)?minhas\s+rotinas|lista\s+(?:as\s+)?rotinas|minhas\s+rotinas|list\s+(?:my\s+)?routines|what\s+are\s+my\s+routines)$/i;

export function parseRoutineIntent(sentence) {
  const clean = String(sentence ?? "").trim().replace(/[.!?…]+$/, "");
  if (LIST_RE.test(flat(clean))) return { action: "list" };

  const del = clean.match(DELETE_RE);
  if (del) {
    const trigger = normalizeTrigger(del[1] ?? del[2]);
    return trigger ? { action: "delete", trigger } : null;
  }

  const create = clean.match(CREATE_RE);
  if (create) {
    const trigger = normalizeTrigger(create[1] ?? create[3] ?? create[5]);
    const steps = (create[2] ?? create[4] ?? create[6] ?? "").trim();
    if (trigger && steps) return { action: "create", trigger, steps };
  }
  return null;
}

export class Routines extends EventEmitter {
  #store;

  constructor(file) {
    super();
    this.#store = createStore(file);
  }

  list() {
    const items = this.#store.get("routines", []);
    return Array.isArray(items) ? items : [];
  }

  #save(items) {
    this.#store.set("routines", items.slice(-MAX_ROUTINES));
    this.emit("change", this.list());
  }

  find(sentence) {
    const key = normalizeTrigger(sentence);
    if (!key) return null;
    return this.list().find((r) => r.trigger === key) ?? null;
  }

  create(triggerRaw, stepsRaw, parseStep) {
    const trigger = normalizeTrigger(triggerRaw);
    if (!trigger) throw new Error("Falta a frase de ativação da rotina.");
    const parsedSteps = Array.isArray(stepsRaw) ? stepsRaw : splitSteps(stepsRaw, parseStep);
    if (!parsedSteps || !parsedSteps.length) {
      throw new Error(
        `Não consegui dividir os passos da rotina "${trigger}". Use comandos simples como "volume 40 e abre a Netflix".`,
      );
    }
    const ordered = orderSteps(parsedSteps, parseStep);
    const list = this.list().filter((r) => r.trigger !== trigger);
    const entry = { trigger, steps: ordered, createdAt: new Date().toISOString() };
    this.#save([...list, entry]);
    return entry;
  }

  remove(triggerRaw) {
    const trigger = normalizeTrigger(triggerRaw);
    const before = this.list();
    const after = before.filter((r) => r.trigger !== trigger);
    if (after.length === before.length) return false;
    this.#save(after);
    return true;
  }
}
