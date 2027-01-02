import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { addAttachment, instructionAttachments, isText, listAttachments, removeAttachment } from "../src/main/attachments.js";

const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), "midnight-attach-"));

test("anexa arquivos de texto e de outros tipos às instruções", () => {
  const agent = folder();
  const source = folder();
  const rules = path.join(source, "regras.md");
  const pdf = path.join(source, "manual.pdf");
  fs.writeFileSync(rules, "Seja muito direto.");
  fs.writeFileSync(pdf, Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]));

  const text = addAttachment(agent, rules);
  const binary = addAttachment(agent, pdf);
  assert.equal(text.kind, "text");
  assert.equal(text.size, Buffer.byteLength("Seja muito direto."));
  assert.equal(binary.kind, "file");
  assert.deepEqual(listAttachments(agent).map((item) => [item.name, item.kind]), [["regras.md", "text"], ["manual.pdf", "file"]]);

  const ready = instructionAttachments(agent);
  assert.equal(ready[0].text, "Seja muito direto.");
  assert.match(ready[1].path, /\.pdf$/);
  assert.equal(isText("foto.png", Buffer.from("texto")), false);
  assert.equal(isText("nota.txt", Buffer.from("olá")), true);

  // Anexar de novo um arquivo com o mesmo nome troca o conteúdo.
  fs.writeFileSync(rules, "Agora seja breve.");
  addAttachment(agent, rules);
  assert.equal(listAttachments(agent).length, 2);
  assert.equal(instructionAttachments(agent)[0].text, "Agora seja breve.");

  const left = removeAttachment(agent, text.id);
  assert.deepEqual(left.map((item) => item.name), ["manual.pdf"]);
  assert.deepEqual(instructionAttachments(agent).map((item) => item.kind), ["file"]);
});
