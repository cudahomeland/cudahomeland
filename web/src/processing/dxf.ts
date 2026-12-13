import DxfParser from 'dxf-parser';
import { splitMainCluster } from './cluster';
import type { FileMetadata, GeoJsonFeature, GeoJsonFeatureCollection, GeoJsonGeometry } from '@/shared/types';

/**
 * Đọc DXF → GeoJSON theo TOẠ ĐỘ BẢN VẼ (chưa georeference). Không thực thi gì từ file:
 * chỉ đọc hình học (LINE, POLYLINE, LWPOLYLINE, CIRCLE, ARC, ELLIPSE, SPLINE, POINT, TEXT, MTEXT, SOLID, INSERT).
 */

export const MAX_ENTITIES = 300_000;
export const MAX_FEATURES = 150_000;
const MAX_BLOCK_DEPTH = 6;
const ARC_STEP = Math.PI / 36; // 5°

type P = [number, number];
interface Pt { x: number; y: number; bulge?: number }
// dxf-parser trả object động; chỉ đọc các trường cần thiết
type Ent = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const UNITS: Record<number, string> = { 0: 'không đơn vị', 1: 'inch', 2: 'feet', 4: 'mm', 5: 'cm', 6: 'm', 7: 'km' };

/**
 * Giải mã văn bản: DXF ≥ 2007 dùng UTF-8; bản cũ dùng code page trong $DWGCODEPAGE
 * (bản vẽ Việt Nam thường là ANSI_1258). Thử UTF-8 trước, lỗi thì dùng code page.
 */
export function decodeDxf(buf: Uint8Array): string {
  const utf8 = new TextDecoder('utf-8').decode(buf);
  if (!utf8.includes('�')) return utf8;
  const head = new TextDecoder('latin1').decode(buf.subarray(0, 200_000));
  const m = /\$DWGCODEPAGE\r?\n\s*3\r?\n\s*ANSI_(\d+)/i.exec(head);
  const cp = m ? `windows-${m[1]}` : 'windows-1258';
  try {
    return new TextDecoder(cp).decode(buf);
  } catch {
    return new TextDecoder('latin1').decode(buf);
  }
}

/** Bảng mã TCVN3 (ABC, font .VnTime/.VnArial…) → Unicode, theo vị trí byte 0xA1…0xFE. */
const TCVN3_CHARS: Record<number, string> = {};
(
  [
    [0xa1, 'ĂÂÊÔƠƯĐăâêôơưđ'],
    [0xb5, 'àảãáạ'], [0xbb, 'ằẳẵắ'], [0xc6, 'ặầẩẫấậè'], [0xce, 'ẻẽéẹềểễếệìỉ'],
    [0xdc, 'ĩíịò'], [0xe1, 'ỏõóọồổỗốộờởỡớợù'], [0xf1, 'ủũúụừửữứựỳỷỹýỵ'],
  ] as const
).forEach(([start, chars]) => [...chars].forEach((c, i) => { TCVN3_CHARS[start + i] = c; }));
/** Ký tự hầu như chỉ gặp ở chữ TCVN3 bị đọc nhầm (đ ư ơ ă â ê ô à ã á ạ …) */
const TCVN3_HINT = /[¨-®µ-¹]/;
const VIET_UNICODE = /[ĂăĐđƠơƯưẠ-ỹ]/;

/** Chữ gõ bằng font TCVN3 (bản vẽ cũ) → Unicode. Chữ đã là Unicode giữ nguyên. */
export function tcvn3ToUnicode(s: string): string {
  if (!TCVN3_HINT.test(s) || VIET_UNICODE.test(s)) return s;
  const out = s.replace(/[¡-þ]/g, (c) => TCVN3_CHARS[c.charCodeAt(0)] ?? c);
  // Font chữ hoa (.VnTimeH…) dùng chung mã chữ thường: chữ gõ phần lớn bằng chữ in hoa → in hoa cả câu
  const upper = (s.match(/[A-Z]/g) ?? []).length, lower = (s.match(/[a-z]/g) ?? []).length;
  return upper >= 2 && upper > lower * 2 ? out.toUpperCase() : out;
}

/** Bỏ mã định dạng MTEXT, đổi mã đặc biệt (%%d, \U+xxxx…) thành ký tự. */
export function cleanText(s: string): string {
  return tcvn3ToUnicode(s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))))
    .replace(/\\P/g, '\n')
    .replace(/\\[ACFHQTWfacfhqtwp][^;\\]*;/g, '')
    .replace(/\\S([^;]*);/g, '$1')
    .replace(/\\[LlOoKk]/g, '')
    .replace(/[{}]/g, '')
    .replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%[cC]/g, 'Ø').replace(/%%%/g, '%')
    .trim()
    .slice(0, 500);
}

