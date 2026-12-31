// Draws the eclipse icon in every size the app and the extension need.

import fs from "node:fs";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function draw(size) {
  const pixels = Buffer.alloc((size * 4 + 1) * size);
  const samples = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const total = [0, 0, 0, 0];
      for (let s = 0; s < samples * samples; s++) {
        const px = (x + ((s % samples) + 0.5) / samples) / size - 0.5;
        const py = (y + (Math.floor(s / samples) + 0.5) / samples) / size - 0.5;
        const edge = Math.hypot(px, py) - 0.33;
        const bead = Math.max(0, (px - py) / Math.SQRT2 / Math.hypot(px, py)) ** 24;
        const glow = edge > 0 ? Math.exp(-edge * 17) * (0.75 + bead * 0.6) : 0;
        const rim = Math.exp(-Math.abs(edge) * Math.min(70, size * 1.6)) * (0.8 + bead);
        const light = Math.min(1, glow + rim);
        const alpha = edge < 0 ? 1 : light;
        total[0] += (5 + 190 * light) * alpha;
        total[1] += (7 + 205 * light) * alpha;
        total[2] += (15 + 240 * light) * alpha;
        total[3] += alpha;
      }
      const offset = y * (size * 4 + 1) + 1 + x * 4;
      for (let c = 0; c < 3; c++) pixels[offset + c] = total[3] ? Math.min(255, total[c] / total[3]) : 0;
      pixels[offset + 3] = (255 * total[3]) / (samples * samples);
    }
  }
  return pixels;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const result = Buffer.alloc(body.length + 8);
  result.writeUInt32BE(data.length);
  body.copy(result, 4);
  result.writeUInt32BE(crc32(body), body.length + 4);
  return result;
}

function png(size) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(draw(size), { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function ico(size) {
  const image = png(size);
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(image.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, image]);
}

const files = {
  "assets/icon.png": png(256),
  "assets/icon.ico": ico(256),
  "assets/tray.png": png(32),
  "extension/icons/16.png": png(16),
  "extension/icons/48.png": png(48),
  "extension/icons/128.png": png(128),
};
for (const [name, data] of Object.entries(files)) {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}
