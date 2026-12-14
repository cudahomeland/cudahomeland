// Tạo bộ icon website từ logo biểu tượng (nền trắng → trong suốt, giữ viền mượt).
// Chạy: node tools/make-icons.mjs  (trong thư mục cloudflare, cần sharp của web/node_modules)
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../web/package.json', import.meta.url));
const sharp = require('sharp');

const SRC = fileURLToPath(new URL('./icon-src/logo-mark.jpg', import.meta.url));
const OUT = fileURLToPath(new URL('../web/public/', import.meta.url));
const RED = [233, 68, 53];

// Nền trắng → alpha theo độ "không trắng" (kênh G thấp nhất ở màu đỏ); màu giữ đúng đỏ thương hiệu
const { data, info } = await sharp(SRC).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const rgba = Buffer.alloc(info.width * info.height * 4);
for (let i = 0, j = 0; i < data.length; i += 3, j += 4) {
  const a = Math.max(0, Math.min(1, (255 - Math.min(data[i + 1], data[i + 2])) / (255 - 53)));
  rgba[j] = RED[0]; rgba[j + 1] = RED[1]; rgba[j + 2] = RED[2]; rgba[j + 3] = Math.round(a * 255);
}
const mark = sharp(rgba, { raw: { width: info.width, height: info.height, channels: 4 } }).png();
const markBuf = await mark.toBuffer();

/** Icon vuông `size` px, logo chiếm `fill` phần, nền `bg` (null = trong suốt). */
async function icon(size, fill, bg) {
  const inner = Math.round(size * fill);
  const logo = await sharp(markBuf).resize(inner, inner, { kernel: 'lanczos3' }).toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background: bg ?? { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: logo, gravity: 'center' }]).png({ compressionLevel: 9 }).toBuffer();
}

const white = { r: 255, g: 255, b: 255, alpha: 1 };
const files = {
  'favicon.png': await icon(64, 1, null),
  'favicon-32.png': await icon(32, 1, null),
  'apple-touch-icon.png': await icon(180, 0.78, white), // iOS bỏ trong suốt → nền trắng, chừa lề
  'icon-192.png': await icon(192, 0.82, white),
  'icon-512.png': await icon(512, 0.82, white),
  'icon-maskable-512.png': await icon(512, 0.62, white), // vùng an toàn cho icon bo tròn Android
};
for (const [n, b] of Object.entries(files)) writeFileSync(OUT + n, b);

// favicon.ico (16/32/48, mỗi ảnh là PNG nhúng)
const sizes = [16, 32, 48];
const pngs = await Promise.all(sizes.map((s) => icon(s, 1, null)));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let off = head.length;
sizes.forEach((s, i) => {
  const e = 6 + 16 * i;
  head[e] = s; head[e + 1] = s; head[e + 2] = 0; head[e + 3] = 0;
  head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(pngs[i].length, e + 8); head.writeUInt32LE(off, e + 12);
  off += pngs[i].length;
});
writeFileSync(OUT + 'favicon.ico', Buffer.concat([head, ...pngs]));
console.log('xong:', [...Object.keys(files), 'favicon.ico'].join(', '));
