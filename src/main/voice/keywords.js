// Turns any word into the pieces the wake word model understands.

// Best scoring word by word split, the same method the model was trained with.
export function encodeKeyword(phrase, scores) {
  return plain(phrase)
    .split(" ")
    .map((word) => {
      const target = `▁${word}`;
      const best = [{ score: 0, pieces: [] }];
      for (let end = 1; end <= target.length; end++) {
        for (let start = 0; start < end; start++) {
          const piece = target.slice(start, end);
          if (!best[start] || !(piece in scores)) continue;
          const score = best[start].score + scores[piece];
          if (!best[end] || score > best[end].score) best[end] = { score, pieces: [...best[start].pieces, piece] };
        }
      }
      return best[target.length].pieces.join(" ");
    })
    .join(" ");
}

// The model learned English. These are the words it hears when Brazilians say
// each name, taken from what it transcribed.
const SPELLINGS = {
  MIDNIGHT: ["ME THE NIGHT", "MEET NIGHT", "ME THE LIGHT"],
  JARVIS: ["JAVAS", "JOVICE", "CHARVIS"],
  FRIDAY: ["FRY DAY"],
  ALFRED: ["ALFIDGE", "AL FITTED", "OH FRIDGE", "AL FREDGE"],
  ATENA: ["ATTENA", "ATHENA", "A TENNER"],
  COMPUTADOR: ["COMPUTER DOOR", "COMPUTA DOOR"],
};

// Words that were recognized well in our tests, best first.
export const SUGGESTED_WORDS = ["Midnight", "Alfred", "Atena", "Friday", "Jarvis"];

export const SENSITIVITY = {
  low: { boost: 2.5, threshold: 0.1, paths: 4 },
  normal: { boost: 2.5, threshold: 0.1, paths: 12 },
  high: { boost: 3, threshold: 0.05, paths: 12 },
};

export function keywordLines(word, scores) {
  const name = plain(word);
  return [name, ...(SPELLINGS[name] ?? [])].map((spelling) => `${encodeKeyword(spelling, scores)} @WAKE\n`).join("");
}

export function isWakeWord(value) {
  if (typeof value !== "string" || value.length > 40) return false;
  return /^[A-Z]+( [A-Z]+){0,3}$/.test(plain(value)) && plain(value).length >= 4;
}

function plain(value) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").replaceAll("-", " ").replace(/\s+/g, " ").trim().toUpperCase();
}

const GREETING = /^(hey|ei|oi|ok|okay|ola)$/;

/** Finds the wake word at the start of a transcript, even misspelled, and returns what follows it. */
export function splitWakeWord(text, word) {
  const simple = (value) => plain(value).toLowerCase().replaceAll(" ", "");
  const target = simple(word);
  const words = [...text.matchAll(/[\p{L}\p{N}]+/gu)].slice(0, 6);
  if (words.length && GREETING.test(simple(words[0][0]))) words.shift();
  let cut = 0;
  let closest = Math.floor(target.length / 4) + 1;
  let joined = "";
  for (const match of words) {
    joined += simple(match[0]);
    const distance = editDistance(joined, target);
    if (distance >= closest) continue;
    closest = distance;
    cut = match.index + match[0].length;
  }
  return { found: cut > 0, text: text.slice(cut).replace(cut ? /^[\s,.!?:;-]+/ : /^\s+/, "").trimEnd() };
}

function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}
