import proj4 from 'proj4';
import type {
  ControlPoint, GeoJsonGeometry, GeorefResult, PointResidual, SourceCrs, TransformType,
} from '../types';

/**
 * Căn chỉnh (georeference) bản vẽ CAD/JPG bằng điểm khống chế – mục 5.1 và Prompt 04.
 *
 * Mô hình: toạ độ nguồn → "mặt phẳng nguồn" → phép biến đổi (affine/similarity) → EPSG:3857 → WGS84.
 * - Hệ cục bộ (pixel ảnh, toạ độ CAD chưa biết hệ): mặt phẳng nguồn = toạ độ gốc (ảnh lật trục y).
 * - Hệ đã biết (VN-2000, UTM, WGS84…): mặt phẳng nguồn = toạ độ đã đổi sang EPSG:3857 bằng proj4;
 *   phép biến đổi khi đó chỉ là hiệu chỉnh (hoặc 'none' = dùng nguyên hệ toạ độ, điểm khống chế để kiểm tra).
 * Làm việc trong EPSG:3857 vì MapLibre vẽ ảnh trong hệ này: affine trên 3857 hiển thị chính xác bằng 4 góc ảnh.
 */

export type SourceKind = 'image' | 'cad';
export type XY = [number, number];
export type Affine = [number, number, number, number, number, number];

const R = 6378137;
const MAX_LAT = 85.05112878;

export function lngLatToMerc([lng, lat]: XY): XY {
  const la = Math.max(Math.min(lat, MAX_LAT), -MAX_LAT);
  return [(R * lng * Math.PI) / 180, R * Math.log(Math.tan(Math.PI / 4 + (la * Math.PI) / 360))];
}

export function mercToLngLat([x, y]: XY): XY {
  return [(x / R) * (180 / Math.PI), (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI)];
}

// ---------------- Hệ toạ độ ----------------

/**
 * 7 tham số chuyển VN-2000 → WGS84 theo Quyết định 05/2007/QĐ-BTNMT.
 * Người dùng có thể ghi đè nếu đơn vị đo đạc dùng bộ tham số khác.
 */
export const VN2000_TOWGS84 = [-191.90441429, -39.30318279, -111.45032835, -0.00928836, 0.01975479, -0.00427372, 0.252906278];

export const EPSG_LABEL: Record<number, string> = {
  4326: 'WGS84 kinh/vĩ độ (EPSG:4326)',
  3857: 'Web Mercator (EPSG:3857)',
  32648: 'WGS84 / UTM múi 48N (EPSG:32648)',
  32649: 'WGS84 / UTM múi 49N (EPSG:32649)',
};

export function vn2000Proj4(lon0: number, zone: 3 | 6, towgs84: number[] = VN2000_TOWGS84): string {
  const k = zone === 3 ? 0.9999 : 0.9996;
  return `+proj=tmerc +lat_0=0 +lon_0=${lon0} +k=${k} +x_0=500000 +y_0=0 +ellps=WGS84 +towgs84=${towgs84.join(',')} +units=m +no_defs`;
}

function epsgProj4(code: number): string {
  switch (code) {
    case 4326: return 'EPSG:4326';
    case 3857: return 'EPSG:3857';
    case 32648: return '+proj=utm +zone=48 +datum=WGS84 +units=m +no_defs';
    case 32649: return '+proj=utm +zone=49 +datum=WGS84 +units=m +no_defs';
    default: throw new Error(`EPSG:${code} chưa hỗ trợ`);
  }
}

