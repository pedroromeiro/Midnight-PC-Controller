import assert from "node:assert/strict";
import { test } from "node:test";
import { ACCENT_PRESETS, contrast, isGreyish, parseHex, readableAccent, resolveAccent } from "../src/renderer/accent.js";
import { ORB_PARAMS, OrbParams, resolveOrbState } from "../src/renderer/orb-states.js";

test("OKLCH accent garante contraste legível em fundo preto para qualquer cor", () => {
  const black = [0, 0, 0];
  for (const hex of ["#000000", "#0a0a40", "#112200", "#ffff00", "#ffffff", "#ff2a1f", "#3366ff"]) {
    const safe = readableAccent(hex);
    const ratio = contrast(parseHex(safe), black);
    assert.ok(ratio >= 4.2, `${hex} -> ${safe} teve contraste baixo: ${ratio.toFixed(2)}`);
  }
  assert.equal(isGreyish("#808080"), true);
  assert.equal(isGreyish("#ff2a1f"), false);
  assert.equal(resolveAccent("ultron"), "#ff2a1f");
  assert.equal(ACCENT_PRESETS.length, 8);
});

test("Neural Orb resolve prioridades de estado e suaviza os 16 parâmetros", () => {
  assert.equal(resolveOrbState({ phase: "idle", effort: "normal", wakeAt: -Infinity, doneAt: -Infinity, errorAt: -Infinity, now: 5000 }), "idle");
  assert.equal(resolveOrbState({ phase: "acting", effort: "normal", wakeAt: -Infinity, doneAt: -Infinity, errorAt: -Infinity, now: 5000 }), "tool");
  assert.equal(resolveOrbState({ phase: "acting", effort: "normal", wakeAt: 4800, doneAt: -Infinity, errorAt: -Infinity, now: 5000 }), "wake");
  assert.equal(resolveOrbState({ phase: "acting", effort: "normal", wakeAt: 4800, doneAt: -Infinity, errorAt: 4900, now: 5000 }), "error");

  const params = new OrbParams(0.2);
  const before = params.get("ring");
  params.step("tool", 0.1);
  assert.ok(params.get("ring") > before && params.get("ring") < ORB_PARAMS.tool[1]);
});
