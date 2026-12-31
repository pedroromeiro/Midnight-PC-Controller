// Gets the programs that ship inside the installer. Run on Windows.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const OPENCODE = {
  version: "2.7.0",
  // The baseline build also runs on processors without AVX2.
  url: "https://github.com/anomalyco/opencode/releases/download/v2.7.0/opencode-windows-x64-baseline.zip",
  sha256: "1f908035437f885563af1c1613b9f23d6bb88b10ce758acf3b1bc6666700b469",
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const vendor = path.join(root, "vendor");
const engine = path.join(vendor, "midnight-engine.exe");
const stamp = path.join(vendor, "engine.version");
fs.mkdirSync(vendor, { recursive: true });

const hands = path.join(root, "node_modules/open-computer-use/dist/windows/amd64/open-computer-use.exe");
const copy = path.join(vendor, "open-computer-use.exe");
// Windows refuses to replace the file while the app is open, even with the same content.
if (!fs.existsSync(copy) || !fs.readFileSync(copy).equals(fs.readFileSync(hands))) fs.copyFileSync(hands, copy);

const current = fs.existsSync(stamp) ? fs.readFileSync(stamp, "utf8").trim() : null;
if (current !== OPENCODE.version || !fs.existsSync(engine)) {
  console.log(`Baixando o OpenCode ${OPENCODE.version}`);
  const response = await fetch(OPENCODE.url);
  if (!response.ok) throw new Error(`Download falhou: ${response.status}`);
  const zip = Buffer.from(await response.arrayBuffer());
  const hash = createHash("sha256").update(zip).digest("hex");
  if (hash !== OPENCODE.sha256) throw new Error(`Arquivo inesperado: ${hash}`);
  const file = path.join(vendor, "opencode.zip");
  fs.writeFileSync(file, zip);
  // Windows ships a tar that reads zip files.
  execFileSync(path.join(process.env.SystemRoot, "System32", "tar.exe"), ["-xf", file, "-C", vendor]);
  fs.rmSync(file);
  // Only the name changes, so its digital signature stays valid.
  fs.renameSync(path.join(vendor, "opencode.exe"), engine);
  fs.writeFileSync(stamp, OPENCODE.version);
}
