// Local Windows WinRT OCR runner + text locator ported from OpenUltron (screen_text.py).
// Runs 100% locally via Windows.Media.Ocr — zero cloud calls.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { asksForSecret, redactText } from "./redact.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "ocr.ps1");
const PS = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32\\WindowsPowerShell\\v1.0\\powershell.exe");

const KIND_WORDS = /\b(?:bot[ãa]o|button|link|aba|tab|[íi]cone|icon|campo|field|caixa|box|menu|op[çc][ãa]o|option|item)\b/gi;

const normalize = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Parse JSON-lines output from ocr.ps1 into structured lines with words & boxes. */
export function parseOcrOutput(stdout, scale = 1) {
  const lines = [];
  for (const raw of String(stdout ?? "").split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed || !trimmed.startsWith("[")) continue;
    try {
      let arr = JSON.parse(trimmed);
      // PowerShell ConvertTo-Json unwraps single-element arrays into a 5-element word tuple
      if (arr.length === 5 && typeof arr[0] === "string" && typeof arr[1] === "number") arr = [arr];
      const words = arr
        .filter((w) => Array.isArray(w) && w.length >= 5)
        .map(([text, x, y, w, h]) => ({
          text: String(text),
          x: Math.round(Number(x) / scale),
          y: Math.round(Number(y) / scale),
          w: Math.round(Number(w) / scale),
          h: Math.round(Number(h) / scale),
        }));
      if (!words.length) continue;
      const x1 = Math.min(...words.map((w) => w.x));
      const y1 = Math.min(...words.map((w) => w.y));
      const x2 = Math.max(...words.map((w) => w.x + w.w));
      const y2 = Math.max(...words.map((w) => w.y + w.h));
      lines.push({
        text: words.map((w) => w.text).join(" "),
        words,
        x: x1,
        y: y1,
        w: x2 - x1,
        h: y2 - y1,
      });
    } catch {}
  }
  return lines;
}

/** Runs Windows WinRT OCR on a PNG/JPEG Buffer or file path. */
export async function recognizeImage(imageBufferOrPath, { scale = 1, timeoutMs = 15000 } = {}) {
  let filePath = typeof imageBufferOrPath === "string" ? imageBufferOrPath : null;
  let cleanup = false;
  if (!filePath) {
    filePath = path.join(os.tmpdir(), `midnight-ocr-${randomUUID()}.png`);
    fs.writeFileSync(filePath, imageBufferOrPath);
    cleanup = true;
  }
  try {
    const stdout = await new Promise((resolve, reject) => {
      execFile(
        PS,
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-Path", filePath],
        { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
        (err, out) => (err ? reject(err) : resolve(out)),
      );
    });
    return parseOcrOutput(stdout, scale);
  } finally {
    if (cleanup) {
      try {
        fs.unlinkSync(filePath);
      } catch {}
    }
  }
}

/** Finds all bounding boxes matching a target phrase in OCR lines. */
export function findOcrText(lines, query) {
  const cleaned = normalize(String(query ?? "").replace(KIND_WORDS, " "));
  if (!cleaned) return [];
  const targetWords = cleaned.split(" ");
  const hits = [];

  for (const line of lines) {
    const normWords = line.words.map((w) => normalize(w.text));
    // Exact contiguous word-span match
    for (let i = 0; i <= normWords.length - targetWords.length; i++) {
      let ok = true;
      for (let j = 0; j < targetWords.length; j++) {
        const w = normWords[i + j];
        const t = targetWords[j];
        if (w !== t && !(t.length >= 3 && w.includes(t))) {
          ok = false;
          break;
        }
      }
      if (ok) {
        const span = line.words.slice(i, i + targetWords.length);
        const x1 = Math.min(...span.map((w) => w.x));
        const y1 = Math.min(...span.map((w) => w.y));
        const x2 = Math.max(...span.map((w) => w.x + w.w));
        const y2 = Math.max(...span.map((w) => w.y + w.h));
        hits.push({
          text: span.map((w) => w.text).join(" "),
          x: x1,
          y: y1,
          w: x2 - x1,
          h: y2 - y1,
          cx: Math.round((x1 + x2) / 2),
          cy: Math.round((y1 + y2) / 2),
          exact: span.map((w) => normalize(w.text)).join(" ") === cleaned,
        });
        break;
      }
    }
    // Fallback whole-line contains
    if (!hits.some((h) => h.y === line.y) && normalize(line.text).includes(cleaned)) {
      hits.push({
        text: line.text,
        x: line.x,
        y: line.y,
        w: line.w,
        h: line.h,
        cx: Math.round(line.x + line.w / 2),
        cy: Math.round(line.y + line.h / 2),
        exact: false,
      });
    }
  }

  return hits.sort((a, b) => Number(b.exact) - Number(a.exact));
}

/** Formats OCR lines into safe redacted text (blocks if a password prompt is detected). */
export function formatOcrLines(lines, { maxLines = 40, allowSecrets = false } = {}) {
  const joined = lines.map((l) => l.text).join("\n");
  if (!allowSecrets && asksForSecret(joined)) {
    return { blocked: true, text: "(tela contém campo de senha/código — texto ocultado por segurança)" };
  }
  const safe = lines
    .slice(0, maxLines)
    .map((l) => redactText(l.text))
    .join("\n");
  return { blocked: false, text: safe };
}
