import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DEFAULTS, ROOT } from "../src/main/config.js";

// The installed detector binary is the Windows one.
const options = { skip: process.platform !== "win32" && "só no Windows" };

async function detections(name) {
  const { createWakeWord } = await import("../src/main/voice/wake-word.js");
  const detector = createWakeWord({ modelsDir: path.join(ROOT, "models"), ...DEFAULTS.wakeWord });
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
