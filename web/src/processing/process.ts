// Xử lý một bản vẽ trên trình duyệt → các trường gửi kèm khi tải lên (POST …/files) hoặc gửi sau (POST /admin/files/:id/artifacts).
// Thay cho tiến trình gis-worker trên máy chủ cũ. Không bao giờ sửa file gốc.
import { dxfToGeoJson } from './dxf';
import { FALLBACK_SIDES, MAX_PDF_THUMBS, MAX_SIDE, pdfToPng } from './pdf';
import { processImage } from './raster';
import { scanPdfWeight } from './pdfscan';

/** Thông số kèm thông báo tiến độ: byte đã đọc / tổng; thời gian dự kiến và tối đa (giây) của bước đang chạy. */
export interface StageInfo { done?: number; total?: number; etaSec?: number; limitSec?: number }

/**
 * Nét vẽ PDF (nén) tối đa dựng được trên trình duyệt. Đo bằng pdf.js giới hạn bộ nhớ 4 GB như một luồng trình duyệt:
 * 9 MB → 22 s / 0,5 GB; 21 MB → 29 s / 1,2 GB; 76 MB → 146 s / 4,2 GB (sát giới hạn); 370 MB → hết 8 GB sau 16 phút.
 */
export const PDF_VECTOR_LIMIT = 80e6;
/** Thời gian dựng dự kiến (giây) theo dung lượng nét vẽ: đọc ~2 s/MB + vẽ ~2 s/MB + phần cố định */
export const pdfEtaSec = (vectorBytes: number) => Math.round(30 + (vectorBytes / 1e6) * 4);
/** Quá lâu so với dự kiến → coi như luồng dựng đã chết (thường do hết bộ nhớ, trình duyệt không báo lỗi) */
export const pdfLimitSec = (eta: number) => Math.max(600, eta * 4);
const mb = (n: number) => (n / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 });

export type FileKind = 'dxf' | 'dwg' | 'jpg' | 'png' | 'pdf';

export function kindOf(name: string): FileKind | null {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'jpeg') return 'jpg';
  return (['dxf', 'dwg', 'jpg', 'png', 'pdf'] as const).find((k) => k === ext) ?? null;
}

/** Lỗi do nội dung file (không thử lại được) → "rejected"; lỗi khác → "failed". */
const CONTENT_ERROR = /Input|unsupported image|corrupt|DXF|Không đọc được|không khớp|không có|Không tìm thấy|vượt giới hạn|quá lớn|mật khẩu|hỏng/i;

export interface ProcessOptions {
  pdfPage?: number;
  /** Đã có ảnh nhỏ các trang PDF (đổi trang) → không dựng lại */
  pdfThumbsDone?: number;
  /** Giới hạn cạnh dài ảnh dựng từ PDF (mặc định 12000 px) */
  pdfMaxSide?: number;
  onProgress?: (msg: string, info?: StageInfo) => void;
}

