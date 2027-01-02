// Renderer for OpenUltron-style Floating AI Cursor + Target-Lock Brackets + Top Status Pill.

const { midnight } = window;
const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d");
const pill = document.getElementById("pill");
const stepEl = document.getElementById("step");
const labelEl = document.getElementById("label");
const kbdEl = document.getElementById("kbd");
const elapsedEl = document.getElementById("elapsed");

let accent = "#ff3b3b";
let phase = "idle";
let startedAt = 0;
let stepNum = 1;
let cursor = { x: window.innerWidth / 2, y: window.innerHeight / 2, tx: window.innerWidth / 2, ty: window.innerHeight / 2, active: false };
let targetRect = null;
let targetLockAt = 0;
let rippleAt = 0;
let chip = { verb: "", label: "" };
const trail = [];

function resize() {
  const dpr = devicePixelRatio || 1;
  canvas.width = Math.round(window.innerWidth * dpr);
  canvas.height = Math.round(window.innerHeight * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
resize();
window.addEventListener("resize", resize);

midnight.onMessage((msg) => {
  if (msg.type !== "pilot") return;
  if (msg.accent) {
    accent = msg.accent;
    pill.style.setProperty("--acc", accent);
  }
  const ox = msg.originX ?? 0;
  const oy = msg.originY ?? 0;

  if (msg.phase === "idle") {
    phase = "idle";
    cursor.active = false;
    targetRect = null;
    trail.length = 0;
    pill.classList.remove("visible");
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    return;
  }

  if (phase === "idle" || msg.phase === "step") {
    if (phase === "idle") startedAt = performance.now();
  }
  phase = msg.phase;
  if (msg.step) stepNum = msg.step;
  pill.dataset.phase = msg.phase === "done" ? "done" : msg.phase === "halted" ? "halted" : "busy";
  stepEl.textContent = String(stepNum).padStart(2, "0");
  if (msg.label) labelEl.textContent = msg.label;
  kbdEl.hidden = msg.phase === "done" || msg.phase === "halted";
  pill.classList.add("visible");

  if (msg.phase === "target" && msg.x != null && msg.y != null) {
    cursor.active = true;
    cursor.tx = msg.x - ox;
    cursor.ty = msg.y - oy;
    targetRect = msg.rect
      ? { x: msg.rect.x - ox, y: msg.rect.y - oy, w: msg.rect.w, h: msg.rect.h }
      : null;
    targetLockAt = performance.now();
    rippleAt = performance.now() + 180;
    chip = { verb: msg.verb || "click", label: msg.label || "" };
  }
});

function drawBrackets(rect, now) {
  const age = Math.min(1, (now - targetLockAt) / 220);
  const expand = (1 - age) * 18;
  const x = rect.x - expand;
  const y = rect.y - expand;
  const w = rect.w + expand * 2;
  const h = rect.h + expand * 2;
  const len = Math.max(8, Math.min(20, Math.min(w, h) * 0.35));

  ctx.save();
  ctx.fillStyle = `${accent}18`;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  ctx.shadowColor = accent;
  ctx.shadowBlur = 10;

  const corners = [
    [x, y, 1, 1],
    [x + w, y, -1, 1],
    [x, y + h, 1, -1],
    [x + w, y + h, -1, -1],
  ];
  for (const [cx, cy, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx + dx * len, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + dy * len);
    ctx.stroke();
  }
  ctx.restore();
}

function drawCursor(now) {
  // Smooth spring glide toward target
  cursor.x += (cursor.tx - cursor.x) * 0.24;
  cursor.y += (cursor.ty - cursor.y) * 0.24;

  trail.push({ x: cursor.x, y: cursor.y });
  if (trail.length > 14) trail.shift();

  // Glowing motion trail
  for (let i = 1; i < trail.length; i++) {
    const t = i / trail.length;
    ctx.strokeStyle = accent;
    ctx.globalAlpha = t * 0.45;
    ctx.lineWidth = t * 4;
    ctx.beginPath();
    ctx.moveTo(trail[i - 1].x, trail[i - 1].y);
    ctx.lineTo(trail[i].x, trail[i].y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Click ripple
  const rAge = (now - rippleAt) / 420;
  if (rAge > 0 && rAge < 1) {
    ctx.save();
    ctx.strokeStyle = accent;
    ctx.globalAlpha = 1 - rAge;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cursor.tx, cursor.ty, 8 + rAge * 28, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Dart AI pointer
  ctx.save();
  ctx.translate(cursor.x, cursor.y);
  ctx.shadowColor = accent;
  ctx.shadowBlur = 14;
  ctx.fillStyle = accent;
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(16, 10);
  ctx.lineTo(8, 12);
  ctx.lineTo(5, 20);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Floating step chip next to cursor
  if (chip.label) {
    const text = `[${String(stepNum).padStart(2, "0")}] ${chip.verb}: ${chip.label}`;
    ctx.shadowBlur = 0;
    ctx.font = '600 12px "Segoe UI", sans-serif';
    const tw = Math.min(240, ctx.measureText(text).width + 18);
    ctx.fillStyle = "rgba(8, 11, 22, 0.92)";
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(18, 16, tw, 24, 7);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#eef2ff";
    ctx.fillText(text.slice(0, 34), 26, 32);
  }
  ctx.restore();
}

function frame(now) {
  requestAnimationFrame(frame);
  if (phase === "idle") return;
  if (phase !== "done" && phase !== "halted") {
    elapsedEl.textContent = `${((now - startedAt) / 1000).toFixed(1)}s`;
  }
  ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  if (targetRect) drawBrackets(targetRect, now);
  if (cursor.active) drawCursor(now);
}
requestAnimationFrame(frame);