/** Điểm nội suy cho đoạn cong (bulge) giữa p1 và p2, không gồm hai đầu mút. */
function bulgePoints(p1: Pt, p2: Pt, b: number): P[] {
  const th = 4 * Math.atan(b);
  const dx = p2.x - p1.x, dy = p2.y - p1.y;
  const c = Math.hypot(dx, dy);
  if (!b || c === 0) return [];
  const r = c / (2 * Math.sin(th / 2));
  const h = r * Math.cos(th / 2);
  const cx = (p1.x + p2.x) / 2 - (h * dy) / c;
  const cy = (p1.y + p2.y) / 2 + (h * dx) / c;
  const a1 = Math.atan2(p1.y - cy, p1.x - cx);
  const n = Math.max(2, Math.ceil(Math.abs(th) / ARC_STEP));
  const out: P[] = [];
  for (let i = 1; i < n; i++) {
    const a = a1 + (th * i) / n;
    out.push([cx + Math.abs(r) * Math.cos(a), cy + Math.abs(r) * Math.sin(a)]);
  }
  return out;
}

function polyPoints(vs: Pt[], closed: boolean): P[] {
  const out: P[] = [];
  const n = vs.length;
  for (let i = 0; i < n; i++) {
    out.push([vs[i].x, vs[i].y]);
    const next = i + 1 < n ? vs[i + 1] : closed ? vs[0] : null;
    if (next && vs[i].bulge) out.push(...bulgePoints(vs[i], next, vs[i].bulge!));
  }
  return out;
}