/** Trả FormData chỉ chứa kết quả xử lý (status, metadata, ảnh…); không chứa file gốc. */
export async function processFile(blob: Blob, kind: FileKind, opts: ProcessOptions = {}): Promise<FormData> {
  const form = new FormData();
  try {
    if (kind === 'dwg') {
      form.set('status', 'unsupported');
      form.set('error', 'Chưa đọc trực tiếp được file DWG. Mở bản vẽ trong AutoCAD → Save As → DXF rồi tải file DXF lên.');
      return form;
    }
    if (kind === 'dxf') {
      opts.onProgress?.('Đang đọc bản vẽ DXF…');
      const r = dxfToGeoJson(new Uint8Array(await blob.arrayBuffer()));
      form.set('status', 'ready');
      form.set('metadata', JSON.stringify({ ...r.metadata, warnings: ['Chưa quét mã độc (bản Cloudflare không có ClamAV).', ...(r.metadata.warnings ?? [])] }));
      form.set('source', new Blob([JSON.stringify(r.collection)], { type: 'application/geo+json' }), 'source.geojson');
      return form;
    }
    let raster: Blob = blob;
    let pdfMeta: Record<string, unknown> = {};
    const notes: string[] = [];
    if (kind === 'pdf') {
      const wantThumbs = !opts.pdfThumbsDone;
      // Đo độ nặng trước: bản vẽ quá nặng thì báo ngay thay vì để trình duyệt dựng hàng giờ không xong
      opts.onProgress?.('Đang đo độ nặng bản vẽ PDF…', { done: 0, total: blob.size });
      const w = await scanPdfWeight(blob, (done, total) => opts.onProgress?.('Đang đo độ nặng bản vẽ PDF…', { done, total }));
      if (w.vectorBytes > PDF_VECTOR_LIMIT) {
        throw new Error(`Bản vẽ PDF quá lớn để dựng trên trình duyệt: phần nét vẽ nặng ${mb(w.vectorBytes)} MB (tối đa khoảng ${mb(PDF_VECTOR_LIMIT)} MB). `
          + 'Cách làm: trong AutoCAD tắt bớt các layer không cần (chữ, ký hiệu, hạ tầng…) rồi xuất lại PDF, '
          + 'hoặc xuất bản đồ thành ảnh PNG/JPG (Plot → máy in "PublishToWeb PNG", khổ lớn) rồi tải ảnh lên.');
      }
      const etaSec = pdfEtaSec(w.vectorBytes);
      const info: StageInfo = { etaSec, limitSec: pdfLimitSec(etaSec) };
      opts.onProgress?.(`Đang dựng trang ${opts.pdfPage ?? 1} của file PDF (nét vẽ ${mb(w.vectorBytes)} MB)…`, info);
      const r = await pdfToPng(await blob.arrayBuffer(), {
        page: opts.pdfPage ?? 1, thumbs: wantThumbs, maxSide: opts.pdfMaxSide,
        onProgress: (m) => opts.onProgress?.(/^Đang dựng trang/.test(m) ? `Đang dựng trang ${opts.pdfPage ?? 1} của file PDF (nét vẽ ${mb(w.vectorBytes)} MB)…` : m, info),
      });
      raster = r.png;
      form.set('rendered', r.png, 'rendered.png');
      r.thumbs.forEach((t, i) => form.set(`page-${i + 1}`, t, `${i + 1}.jpg`));
      pdfMeta = {
        pages: r.pages, page: r.page, pageThumbs: wantThumbs ? Math.min(r.pages, MAX_PDF_THUMBS) : opts.pdfThumbsDone,
        pageSizePt: [r.pageWidthPt, r.pageHeightPt], dpi: r.dpi,
      };
      if (r.pages > 1) notes.push(`File PDF có ${r.pages} trang – đang dùng trang ${r.page}. Nếu bản đồ nằm ở trang khác, bấm "Chọn trang".`);
    }
    opts.onProgress?.('Đang tạo ảnh hiển thị…');
    const img = await processImage(raster, kind === 'jpg' ? 'jpg' : 'png');
    const meta = kind === 'pdf' ? { ...img.metadata, ...pdfMeta, format: 'pdf' } : img.metadata;
    form.set('status', 'ready');
    form.set('metadata', JSON.stringify({ ...meta, warnings: ['Chưa quét mã độc (bản Cloudflare không có ClamAV).', ...notes, ...(img.metadata.warnings ?? [])] }));
    form.set('display', img.display, kind === 'jpg' ? 'display.jpg' : 'display.png');
    form.set('thumb', img.thumb, 'thumb.jpg');
    return form;
  } catch (e) {
    const msg = ((e as Error)?.message || 'Lỗi không xác định').slice(0, 500);
    const out = new FormData();
    out.set('status', CONTENT_ERROR.test(msg) ? 'rejected' : 'failed');
    out.set('error', msg);
    return out;
  }
}

