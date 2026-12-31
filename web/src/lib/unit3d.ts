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

type Seg = [XY, XY];

/**
 * Các vùng kín tạo bởi nét tường (đồ thị phẳng): cắt nét tại chỗ giao / chạm nhau, gộp điểm gần nhau,
 * rồi đi vòng theo cạnh để lấy từng mặt. Toạ độ điểm ảnh (px). Trả các mặt bị bao (bỏ mặt ngoài cùng).
 */
export function wallFaces(segs: Seg[], eps: number): XY[][] {
  const verts: XY[] = [];
  const vid = (p: XY) => {
    for (let i = 0; i < verts.length; i++) if (Math.hypot(verts[i][0] - p[0], verts[i][1] - p[1]) < eps) return i;
    verts.push(p);
    return verts.length - 1;
  };
  const edges = new Set<string>();
  segs.forEach(([a, b], i) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
    if (L < eps) return;
    const ts = [0, 1];
    segs.forEach(([c, d], j) => {
      if (i === j) return;
      // đầu nét kia chạm vào nét này (chữ T)
      for (const p of [c, d]) {
        const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (L * L);
        if (t > 0 && t < 1 && Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / L < eps) ts.push(t);
      }
      // hai nét cắt nhau
      const ex = d[0] - c[0], ey = d[1] - c[1], den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-9) return;
      const t = ((c[0] - a[0]) * ey - (c[1] - a[1]) * ex) / den, u = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / den;
      if (t > 0 && t < 1 && u >= -1e-6 && u <= 1 + 1e-6) ts.push(t);
    });
    const ids = [...new Set(ts)].sort((x, y) => x - y).map((t) => vid([a[0] + dx * t, a[1] + dy * t]));
    for (let k = 1; k < ids.length; k++) if (ids[k] !== ids[k - 1]) edges.add(ids[k - 1] < ids[k] ? `${ids[k - 1]},${ids[k]}` : `${ids[k]},${ids[k - 1]}`);
  });
  const adj: number[][] = verts.map(() => []);
  for (const e of edges) { const [u, v] = e.split(',').map(Number); adj[u].push(v); adj[v].push(u); }
  const ang = (u: number, v: number) => Math.atan2(verts[v][1] - verts[u][1], verts[v][0] - verts[u][0]);
  adj.forEach((n, u) => n.sort((x, y) => ang(u, x) - ang(u, y)));
  const seen = new Set<string>();
  const faces: XY[][] = [];
  for (let u0 = 0; u0 < adj.length; u0++) for (const v0 of adj[u0]) {
    if (seen.has(`${u0}>${v0}`)) continue;
    const loop: number[] = [];
    let u = u0, v = v0, guard = 0;
    while (!seen.has(`${u}>${v}`) && guard++ < 10000) {
      seen.add(`${u}>${v}`);
      loop.push(u);
      const n = adj[v], k = n.indexOf(u);
      const w = n[(k - 1 + n.length) % n.length];
      u = v; v = w;
    }
    if (loop.length >= 3) faces.push(loop.map((i) => verts[i]));
  }
  // mặt bị bao đi theo một chiều (diện tích dương với trục y hướng xuống); mặt ngoài đi chiều ngược lại
  return faces.filter((f) => polyArea(f) < 0 ? false : true).map((f) => f);
}

/** Độ dày trung bình của vùng: 2 × diện tích / chu vi (tường hẹp dài → gần bằng bề dày tường). */
export function thickness(f: XY[]): number {
  let per = 0;
  f.forEach((p, i) => { const q = f[(i + 1) % f.length]; per += Math.hypot(q[0] - p[0], q[1] - p[1]); });
  return per ? (2 * Math.abs(polyArea(f))) / per : 0;
}

export function pointInPoly(p: XY, f: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = f.length - 1; i < f.length; j = i++) {
    const [xi, yi] = f[i], [xj, yj] = f[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Bỏ các đỉnh thẳng hàng (vùng tìm được có nhiều điểm cắt nằm giữa cạnh). */
export function simplify(f: XY[], eps: number): XY[] {
  let r = f;
  for (let changed = true; changed && r.length > 3;) {
    changed = false;
    for (let i = 0; i < r.length && r.length > 3; i++) {
      const a = r[(i - 1 + r.length) % r.length], b = r[i], c = r[(i + 1) % r.length];
      const L = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (L > 0 && Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / L < eps * 0.5) { r = r.filter((_, k) => k !== i); changed = true; break; }
    }
  }
  return r;
}

/** Khoảng cách từ p tới đường bao của vùng. */
export function distToPoly(p: XY, f: XY[]): number {
  let d = Infinity;
  f.forEach((a, i) => {
    const b = f[(i + 1) % f.length], dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
    d = Math.min(d, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
  });
  return d;
}
