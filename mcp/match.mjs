// Finds page elements by what is written on them. The extension describes each
// one in a line such as: [0:12] link "Entrar" (/login)

const LINE = /^\[(\d+:\d+)\] (\S+(?: \S+)*?) "(.*)"(?: \((.*)\))?$/;

export const plain = (value) =>
  String(value ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    // "1.776" and "1776" are the same number.
    .replace(/(?<=\d)[.,\u00A0\u202F](?=\d{3}(?!\d))/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+%$#]+/gu, " ")
    .trim();

export function parseElements(page) {
  return page
    .split("\n")
    .map((line) => line.match(LINE))
    .filter(Boolean)
    .map(([, ref, kind, name, notes = ""]) => ({ ref, kind, name, notes }));
}

function score(name, wanted) {
  if (!name || !wanted) return 0;
  if (name === wanted) return 100;
  if (name.startsWith(`${wanted} `)) return 80;
  if (` ${name} `.includes(` ${wanted} `)) return 60;
  const words = wanted.split(" ");
  if (words.length > 1 && words.every((word) => ` ${name} `.includes(` ${word} `))) return 45;
  return wanted.length > 2 && name.includes(wanted) ? 40 : 0;
}

/** Whether a name is the one that was asked for, and not only similar. */
export const isSure = (element, wanted) => wanted.startsWith("/") || score(plain(element.name), plain(wanted)) >= 80;

/** Elements that answer to a name, best first. Something like "/watch" looks at the address of the links. */
export function findElements(elements, wanted, { field = false } = {}) {
  const usable = elements.filter(({ kind, notes }) => !/desativado/.test(notes) && (!field || /^(campo|busca|lista)/.test(kind)));
  if (wanted.startsWith("/")) return usable.filter(({ notes }) => notes.split(", ").some((note) => note.startsWith(wanted)));
  const name = plain(wanted);
  return usable
    .map((element, index) => ({ element, index, points: score(plain(element.name), name) }))
    .filter(({ points }) => points > 0)
    .sort((a, b) => b.points - a.points || a.index - b.index)
    .map(({ element }) => element);
}
