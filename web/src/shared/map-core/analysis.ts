// Tiện ích cho công cụ phân tích vị trí: vòng tròn bán kính, định dạng khoảng cách, trung tâm đô thị.
import { distanceM } from './scene';

export type LngLat = [number, number];
const R = 6371008.8; // bán kính Trái Đất trung bình (m)
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** Điểm cách `from` một khoảng `meters` theo hướng `bearingDeg` (0 = Bắc, theo chiều kim đồng hồ). */
export function destination(from: LngLat, meters: number, bearingDeg: number): LngLat {
  const d = meters / R;
  const b = rad(bearingDeg);
  const lat1 = rad(from[1]);
  const lng1 = rad(from[0]);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lng2 = lng1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return [deg(lng2), deg(lat2)];
}

/** Vòng tròn bán kính `meters` quanh tâm (đa giác khép kín, `steps` đỉnh). */
export function circleRing(center: LngLat, meters: number, steps = 96): LngLat[] {
  const ring: LngLat[] = [];
  for (let i = 0; i < steps; i++) ring.push(destination(center, meters, (360 * i) / steps));
  ring.push(ring[0]);
  return ring;
}

/** "500 m", "1 km", "2,4 km" */
export function formatDistance(m: number): string {
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  return `${(m / 1000).toLocaleString('vi-VN', { maximumFractionDigits: m < 10_000 ? 1 : 0 })} km`;
}

/** Trung tâm các đô thị lớn – mốc để so sánh vị trí (toạ độ gần đúng). */
export const CITY_CENTERS: { name: string; location: LngLat }[] = [
  { name: 'Trung tâm Hà Nội (Hồ Hoàn Kiếm)', location: [105.8524, 21.0288] },
  { name: 'Trung tâm TP. Hồ Chí Minh (Chợ Bến Thành)', location: [106.6981, 10.7725] },
  { name: 'Trung tâm Đà Nẵng (Cầu Rồng)', location: [108.2272, 16.0612] },
  { name: 'Trung tâm Hải Phòng (Nhà hát Lớn)', location: [106.6823, 20.8584] },
  { name: 'Trung tâm Cần Thơ (Bến Ninh Kiều)', location: [105.7880, 10.0339] },
  { name: 'Trung tâm Nha Trang (Tháp Trầm Hương)', location: [109.1967, 12.2388] },
  { name: 'Trung tâm Huế (Cầu Trường Tiền)', location: [107.5873, 16.4690] },
  { name: 'Trung tâm Hạ Long (Quảng trường 30/10)', location: [107.0784, 20.9523] },
  { name: 'Trung tâm Vũng Tàu (Bãi Trước)', location: [107.0740, 10.3458] },
  { name: 'Trung tâm Quy Nhơn (Quảng trường Nguyễn Tất Thành)', location: [109.2237, 13.7726] },
  { name: 'Trung tâm Đà Lạt (Hồ Xuân Hương)', location: [108.4419, 11.9420] },
  { name: 'Trung tâm Biên Hoà', location: [106.8209, 10.9475] },
  { name: 'Trung tâm Thủ Dầu Một', location: [106.6519, 10.9804] },
];

/** Trung tâm đô thị gần nhất (trong phạm vi `maxM`, mặc định 80 km). */
export function nearestCityCenter(p: LngLat, maxM = 80_000): { name: string; distanceM: number } | null {
  let best: { name: string; distanceM: number } | null = null;
  for (const c of CITY_CENTERS) {
    const d = distanceM(p, c.location);
    if (d <= maxM && (!best || d < best.distanceM)) best = { name: c.name, distanceM: d };
  }
  return best;
}