function arcPoints(cx: number, cy: number, r: number, a0: number, a1: number): P[] {
  let sweep = a1 - a0;
  while (sweep <= 0) sweep += 2 * Math.PI;
  const n = Math.max(2, Math.ceil(sweep / ARC_STEP));
  const out: P[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

function ellipsePoints(e: Ent): { pts: P[]; full: boolean } {
  const { x: cx, y: cy } = e.center;
  const mx = e.majorAxisEndPoint.x, my = e.majorAxisEndPoint.y;
  const ratio = e.axisRatio ?? 1;
  const a0 = e.startAngle ?? 0;
  let a1 = e.endAngle ?? 2 * Math.PI;
  if (a1 <= a0) a1 += 2 * Math.PI;
  const full = Math.abs(a1 - a0 - 2 * Math.PI) < 1e-6;
  const n = Math.max(8, Math.ceil((a1 - a0) / ARC_STEP));
  const pts: P[] = [];
  for (let i = 0; i <= n; i++) {
    const t = a0 + ((a1 - a0) * i) / n;
    // điểm = tâm + cos t · trục lớn + sin t · trục nhỏ (trục nhỏ = trục lớn xoay 90° × ratio)
    pts.push([cx + Math.cos(t) * mx - Math.sin(t) * my * ratio, cy + Math.cos(t) * my + Math.sin(t) * mx * ratio]);
  }
  return { pts, full };
}

/** Bỏ điểm trùng liên tiếp. */
function dedupe(pts: P[]): P[] {
  return pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
}

function lineOrPolygon(pts: P[], closed: boolean): GeoJsonGeometry | null {
  const p = dedupe(pts);
  if (closed) {
    if (p.length > 1 && p[0][0] === p[p.length - 1][0] && p[0][1] === p[p.length - 1][1]) p.pop();
    if (p.length >= 3) return { type: 'Polygon', coordinates: [[...p, p[0]]] };
  }
  return p.length >= 2 ? { type: 'LineString', coordinates: p } : null;
}

type Xf = (p: P) => P;
const ident: Xf = (p) => p;

function insertXf(e: Ent, base: { x: number; y: number }, parent: Xf): Xf {
  const sx = e.xScale ?? 1, sy = e.yScale ?? 1;
  const rot = ((e.rotation ?? 0) * Math.PI) / 180;
  const c = Math.cos(rot), s = Math.sin(rot);
  const px = e.position?.x ?? 0, py = e.position?.y ?? 0;
  return ([x, y]) => {
    const lx = (x - (base?.x ?? 0)) * sx, ly = (y - (base?.y ?? 0)) * sy;
    return parent([lx * c - ly * s + px, lx * s + ly * c + py]);
  };
}

function round(g: GeoJsonGeometry): GeoJsonGeometry {
  const r = (c: unknown): unknown => typeof (c as number[])[0] === 'number'
    ? (c as number[]).slice(0, 2).map((v) => Math.round(v * 1e4) / 1e4)
    : (c as unknown[]).map(r);
  return { type: g.type, coordinates: r(g.coordinates) };
}

function mapGeom(g: GeoJsonGeometry, f: Xf): GeoJsonGeometry {
  if (f === ident) return g;
  const m = (c: unknown): unknown => typeof (c as number[])[0] === 'number' ? f(c as P) : (c as unknown[]).map(m);
  return { type: g.type, coordinates: m(g.coordinates) };
}

export interface DxfResult {
  metadata: FileMetadata;
  collection: GeoJsonFeatureCollection;
}

export function dxfToGeoJson(buf: Uint8Array): DxfResult {
  const text = decodeDxf(buf);
  let dxf: Ent | null;
  try {
    dxf = new DxfParser().parseSync(text) as Ent | null;
  } catch (e) {
    throw new Error(`Không đọc được DXF: ${(e as Error).message}`.slice(0, 300));
  }
  if (!dxf || !Array.isArray(dxf.entities)) throw new Error('File DXF không có phần ENTITIES');
  if (dxf.entities.length > MAX_ENTITIES) throw new Error(`Bản vẽ có ${dxf.entities.length} đối tượng, vượt giới hạn ${MAX_ENTITIES}`);

  let features: GeoJsonFeature[] = [];
  const layerCount = new Map<string, number>();
  const entityCounts: Record<string, number> = {};
  const skipped: Record<string, number> = {};
  const blocks: Record<string, Ent> = dxf.blocks ?? {};
  let budget = MAX_FEATURES;
  let truncated = false;

  const push = (g: GeoJsonGeometry | null, e: Ent, layer: string, xf: Xf, extra: Record<string, unknown> = {}) => {
    if (!g) return;
    if (budget-- <= 0) { truncated = true; return; }
    features.push({ type: 'Feature', geometry: round(mapGeom(g, xf)), properties: { layer, type: e.type, ...extra } });
    layerCount.set(layer, (layerCount.get(layer) ?? 0) + 1);
  };

  const visit = (list: Ent[], xf: Xf, depth: number, parentLayer?: string) => {
    for (const e of list) {
      if (truncated) return;
      // Đối tượng trong block nằm ở layer "0" thì kế thừa layer của INSERT
      const layer = String(e.layer && !(parentLayer && e.layer === '0') ? e.layer : parentLayer ?? '0');
      if (depth === 0) entityCounts[e.type] = (entityCounts[e.type] ?? 0) + 1;
      switch (e.type) {
        case 'LINE':
          if (e.vertices?.length >= 2) push(lineOrPolygon(e.vertices.map((v: Pt) => [v.x, v.y]), false), e, layer, xf);
          break;
        case 'LWPOLYLINE':
        case 'POLYLINE':
          if (e.is3dPolygonMesh || e.isPolyfaceMesh) { skipped[e.type] = (skipped[e.type] ?? 0) + 1; break; }
          if (e.vertices?.length) push(lineOrPolygon(polyPoints(e.vertices, !!e.shape), !!e.shape), e, layer, xf);
          break;
        case 'CIRCLE':
          push(lineOrPolygon(arcPoints(e.center.x, e.center.y, e.radius, 0, 2 * Math.PI), true), e, layer, xf);
          break;
        case 'ARC':
          push(lineOrPolygon(arcPoints(e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle), false), e, layer, xf);
          break;
        case 'ELLIPSE': {
          const { pts, full } = ellipsePoints(e);
          push(lineOrPolygon(pts, full), e, layer, xf);
          break;
        }
        case 'SPLINE': {
          // Xấp xỉ bằng điểm đi qua (fit points) hoặc đa giác điều khiển
          const src: Pt[] = e.fitPoints?.length ? e.fitPoints : e.controlPoints ?? [];
          push(lineOrPolygon(src.map((v) => [v.x, v.y]), !!e.closed), e, layer, xf);
          break;
        }
        case 'POINT':
          if (e.position) push({ type: 'Point', coordinates: [e.position.x, e.position.y] }, e, layer, xf);
          break;
        case 'TEXT':
        case 'MTEXT': {
          const at = e.type === 'TEXT' ? e.startPoint : e.position;
          const t = cleanText(String(e.text ?? ''));
          if (at && t) push({ type: 'Point', coordinates: [at.x, at.y] }, e, layer, xf, { text: t });
          break;
        }
        case 'SOLID':
          if (e.points?.length >= 3) {
            const [a, b, c, d] = e.points as Pt[];
            push(lineOrPolygon((d ? [a, b, d, c] : [a, b, c]).map((v) => [v.x, v.y]), true), e, layer, xf);
          }
          break;
        case 'INSERT': {
          const blk = blocks[e.name];
          if (!blk || depth >= MAX_BLOCK_DEPTH) { skipped.INSERT = (skipped.INSERT ?? 0) + 1; break; }
          visit(blk.entities ?? [], insertXf(e, blk.position, xf), depth + 1, layer);
          break;
        }
        default:
          if (depth === 0) skipped[e.type] = (skipped[e.type] ?? 0) + 1;
      }
    }
  };
  visit(dxf.entities, ident, 0);
  if (!features.length) throw new Error('Không tìm thấy đối tượng hình học nào đọc được trong bản vẽ');

  // Bỏ các cụm đối tượng nằm rất xa vùng bản vẽ chính (khung tên, sơ đồ vị trí, nét vẽ lạc…): chúng làm phạm vi
  // bản vẽ phình ra hàng nghìn km (bản vẽ chính chỉ còn một chấm) và sẽ rơi sai chỗ khi đưa lên bản đồ.
  const { kept, dropped } = splitMainCluster(features);
  let droppedNote: string | null = null;
  if (dropped.length) {
    features = kept;
    layerCount.clear();
    for (const f of kept) { const l = String(f.properties?.layer); layerCount.set(l, (layerCount.get(l) ?? 0) + 1); }
    const by = new Map<string, number>();
    for (const f of dropped) { const l = String(f.properties?.layer); by.set(l, (by.get(l) ?? 0) + 1); }
    const top = [...by.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([l, n]) => `${l} (${n})`).join(', ');
    droppedNote = `Đã bỏ ${dropped.length} đối tượng nằm xa vùng bản vẽ chính (thường là khung tên, sơ đồ vị trí, khung in) – chủ yếu ở layer: ${top}${by.size > 5 ? ', …' : ''}.`;
  }

  // Phạm vi bản vẽ
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const scan = (c: unknown) => {
    if (typeof (c as number[])[0] === 'number') {
      const [x, y] = c as number[];
      if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y;
    } else (c as unknown[]).forEach(scan);
  };
  features.forEach((f) => scan(f.geometry!.coordinates));

  const layerTable: Record<string, Ent> = dxf.tables?.layer?.layers ?? {};
  const hex = (n: unknown) => (typeof n === 'number' && n >= 0 ? `#${n.toString(16).padStart(6, '0')}` : undefined);
  const layers = [...layerCount.entries()]
    .map(([name, count]) => ({ name, count, color: hex(layerTable[name]?.color) }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const warnings: string[] = [];
  if (droppedNote) warnings.push(droppedNote);
  if (truncated) warnings.push(`Bản vẽ quá lớn – chỉ đọc ${MAX_FEATURES} đối tượng đầu tiên.`);
  if (Object.keys(skipped).length) warnings.push(`Bỏ qua: ${Object.entries(skipped).map(([k, v]) => `${k} ×${v}`).join(', ')}`);
  if (entityCounts.SPLINE) warnings.push('Đường SPLINE được xấp xỉ bằng các điểm điều khiển/đi qua.');
  const insunits = Number(dxf.header?.$INSUNITS);
  const span = Math.max(maxX - minX, maxY - minY);
  // Gợi ý hệ toạ độ – chỉ là gợi ý, người dùng phải xác nhận
  if (minX > 100_000 && maxX < 1_000_000 && minY > 900_000 && maxY < 2_700_000) {
    warnings.push('Toạ độ có dạng VN-2000/UTM (mét): có thể khai báo hệ toạ độ thay vì chỉ dùng điểm khống chế. Cần xác nhận kinh tuyến trục.');
  }

  return {
    metadata: {
      kind: 'cad',
      extent: [minX, minY, maxX, maxY],
      units: Number.isFinite(insunits) ? UNITS[insunits] ?? `mã ${insunits}` : null,
      dxfVersion: typeof dxf.header?.$ACADVER === 'string' ? dxf.header.$ACADVER : null,
      layers,
      entityCounts,
      skipped,
      featureCount: features.length,
      warnings: span > 0 ? warnings : [...warnings, 'Bản vẽ không có kích thước (mọi điểm trùng nhau).'],
    },
    collection: { type: 'FeatureCollection', features },
  };
}