export function describeCrs(crs: SourceCrs): string {
  if (crs.kind === 'local') return 'Toạ độ cục bộ (chưa có hệ quy chiếu)';
  if (crs.kind === 'epsg') return EPSG_LABEL[crs.code] ?? `EPSG:${crs.code}`;
  const deg = Math.trunc(crs.lon0);
  const min = Math.round((crs.lon0 - deg) * 60);
  return `VN-2000, kinh tuyến trục ${deg}°${String(min).padStart(2, '0')}′, múi ${crs.zone}°${crs.swapXY ? ', đảo X/Y' : ''}`;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Kiểm tra hệ toạ độ nguồn. Không tự đoán tham số VN-2000: kinh tuyến trục và múi chiếu là bắt buộc. */
export function validateSourceCrs(raw: unknown): { errors: string[]; value: SourceCrs } {
  const errors: string[] = [];
  if (!isObj(raw)) return { errors: ['Thiếu hệ toạ độ nguồn'], value: { kind: 'local' } };
  const unitScale = raw.unitScale === undefined ? undefined : Number(raw.unitScale);
  if (unitScale !== undefined && !(unitScale > 0 && unitScale <= 1000)) errors.push('Hệ số đơn vị phải > 0 (VD: 0.001 nếu bản vẽ tính bằng mm)');

  if (raw.kind === 'local') return { errors, value: { kind: 'local' } };
  if (raw.kind === 'epsg') {
    const code = Number(raw.code);
    if (![4326, 3857, 32648, 32649].includes(code)) errors.push('Mã EPSG chưa hỗ trợ (chỉ 4326, 3857, 32648, 32649)');
    return { errors, value: { kind: 'epsg', code: code as 4326, ...(unitScale !== undefined ? { unitScale } : {}) } };
  }
  if (raw.kind === 'vn2000') {
    const lon0 = Number(raw.lon0);
    const zone = Number(raw.zone);
    if (!(lon0 >= 102 && lon0 <= 110)) errors.push('Kinh tuyến trục VN-2000 phải khai báo rõ, trong khoảng 102°–110°');
    if (zone !== 3 && zone !== 6) errors.push('Múi chiếu VN-2000 phải là 3° hoặc 6°');
    let towgs84: number[] | undefined;
    if (raw.towgs84 !== undefined) {
      if (!Array.isArray(raw.towgs84) || raw.towgs84.length !== 7 || !raw.towgs84.every((n) => Number.isFinite(Number(n)))) {
        errors.push('Bộ tham số towgs84 phải gồm 7 số');
      } else towgs84 = raw.towgs84.map(Number);
    }
    return {
      errors,
      value: {
        kind: 'vn2000', lon0, zone: zone as 3, ...(towgs84 ? { towgs84 } : {}),
        ...(raw.swapXY === true ? { swapXY: true } : {}), ...(unitScale !== undefined ? { unitScale } : {}),
      },
    };
  }
  return { errors: ['Loại hệ toạ độ không hợp lệ'], value: { kind: 'local' } };
}

/** Hàm đổi toạ độ nguồn → mặt phẳng nguồn (xem chú thích đầu file). */
export function planeProjector(crs: SourceCrs, kind: SourceKind): (p: XY) => XY {
  if (crs.kind === 'local') return kind === 'image' ? ([x, y]) => [x, -y] : ([x, y]) => [x, y];
  const scale = crs.unitScale ?? 1;
  if (crs.kind === 'epsg' && crs.code === 4326) return (p) => lngLatToMerc(p);
  if (crs.kind === 'epsg' && crs.code === 3857) return ([x, y]) => [x * scale, y * scale];
  const def = crs.kind === 'vn2000' ? vn2000Proj4(crs.lon0, crs.zone, crs.towgs84) : epsgProj4(crs.code);
  const conv = proj4(def, 'WGS84');
  const swap = crs.kind === 'vn2000' && crs.swapXY;
  return ([x, y]) => {
    const e = (swap ? y : x) * scale;
    const n = (swap ? x : y) * scale;
    return lngLatToMerc(conv.forward([e, n]) as XY);
  };
}

// ---------------- Phép biến đổi ----------------

export const MIN_POINTS: Record<TransformType, number> = { none: 0, similarity: 2, affine: 3 };

export function applyAffine(t: Affine, [x, y]: XY): XY {
  return [t[0] * x + t[1] * y + t[2], t[3] * x + t[4] * y + t[5]];
}

/** Bình phương tối thiểu. Trả null nếu suy biến (điểm trùng nhau / thẳng hàng). */
export function fitTransform(type: TransformType, src: XY[], dst: XY[]): Affine | null {
  if (type === 'none') return [1, 0, 0, 0, 1, 0];
  const n = src.length;
  if (n < MIN_POINTS[type]) return null;
  // Đưa về trọng tâm để ổn định số học (toạ độ 3857 cỡ 10^7)
  const mx = src.reduce((s, p) => s + p[0], 0) / n;
  const my = src.reduce((s, p) => s + p[1], 0) / n;
  const MX = dst.reduce((s, p) => s + p[0], 0) / n;
  const MY = dst.reduce((s, p) => s + p[1], 0) / n;
  let sxx = 0, syy = 0, sxy = 0, sxX = 0, syX = 0, sxY = 0, syY = 0;
  for (let i = 0; i < n; i++) {
    const x = src[i][0] - mx, y = src[i][1] - my, X = dst[i][0] - MX, Y = dst[i][1] - MY;
    sxx += x * x; syy += y * y; sxy += x * y;
    sxX += x * X; syX += y * X; sxY += x * Y; syY += y * Y;
  }
  if (type === 'similarity') {
    const d = sxx + syy;
    if (d <= 1e-12) return null;
    const a = (sxX + syY) / d;
    const b = (sxY - syX) / d;
    return [a, -b, MX - a * mx + b * my, b, a, MY - b * mx - a * my];
  }
  const det = sxx * syy - sxy * sxy;
  if (Math.abs(det) <= 1e-9 * Math.max(sxx * syy, 1e-12)) return null;
  const a = (sxX * syy - syX * sxy) / det;
  const b = (syX * sxx - sxX * sxy) / det;
  const d2 = (sxY * syy - syY * sxy) / det;
  const e = (syY * sxx - sxY * sxy) / det;
  return [a, b, MX - a * mx - b * my, d2, e, MY - d2 * mx - e * my];
}

/** Diện tích bao lồi (monotone chain). */
function hullArea(pts: XY[]): number {
  if (pts.length < 3) return 0;
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: XY, a: XY, b: XY) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: XY[] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  const upper: XY[] = [];
  for (const q of [...p].reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  const h = lower.slice(0, -1).concat(upper.slice(0, -1));
  let s = 0;
  for (let i = 0; i < h.length; i++) { const [x1, y1] = h[i]; const [x2, y2] = h[(i + 1) % h.length]; s += x1 * y2 - x2 * y1; }
  return Math.abs(s) / 2;
}

/** Tỉ lệ trục nhỏ/trục lớn của đám điểm (0 = thẳng hàng). */
function spreadRatio(pts: XY[]): number {
  const n = pts.length;
  const mx = pts.reduce((s, p) => s + p[0], 0) / n;
  const my = pts.reduce((s, p) => s + p[1], 0) / n;
  let a = 0, b = 0, c = 0;
  for (const [x, y] of pts) { a += (x - mx) ** 2; b += (x - mx) * (y - my); c += (y - my) ** 2; }
  const tr = a + c, det = a * c - b * b;
  const disc = Math.sqrt(Math.max(tr * tr / 4 - det, 0));
  const l1 = tr / 2 + disc, l2 = tr / 2 - disc;
  return l1 <= 0 ? 0 : Math.sqrt(Math.max(l2, 0) / l1);
}

export interface FitInput {
  points: ControlPoint[];
  transformType: TransformType;
  sourceCrs: SourceCrs;
  sourceKind: SourceKind;
  /** Phạm vi bản vẽ theo toạ độ nguồn [minX, minY, maxX, maxY] để đánh giá độ phủ của điểm */
  extent?: [number, number, number, number] | null;
  toleranceM?: number;
}

const r2 = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;

/** Tính phép biến đổi, sai số từng điểm, sai số tổng hợp và cảnh báo. */
export function computeGeoref(input: FitInput): GeorefResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { transformType: type, sourceCrs: crs } = input;
  const empty: GeorefResult = { ok: false, params: null, residuals: [], rmseM: null, errors, warnings };

  if (crs.kind === 'local' && type === 'none') {
    errors.push('Toạ độ cục bộ không có hệ quy chiếu – cần chọn phép biến đổi affine hoặc đồng dạng');
    return empty;
  }
  if (input.sourceKind === 'image' && crs.kind !== 'local') {
    errors.push('Ảnh JPG/PNG dùng toạ độ pixel – hệ toạ độ nguồn phải là "cục bộ"');
    return empty;
  }

  const pts = input.points.filter((p) => p.enabled);
  for (const p of pts) {
    const ok = [...p.src, ...p.dst].every(Number.isFinite) && Math.abs(p.dst[0]) <= 180 && Math.abs(p.dst[1]) <= 85;
    if (!ok) { errors.push(`Điểm ${p.id}: toạ độ không hợp lệ`); return empty; }
  }
  const min = MIN_POINTS[type];
  if (pts.length < min) {
    errors.push(`Cần ít nhất ${min} điểm khống chế đang bật (hiện có ${pts.length})`);
    return empty;
  }

  let project: (p: XY) => XY;
  try {
    project = planeProjector(crs, input.sourceKind);
  } catch (e) {
    errors.push((e as Error).message);
    return empty;
  }
  const plane = pts.map((p) => project(p.src));
  if (!plane.every((q) => q.every(Number.isFinite))) {
    errors.push('Không đổi được toạ độ nguồn theo hệ đã chọn – kiểm tra lại hệ toạ độ/đơn vị');
    return empty;
  }
  const dst = pts.map((p) => lngLatToMerc(p.dst));
  const params = fitTransform(type, plane, dst);
  if (!params) {
    errors.push('Không tính được phép biến đổi: các điểm trùng nhau hoặc thẳng hàng');
    return empty;
  }

  // Sai số theo mét mặt đất: độ dài trên 3857 × cos(vĩ độ)
  const residuals: PointResidual[] = pts.map((p, i) => {
    const [X, Y] = applyAffine(params, plane[i]);
    const k = Math.cos((p.dst[1] * Math.PI) / 180);
    const dx = (X - dst[i][0]) * k, dy = (Y - dst[i][1]) * k;
    return { id: p.id, dx: r2(dx), dy: r2(dy), m: r2(Math.hypot(dx, dy)), outlier: false };
  });
  const rmse = residuals.length ? Math.sqrt(residuals.reduce((s, r) => s + r.m * r.m, 0) / residuals.length) : null;

  // ---- Cảnh báo ----
  const redundancy = pts.length - min;
  if (type !== 'none') {
    if (redundancy === 0) warnings.push(`Chỉ có đúng ${min} điểm – không có điểm dư nên sai số luôn bằng 0 và không kiểm chứng được. Nên dùng từ ${min + 2} điểm.`);
    else if (redundancy === 1) warnings.push(`Nên dùng từ ${min + 2} điểm để phát hiện điểm sai.`);
  } else if (!pts.length) {
    warnings.push('Chưa có điểm kiểm tra – nên đặt vài điểm đã biết để kiểm chứng hệ toạ độ.');
  }
  if (rmse !== null && redundancy >= 2 && type !== 'none') {
    // Kiểm tra chéo bỏ-một-điểm: điểm sai kéo lệch cả phép biến đổi nên sai số thường của nó bị "che";
    // dự đoán điểm i từ các điểm còn lại sẽ lộ ra sai lệch thật.
    const loo = pts.map((p, i) => {
      const t = fitTransform(type, plane.filter((_, j) => j !== i), dst.filter((_, j) => j !== i));
      if (!t) return 0;
      const [X, Y] = applyAffine(t, plane[i]);
      return Math.hypot(X - dst[i][0], Y - dst[i][1]) * Math.cos((p.dst[1] * Math.PI) / 180);
    });
    const med = [...loo].sort((a, b) => a - b)[Math.floor((loo.length - 1) / 2)];
    loo.forEach((m, i) => { if (m > 3 * med && m > 1) residuals[i].outlier = true; });
    const bad = residuals.filter((r) => r.outlier).map((r) => r.id);
    if (bad.length) warnings.push(`Điểm có sai số lớn bất thường: ${bad.join(', ')} – kiểm tra lại vị trí hoặc tạm tắt điểm.`);
  }
  if (pts.length >= 3) {
    const srcPts = pts.map((p) => p.src as XY);
    if (spreadRatio(srcPts) < 0.1) warnings.push('Các điểm gần như thẳng hàng – hướng vuông góc không được kiểm soát.');
    const ex = input.extent;
    if (ex && ex[2] > ex[0] && ex[3] > ex[1]) {
      const cover = hullArea(srcPts) / ((ex[2] - ex[0]) * (ex[3] - ex[1]));
      if (cover < 0.15) warnings.push(`Các điểm chỉ bao phủ khoảng ${Math.round(cover * 100)}% bản vẽ – vùng ngoài sẽ kém chính xác. Nên rải điểm ra các góc.`);
    }
  } else if (type !== 'none' && pts.length === 2) {
    warnings.push('Phép đồng dạng với 2 điểm không kiểm soát được biến dạng.');
  }
  if (input.toleranceM !== undefined && rmse !== null && rmse > input.toleranceM) {
    warnings.push(`Sai số tổng hợp ${r2(rmse, 2)} m vượt ngưỡng ${input.toleranceM} m đã đặt.`);
  }

  // ---- Phân tích biến dạng của phần tuyến tính ----
  const out: GeorefResult = { ok: true, params, residuals, rmseM: rmse === null ? null : r2(rmse), errors, warnings };
  if (type !== 'none') {
    const [a, b, , d, e] = params;
    const latMid = pts.reduce((s, p) => s + p.dst[1], 0) / pts.length;
    const k = Math.cos((latMid * Math.PI) / 180);
    const sx = Math.hypot(a, d), sy = Math.hypot(b, e);
    const det = a * e - b * d;
    out.scale = r2(Math.sqrt(Math.abs(det)) * k, 6);
    out.rotationDeg = r2((Math.atan2(d, a) * 180) / Math.PI, 2);
    out.anisotropyPct = r2(Math.abs(sx / sy - 1) * 100, 2);
    const cosAng = (a * b + d * e) / (sx * sy);
    out.shearDeg = r2(Math.abs(90 - (Math.acos(Math.max(-1, Math.min(1, cosAng))) * 180) / Math.PI), 2);
    if (det < 0) warnings.push('Phép biến đổi làm lật bản vẽ (đối xứng gương) – có thể đã chọn nhầm cặp điểm.');
    if (type === 'affine' && (out.anisotropyPct > 5 || out.shearDeg > 2)) {
      warnings.push(`Biến dạng lớn: lệch tỉ lệ X/Y ${out.anisotropyPct}%, góc xiên ${out.shearDeg}° – kiểm tra điểm hoặc thử phép đồng dạng.`);
    }
  }
  return out;
}

