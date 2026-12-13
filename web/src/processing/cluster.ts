import type { GeoJsonFeature } from '@/shared/types';

/**
 * Tách "vùng bản vẽ chính" khỏi các cụm đối tượng nằm rất xa (khung tên, sơ đồ vị trí, khung toạ độ in,
 * ghi chú đặt cạnh gốc toạ độ 0,0 hoặc vài nét vẽ lạc cách hàng nghìn km).
 *
 * Cách làm: lấy tâm từng đối tượng, chia lưới với cỡ ô = khoảng tứ phân vị (IQR) của các tâm, nối các ô có
 * đối tượng nằm gần nhau (cách nhau ≤ 2 ô) thành cụm. Giữ cụm đông nhất và mọi cụm có ≥ 30% số đối tượng của nó;
 * chỉ loại khi phần bị loại nhỏ (≤ 40% tổng) và việc loại thực sự thu hẹp phạm vi (≥ 3 lần).
 */
export function splitMainCluster(features: GeoJsonFeature[]): { kept: GeoJsonFeature[]; dropped: GeoJsonFeature[] } {
  const all = { kept: features, dropped: [] as GeoJsonFeature[] };
  if (features.length < 20) return all;

  const centers = features.map((f) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const scan = (c: unknown) => {
      if (typeof (c as number[])[0] === 'number') {
        const [x, y] = c as number[];
        if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
      } else (c as unknown[]).forEach(scan);
    };
    scan(f.geometry!.coordinates);
    return [(x0 + x1) / 2, (y0 + y1) / 2] as [number, number];
  });

  const quart = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s[Math.floor(s.length * 0.75)] - s[Math.floor(s.length * 0.25)]; };
  const xs = centers.map((c) => c[0]), ys = centers.map((c) => c[1]);
  const spanOf = (pts: [number, number][]) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of pts) { if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
    return Math.max(x1 - x0, y1 - y0);
  };
  const fullSpan = spanOf(centers);
  let cell = Math.max(quart(xs), quart(ys));
  if (!(cell > 0)) cell = fullSpan / 100;
  if (!(cell > 0)) return all;

  // Ô lưới → danh sách chỉ số đối tượng
  const cells = new Map<string, number[]>();
  centers.forEach(([x, y], i) => {
    const k = `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
    const a = cells.get(k);
    if (a) a.push(i); else cells.set(k, [i]);
  });
  if (cells.size > 200_000) return all; // phân bố quá rải rác – không đoán

  // Gom ô thành cụm (BFS, láng giềng trong bán kính 2 ô)
  const comp = new Map<string, number>();
  const groups: number[][] = [];
  for (const start of cells.keys()) {
    if (comp.has(start)) continue;
    const id = groups.length;
    const members: number[] = [];
    const queue = [start];
    comp.set(start, id);
    while (queue.length) {
      const k = queue.pop()!;
      members.push(...cells.get(k)!);
      const [i, j] = k.split(',').map(Number);
      for (let di = -2; di <= 2; di++) for (let dj = -2; dj <= 2; dj++) {
        const n = `${i + di},${j + dj}`;
        if (cells.has(n) && !comp.has(n)) { comp.set(n, id); queue.push(n); }
      }
    }
    groups.push(members);
  }
  if (groups.length < 2) return all;

  const biggest = Math.max(...groups.map((g) => g.length));
  const keepIdx = new Set<number>();
  for (const g of groups) if (g.length >= biggest * 0.3) g.forEach((i) => keepIdx.add(i));
  const droppedCount = features.length - keepIdx.size;
  if (droppedCount === 0 || droppedCount > features.length * 0.4) return all;
  if (spanOf(centers.filter((_, i) => keepIdx.has(i))) * 3 > fullSpan) return all;

  const kept: GeoJsonFeature[] = [], dropped: GeoJsonFeature[] = [];
  features.forEach((f, i) => (keepIdx.has(i) ? kept : dropped).push(f));
  return { kept, dropped };
}
