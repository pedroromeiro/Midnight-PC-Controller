// Unified Core Visual Controller supporting 3 live switchable cores:
// 1. "eclipse"  — Original Midnight APX Lunar Eclipse + 24h Dial
// 2. "neural"   — OpenUltron's 96k-grain WebGL2 Neural Orb + 230-neuron synapse web
// 3. "sentinel" — Offline 3D Holographic Humanoid Sentinel bust

import { resolveAccent, isGreyish } from "./accent.js";
import { startEclipse } from "./eclipse.js";
import { NeuralOrb } from "./neural-orb.js";
import { OrbParams, resolveOrbState } from "./orb-states.js";
import { SentinelRenderer } from "./sentinel.js";

export function startCore({ eclipseCanvas, neuralCanvas, sentinelCanvas, dialCanvas, readLevel }) {
  const eclipse = startEclipse({ canvas: eclipseCanvas, dial: dialCanvas, readLevel });
  const neural = NeuralOrb.create(neuralCanvas, 64000);
  const sentinel = new SentinelRenderer(sentinelCanvas);
  const orbParams = new OrbParams(0.32);

  let mode = "eclipse";
  let state = "offline";
  let accentHex = resolveAccent("midnight");
  let wakeAt = -Infinity;
  let doneAt = -Infinity;
  let errorAt = -Infinity;
  let stateChangedAt = performance.now();
  let lastOrbState = "idle";
  let last = performance.now();
  let start = last;
  let smoothLevel = 0;
  let skip = false;

  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  function syncVisibility() {
    const useNeural = mode === "neural" && Boolean(neural);
    const useSentinel = mode === "sentinel";
    const useEclipse = !useNeural && !useSentinel;
    eclipseCanvas.hidden = !useEclipse;
    dialCanvas.hidden = !useEclipse;
    neuralCanvas.hidden = !useNeural;
    sentinelCanvas.hidden = !useSentinel;
    document.body.dataset.core = useNeural ? "neural" : useSentinel ? "sentinel" : "eclipse";
  }
  syncVisibility();

  function resizeSquare(canvas, maxDpr = 1.75) {
    const dpr = Math.min(devicePixelRatio || 1, maxDpr);
    const side = Math.max(8, Math.round(Math.min(canvas.clientWidth, canvas.clientHeight) * dpr));
    if (canvas.width !== side || canvas.height !== side) {
      canvas.width = side;
      canvas.height = side;
    }
  }

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const rawLevel = readLevel();
    smoothLevel += (rawLevel - smoothLevel) * (1 - Math.exp(-dt * (rawLevel > smoothLevel ? 22 : 7)));

    if (mode === "neural" && neural) {
      skip = !skip;
      if (skip && (state === "idle" || state === "offline")) return;
      resizeSquare(neuralCanvas, 1.5);
      const orbState = resolveOrbState({
        phase: state,
        effort: "normal",
        wakeAt,
        doneAt,
        errorAt,
        now,
      });
      if (orbState !== lastOrbState) {
        lastOrbState = orbState;
        stateChangedAt = now;
      }
      const speedMul = calm.matches ? 0.3 : 1;
      const params = orbParams.step(orbState, dt * speedMul);
      neural.render({
        t: ((now - start) / 1000) * speedMul,
        dt: dt * speedMul,
        params,
        stateAge: (now - stateChangedAt) / 1000,
        amp: state === "speaking" ? smoothLevel : 0,
        listen: state === "listening" ? smoothLevel : 0,
        sinceWake: (now - wakeAt) / 1000,
        sinceDone: (now - doneAt) / 1000,
        accent: isGreyish(accentHex) ? "#ff2a1f" : accentHex,
      });
    } else if (mode === "sentinel") {
      resizeSquare(sentinelCanvas, 1.75);
      sentinel.render({
        t: ((now - start) / 1000) * (calm.matches ? 0.25 : 1),
        dt,
        state,
        level: smoothLevel,
        accent: accentHex,
      });
    }
  }
  requestAnimationFrame(frame);

  return {
    setState(next) {
      state = next;
      eclipse.setState(next);
    },
    setCore(next) {
      mode = ["eclipse", "neural", "sentinel"].includes(next) ? next : "eclipse";
      syncVisibility();
    },
    setAccent(choice) {
      accentHex = resolveAccent(choice);
    },
    pulseWake() {
      wakeAt = performance.now();
    },
    pulseDone() {
      doneAt = performance.now();
    },
    pulseError() {
      errorAt = performance.now();
    },
  };
}
