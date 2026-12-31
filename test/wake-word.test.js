import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ROOT } from "../src/main/config.js";

// The installed detector binary is the Windows one.
const options = { skip: process.platform !== "win32" && "só no Windows" };

const modelsDir = path.join(ROOT, "models");

async function detections(name, word = "Midnight") {
  const { createWakeWord } = await import("../src/main/voice/wake-word.js");
  const keywordsFile = path.join(os.tmpdir(), `midnight-${process.pid}.txt`);
  const detector = createWakeWord({ modelsDir, keywordsFile, word, sensitivity: "normal" });
  const pcm = fs.readFileSync(path.join(ROOT, "test", "fixtures", name)).subarray(44);
  let count = 0;
  for (let i = 0; i + 2560 <= pcm.length; i += 2560) {
    if (detector.detect(Buffer.from(pcm.subarray(i, i + 2560)))) count++;
  }
  return count;
}

test("reconhece “Midnight, que horas são?”", options, async () => {
  assert.equal(await detections("midnight.wav"), 1);
});

test("não confunde com “meia-noite”", options, async () => {
  assert.equal(await detections("meia-noite.wav"), 0);
});

test("a palavra escolhida substitui a anterior", options, async () => {
  assert.equal(await detections("midnight.wav", "Jarvis"), 0);
  assert.equal(await detections("jarvis.wav", "Jarvis"), 1);
});

test("separa fala de silêncio", options, async () => {
  const { createSpeechDetector } = await import("../src/main/voice/wake-word.js");
  const hasSpeech = createSpeechDetector({ modelsDir });
  const pcm = fs.readFileSync(path.join(ROOT, "test", "fixtures", "midnight.wav")).subarray(44);
  const heard = [];
  for (let i = 0; i + 2560 <= pcm.length; i += 2560) heard.push(hasSpeech(Buffer.from(pcm.subarray(i, i + 2560))));
  assert.ok(heard.filter(Boolean).length > heard.length / 3);
  for (let i = 0; i < 12; i++) assert.equal(hasSpeech(Buffer.alloc(2560)) && i > 8, false);
});
