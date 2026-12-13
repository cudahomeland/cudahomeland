// Bản đồ công khai: lọc theo khung nhìn (bbox), ranh giới dự án, điểm sản phẩm, vector tile, tile ảnh,
// và tải dồn dập như khi người dùng zoom/kéo bản đồ liên tục.
import { expect, test } from '@playwright/test';
import { P, anon, fixtures, login, ok, uniq, type Fixtures } from '../../helpers';

let f: Fixtures;
let layerId: string;
let privateLayerId: string;
let propId: string;

// Khung nhìn Hà Nội (dự án pub, toạ độ 105.83, 21.025) và Đà Nẵng (dự án other, 108.22, 16.05)
const HN = '105.7,20.9,105.95,21.15';
const DN = '108.1,15.95,108.35,16.15';

/** Ô tile Web Mercator chứa điểm (lng, lat) ở mức zoom z. */
function tileOf(lng: number, lat: number, z: number) {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  return { z, x: Math.floor(((lng + 180) / 360) * n), y: Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n) };
}

test.beforeAll(async () => {
  f = fixtures();
  const su = await login(f.users.super.email);
  // Ranh giới dự án pub (vuông ~1 km quanh tâm)
  const ring = [[105.825, 21.02], [105.835, 21.02], [105.835, 21.03], [105.825, 21.03], [105.825, 21.02]];
  await ok(su.put(`${P}/admin/projects/${f.projects.pub}/boundary`, { data: { geojson: { type: 'Polygon', coordinates: [ring] } } }));
  // Lớp GeoJSON công khai 100 lô + một lớp riêng tư
  const lots = Array.from({ length: 100 }, (_, i) => {
    const x = 105.826 + (i % 10) * 0.0008, y = 21.021 + Math.floor(i / 10) * 0.0008;
    return { type: 'Feature', properties: { ma_lo: `L-${i}` }, geometry: { type: 'Polygon', coordinates: [[[x, y], [x + 0.0006, y], [x + 0.0006, y + 0.0006], [x, y + 0.0006], [x, y]]] } };
  });
  const mk = async (visibility: string) => {
    const l = await ok(su.post(`${P}/admin/projects/${f.projects.pub}/layers`, { data: { title: `Lô ${visibility} ${uniq()}`, layerType: 'geojson', visibility } }), 201);
    await ok(su.put(`${P}/admin/layers/${l.id}/features`, { data: { geojson: { type: 'FeatureCollection', features: lots } } }));
    const pub = await su.post(`${P}/admin/layers/${l.id}/publish`);
    expect(pub.ok(), await pub.text()).toBeTruthy();
    return l.id as string;
  };
  layerId = await mk('public');
  privateLayerId = await mk('private');
  const p = await ok(su.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code: uniq('MAP-'), location: [105.83, 21.025], price: 2e9 } }), 201);
  await ok(su.post(`${P}/admin/properties/${p.id}/publish`));
  propId = p.id;
});

test.describe('Lọc theo khung nhìn', () => {
  test('dự án: chỉ trả dự án nằm trong bbox', async () => {
    const a = await anon();
    const hn: { id: string }[] = await ok(a.get(`${P}/projects?bbox=${HN}&limit=1000`));
    expect(hn.map((p) => p.id)).toContain(f.projects.pub);
    expect(hn.map((p) => p.id)).not.toContain(f.projects.other);
    const dn: { id: string }[] = await ok(a.get(`${P}/projects?bbox=${DN}&limit=1000`));
    expect(dn.map((p) => p.id)).toContain(f.projects.other);
    expect(dn.map((p) => p.id)).not.toContain(f.projects.pub);
  });

  test('ranh giới dự án: FeatureCollection, đơn giản hoá theo zoom, không lộ dự án nội bộ', async () => {
    const a = await anon();
    for (const zoom of [5, 10, 15, 18]) {
      const fc = await ok(a.get(`${P}/projects/boundaries?bbox=${HN}&zoom=${zoom}`));
      expect(fc.type).toBe('FeatureCollection');
      const ids = fc.features.map((x: { id: string; properties?: { id?: string } }) => x.properties?.id ?? x.id);
      expect(ids, `zoom ${zoom}`).toContain(f.projects.pub);
      expect(ids).not.toContain(f.projects.internal);
    }
  });

  test('điểm sản phẩm: chỉ trong bbox, chỉ sản phẩm đã công bố', async () => {
    const a = await anon();
    const inside = await ok(a.get(`${P}/properties/map?bbox=${HN}`));
    expect(inside.type).toBe('FeatureCollection');
    expect(JSON.stringify(inside)).toContain(propId);
    const outside = await ok(a.get(`${P}/properties/map?bbox=${DN}`));
    expect(JSON.stringify(outside)).not.toContain(propId);
  });

  test('bbox sai → 400 (không 500) ở mọi endpoint bản đồ', async () => {
    const a = await anon();
    const bad = ['abc', '1,2,3', '106,21,105,22', '105,21,106,NaN', '-200,0,0,10', '105,21,106,22,1', ''];
    for (const ep of ['/projects/boundaries', '/properties/map', `/layers/${layerId}/features`]) {
      for (const b of bad) {
        const s = (await a.get(`${P}${ep}?bbox=${encodeURIComponent(b)}&zoom=12`)).status();
        expect(s, `${ep}?bbox=${b} → ${s}`).toBe(400);
      }
    }
    // zoom rác không gây lỗi máy chủ
    for (const z of ['-5', '99', 'abc', '1e309']) {
      const s = (await a.get(`${P}/projects/boundaries?bbox=${HN}&zoom=${z}`)).status();
      expect(s, `zoom=${z} → ${s}`).toBeLessThan(500);
    }
  });

  test('bbox phủ cả thế giới vẫn trả được (không vượt giới hạn CPU)', async () => {
    const a = await anon();
    for (const ep of ['/projects/boundaries', '/properties/map', `/layers/${layerId}/features`]) {
      const r = await a.get(`${P}${ep}?bbox=-180,-85,180,85&zoom=1`);
      expect(r.status(), ep).toBe(200);
    }
  });
});

