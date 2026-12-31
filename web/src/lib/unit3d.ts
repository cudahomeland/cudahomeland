import type { UnitModel3D } from '@/shared/types';

export type XY = [number, number];

/** Diện tích có dấu của đa giác (theo đơn vị của toạ độ). */
export function polyArea(r: XY[]): number {
  let a = 0;
  r.forEach(([x1, y1], i) => { const [x2, y2] = r[(i + 1) % r.length]; a += x1 * y2 - x2 * y1; });
  return a / 2;
}

/**
 * Khung quy đổi ảnh layout → mét: diện tích ranh sàn trên ảnh (px²) khớp diện tích căn (m²) cho ra tỉ lệ m/px.
 * toM: điểm ảnh (0..1) → [x, z] mét, gốc ở tâm khung bao ranh sàn (x sang phải, z xuống dưới như trên ảnh).
 */
export function modelFrame(m: Pick<UnitModel3D, 'ring' | 'area'>, w: number, h: number) {
  const ring = m.ring.map(([x, y]): XY => [x * w, y * h]);
  const a = Math.abs(polyArea(ring));
  const s = a > 0 ? Math.sqrt(m.area / a) : 0;
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  return {
    /** mét trên mỗi điểm ảnh */
    s,
    toM: ([x, y]: XY): XY => [(x * w - cx) * s, (y * h - cy) * s],
    /** từ mét về toạ độ ảnh 0..1 (để dán ảnh làm sàn) */
    toImg: ([mx, mz]: XY): XY => [(mx / s + cx) / w, (mz / s + cy) / h],
    /** chiều dài đoạn (toạ độ ảnh 0..1) ra mét */
    len: (a: XY, b: XY) => Math.hypot((b[0] - a[0]) * w, (b[1] - a[1]) * h) * s,
    /** kích thước khung bao (m) */
    size: [(x1 - x0) * s, (y1 - y0) * s] as XY,
  };
}
