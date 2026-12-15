// Xử lý một bản vẽ trên trình duyệt → các trường gửi kèm khi tải lên (POST …/files) hoặc gửi sau (POST /admin/files/:id/artifacts).
// Thay cho tiến trình gis-worker trên máy chủ cũ. Không bao giờ sửa file gốc.
import { dxfToGeoJson } from './dxf';
import { FALLBACK_SIDES, MAX_PDF_THUMBS, MAX_SIDE, pdfToPng } from './pdf';
import { processImage } from './raster';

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
  onProgress?: (msg: string) => void;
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
      const r = await pdfToPng(await blob.arrayBuffer(), { page: opts.pdfPage ?? 1, thumbs: wantThumbs, maxSide: opts.pdfMaxSide, onProgress: opts.onProgress });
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
      w.onmessage = (e: MessageEvent<{ type?: string; m?: string; entries?: [string, FormDataEntryValue][] }>) => {
        if (e.data.type === 'progress') onProgress?.(e.data.m ?? '');
        else if (e.data.type === 'done') ok(e.data.entries ?? []);
        else if (e.data.type === 'error') fail(new Error(e.data.m || 'Lỗi xử lý bản vẽ'));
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
    out.set('status', 'failed');
    out.set('error', `Không xử lý được bản vẽ trên trình duyệt (${(e as Error).message}). Hãy đóng bớt tab rồi thử lại.`);
    out.set('crashed', '1');
    return out;
  } finally {
    w.terminate();
  }
}
