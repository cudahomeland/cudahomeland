// Chuyển MỘT TRANG bản vẽ PDF thành ảnh PNG nền trắng (300 dpi, giới hạn cạnh dài) + ảnh nhỏ từng trang – chạy bằng pdf.js
// ngay trên trình duyệt (pdf.js tự chạy trong Web Worker riêng; không thực thi mã nhúng trong PDF).
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import rendererUrl from 'pdfjs-dist/build/pdf.renderer.min.mjs?url';
import { ctx2d, encode, makeCanvas, type Canvas2D } from './raster';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
// pdf.js 6: vẽ trang trong luồng nền riêng (OffscreenCanvas). Bản vẽ CAD hàng triệu nét (vd PDF A0 ~5 triệu đoạn)
// trước đây làm đơ tab ~2 phút mỗi lần vẽ; nay tab vẫn phản hồi và nhanh hơn ~3 lần. Trình duyệt không hỗ trợ → pdf.js tự vẽ như cũ.
if (typeof document !== 'undefined') pdfjs.GlobalWorkerOptions.rendererSrc = rendererUrl;

const TARGET_DPI = 300;
const MAX_SIDE = 8000;
/** Trình duyệt giới hạn diện tích canvas (Chrome ~268 MP, Safari ~16 MP trên iOS) → để an toàn */
const MAX_PIXELS = 64_000_000;
const THUMB_SIDE = 360;
/** PNG trang PDF lớn hơn mức này (bản vẽ có ảnh màu/nét dày đặc) → dùng JPEG chất lượng cao cho nhẹ yêu cầu tải lên */
const LARGE_PNG_BYTES = 16 * 1024 * 1024;
export const MAX_PDF_THUMBS = 200;

export interface PdfRender {
  png: Blob;
  pages: number;
  page: number;
  pageWidthPt: number;
  pageHeightPt: number;
  dpi: number;
  thumbs: Blob[];
}

/** Ảnh nhỏ JPEG (cạnh dài ≤ maxSide) thu từ canvas đã vẽ. */
async function shrink(src: Canvas2D, maxSide: number): Promise<Blob> {
  const k = Math.min(1, maxSide / Math.max(src.width, src.height));
  const t = makeCanvas(Math.max(1, Math.round(src.width * k)), Math.max(1, Math.round(src.height * k)));
  const ctx = ctx2d(t);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, t.width, t.height);
  ctx.drawImage(src as CanvasImageSource, 0, 0, t.width, t.height);
  return encode(t, 'image/jpeg', 0.8);
}

export async function pdfToPng(data: ArrayBuffer, opts: { page?: number; thumbs?: boolean; onProgress?: (msg: string) => void } = {}): Promise<PdfRender> {
  const task = pdfjs.getDocument({
    data: new Uint8Array(data),
    enableXfa: false,
    stopAtErrors: false,
    verbosity: 0,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    // Trong Web Worker không có document.fonts → vẽ chữ bằng đường nét (kết quả như nhau trên ảnh)
    disableFontFace: typeof document === 'undefined',
  });
  let doc: pdfjs.PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch (e) {
    const why = /password/i.test(String((e as Error)?.message ?? e)) ? 'file có đặt mật khẩu' : 'file hỏng hoặc không phải bản vẽ PDF hợp lệ';
    throw new Error(`Không đọc được file PDF (${why}). Thử xuất lại PDF từ phần mềm vẽ rồi tải lên.`);
  }
  try {
    const pageNo = Math.max(1, Math.floor(opts.page ?? 1));
    if (pageNo > doc.numPages) throw new Error(`Trang ${pageNo} không có trong file PDF (file có ${doc.numPages} trang)`);

    async function render(n: number, maxSide: number, dpi: number, type: 'image/png' | 'image/jpeg') {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      if (!(base.width > 0 && base.height > 0)) throw new Error('Không đọc được kích thước trang PDF');
      let scale = dpi / 72;
      scale = Math.min(scale, maxSide / Math.max(base.width, base.height));
      scale = Math.min(scale, Math.sqrt(MAX_PIXELS / (base.width * base.height)));
      const viewport = page.getViewport({ scale });
      const w = Math.max(1, Math.floor(viewport.width));
      const h = Math.max(1, Math.floor(viewport.height));
      let canvas: Canvas2D;
      if (typeof document !== 'undefined') {
        // Thẻ <canvas> để pdf.js chuyển việc vẽ sang luồng nền (cần canvas thật, không nhận canvasContext)
        const el = document.createElement('canvas');
        el.width = w;
        el.height = h;
        await page.render({ canvas: el, viewport, background: 'rgb(255,255,255)' }).promise;
        canvas = el;
      } else {
        canvas = makeCanvas(w, h);
        const ctx = ctx2d(canvas);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        await page.render({ canvas: canvas as HTMLCanvasElement, canvasContext: ctx as CanvasRenderingContext2D, viewport, background: 'rgb(255,255,255)' }).promise;
      }
      const blob = await encode(canvas, type, type === 'image/jpeg' ? 0.8 : undefined);
      page.cleanup();
      return { blob, base, scale, canvas };
    }

    opts.onProgress?.(`Đang dựng trang ${pageNo} của file PDF (bản vẽ CAD lớn có thể mất vài phút, trang vẫn dùng được)…`);
    // Máy thiếu bộ nhớ (RAM/GPU) không lưu được ảnh 8000 px → dựng lại nhỏ dần thay vì báo lỗi
    let main: Awaited<ReturnType<typeof render>> | undefined;
    let lastErr: unknown;
    for (const side of [MAX_SIDE, 6000, 4096]) {
      try {
        main = await render(pageNo, side, TARGET_DPI, 'image/png');
        break;
      } catch (e) {
        lastErr = e;
        if (!/Readback|convertToBlob|toBlob|memory|allocat|canvas|mã hoá/i.test(String((e as Error)?.message ?? e))) throw e;
        opts.onProgress?.(`Máy không đủ bộ nhớ dựng ảnh ${side} px – thử lại ở độ phân giải thấp hơn…`);
      }
    }
    if (!main) throw lastErr;
    if (main.blob.size > LARGE_PNG_BYTES) {
      const jpg = await encode(main.canvas, 'image/jpeg', 0.92).catch(() => null);
      if (jpg && jpg.size < main.blob.size) main.blob = jpg;
    }
    const thumbs: Blob[] = [];
    if (opts.thumbs) {
      const n = Math.min(doc.numPages, MAX_PDF_THUMBS);
      for (let i = 1; i <= n; i++) {
        if (n > 3) opts.onProgress?.(`Ảnh nhỏ trang ${i}/${n}…`);
        // Trang vừa vẽ: thu nhỏ từ ảnh đã có thay vì vẽ lại (bản vẽ nặng mất hàng chục giây mỗi lần vẽ)
        const reused = i === pageNo ? await shrink(main.canvas, THUMB_SIDE).catch(() => null) : null;
        thumbs.push(reused ?? (await render(i, THUMB_SIDE, 72, 'image/jpeg')).blob);
      }
    }
    return {
      png: main.blob, pages: doc.numPages, page: pageNo, pageWidthPt: Math.round(main.base.width), pageHeightPt: Math.round(main.base.height),
      dpi: Math.round(main.scale * 72), thumbs,
    };
  } finally {
    await task.destroy();
  }
}
