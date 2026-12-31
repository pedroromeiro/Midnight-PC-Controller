// Some models now and then write a tool call as plain text instead of making
// it. That text must not be shown or spoken, and the call has to be redone.

const LEAK = /<\s*\/?\s*[|｜]|<\s*\/?\s*(?:tool_?calls?|function_?calls?|invoke|parameter)\b|<function=|\[TOOL_CALLS?\]/i;
const PARTIAL = /<[^<>\s]{0,16}$/;

export const REDO =
  "[aviso automático do aplicativo] A sua última chamada de ferramenta saiu como texto e não foi executada. Faça a chamada de novo, agora de verdade, e continue o pedido. Não comente este aviso.";

/** Splits a reply into what the user may see and whether it had a leaked call. */
export function withoutLeak(text) {
  const start = text.search(LEAK);
  return start < 0 ? { text, leaked: false } : { text: text.slice(0, start).trimEnd(), leaked: true };
}

/** Same, for a reply still being written: holds back what may become a leak. */
export function safeSoFar(text) {
  const result = withoutLeak(text);
  return result.leaked ? result.text : text.replace(PARTIAL, "");
}
