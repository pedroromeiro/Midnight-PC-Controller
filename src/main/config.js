import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// Files that other programs read cannot live inside the app archive.
export const RESOURCES = path.basename(ROOT) === "app.asar" ? path.dirname(ROOT) : ROOT;
export const EXTENSION_ID = "apldlgnckjhniikjgjaemhmdjijgbnim";
export const HUB_PORT = 47800;

// The extension and the MCP server both read this file, so pairing needs no
// manual step. Web pages cannot: it is not a web accessible resource.
export function loadPairing(port, file) {
  let token = null;
  try {
    token = JSON.parse(fs.readFileSync(file, "utf8")).token;
  } catch {}
  if (!token) token = randomBytes(32).toString("hex");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ port, token }, null, 2) + "\n");
  return token;
}
