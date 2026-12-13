// Chép tài nguyên tĩnh của CesiumJS (Workers, Assets, Widgets, ThirdParty) vào public/cesium
// để trình duyệt tải theo CESIUM_BASE_URL = '/cesium'. Chạy tự động trước dev/build.
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const pkgPath = require.resolve('cesium/package.json');
const { version } = JSON.parse(await readFile(pkgPath, 'utf8'));
const src = path.join(path.dirname(pkgPath), 'Build', 'Cesium');
const dest = path.join(here, '..', 'public', 'cesium');
const stamp = path.join(dest, '.version');
const STAMP_FORMAT = 2; // tăng khi đổi danh sách file cần chép

const cesiumFresh = existsSync(stamp) && (await readFile(stamp, "utf8")) === `${version}#${STAMP_FORMAT}`;
if (!cesiumFresh) {
await mkdir(dest, { recursive: true });
for (const dir of ['Workers', 'Assets', 'Widgets', 'ThirdParty']) {
  await cp(path.join(src, dir), path.join(dest, dir), { recursive: true });
}
// Bản Cesium.js đã build + nén sẵn (UMD, gán window.Cesium) – web nạp trực tiếp file này
await cp(path.join(src, 'Cesium.js'), path.join(dest, 'Cesium.js'));
await writeFile(stamp, `${version}#${STAMP_FORMAT}`);
console.log(`✔ Đã chép tài nguyên CesiumJS ${version} vào public/cesium`);
}

// Font chuẩn + bảng mã (CMap) của pdf.js: cần để dựng đúng chữ trong bản vẽ PDF ngay trên trình duyệt quản trị
const pdfDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
const pdfDest = path.join(here, '..', 'public', 'pdfjs');
if (!existsSync(path.join(pdfDest, 'cmaps'))) {
  for (const dir of ['cmaps', 'standard_fonts']) await cp(path.join(pdfDir, dir), path.join(pdfDest, dir), { recursive: true });
  console.log('✔ Đã chép font/CMap của pdf.js vào public/pdfjs');
}
