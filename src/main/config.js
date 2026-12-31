import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const AGENT_DIR = path.join(ROOT, "agent");
export const EXTENSION_ID = "apldlgnckjhniikjgjaemhmdjijgbnim";

const CONFIG_FILE = path.join(ROOT, "config.json");
const PAIRING_FILE = path.join(ROOT, "extension", "pairing.json");

export const DEFAULTS = {
  hubPort: 47800,
  agent: "midnight",
  model: "apx/deepseek-v4.1-flash",
  language: "pt-BR",
  transcriptionModel: "gemini-transcribe-live-1",
  voice: { id: "78d40157e19a43ebb725f09fc6125585", model: "s2-pro" },
  wakeWord: { enabled: true, boost: 2.5, threshold: 0.1 },
  shortcuts: { talk: "Control+Alt+J", panel: "Control+Alt+H", stop: "Control+Alt+X" },
};

export function mergeConfig(base, override) {
  const result = { ...base };
  for (const [key, value] of Object.entries(override ?? {})) {
    const nested = value && typeof value === "object" && !Array.isArray(value);
    result[key] = nested ? mergeConfig(base[key] ?? {}, value) : value;
  }
  return result;
}

export function loadConfig(file = CONFIG_FILE) {
  if (!fs.existsSync(file)) return structuredClone(DEFAULTS);
  return mergeConfig(DEFAULTS, JSON.parse(fs.readFileSync(file, "utf8")));
}

// The extension and the MCP server both read this file, so pairing needs no
// manual step. Web pages cannot: it is not a web accessible resource.
export function loadPairing(port, file = PAIRING_FILE) {
  let token = null;
  try {
    token = JSON.parse(fs.readFileSync(file, "utf8")).token;
  } catch {}
  if (!token) token = randomBytes(32).toString("hex");
  fs.writeFileSync(file, JSON.stringify({ port, token }, null, 2) + "\n");
  return token;
}

export function toWslPath(windowsPath) {
  const match = windowsPath.match(/^([a-zA-Z]):[\\/](.*)$/);
  if (!match) return windowsPath.replaceAll("\\", "/");
  return `/mnt/${match[1].toLowerCase()}/${match[2].replaceAll("\\", "/")}`.replace(/\/$/, "");
}
