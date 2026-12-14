// Tạo bộ icon website từ icon gốc trong bộ nhận diện (LOGO CUDA.zip → PNG/LOGO CUDA ICON):
//   icon-do-1.png: logo đỏ nền trong suốt → favicon (tab trình duyệt)
//   icon-do-2.png: ô vuông đỏ, logo khoét rỗng → đặt trên nền trắng = logo trắng trên ô đỏ → icon màn hình chính
// Chạy: node tools/make-icons.mjs  (trong thư mục cloudflare, cần sharp của web/node_modules)
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../web/package.json', import.meta.url));
const sharp = require('sharp');

const src = (n) => fileURLToPath(new URL(`./icon-src/${n}`, import.meta.url));
const OUT = fileURLToPath(new URL('../web/public/', import.meta.url));
const WHITE = { r: 255, g: 255, b: 255, alpha: 1 };
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };

// cắt sát nội dung rồi làm vuông
const mark = await sharp(src('icon-do-1.png')).trim().toBuffer();
const tile = await sharp(src('icon-do-2.png')).trim().flatten({ background: '#ffffff' })
  .resize(1270, 1270, { fit: 'fill' }).png().toBuffer();
const red = (await sharp(tile).extract({ left: 20, top: 635, width: 1, height: 1 }).raw().toBuffer());
const RED = { r: red[0], g: red[1], b: red[2], alpha: 1 };

/** Ảnh vuông `size` px: `img` thu về `fill` phần, căn giữa trên nền `bg`. */
async function place(img, size, fill, bg) {
  const inner = Math.round(size * fill);
  const logo = await sharp(img).resize(inner, inner, { fit: 'contain', background: CLEAR, kernel: 'lanczos3' }).toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background: bg } })
    .composite([{ input: logo, gravity: 'center' }]).png({ compressionLevel: 9 }).toBuffer();
}

const files = {
  'favicon.png': await place(mark, 64, 1, CLEAR),
  'favicon-32.png': await place(mark, 32, 1, CLEAR),
  'apple-touch-icon.png': await place(tile, 180, 1, WHITE), // iOS tự bo góc
  'icon-192.png': await place(tile, 192, 1, WHITE),
  'icon-512.png': await place(tile, 512, 1, WHITE),
  'icon-maskable-512.png': await place(tile, 512, 0.72, RED), // Android bo tròn: logo nằm trong vùng an toàn
};
for (const [n, b] of Object.entries(files)) writeFileSync(OUT + n, b);

// favicon.ico (16/32/48, mỗi ảnh là PNG nhúng)
const sizes = [16, 32, 48];
const pngs = await Promise.all(sizes.map((s) => place(mark, s, 1, CLEAR)));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let off = head.length;
sizes.forEach((s, i) => {
  const e = 6 + 16 * i;
  head[e] = s; head[e + 1] = s;
  head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(pngs[i].length, e + 8); head.writeUInt32LE(off, e + 12);
  off += pngs[i].length;
});
writeFileSync(OUT + 'favicon.ico', Buffer.concat([head, ...pngs]));
console.log('xong:', [...Object.keys(files), 'favicon.ico'].join(', '));
