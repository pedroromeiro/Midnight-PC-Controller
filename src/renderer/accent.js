// OKLCH perceptual contrast-clamped accent engine ported from OpenUltron (frontend/src/lib/accent.ts).
// Guarantees >= ~4.5:1 readability on Midnight's near-black background regardless of chosen hue.

export const ACCENT_L_MIN = 0.6;
export const ACCENT_L_MAX = 0.86;

export const ACCENT_PRESETS = [
  { id: "midnight", name: "Midnight", hex: "#a9bcff" },
  { id: "ultron", name: "Ultron", hex: "#ff2a1f" },
  { id: "neon", name: "Neon", hex: "#2f9bff" },
  { id: "arc", name: "Arc", hex: "#3ee6ff" },
  { id: "crimson", name: "Crimson", hex: "#ff4d5e" },
  { id: "gold", name: "Gold", hex: "#ffc247" },
  { id: "emerald", name: "Emerald", hex: "#3dffa8" },
  { id: "violet", name: "Violet", hex: "#b388ff" },
];

export const isAccentHex = (v) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);

export function parseHex(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? "").trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function toHex([r, g, b]) {
  return "#" + [r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
}

const toLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function rgbToOklch([r, g, b]) {
  const [lr, lg, lb] = [r / 255, g / 255, b / 255].map(toLin);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const C = Math.hypot(A, B);
  const H = ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
  return [L, C, H];
}

function oklchToLinear(L, C, H) {
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const inGamut = (v) => v.every((c) => c >= -1e-4 && c <= 1 + 1e-4);

export function oklchToRgb(L, C, H) {
  let lo = 0;
  let hi = C;
  let lin = oklchToLinear(L, C, H);
  if (!inGamut(lin)) {
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToLinear(L, mid, H))) lo = mid;
      else hi = mid;
    }
    lin = oklchToLinear(L, lo, H);
  }
  return lin.map((c) => toSrgb(Math.min(1, Math.max(0, c))) * 255);
}

export function luminance([r, g, b]) {
  const [lr, lg, lb] = [r / 255, g / 255, b / 255].map(toLin);
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

export const isGreyish = (hex) => {
  const rgb = parseHex(hex);
  return !rgb || rgbToOklch(rgb)[1] < 0.03;
};

export function readableAccent(hex) {
  const picked = parseHex(hex);
  if (!picked) return "#a9bcff";
  const [L, C, H] = rgbToOklch(picked);
  if (L >= ACCENT_L_MIN && L <= ACCENT_L_MAX) return toHex(picked);
  return toHex(oklchToRgb(Math.min(ACCENT_L_MAX, Math.max(ACCENT_L_MIN, L)), C, H));
}

export function resolveAccent(choice) {
  const preset = ACCENT_PRESETS.find((p) => p.id === choice);
  if (preset) return preset.hex;
  if (isAccentHex(choice)) return readableAccent(choice);
  return ACCENT_PRESETS[0].hex;
}
