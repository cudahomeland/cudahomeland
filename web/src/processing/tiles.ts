// Dựng tile 256 px (Web Mercator, WebP) cho lớp ảnh quy hoạch đã căn chỉnh – chạy trên trình duyệt người quản trị,
// thay cho bộ "pyramid" dựng trên máy chủ cũ. Ảnh được ánh xạ affine trong EPSG:3857 (đúng như phép căn chỉnh),
// cắt theo vùng hiển thị của dự án (ranh giới + viền) rồi gửi lên R2 qua API.
import { ctx2d, decodeScaled, encode, imageSize, makeCanvas } from './raster';

const R = 6378137;
const WORLD = 2 * Math.PI * R;
const MAX_TILES = 8000;
// Giải mã ảnh gốc tới 16384 px (đủ mịn cho zoom 19–20); máy thiếu bộ nhớ thì lùi về 8192 px
const MAX_DECODE_SIDE = 16384;
const FALLBACK_DECODE_SIDE = 8192;
const BATCH_TILES = 250;
const BATCH_BYTES = 25 * 1024 * 1024;
/**
 * Ô không mất dữ liệu nặng hơn mức này (ảnh scan/ảnh chụp lưu PNG: nhiễu hạt) → nén thường chất lượng cao:
 * nét không khác bằng mắt mà nhẹ hơn nhiều lần. Ô bản vẽ CAD (nền trắng + nét) thường chỉ 5–30 KB.
 */
const LOSSLESS_MAX_BYTES = 64 * 1024;

type LngLat = [number, number];
export interface TileJob {
  layerId: string;
  projectId: string;
  coordinates: LngLat[];
  clipKey: string;
  width: number;
  height: number;
  imageUrl: string;
}

const merc = ([lng, lat]: LngLat): [number, number] => {
  const la = Math.max(-85.05112878, Math.min(85.05112878, lat));
  return [(lng * Math.PI * R) / 180, R * Math.log(Math.tan(Math.PI / 4 + (la * Math.PI) / 360))];
};

type Ring = [number, number][];
function polygonsOf(g: { type: string; coordinates: unknown } | null): Ring[][] {
  if (!g) return [];
  if (g.type === 'Polygon') return [(g.coordinates as LngLat[][]).map((r) => r.map(merc))];
  if (g.type === 'MultiPolygon') return (g.coordinates as LngLat[][][]).map((p) => p.map((r) => r.map(merc)));
  return [];
}

async function postJSONForm(url: string, form: FormData) {
  const r = await fetch(url, { method: 'POST', body: form, credentials: 'same-origin' });
  if (!r.ok) {
    const d = await r.json().catch(() => null);
    throw new Error(d?.message || `Lỗi ${r.status} khi gửi tile`);
  }
  return r.json();
}

/** Ảnh gốc đã tải sẵn (khi chạy trong Web Worker: luồng chính tải và đo kích thước – Worker không có Image). */
export interface TileSource { blob: Blob; size: { width: number; height: number } }

export async function loadTileSource(job: TileJob, onProgress?: (msg: string) => void): Promise<TileSource> {
  onProgress?.('Đang tải ảnh gốc…');
  const imgRes = await fetch(job.imageUrl, { credentials: 'same-origin' });
  if (!imgRes.ok) throw new Error('Không tải được ảnh của lớp');
  const blob = await imgRes.blob();
  return { blob, size: await imageSize(blob) };
}

