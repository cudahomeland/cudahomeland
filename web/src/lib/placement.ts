// Đặt ảnh phẳng lên bản đồ theo tâm (lng/lat), bề rộng (m) và góc xoay – dùng chung cho Cao tầng và Căn chỉnh bản vẽ.
// Không phụ thuộc three.js để trang quản trị nhẹ.
import { MercatorCoordinate } from 'maplibre-gl';
import type { ImagePlacement } from '@/shared/types';

type Pt = [number, number];

/** Đổi lng/lat ↔ mét quanh một gốc (dùng toạ độ Mercator của chính MapLibre để khớp tuyệt đối). */
export class Local {
  readonly o: MercatorCoordinate;
  readonly s: number;
  constructor(lngLat: Pt) { this.o = MercatorCoordinate.fromLngLat(lngLat, 0); this.s = this.o.meterInMercatorCoordinateUnits(); }
  toM([lng, lat]: Pt): Pt { const m = MercatorCoordinate.fromLngLat([lng, lat], 0); return [(m.x - this.o.x) / this.s, -(m.y - this.o.y) / this.s]; }
  toLngLat([x, y]: Pt): Pt { const p = new MercatorCoordinate(this.o.x + x * this.s, this.o.y - y * this.s, 0).toLngLat(); return [p.lng, p.lat]; }
}

/** Trục ảnh trong hệ mét (x đông, y bắc): ux = chiều ngang ảnh, uy = chiều lên của ảnh; góc xoay theo chiều kim đồng hồ. */
export function placementAxes(rotationDeg: number) {
  const t = (rotationDeg * Math.PI) / 180;
  return { ux: [Math.cos(t), -Math.sin(t)] as Pt, uy: [Math.sin(t), Math.cos(t)] as Pt };
}

/** 4 góc ảnh (lng/lat) theo thứ tự trái-trên, phải-trên, phải-dưới, trái-dưới (đúng thứ tự nguồn ảnh MapLibre). */
export function placementCorners(p: ImagePlacement, aspect: number): Pt[] {
  const L = new Local([p.lng, p.lat]);
  const { ux, uy } = placementAxes(p.rotation);
  const w = p.width / 2; const h = (p.width * aspect) / 2;
  return ([[-1, 1], [1, 1], [1, -1], [-1, -1]] as Pt[]).map(([a, b]) => L.toLngLat([ux[0] * w * a + uy[0] * h * b, ux[1] * w * a + uy[1] * h * b]));
}

/** Điểm trên ảnh đã đặt vị trí (x, y tỉ lệ 0..1 từ góc trên trái ảnh) → lng/lat. */
export function placementPoint(p: ImagePlacement, aspect: number, [fx, fy]: [number, number]): Pt {
  const L = new Local([p.lng, p.lat]);
  const { ux, uy } = placementAxes(p.rotation);
  const a = (fx - 0.5) * p.width; const b = (0.5 - fy) * p.width * aspect;
  return L.toLngLat([ux[0] * a + uy[0] * b, ux[1] * a + uy[1] * b]);
}

