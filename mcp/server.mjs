// The part of an MCP server (stdio) that both tool sets share.

import { createInterface } from "node:readline";

export const SAY = {
  type: "string",
  description:
    "Frase final, dita ao usuário se TODOS os passos derem certo, e o pedido acaba aí. Só para ordens cuja resposta você já sabe. Se ele quer saber algo que está na tela (me diz, qual, quanto, lê), não preencha: você recebe o resultado e responde. Se receber o resultado de volta, a frase não foi dita.",
};

export const tool = (name, description, properties, required = []) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
});

export const text = (value) => ({ content: [{ type: "text", text: value }] });
export const failure = (value) => ({ ...text(value), isError: true });

// Some models write the list of steps as text.
function normalize({ steps, ...args }) {
  if (steps === undefined) return args;
  const list = typeof steps === "string" ? JSON.parse(steps) : steps;
  return { ...args, steps: Array.isArray(list) ? list : [list] };
}

/** call(name, args) returns the tool result, and cancel() runs when the person stops the request. */
export function serve({ name, tools, call, cancel = () => {} }) {
  const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");

  async function handle({ method, params }) {
    switch (method) {
      case "initialize":
        return { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name, version: "2.0.0" } };
      case "ping":
        return {};
      case "tools/list":
        return { tools };
      case "tools/call":
        if (!tools.some((entry) => entry.name === params.name)) break;
        try {
          return await call(params.name, normalize(params.arguments ?? {}));
        } catch (err) {
          return failure(err.message);
        }
    }
    throw Object.assign(new Error("Method not found"), { code: -32601 });
  }

  createInterface({ input: process.stdin })
    .on("line", async (line) => {
      if (!line.trim()) return;
      const request = JSON.parse(line);
      if (request.method === "notifications/cancelled") cancel();
      if (request.id === undefined) return;
      try {
        write({ id: request.id, result: await handle(request) });
      } catch (err) {
        write({ id: request.id, error: { code: err.code ?? -32603, message: err.message } });
      }
    })
    .on("close", () => process.exit(0));
}