export async function buildLayerTiles(job: TileJob, onProgress?: (msg: string) => void, src?: TileSource): Promise<number> {
  if (job.coordinates?.length !== 4) throw new Error('Lớp ảnh thiếu toạ độ 4 góc');
  const clipRes = await fetch(`/api/v1/admin/projects/${job.projectId}/clip-area`, { credentials: 'same-origin' });
  if (!clipRes.ok) throw new Error('Không lấy được vùng hiển thị của dự án');
  const clip = (await clipRes.json()) as { clipKey: string; area: { type: string; coordinates: unknown } | null };
  if (clip.clipKey !== job.clipKey) throw new Error('Ranh giới dự án vừa thay đổi – sẽ dựng lại ở lượt sau');
  const polys = polygonsOf(clip.area);

  const { blob, size } = src ?? (await loadTileSource(job, onProgress));
  const W = job.width || size.width;
  const H = job.height || size.height;
  const base = await decodeScaled(blob, MAX_DECODE_SIDE, size).catch(() => decodeScaled(blob, FALLBACK_DECODE_SIDE, size));
  const s0 = base.width / W; // pixel ảnh đã giải mã / pixel ảnh gốc
  // Bản vẽ (PDF/PNG): WebP không mất dữ liệu – chữ, số kích thước, nét mảnh giữ sắc như ảnh gốc.
  // Ảnh chụp/scan JPEG: WebP nén thường (không mất dữ liệu sẽ nặng gấp nhiều lần mà không nét hơn).
  const lossless = blob.type === 'image/png';

  // pixel gốc → mét Mercator
  const [tl, tr, , bl] = job.coordinates.map(merc);
  const ax = (tr[0] - tl[0]) / W, ay = (tr[1] - tl[1]) / W;
  const bx = (bl[0] - tl[0]) / H, by = (bl[1] - tl[1]) / H;
  const xs = job.coordinates.map((c) => merc(c)[0]);
  const ys = job.coordinates.map((c) => merc(c)[1]);
  let [minX, minY, maxX, maxY] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  if (polys.length) {
    const px = polys.flat(2).map((p) => p[0]);
    const py = polys.flat(2).map((p) => p[1]);
    minX = Math.max(minX, Math.min(...px)); maxX = Math.min(maxX, Math.max(...px));
    minY = Math.max(minY, Math.min(...py)); maxY = Math.min(maxY, Math.max(...py));
  }

  // Mức zoom: tile ≈ độ phân giải ảnh (không dựng mịn hơn ảnh), tổng số tile có giới hạn
  const mpp = Math.hypot(ax, ay) / s0; // mét Mercator / pixel ảnh đã giải mã
  let zmax = Math.max(0, Math.min(22, Math.ceil(Math.log2(WORLD / (256 * mpp)))));
  const span = (z: number) => WORLD / 2 ** z;
  const range = (z: number) => {
    const t = span(z);
    return [Math.floor((minX + WORLD / 2) / t), Math.floor((WORLD / 2 - maxY) / t), Math.floor((maxX + WORLD / 2) / t), Math.floor((WORLD / 2 - minY) / t)];
  };
  const count = (z: number) => { const [x0, y0, x1, y1] = range(z); return (x1 - x0 + 1) * (y1 - y0 + 1); };
  const zminOf = (zm: number) => Math.max(0, zm - 10);
  const total = (zm: number) => { let n = 0; for (let z = zminOf(zm); z <= zm; z++) n += count(z); return n; };
  if (maxX <= minX || maxY <= minY) {
    // Ảnh nằm ngoài vùng hiển thị → chỉ đánh dấu đã xong
    const f = new FormData();
    f.set('clipKey', clip.clipKey); f.set('tiles', ''); f.set('done', '1');
    await postJSONForm(`/api/v1/admin/layers/${job.layerId}/tiles`, f);
    base.close();
    return 0;
  }
  while (zmax > 0 && total(zmax) > MAX_TILES) zmax--;
  const zmin = zminOf(zmax);

  // Kim tự tháp ảnh (mỗi tầng nhỏ đi một nửa) → thu nhỏ mượt ở zoom thấp
  const pyramid: ImageBitmap[] = [base];
  const level = async (L: number) => {
    while (pyramid.length <= L) {
      const prev = pyramid[pyramid.length - 1];
      if (prev.width <= 64 || prev.height <= 64) break;
      pyramid.push(await createImageBitmap(prev, { resizeWidth: Math.max(1, prev.width >> 1), resizeHeight: Math.max(1, prev.height >> 1), resizeQuality: 'high' }));
    }
    return pyramid[Math.min(L, pyramid.length - 1)];
  };

  const canvas = makeCanvas(256, 256);
  const ctx = ctx2d(canvas);
  let batch = new FormData();
  let names: string[] = [];
  let bytes = 0;
  let sent = 0;
  const flush = async (done = false) => {
    if (!names.length && !done) return;
    batch.set('clipKey', clip.clipKey);
    batch.set('tiles', names.join(','));
    if (done) { batch.set('done', '1'); batch.set('minzoom', String(zmin)); batch.set('maxzoom', String(zmax)); }
    await postJSONForm(`/api/v1/admin/layers/${job.layerId}/tiles`, batch);
    sent += names.length;
    batch = new FormData(); names = []; bytes = 0;
  };

  const all = total(zmax);
  let made = 0;
  try {
    for (let z = zmin; z <= zmax; z++) {
      const t = span(z);
      const k = 256 / t;
      const scale = (Math.hypot(ax, ay) * k) / s0; // pixel tile / pixel ảnh đã giải mã
      const L = Math.max(0, Math.floor(Math.log2(1 / Math.max(scale, 1e-9))));
      const img = await level(L);
      const sL = s0 * (img.width / base.width); // pixel tầng L / pixel gốc
      const [x0, y0, x1, y1] = range(z);
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          made++;
          if (made % 50 === 0) onProgress?.(`Đang dựng tile ${made}/${all}…`);
          const X0 = -WORLD / 2 + x * t;
          const Y0 = WORLD / 2 - y * t;
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, 256, 256);
          ctx.save();
          if (polys.length) {
            ctx.beginPath();
            for (const poly of polys) for (const ring of poly) {
              ring.forEach(([mx, my], i) => { const u = (mx - X0) * k, v = (Y0 - my) * k; if (i) ctx.lineTo(u, v); else ctx.moveTo(u, v); });
              ctx.closePath();
            }
            ctx.clip('evenodd');
          }
          ctx.setTransform((ax * k) / sL, (-ay * k) / sL, (bx * k) / sL, (-by * k) / sL, (tl[0] - X0) * k, (Y0 - tl[1]) * k);
          ctx.drawImage(img, 0, 0);
          ctx.restore();
          const px = ctx.getImageData(0, 0, 256, 256).data;
          let empty = true;
          for (let i = 3; i < px.length; i += 16) if (px[i] !== 0) { empty = false; break; }
          if (empty) continue; // ô trống → API trả 204
          let tile = await encode(canvas, 'image/webp', lossless ? 1 : 0.9);
          if (lossless && tile.size > LOSSLESS_MAX_BYTES) {
            const lossy = await encode(canvas, 'image/webp', 0.92);
            if (lossy.size < tile.size) tile = lossy;
          }
          if (tile.type !== 'image/webp') throw new Error('Trình duyệt này không tạo được ảnh WebP – hãy dùng Chrome, Edge hoặc Firefox để công bố lớp ảnh');
          const name = `${z}/${x}/${y}`;
          batch.set(name, tile, `${y}.webp`);
          names.push(name);
          bytes += tile.size;
          if (names.length >= BATCH_TILES || bytes >= BATCH_BYTES) await flush();
        }
      }
    }
    await flush(true);
  } finally {
    pyramid.forEach((b) => b.close());
  }
  return sent;
}