/**
 * Xử lý bản vẽ trong Web Worker riêng: pdf.js đọc + vẽ bản vẽ CAD hàng triệu nét, tạo ảnh hiển thị/ảnh nhỏ
 * đều ngoài luồng chính → trang quản trị không bị "Trang không phản hồi" dù file nặng.
 * Trình duyệt không có Worker module/OffscreenCanvas → xử lý trên luồng chính như trước.
 */
export async function processFileOffThread(blob: Blob, kind: FileKind, opts: ProcessOptions = {}): Promise<FormData> {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return processFile(blob, kind, opts);
  const out = await runInWorker(blob, kind, opts);
  // Luồng xử lý chết giữa chừng (thường do hết bộ nhớ khi dựng PDF cỡ lớn) → dựng lại một lần ở độ phân giải thấp hơn
  if (kind === 'pdf' && out.get('crashed') && (opts.pdfMaxSide ?? MAX_SIDE) > FALLBACK_SIDES[0]) {
    opts.onProgress?.(`Máy không đủ bộ nhớ dựng ảnh ${MAX_SIDE} px – dựng lại ở ${FALLBACK_SIDES[0]} px…`);
    return finish(await runInWorker(blob, kind, { ...opts, pdfMaxSide: FALLBACK_SIDES[0] }));
  }
  return finish(out);
}

function finish(f: FormData) {
  f.delete('crashed');
  return f;
}

async function runInWorker(blob: Blob, kind: FileKind, opts: ProcessOptions): Promise<FormData> {
  const { onProgress, ...rest } = opts;
  const w = new Worker(new URL('./process.worker.ts', import.meta.url), { type: 'module' });
  try {
    const entries = await new Promise<[string, FormDataEntryValue][]>((ok, fail) => {
      let timer = 0;
      w.onmessage = (e: MessageEvent<{ type?: string; m?: string; info?: StageInfo; entries?: [string, FormDataEntryValue][] }>) => {
        if (e.data.type === 'progress') {
          onProgress?.(e.data.m ?? '', e.data.info);
          // Đặt giờ tối đa cho bước dựng: luồng pdf.js hết bộ nhớ thì chết lặng lẽ, không có tin nhắn nào nữa
          const lim = e.data.info?.limitSec;
          if (lim && !timer) timer = self.setTimeout(() => fail(Object.assign(new Error(`quá ${Math.round(lim / 60)} phút chưa dựng xong`), { timeout: true })), lim * 1000);
        } else if (e.data.type === 'done') { clearTimeout(timer); ok(e.data.entries ?? []); }
        else if (e.data.type === 'done') ok(e.data.entries ?? []);
        else if (e.data.type === 'error') { clearTimeout(timer); fail(new Error(e.data.m || 'Lỗi xử lý bản vẽ')); }
        // Tin nhắn khác: pdf.js trong worker có thể dùng chung kênh – bỏ qua
      };
      w.onerror = (e) => fail(new Error(e.message || 'Không chạy được luồng xử lý bản vẽ'));
      w.postMessage({ blob, kind, opts: rest });
    });
    const form = new FormData();
    for (const [k, v] of entries) {
      if (v instanceof File) form.set(k, v, v.name);
      else form.set(k, v);
    }
    return form;
  } catch (e) {
    const out = new FormData();
    if ((e as { timeout?: boolean }).timeout) {
      // dựng lại ở độ phân giải thấp không giúp gì: phần nặng là đọc nét vẽ, không phải cỡ ảnh
      out.set('status', 'failed');
      out.set('error', `Trình duyệt không dựng xong bản vẽ PDF (${(e as Error).message}, thường do máy hết bộ nhớ vì bản vẽ quá nặng). `
        + 'Hãy tắt bớt layer trong AutoCAD rồi xuất lại PDF, hoặc xuất bản đồ thành ảnh PNG/JPG rồi tải lên.');
      return out;
    }
    out.set('status', 'failed');
    out.set('error', `Không xử lý được bản vẽ trên trình duyệt (${(e as Error).message}). Hãy đóng bớt tab rồi thử lại.`);
    out.set('crashed', '1');
    return out;
  } finally {
    w.terminate();
  }
}
