// Dựng bản vẽ PDF quá nặng thành ảnh PNG ngay trên máy tính, bằng MuPDF.
// Dùng khi trang quản trị báo "Bản vẽ PDF quá lớn để dựng trên trình duyệt" (nét vẽ > 80 MB,
// vd QH04-QHSDD-A0FIT.pdf 370 MB: trình duyệt hết bộ nhớ, MuPDF dựng xong trong vài phút với ~1–2 GB).
// Ảnh ra cùng độ nét web tự dựng từ PDF (cạnh dài 12.000 px ≈ 256 dpi với khổ A0, nền trắng),
// rồi tải ảnh PNG đó lên mục "Bản vẽ CAD/PDF/JPG & căn chỉnh" của dự án như ảnh bình thường.
//
// Cách dùng: kéo thả file PDF vào "Dựng PDF thành PNG.cmd", hoặc
//   node pdf-to-png.mjs "<file.pdf>" [--trang 2] [--canh 12000]
// Ảnh lưu cạnh file PDF: <tên file>.png (trang khác 1: <tên file>-trang2.png).
import fs from 'node:fs';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import * as mupdf from 'mupdf';

/** Giống web (web/src/processing/pdf.ts): cạnh dài tối đa 12.000 px, 300 dpi, tối đa 110 triệu điểm ảnh */
const MAX_SIDE = 12000;
const TARGET_DPI = 300;
const MAX_PIXELS = 110_000_000;
/** Mục Bản vẽ nhận file tối đa 100 MB (api/src/files.rs MAX_UPLOAD_MB) */
const MAX_UPLOAD = 100 * 1024 * 1024;

/** In một dòng, xoá trước dòng đồng hồ đang chạy (đồng hồ ghi đè tại chỗ bằng \r) */
const say = (msg) => { process.stdout.write('\r' + ' '.repeat(78) + '\r'); console.log(msg); };
const mb = (n) => (n / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 });
const clock = (s) => (s < 60 ? `${Math.round(s)} giây` : `${Math.floor(s / 60)} phút ${String(Math.round(s % 60)).padStart(2, '0')} giây`);

function args(argv) {
  const out = { files: [], page: 1, side: MAX_SIDE };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--trang' || a === '--page') out.page = Math.max(1, parseInt(argv[++i], 10) || 1);
    else if (a === '--canh' || a === '--side') out.side = Math.min(MAX_SIDE * 2, Math.max(500, parseInt(argv[++i], 10) || MAX_SIDE));
    else out.files.push(a);
  }
  return out;
}

/** Luồng phụ: mở PDF, dựng một trang thành PNG (MuPDF chạy liền một mạch, chặn luồng đang chạy nó) */
function render({ file, pageNo, side }) {
  const doc = mupdf.Document.openDocument(fs.readFileSync(file), 'application/pdf');
  const pages = doc.countPages();
  if (pageNo > pages) throw new Error(`File chỉ có ${pages} trang, không có trang ${pageNo}`);
  const page = doc.loadPage(pageNo - 1);
  const [x0, y0, x1, y1] = page.getBounds();
  const w = x1 - x0, h = y1 - y0;
  let k = TARGET_DPI / 72;
  k = Math.min(k, side / Math.max(w, h));
  k = Math.min(k, Math.sqrt(MAX_PIXELS / (w * h)));
  parentPort.postMessage({ type: 'info', pages, w, h, pw: Math.floor(w * k), ph: Math.floor(h * k), dpi: Math.round(k * 72) });
  const pix = page.toPixmap(mupdf.Matrix.scale(k, k), mupdf.ColorSpace.DeviceRGB, false, true);
  pix.setResolution(Math.round(k * 72), Math.round(k * 72));
  const png = pix.asPNG();
  const out = path.join(path.dirname(file), `${path.basename(file, path.extname(file))}${pageNo > 1 ? `-trang${pageNo}` : ''}.png`);
  fs.writeFileSync(out, png);
  parentPort.postMessage({ type: 'done', out, bytes: png.length });
}

/** Luồng chính: chạy luồng phụ, in đồng hồ + thời gian dự kiến mỗi giây */
function convert(file, { page: pageNo, side }) {
  const t0 = Date.now();
  const size = fs.statSync(file).size;
  console.log(`\n▶ ${path.basename(file)} (${mb(size)} MB)`);
  // MuPDF không báo % → ước tính theo cỡ file (đo: QH04-QHSDD-A0FIT 370 MB ≈ 3,5–6 phút)
  const est = 20 + (size / 1e6) * 0.9;
  return new Promise((ok, fail) => {
    const wk = new Worker(new URL(import.meta.url), { workerData: { file, pageNo, side } });
    const timer = setInterval(() => {
      const s = (Date.now() - t0) / 1000;
      process.stdout.write(`\r  Đã chạy ${clock(s)}${s < est ? ` · còn khoảng ${clock(est - s)}` : ' · lâu hơn dự kiến, vẫn đang dựng'}      `);
    }, 1000);
    const stop = () => clearInterval(timer);
    wk.on('message', (m) => {
      if (m.type === 'info') {
        say(`  ${m.pages} trang · dựng trang ${pageNo} · khổ ${Math.round(m.w)}×${Math.round(m.h)} pt → ảnh ${m.pw}×${m.ph} px (${m.dpi} dpi)`);
        say(`  Đang dựng… dự kiến khoảng ${clock(est)} (máy chậm có thể lâu hơn). Đừng tắt cửa sổ này.`);
      } else if (m.type === 'done') {
        stop();
        say(`  ✔ Xong sau ${clock((Date.now() - t0) / 1000)} → ${m.out} (${mb(m.bytes)} MB)`);
        if (m.bytes > MAX_UPLOAD) say('  ⚠ Ảnh lớn hơn 100 MB – mục Bản vẽ không nhận. Chạy lại với cạnh nhỏ hơn, vd: --canh 9000');
        else say('  Tải ảnh PNG này lên mục "Bản vẽ CAD/PDF/JPG & căn chỉnh" của dự án, rồi bấm Căn chỉnh như bình thường.');
        ok(m.out);
      }
    });
    wk.on('error', (e) => { stop(); fail(e); });
    wk.on('exit', (code) => { stop(); if (code) fail(new Error(`luồng dựng dừng bất thường (mã ${code}) – có thể máy hết bộ nhớ`)); });
  });
}

if (!isMainThread) {
  render(workerData);
} else {
  const opt = args(process.argv.slice(2));
  if (!opt.files.length) {
    console.log('Kéo thả file PDF vào "Dựng PDF thành PNG.cmd", hoặc chạy: node pdf-to-png.mjs "<file.pdf>" [--trang 2] [--canh 12000]');
    process.exit(1);
  }
  let failed = 0;
  for (const f of opt.files) {
    try {
      if (!/\.pdf$/i.test(f)) throw new Error('không phải file .pdf');
      await convert(f, opt);
    } catch (e) {
      failed++;
      say(`\n  ✘ Không dựng được ${path.basename(f)}: ${e?.message ?? e}`);
    }
  }
  process.exit(failed ? 1 : 0);
}
