// Files attached to the user's instructions. Text files are put inside the
// instructions; other files are kept next to them so the assistant can open them.

import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

export const FILES = "instruction-files";
const MANIFEST = "instruction-files.json";
const BINARY = new Set([
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".rtf",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".svgz", ".heic",
  ".zip", ".rar", ".7z", ".tar", ".gz", ".exe", ".dll", ".msi", ".bin", ".iso",
  ".mp3", ".wav", ".ogg", ".flac", ".m4a", ".mp4", ".mkv", ".mov", ".avi", ".webm",
  ".woff", ".woff2", ".ttf", ".otf", ".db", ".sqlite", ".psd",
]);

function manifestPath(agentDir) {
  return path.join(agentDir, MANIFEST);
}

function readManifest(agentDir) {
  try {
    const list = JSON.parse(fs.readFileSync(manifestPath(agentDir), "utf8"));
    return Array.isArray(list) ? list.filter((item) => item && typeof item.id === "string" && typeof item.name === "string" && typeof item.stored === "string") : [];
  } catch {
    return [];
  }
}

function writeManifest(agentDir, list) {
  fs.mkdirSync(agentDir, { recursive: true });
  const file = manifestPath(agentDir);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(list, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

function storedPath(agentDir, item) {
  return path.join(agentDir, FILES, item.stored);
}

function publicEntry(item) {
  return { id: item.id, name: item.name, size: item.size ?? 0, kind: item.kind === "text" ? "text" : "file" };
}

function existing(agentDir, item) {
  try { return fs.statSync(storedPath(agentDir, item)).isFile(); } catch { return false; }
}

/** The files that are there, for the settings window. */
export function listAttachments(agentDir) {
  return readManifest(agentDir).filter((item) => existing(agentDir, item)).map(publicEntry);
}

/** Whether a file is readable text that can live inside the instructions. */
export function isText(name, buffer) {
  if (BINARY.has(path.extname(name ?? "").toLowerCase())) return false;
  if (buffer.includes(0)) return false;
  try {
    // Strict UTF-8 rejects the byte sequences of pictures and compressed files.
    new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    return true;
  } catch {
    return false;
  }
}

function safeExtension(name) {
  const extension = path.extname(name ?? "");
  return /^\.[A-Za-z0-9._-]{1,12}$/.test(extension) ? extension.toLowerCase() : "";
}

/** Copies one file into the profile. Attaching a file with the same name replaces it. */
export function addAttachment(agentDir, source) {
  const name = path.basename(source);
  const buffer = fs.readFileSync(source);
  const kind = isText(name, buffer) ? "text" : "file";
  const folder = path.join(agentDir, FILES);
  fs.mkdirSync(folder, { recursive: true });
  const list = readManifest(agentDir);
  let item = list.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
  if (!item) {
    item = { id: randomBytes(6).toString("hex"), name, addedAt: Date.now() };
    list.push(item);
  }
  const stored = `${item.id}${safeExtension(name)}`;
  const old = item.stored && item.stored !== stored ? storedPath(agentDir, item) : null;
  item.stored = stored;
  item.size = buffer.length;
  item.kind = kind;
  item.chars = kind === "text" ? buffer.toString("utf8").length : 0;
  fs.writeFileSync(storedPath(agentDir, item), buffer);
  if (old) {
    try { fs.unlinkSync(old); } catch {}
  }
  writeManifest(agentDir, list);
  return publicEntry(item);
}

/** Forgets an attachment and deletes its copy. */
export function removeAttachment(agentDir, id) {
  const list = readManifest(agentDir);
  const item = list.find((entry) => entry.id === id);
  if (item) {
    try { fs.unlinkSync(storedPath(agentDir, item)); } catch {}
    writeManifest(agentDir, list.filter((entry) => entry.id !== id));
  }
  return listAttachments(agentDir);
}

/** Contents and paths to put into instructions.md. */
export function instructionAttachments(agentDir) {
  const ready = [];
  for (const item of readManifest(agentDir)) {
    if (!existing(agentDir, item)) continue;
    if (item.kind === "text") {
      try {
        ready.push({ name: item.name, kind: "text", text: fs.readFileSync(storedPath(agentDir, item), "utf8") });
      } catch {}
    } else {
      ready.push({ name: item.name, kind: "file", path: storedPath(agentDir, item), size: item.size ?? 0 });
    }
  }
  return ready;
}