test.describe('Lớp bản đồ', () => {
  test('feature theo bbox: trong vùng có, ngoài vùng rỗng', async () => {
    const a = await anon();
    const inside = await ok(a.get(`${P}/layers/${layerId}/features?bbox=${HN}&zoom=17`));
    expect(JSON.stringify(inside)).toContain('L-0');
    const outside = await ok(a.get(`${P}/layers/${layerId}/features?bbox=${DN}&zoom=17`));
    expect(JSON.stringify(outside)).not.toContain('L-0');
  });

  test('vector tile: có dữ liệu → 200 MVT; vùng trống → 204; header cache', async () => {
    const a = await anon();
    const t = tileOf(105.83, 21.025, 16);
    const r = await a.get(`${P}/layers/${layerId}/vt/${t.z}/${t.x}/${t.y}`);
    expect(r.status()).toBe(200);
    expect(r.headers()['content-type']).toBe('application/vnd.mapbox-vector-tile');
    expect((await r.body()).length).toBeGreaterThan(20);
    expect((await r.body()).toString('latin1')).toContain('L-'); // tên thuộc tính/giá trị nằm trong protobuf
    const e = tileOf(108.22, 16.05, 16);
    const empty = await a.get(`${P}/layers/${layerId}/vt/${e.z}/${e.x}/${e.y}`);
    expect(empty.status()).toBe(204);
    expect(r.headers()['cache-control']).toBeTruthy();
  });

  test('vector tile ở mọi mức zoom 0–22 đều trả lời được', async () => {
    const a = await anon();
    for (let z = 0; z <= 22; z++) {
      const t = tileOf(105.83, 21.025, z);
      const s = (await a.get(`${P}/layers/${layerId}/vt/${t.z}/${t.x}/${t.y}`)).status();
      expect([200, 204], `z=${z} → ${s}`).toContain(s);
    }
  });

  test('toạ độ tile sai → 404 (không 500)', async () => {
    const a = await anon();
    for (const [z, x, y] of [['23', '0', '0'], ['2', '4', '0'], ['2', '0', '4'], ['-1', '0', '0'], ['a', 'b', 'c'], ['1', '0', '999999999']]) {
      expect((await a.get(`${P}/layers/${layerId}/vt/${z}/${x}/${y}`)).status(), `${z}/${x}/${y}`).toBe(404);
    }
  });

  test('lớp riêng tư không lộ ra ngoài (feature + tile)', async () => {
    const a = await anon();
    const t = tileOf(105.83, 21.025, 16);
    expect((await a.get(`${P}/layers/${privateLayerId}/features?bbox=${HN}&zoom=16`)).status()).toBe(404);
    expect((await a.get(`${P}/layers/${privateLayerId}/vt/${t.z}/${t.x}/${t.y}`)).status()).toBe(404);
    const layers: { id: string }[] = await ok(a.get(`${P}/projects/${f.projects.pub}/layers`));
    expect(layers.map((l) => l.id)).toContain(layerId);
    expect(layers.map((l) => l.id)).not.toContain(privateLayerId);
  });

  test('tile ảnh của lớp không phải ảnh / không tồn tại → 404', async () => {
    const a = await anon();
    expect((await a.get(`${P}/layers/${layerId}/tiles/16/1/1`)).status()).toBe(404);
    expect((await a.get(`${P}/layers/00000000-0000-4000-8000-000000000000/tiles/16/1/1`)).status()).toBe(404);
  });
});

test.describe('Zoom/kéo liên tục', () => {
  test('200 request bản đồ đồng thời (có huỷ giữa chừng) → không có lỗi 5xx', async () => {
    const a = await anon();
    const urls: string[] = [];
    for (let z = 13; z <= 18; z++) {
      const c = tileOf(105.83, 21.025, z);
      for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) urls.push(`${P}/layers/${layerId}/vt/${z}/${c.x + dx}/${c.y + dy}`);
      urls.push(`${P}/projects/boundaries?bbox=${HN}&zoom=${z}`, `${P}/properties/map?bbox=${HN}`, `${P}/layers/${layerId}/features?bbox=${HN}&zoom=${z}`);
    }
    while (urls.length < 200) urls.push(...urls.slice(0, 200 - urls.length));
    const statuses = await Promise.all(urls.map((u, i) => a.get(u, { timeout: i % 4 === 0 ? 50 : 30_000 }).then((r) => r.status(), () => 'aborted' as const)));
    const errors = statuses.filter((s) => typeof s === 'number' && s >= 500);
    expect(errors, `có ${errors.length} phản hồi 5xx`).toEqual([]);
    // sau loạt huỷ, API vẫn trả lời bình thường
    await ok(a.get(`${P}/health`));
  });
});
