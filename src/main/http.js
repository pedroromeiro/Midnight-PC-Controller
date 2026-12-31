// Requests to AI and voice providers, with errors a person can act on.

const TIMEOUT_MS = 30000;

export async function ask(name, url, options = {}, fetchImpl = fetch) {
  const timeout = AbortSignal.timeout(options.timeout ?? TIMEOUT_MS);
  let response;
  try {
    response = await fetchImpl(url, {
      ...options,
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
  } catch (err) {
    if (options.signal?.aborted) throw err;
    throw new Error(
      timeout.aborted ? `${name} demorou demais para responder.` : `Não consegui falar com ${name}. Confira a internet e o endereço.`,
    );
  }
  if (response.ok) return response;
  const detail = errorDetail(await response.text().catch(() => ""));
  const refused = response.status === 401 || response.status === 403 || /api.?key.*(invalid|not valid)|invalid.*api.?key/i.test(detail);
  if (refused) throw new Error(`${name} recusou a chave.${detail ? ` ${detail}` : ""}`);
  if (response.status === 402) throw new Error(`${name}: sem créditos nessa conta.`);
  if (response.status === 429) throw new Error(`${name}: limite de uso atingido. ${detail}`.trim());
  throw new Error(`${name} respondeu ${response.status}. ${detail}`.trim());
}

export async function askJson(name, url, options, fetchImpl) {
  const response = await ask(name, url, options, fetchImpl);
  try {
    return await response.json();
  } catch {
    throw new Error(`${name} não devolveu uma resposta válida. Confira o endereço.`);
  }
}

function errorDetail(body) {
  let found = body;
  try {
    const json = JSON.parse(body);
    const error = (Array.isArray(json) ? json[0] : json) ?? {};
    found = [error.error?.message, error.detail?.message, error.message, error.error, error.detail, error.err_msg].find(
      (value) => typeof value === "string",
    );
  } catch {
    if (/<\w+/.test(body)) found = "";
  }
  return String(found ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
}

export async function* parseEventStream(body) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop();
    for (const block of blocks) {
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data && data !== "[DONE]") yield JSON.parse(data);
    }
  }
}
