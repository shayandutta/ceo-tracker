// Renders the app icon to PNG (192, 512, 512 maskable) with no dependencies.
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
const BG = [0x10, 0xb9, 0x81]; // emerald #10B981
const FG = [0x14, 0x12, 0x10]; // ink #141210

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const segDist = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};
function inRoundRect(x, y, s, r) {
  const cx = Math.max(r, Math.min(s - r, x)), cy = Math.max(r, Math.min(s - r, y));
  return Math.hypot(x - cx, y - cy) <= r;
}

function render(size, maskable) {
  const buf = Buffer.alloc(size * size * 4);
  const k = size / 512;
  const scale = maskable ? 0.72 : 1;
  const off = (512 - 512 * scale) / 2;
  const P = (v) => (off + v * scale) * k;
  const segs = [[128, 176, 384, 176], [384, 176, 384, 352], [384, 352, 128, 352], [128, 352, 128, 176], [128, 184, 256, 272], [256, 272, 384, 184]]
    .map(([a, b, c, d]) => [P(a), P(b), P(c), P(d)]);
  const half = 14 * k * scale;
  const SS = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let bg = 0, fg = 0;
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const px = x + (sx + 0.5) / SS, py = y + (sy + 0.5) / SS;
        const inside = maskable ? true : inRoundRect(px, py, size, 112 * k);
        if (!inside) continue;
        bg++;
        if (segs.some(([ax, ay, bx, by]) => segDist(px, py, ax, ay, bx, by) <= half)) fg++;
      }
      const n = SS * SS, i = (y * size + x) * 4;
      const a = bg / n, f = bg ? fg / bg : 0;
      for (let c = 0; c < 3; c++) buf[i + c] = Math.round(BG[c] * (1 - f) + FG[c] * f);
      buf[i + 3] = Math.round(a * 255);
    }
  }
  return png(size, buf);
}

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'icon-192.png'), render(192, false));
fs.writeFileSync(path.join(OUT, 'icon-512.png'), render(512, false));
fs.writeFileSync(path.join(OUT, 'icon-512-maskable.png'), render(512, true));
// iOS home screen: full-bleed square (iOS rounds the corners itself).
fs.writeFileSync(path.join(OUT, 'apple-touch-icon.png'), render(180, true));
console.log('icons written to public/icons');
