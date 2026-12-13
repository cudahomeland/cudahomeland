import type { BBox } from '../types';

/** Đọc bbox "minLng,minLat,maxLng,maxLat". Trả null nếu không hợp lệ. */
export function parseBBox(input: string | undefined | null): BBox | null {
  if (!input) return null;
  const parts = input.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const [minX, minY, maxX, maxY] = parts;
  if (minX < -180 || maxX > 180 || minY < -90 || maxY > 90) return null;
  if (minX >= maxX || minY >= maxY) return null;
  return [minX, minY, maxX, maxY];
}

export function bboxToParam(b: BBox, digits = 6): string {
  return b.map((n) => n.toFixed(digits)).join(',');
}

/** Kẹp bbox vào phạm vi WGS84 hợp lệ (bản đồ có thể trả bbox vượt ±180 khi kéo vòng). */
export function clampBBox(b: BBox): BBox {
  return [Math.max(-180, b[0]), Math.max(-90, b[1]), Math.min(180, b[2]), Math.min(90, b[3])];
}

/**
 * Sai số đơn giản hoá hình học (độ) theo mức zoom: khoảng 1 pixel trên màn hình.
 * Zoom thấp → đơn giản hoá nhiều → tải ít dữ liệu hơn.
 */
export function simplifyToleranceForZoom(zoom: number): number {
  const z = Math.min(Math.max(Number.isFinite(zoom) ? zoom : 22, 0), 22);
  return 360 / (256 * 2 ** z);
}
