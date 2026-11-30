// Generates the PWA icons in apps/web/public/icons: a soft aurora arc on night blue.
// No dependencies and no external assets: pixels are computed here and written as PNG with node:zlib.
// Run: node apps/web/scripts/make-icons.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const OUT = new URL('../public/icons/', import.meta.url);

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const [r, g, b] = pixel((x + 0.5) / size, (y + 0.5) / size);
      const i = y * (size * 3 + 1) + 1 + x * 3;
      raw[i] = r;
      raw[i + 1] = g;
      raw[i + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const TOP = hex('#0E1834');
const BOTTOM = hex('#05070D');
const GREEN = hex('#4CF2A0');
const TEAL = hex('#2BC4C9');
const VIOLET = hex('#9B7BFF');

/** `scale` < 1 shrinks the arc toward the centre (maskable icons keep it inside the safe zone). */
function aurora(scale) {
  return (u, v) => {
    const x = 0.5 + (u - 0.5) / scale;
    const y = 0.5 + (v - 0.5) / scale;
    let c = mix(TOP, BOTTOM, Math.min(1, Math.max(0, v)));
    const dx = x - 0.5;
    const dy = y - 1.12;
    const d = Math.hypot(dx, dy) - 0.66; // distance from the arc (positive = above it)
    const side = Math.min(1, Math.abs(dx) / 0.55);
    const core = Math.exp(-((d / 0.022) ** 2));
    const curtain = d > 0 ? Math.exp(-d / 0.13) * (0.8 + 0.2 * Math.cos(Math.atan2(dy, dx) * 38) ** 2) : Math.exp(-((d / 0.03) ** 2));
    const hue = d > 0.05 ? mix(mix(GREEN, TEAL, side), VIOLET, Math.min(1, (d - 0.05) / 0.18)) : mix(GREEN, TEAL, side);
    const a = Math.min(1, 0.8 * core + 0.32 * curtain) * (1 - 0.45 * side);
    c = mix(c, hue, a);
    return c.map((n) => Math.round(Math.min(255, Math.max(0, n))));
  };
}

mkdirSync(OUT, { recursive: true });
for (const [name, size, scale] of [['icon-192.png', 192, 1], ['icon-512.png', 512, 1], ['icon-maskable-512.png', 512, 0.8], ['apple-touch-icon.png', 180, 0.92]]) {
  writeFileSync(new URL(name, OUT), png(size, aurora(scale)));
  console.log('wrote', name);
}
