// Finds the browsers that accept the extension and walks the person through
// adding it to each one. No browser lets a program outside its store install an
// extension by itself, nor open the extensions page from the command line.

import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const LIST = "SOFTWARE\\Clients\\StartMenuInternet";
const FAMILIES = ["edge", "brave", "opera", "vivaldi", "yandex", "arc", "comet", "chromium", "chrome"];

/** Same value for "Microsoft Edge" and "Edge", to match what each side reports. */
export function family(name) {
  const simple = name.toLowerCase();
  return FAMILIES.find((candidate) => simple.includes(candidate)) ?? simple.trim();
}

function query(root) {
  return new Promise((resolve) => {
    execFile("reg.exe", ["query", `${root}\\${LIST}`, "/s", "/ve"], { windowsHide: true }, (err, out) => resolve(err ? "" : out));
  });
}

export function parseRegistry(output) {
  const names = new Map();
  const programs = new Map();
  let key = null;
  for (const line of output.split(/\r?\n/)) {
    const inside = line.match(/^HKEY_[^\\]+\\.*?StartMenuInternet\\([^\\]+)(\\.*)?$/i);
    if (inside) {
      key = { id: inside[1], rest: (inside[2] ?? "").toLowerCase() };
      continue;
    }
    const value = line.match(/\sREG_SZ\s+(.+)$/)?.[1].trim();
    if (!key || !value) continue;
    if (key.rest === "") names.set(key.id, value);
    if (key.rest === "\\shell\\open\\command") programs.set(key.id, value.match(/^"?(.+?\.exe)/i)?.[1]);
  }
  return [...programs].filter(([, exe]) => exe).map(([id, exe]) => ({ name: names.get(id) ?? id, exe }));
}

// Every Chromium keeps these files next to the program or in a version folder.
function isChromium(exe) {
  const folder = path.dirname(exe);
  const hasEngine = (place) => ["resources.pak", "chrome_100_percent.pak"].some((name) => fs.existsSync(path.join(place, name)));
  try {
    return (
      hasEngine(folder) ||
      fs.readdirSync(folder).some((entry) => /^\d+\./.test(entry) && hasEngine(path.join(folder, entry)))
    );
  } catch {
    return false;
  }
}

export async function findBrowsers() {
  const found = parseRegistry((await Promise.all(["HKCU", "HKLM"].map(query))).join("\n"));
  const unique = new Map(found.map((browser) => [browser.exe.toLowerCase(), browser]));
  return [...unique.values()].filter(({ exe }) => isChromium(exe));
}

export function writeGuide(file, extensionDir) {
  const escape = (value) => value.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
  fs.writeFileSync(
    file,
    `<!doctype html>
<html lang="pt-BR">
<meta charset="utf-8">
<title>Adicionar a extensão Midnight APX</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-content: center; background: #05070f; color: #e8edff; font: 18px/1.6 "Segoe UI", sans-serif; }
  main { width: min(680px, 90vw); }
  h1 { font-size: 28px; font-weight: 600; }
  li { margin-bottom: 26px; }
  code { display: block; margin: 8px 0; padding: 10px 14px; border-radius: 8px; background: #131a30; font-size: 16px; overflow-wrap: anywhere; user-select: all; }
  button { padding: 7px 16px; border: 1px solid #3a4775; border-radius: 8px; background: none; color: inherit; font: inherit; font-size: 16px; cursor: pointer; }
  button:hover { background: #131a30; }
  p { color: #a3afd4; }
</style>
<main>
  <h1>Adicionar a extensão Midnight APX</h1>
  <ol>
    <li>Copie o endereço, cole na barra lá em cima e aperte Enter.<code>chrome://extensions</code><button>Copiar endereço</button></li>
    <li>Ligue o <b>Modo do desenvolvedor</b>.</li>
    <li>Clique em <b>Carregar sem compactação</b>, cole o caminho da pasta e confirme.<code>${escape(extensionDir)}</code><button>Copiar caminho</button></li>
  </ol>
  <p>Quando terminar, o Midnight percebe sozinho e continua.</p>
</main>
<script>
  for (const button of document.querySelectorAll("button")) {
    button.onclick = async () => {
      await navigator.clipboard.writeText(button.previousElementSibling.textContent);
      button.textContent = "Copiado";
    };
  }
</script>
</html>
`,
  );
}

export function openGuide(exe, file) {
  spawn(exe, [pathToFileURL(file).href], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
}
