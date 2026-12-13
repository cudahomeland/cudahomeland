// Tính toán dùng chung cho chế độ 3D và panorama 360 (giai đoạn 5).
// Hàm thuần, không phụ thuộc thư viện bản đồ – chạy được cả ở API, web và trong test.

import { normalizeKey } from './property';

const R_EARTH = 6_371_008.8;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** Chiều cao mỗi tầng mặc định (m) khi dựng khối công trình */
export const FLOOR_HEIGHT_M = 3.6;

/** Số tầng mặc định theo loại sản phẩm khi chưa khai báo (0 = không dựng khối, chỉ phủ mặt đất). */
const DEFAULT_FLOORS: Record<string, number> = {
  land: 0, townhouse: 4, villa: 3, shophouse: 5, apartment: 0, office: 8, other: 0,
};

/** Tên thuộc tính có thể chứa số tầng / chiều cao (không phân biệt dấu, hoa thường) */
const FLOOR_KEYS = ['so_tang', 'tang', 'floors', 'floor_count', 'storeys', 'stories'];
const HEIGHT_KEYS = ['chieu_cao', 'chieu_cao_m', 'height', 'height_m'];

function readPositive(attrs: Record<string, unknown>, keys: string[]): number | null {
  for (const [k, v] of Object.entries(attrs)) {
    if (!keys.includes(normalizeKey(k))) continue;
    const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.').replace(/[^\d.]/g, ''));
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/**
 * Chiều cao dựng khối (m) của một sản phẩm: ưu tiên thuộc tính "Chiều cao", rồi "Số tầng" × 3,6 m,
 * rồi số tầng mặc định theo loại. Giới hạn 0–300 m để dữ liệu nhập sai không làm hỏng cảnh.
 */
export function buildingHeight(propertyType: string, attributes: Record<string, unknown> | null | undefined): number {
  const a = attributes ?? {};
  const h = readPositive(a, HEIGHT_KEYS);
  if (h !== null) return Math.min(h, 300);
  const floors = readPositive(a, FLOOR_KEYS) ?? DEFAULT_FLOORS[propertyType] ?? 0;
  return Math.min(Math.round(floors) * FLOOR_HEIGHT_M, 300);
}

/** Khoảng cách (m) giữa hai điểm [lng, lat] (haversine) */
export function distanceM(a: [number, number], b: [number, number]): number {
  const dLat = rad(b[1] - a[1]);
  const dLng = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Phương vị (độ, 0 = Bắc, theo chiều kim đồng hồ) từ a tới b */
export function bearingDeg(a: [number, number], b: [number, number]): number {
  const y = Math.sin(rad(b[0] - a[0])) * Math.cos(rad(b[1]));
  const x = Math.cos(rad(a[1])) * Math.sin(rad(b[1])) - Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(rad(b[0] - a[0]));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Đưa góc về khoảng (-180, 180] */
export function wrap180(d: number): number {
  const x = ((d % 360) + 360) % 360;
  return x > 180 ? x - 360 : x;
}

export interface PanoPoint {
  id: string;
  title: string;
  location: [number, number];
  /** Hướng của tâm ảnh (độ từ Bắc) */
  heading: number;
}

export interface PanoLink {
  id: string;
  title: string;
  /** Góc ngang trong ảnh (radian, 0 = tâm ảnh, dương = sang phải) – đơn vị trình xem 360 dùng */
  yaw: number;
  distance: number;
}

/**
 * Mũi tên chuyển điểm: các panorama lân cận trong bán kính, đặt theo hướng thực tế.
 * yaw = phương vị tới điểm kia − hướng tâm ảnh hiện tại. Gộp các điểm gần cùng hướng (< 12°), giữ điểm gần nhất,
 * để mũi tên không chồng lên nhau.
 */
export function panoramaLinks(current: PanoPoint, others: PanoPoint[], maxDistanceM = 300, maxLinks = 8): PanoLink[] {
  const candidates = others
    .filter((o) => o.id !== current.id)
    .map((o) => ({ o, d: distanceM(current.location, o.location) }))
    .filter((x) => x.d <= maxDistanceM && x.d > 0.5)
    .sort((a, b) => a.d - b.d);
  const out: (PanoLink & { bearing: number })[] = [];
  for (const { o, d } of candidates) {
    const bearing = bearingDeg(current.location, o.location);
    if (out.some((l) => Math.abs(wrap180(l.bearing - bearing)) < 12)) continue;
    out.push({ id: o.id, title: o.title, yaw: rad(wrap180(bearing - current.heading)), distance: Math.round(d), bearing });
    if (out.length >= maxLinks) break;
  }
  return out.map(({ bearing: _b, ...l }) => l);
}

/** Ảnh panorama equirectangular phải có tỉ lệ ~2:1 */
export function panoramaShapeError(width: number, height: number): string | null {
  if (!width || !height) return 'Không đọc được kích thước ảnh';
  const r = width / height;
  if (r < 1.9 || r > 2.1) {
    return `Ảnh ${width}×${height} không phải panorama 360 (cần tỉ lệ 2:1, ví dụ 8000×4000). ` +
      'Ảnh toàn cảnh một phần hoặc ảnh 6 mặt (cubemap) chưa được hỗ trợ.';
  }
  if (width < 2000) return `Ảnh quá nhỏ (${width} px). Panorama cần rộng tối thiểu 2000 px, khuyến nghị ≥ 6000 px.`;
  return null;
}

/** Độ rộng bản hiển thị: 4096 px (vừa giới hạn texture của hầu hết điện thoại), không phóng to ảnh nhỏ */
export function panoramaDisplayWidth(width: number): number {
  return Math.min(4096, Math.floor(width / 2) * 2);
}
