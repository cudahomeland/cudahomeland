// Xử lý ảnh trên trình duyệt (thay sharp của gis-worker cũ): kiểm tra giải mã, lấy kích thước (đã xoay theo EXIF),
// tạo ảnh hiển thị ≤ 4096 px và ảnh nhỏ 480 px. Ảnh đầu ra vẽ lại qua canvas nên không còn EXIF (GPS, thiết bị…).
import type { FileMetadata } from '@/shared/types';

export const DISPLAY_MAX = 4096;
const THUMB_MAX = 480;
/** Giới hạn điểm ảnh để trình duyệt không cạn bộ nhớ (≈ 400 MP như máy chủ cũ, nhưng canvas thường ≤ 268 MP) */
const MAX_PIXELS = 250_000_000;

export type Canvas2D = OffscreenCanvas | HTMLCanvasElement;

export function makeCanvas(w: number, h: number): Canvas2D {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/**
 * Canvas lớn (> 4 MP) vẽ bằng CPU (willReadFrequently): canvas GPU 8000 px trên máy card đồ hoạ yếu làm
 * convertToBlob lỗi "Readback of the source image has failed" khi lưu ảnh trang PDF.
 */
const CPU_CANVAS_PIXELS = 4_000_000;

export function ctx2d(c: Canvas2D) {
  const ctx = c.getContext('2d', { alpha: true, willReadFrequently: c.width * c.height > CPU_CANVAS_PIXELS }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) throw new Error('Trình duyệt không hỗ trợ vẽ ảnh (canvas 2D)');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

export async function encode(c: Canvas2D, type: 'image/jpeg' | 'image/png' | 'image/webp', quality?: number): Promise<Blob> {
  if ('convertToBlob' in c) return c.convertToBlob({ type, quality });
  return new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error('Không mã hoá được ảnh'))), type, quality));
}

/** Kích thước ảnh đã xoay theo EXIF (trình duyệt hiện đại tự áp hướng ảnh). */
export async function imageSize(blob: Blob): Promise<{ width: number; height: number }> {
  if (typeof Image === 'undefined') {
    // Trong Web Worker (không có Image): giải mã để lấy kích thước rồi giải phóng ngay
    const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }).catch(() => {
      throw new Error('Không đọc được ảnh (file hỏng hoặc không phải JPG/PNG hợp lệ)');
    });
    const size = { width: bmp.width, height: bmp.height };
    bmp.close();
    return size;
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode().catch(() => {
      throw new Error('Không đọc được ảnh (file hỏng hoặc không phải JPG/PNG hợp lệ)');
    });
    return { width: img.naturalWidth, height: img.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Giải mã ảnh, thu nhỏ ngay khi giải mã nếu cần (tiết kiệm bộ nhớ). */
export async function decodeScaled(blob: Blob, maxSide: number, size?: { width: number; height: number }): Promise<ImageBitmap> {
  const { width, height } = size ?? (await imageSize(blob));
  const k = Math.min(1, maxSide / Math.max(width, height));
  const opts: ImageBitmapOptions = { imageOrientation: 'from-image', premultiplyAlpha: 'default' };
  if (k < 1) Object.assign(opts, { resizeWidth: Math.max(1, Math.round(width * k)), resizeHeight: Math.max(1, Math.round(height * k)), resizeQuality: 'high' });
  return createImageBitmap(blob, opts);
}

async function draw(bmp: ImageBitmap, w: number, h: number, type: 'image/jpeg' | 'image/png', quality?: number, white = false): Promise<Blob> {
  const c = makeCanvas(w, h);
  const ctx = ctx2d(c);
  if (white) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(bmp, 0, 0, w, h);
  return encode(c, type, quality);
}

export interface ImageResult {
  metadata: FileMetadata;
  display: Blob;
  thumb: Blob;
}

/** Ảnh JPG/PNG (hoặc trang PDF đã render thành PNG) → ảnh hiển thị + ảnh nhỏ + metadata. */
export async function processImage(blob: Blob, kind: 'jpg' | 'png'): Promise<ImageResult> {
  const { width, height } = await imageSize(blob);
  if (!width || !height) throw new Error('Không đọc được kích thước ảnh');
  if (width * height > MAX_PIXELS) throw new Error(`Ảnh quá lớn (${width}×${height} px) – vượt giới hạn xử lý trên trình duyệt`);
  const bmp = await decodeScaled(blob, DISPLAY_MAX, { width, height });
  try {
    const dw = bmp.width;
    const dh = bmp.height;
    const display = await draw(bmp, dw, dh, kind === 'png' ? 'image/png' : 'image/jpeg', 0.88);
    const k = Math.min(1, THUMB_MAX / Math.max(dw, dh));
    const thumb = await draw(bmp, Math.max(1, Math.round(dw * k)), Math.max(1, Math.round(dh * k)), 'image/jpeg', 0.8, true);
    const warnings: string[] = [];
    if (dw < width) warnings.push(`Ảnh hiển thị được thu nhỏ còn ${dw}×${dh} px; điểm khống chế vẫn tính theo ảnh gốc.`);
    if (Math.max(width, height) < 1500) warnings.push('Ảnh có độ phân giải thấp – khó chọn điểm khống chế chính xác.');
    return {
      metadata: { kind: 'image', width, height, format: kind === 'jpg' ? 'jpeg' : 'png', displayWidth: dw, displayHeight: dh, warnings } as FileMetadata,
      display,
      thumb,
    };
  } finally {
    bmp.close();
  }
}
