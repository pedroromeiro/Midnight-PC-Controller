// Echo suppression, barge-in stop words, and hesitation-aware endpointing.
// Ported from OpenUltron (frontend/src/lib/echo.ts + utterance.ts + assistant_tools.py)
// with full Brazilian Portuguese + English coverage.

const ECHO_WINDOW_MS = 20_000;
const MAX_SPOKEN_ENTRIES = 40;

const flat = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

const tokenize = (s) => flat(s).match(/[a-z0-9]+/g) ?? [];
const longTokens = (s) => tokenize(s).filter((w) => w.length > 3);

function fuzzyMatch(a, b) {
  if (a === b) return true;
  if (a.length >= 4 && b.length >= 4 && a.slice(0, 4) === b.slice(0, 4)) return true;
  return false;
}

// Instant stop/barge-in phrases (interrupts both thinking and speaking!)
const STOP_WORDS_RE =
  /^(?:(?:ei|oi|ok|okay|hey|por\s+favor|please)\s+)?(?:(?:midnight|ultron|jarvis)\s*,?\s*)?(?:para|pare|parar|para\s+tudo|pare\s+tudo|espera|espere|chega|silencio|quieto|quieta|cala\s+a\s+boca|cancela|cancelar|aborta|abortar|basta|stop|wait|hold\s+on|enough|quiet|shut\s+up|cancel|abort)(?:\s+(?:por\s+favor|please|ai|agora))?[.!?…]*$/i;

// Short confirmation words exempt from live echo rejection during listening
const CONFIRM_EXEMPT_RE = /^(?:sim|nao|ok|okay|pode|cancela|envia|manda|yes|yeah|no|nope|cancel|send|stop)$/i;

// Incomplete trailing words (hesitations) so endpointing doesn't cut off mid-clause
const STOPPED_ON_RE =
  /\b(?:e|ou|mas|com|em|no|na|nos|nas|de|do|da|dos|das|para|pra|por|porque|pois|que|um|uma|o|a|os|as|se|entao|tipo|eh|hum|ah|and|or|but|with|in|on|to|for|of|the|a|an|because|so|that|if|um|uh)$/i;

export function isStopWord(text) {
  const clean = flat(text).trim();
  return Boolean(clean) && STOP_WORDS_RE.test(clean);
}

/** True when transcript ends with an unfinished conjunction/preposition/hesitation word. */
export function isIncompleteEnding(text) {
  const clean = String(text ?? "").trim();
  if (!clean) return false;
  if (/[.!?]$/.test(clean) && !/\.\.\.$/.test(clean)) return false;
  return STOPPED_ON_RE.test(flat(clean).replace(/[,…]+$/, "").trim());
}

/** True when the user is speaking over the assistant with >= 3 distinct non-echo words. */
export function isBargeIn(heard, currentlySpoken) {
  if (isStopWord(heard)) return true;
  const words = longTokens(heard);
  if (words.length < 3) return false;
  const spoken = longTokens(currentlySpoken);
  if (!spoken.length) return true;
  let overlap = 0;
  for (const w of words) {
    if (spoken.some((s) => fuzzyMatch(w, s))) overlap++;
  }
  return overlap / words.length < 0.3;
}

/** Strips a contiguous >=3-word echo run from the start/middle of a transcript. */
export function stripEcho(heard, spokenText) {
  const hWords = String(heard ?? "").trim().split(/\s+/).filter(Boolean);
  const sNorm = tokenize(spokenText);
  if (hWords.length < 3 || sNorm.length < 3) return heard;

  const hNorm = hWords.map((w) => flat(w).replace(/[^a-z0-9]/g, ""));
  const matched = new Array(hNorm.length).fill(false);

  for (let i = 0; i < hNorm.length; i++) {
    for (let j = 0; j < sNorm.length; j++) {
      let run = 0;
      while (i + run < hNorm.length && j + run < sNorm.length && hNorm[i + run] && fuzzyMatch(hNorm[i + run], sNorm[j + run])) {
        run++;
      }
      if (run >= 3) {
        for (let k = 0; k < run; k++) matched[i + k] = true;
      }
    }
  }
  const kept = hWords.filter((_, idx) => !matched[idx]);
  return kept.join(" ").trim();
}

/** Rolling 20-second echo history tracker across all spoken sentences. */
export class EchoGuard {
  #history = [];
  #lastSpokenAt = 0;
  #current = "";

  noteSpoken(text) {
    const clean = String(text ?? "").trim();
    if (!clean) return;
    const now = Date.now();
    this.#current = clean;
    this.#lastSpokenAt = now;
    this.#history.push({ at: now, text: clean, tokens: tokenize(clean) });
    if (this.#history.length > MAX_SPOKEN_ENTRIES) this.#history.shift();
  }

  get current() {
    return this.#current;
  }

  /** Rejects heard text if it is the assistant's own voice coming back through speakers. */
  isOwnEcho(heard, { speaking = false } = {}) {
    const clean = String(heard ?? "").trim();
    if (!clean) return false;
    if (isStopWord(clean)) return false;
    if (!speaking && CONFIRM_EXEMPT_RE.test(flat(clean))) return false;

    const now = Date.now();
    this.#history = this.#history.filter((entry) => now - entry.at <= ECHO_WINDOW_MS);
    if (!this.#history.length) return false;

    // 1. Live or very recent (<1.8s) echo check (>=50% overlap of >3-char words)
    if (speaking || now - this.#lastSpokenAt < 1800) {
      const hw = longTokens(clean);
      const sw = longTokens(this.#current);
      if (hw.length >= 2 && sw.length >= 2) {
        const hits = hw.filter((w) => sw.some((s) => fuzzyMatch(w, s))).length;
        if (hits / hw.length >= 0.5) return true;
      }
    }

    // 2. Rolling 20s contiguous 3+ word run echo check (>=4 words & >=70% in runs)
    const hTok = tokenize(clean);
    if (hTok.length < 4) return false;
    const allSpoken = this.#history.flatMap((e) => e.tokens);
    const inRun = new Array(hTok.length).fill(false);

    for (let i = 0; i < hTok.length; i++) {
      for (let j = 0; j < allSpoken.length; j++) {
        let run = 0;
        while (i + run < hTok.length && j + run < allSpoken.length && fuzzyMatch(hTok[i + run], allSpoken[j + run])) {
          run++;
        }
        if (run >= 3) {
          for (let k = 0; k < run; k++) inRun[i + k] = true;
        }
      }
    }
    const covered = inRun.filter(Boolean).length;
    return covered / hTok.length >= 0.7;
  }

  /** Cleans partial echo tails when user speaks right after the assistant finishes. */
  clean(heard) {
    if (Date.now() - this.#lastSpokenAt > 4000 || !this.#current) return heard;
    return stripEcho(heard, this.#current);
  }
}