/** Hàm đổi toạ độ nguồn → [kinh độ, vĩ độ] theo kết quả căn chỉnh. */
export function makeSourceToLngLat(params: Affine, crs: SourceCrs, kind: SourceKind): (p: XY) => XY {
  const project = planeProjector(crs, kind);
  return (p) => mercToLngLat(applyAffine(params, project(p)));
}

/** 4 góc ảnh [TL, TR, BR, BL] theo [kinh độ, vĩ độ] cho nguồn 'image' của MapLibre. */
export function imageCorners(params: Affine, width: number, height: number): XY[] {
  const f = makeSourceToLngLat(params, { kind: 'local' }, 'image');
  return ([[0, 0], [width, 0], [width, height], [0, height]] as XY[]).map((c) => {
    const [lng, lat] = f(c);
    return [Number(lng.toFixed(8)), Number(lat.toFixed(8))];
  });
}

/** Áp hàm đổi toạ độ lên một hình học GeoJSON (trả bản sao). */
export function transformGeometry(g: GeoJsonGeometry, f: (p: XY) => XY): GeoJsonGeometry {
  const map = (c: unknown, depth: number): unknown => (depth === 0
    ? (([lng, lat]) => [Number(lng.toFixed(8)), Number(lat.toFixed(8))])(f(c as XY))
    : (c as unknown[]).map((x) => map(x, depth - 1)));
  const depthOf: Record<string, number> = { Point: 0, MultiPoint: 1, LineString: 1, MultiLineString: 2, Polygon: 2, MultiPolygon: 3 };
  if (g.type === 'GeometryCollection') return { type: g.type, geometries: (g.geometries ?? []).map((x) => transformGeometry(x, f)) };
  return { type: g.type, coordinates: map(g.coordinates, depthOf[g.type]) };
}
