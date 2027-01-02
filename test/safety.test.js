import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AuditLog, classifyRisk, isSensitiveTarget, normalizeKeyCombo, parseVoiceDecision } from "../src/main/safety.js";
import { asksForSecret, isLuhnCard, looksSecret, redact, redactDeep } from "../src/main/secret-redactor.js";
import { redactText } from "../mcp/redact.mjs";

test("oculta chaves de API, JWTs, PEM, cookies, OTPs e cartões Luhn", () => {
  const sample = [
    "OPENAI_API_KEY=sk-proj-abc12345678901234567890",
    "NVIDIA: nvapi-1234567890abcdefghij123456",
    "GitHub: ghp_1234567890abcdefghij123456",
    "Telegram: 123456789:AAH1234567890abcdefghijklmnop",
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.abcdefghijklmno",
    "Cookie: sid=supersecretcookievalue123",
    "Seu código de verificação é 482910",
    "Cartão 4532 0151 1283 0366",
    "Número comum 1234567890123456",
    "minha_chave_customizada_999",
  ].join("\n");

  const clean = redact(sample, ["minha_chave_customizada_999"]);
  assert.doesNotMatch(clean, /sk-proj-/);
  assert.doesNotMatch(clean, /nvapi-/);
  assert.doesNotMatch(clean, /ghp_/);
  assert.doesNotMatch(clean, /123456789:AAH/);
  assert.doesNotMatch(clean, /eyJhbGci/);
  assert.doesNotMatch(clean, /supersecretcookievalue123/);
  assert.doesNotMatch(clean, /482910/);
  assert.doesNotMatch(clean, /4532 0151 1283 0366/);
  assert.doesNotMatch(clean, /minha_chave_customizada_999/);
  assert.match(clean, /1234567890123456/, "número que não passa no algoritmo de Luhn continua visível");

  // Also verify standalone MCP redactor
  assert.equal(redactText("nvapi-1234567890abcdefghij123456"), "[oculto]");
  assert.equal(isLuhnCard("4532-0151-1283-0366"), true);
  assert.equal(isLuhnCard("1234-5678-9012-3456"), false);
  assert.equal(looksSecret("minha senha do banco é 9988"), true);
  assert.equal(looksSecret("eu estaciono no andar 3"), false);
  assert.equal(asksForSecret("Digite sua senha para entrar"), true);
  assert.equal(asksForSecret("Bem-vindo à página inicial"), false);
});

test("redação recursiva preserva estrutura e oculta campos secretos", () => {
  const obj = { user: "Ana", api_key: "secret-12345", nested: { note: "token=ghp_1234567890abcdefghij123456" } };
  const out = redactDeep(obj);
  assert.equal(out.user, "Ana");
  assert.equal(out.api_key, "[oculto]");
  assert.doesNotMatch(out.nested.note, /ghp_/);
});

test("classifica risco das ações e interpreta confirmação por voz em PT-BR e EN", () => {
  assert.equal(classifyRisk("pc_read", { app: "Notepad" }).requiresConfirm, false);
  assert.equal(classifyRisk("pc_do", { app: "Calculadora", steps: [{ click: "2" }] }).requiresConfirm, false);
  assert.equal(classifyRisk("pc_do", { app: "Explorer", steps: [{ click: "Apagar arquivo" }] }).requiresConfirm, true);
  assert.equal(classifyRisk("pc_do", { app: "Explorer", steps: [{ key: "Shift+Del" }] }).requiresConfirm, true);
  assert.equal(classifyRisk("pc_do", { app: "Bitwarden", steps: [{ click: "Copiar" }] }).risk, "high");
  assert.equal(classifyRisk("shell", { command: "Remove-Item C:\\temp\\foo" }).risk, "high");
  assert.equal(classifyRisk("shell", { command: "Get-Date" }).requiresConfirm, false);
  assert.equal(classifyRisk("assistant_gmail_send", { to: "a@b.com" }).risk, "high");

  assert.equal(normalizeKeyCombo("Shift + Control + Del"), "ctrl+shift+delete");
  assert.equal(isSensitiveTarget("Nubank"), true);
  assert.equal(isSensitiveTarget("Spotify"), false);

  assert.equal(parseVoiceDecision("sim, pode fazer"), "once");
  assert.equal(parseVoiceDecision("Yes, please!"), "once");
  assert.equal(parseVoiceDecision("não, cancela"), "reject");
  assert.equal(parseVoiceDecision("abre o youtube"), null);
});

test("auditoria salva entradas com segredos ocultados e lê em ordem reversa", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "midnight-audit-"));
  try {
    const log = new AuditLog(path.join(dir, "audit.jsonl"));
    log.record({ tool: "shell", label: "Teste", detail: "nvapi-1234567890abcdefghij123456", risk: "low" });
    log.record({ tool: "pc_do", label: "Segundo", risk: "medium" });
    const rows = log.recent(10);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].label, "Segundo");
    assert.doesNotMatch(rows[1].detail, /nvapi-/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
