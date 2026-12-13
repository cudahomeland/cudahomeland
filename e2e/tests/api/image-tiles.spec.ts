// Lớp ảnh quy hoạch: hàng đợi dựng tile, nhận tile, phục vụ tile (cache header), ô trống, quyền riêng tư.
import { expect, test } from '@playwright/test';
import { P, PNG_1x1, WEBP_1x1, anon, fixtures, login, ok, type Fixtures } from '../../helpers';
import { createImageLayer, tileOf, uploadTiles, type ImageLayer } from '../image-layer';

let f: Fixtures;
let layer: ImageLayer;
const T = tileOf(105.83, 21.025, 16);
const EMPTY = tileOf(105.83, 21.025, 10); // ô không gửi tile

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  f = fixtures();
  layer = await createImageLayer(f, 'public');
});

test('lớp ảnh công khai có trong danh sách lớp của dự án', async () => {
  const a = await anon();
  const layers: { id: string; layerType: string }[] = await ok(a.get(`${P}/projects/${f.projects.pub}/layers`));
  expect(layers.find((l) => l.id === layer.layerId)?.layerType).toBe('image');
});

test('đang dựng: ô trống trả 204 chỉ cache 30 giây', async () => {
  const a = await anon();
  const r = await a.get(`${P}/layers/${layer.layerId}/tiles/${EMPTY.z}/${EMPTY.x}/${EMPTY.y}?v=${layer.clipKey}`);
  expect(r.status()).toBe(204);
  expect(r.headers()['cache-control']).toBe('public, max-age=30');
});

test('nhận tile: sai clipKey → 409, không phải WebP → 400, quá 300 tile → 400, SALES → 403', async () => {
  const gis = await login(f.users.gis.email);
  const bad = await uploadTiles(gis, { ...layer, clipKey: 'cu' }, [{ ...T, data: WEBP_1x1 }]);
  expect(bad.status()).toBe(409);
  expect((await uploadTiles(gis, layer, [{ ...T, data: PNG_1x1 }])).status()).toBe(400);
  const many = Array.from({ length: 301 }, (_, i) => ({ z: 18, x: i, y: 0, data: WEBP_1x1 }));
  expect((await uploadTiles(gis, layer, many)).status()).toBe(400);
  const sales = await login(f.users.sales.email);
  expect((await uploadTiles(sales, layer, [{ ...T, data: WEBP_1x1 }])).status()).toBe(403);
});

test('gửi tile + done → tile 200 WebP cache 7 ngày; ô trống cache dài; rời hàng đợi; ghi minzoom/maxzoom', async () => {
  const gis = await login(f.users.gis.email);
  const up = await ok(uploadTiles(gis, layer, [{ ...T, data: WEBP_1x1 }], { done: '1', minzoom: '12', maxzoom: '16' }));
  expect(up.stored).toBe(1);
  const a = await anon();
  const r = await a.get(`${P}/layers/${layer.layerId}/tiles/${T.z}/${T.x}/${T.y}?v=${layer.clipKey}`);
  expect(r.status()).toBe(200);
  expect(r.headers()['content-type']).toBe('image/webp');
  expect(r.headers()['cache-control']).toBe('public, max-age=604800, stale-while-revalidate=86400');
  expect(Number(r.headers()['content-length'])).toBe(WEBP_1x1.length);
  expect(r.headers()['etag']).toBeTruthy();
  expect(Buffer.compare(await r.body(), WEBP_1x1)).toBe(0);
  const empty = await a.get(`${P}/layers/${layer.layerId}/tiles/${EMPTY.z}/${EMPTY.x}/${EMPTY.y}?v=${layer.clipKey}`);
  expect(empty.status()).toBe(204);
  expect(empty.headers()['cache-control']).toContain('max-age=604800');
  const queue: { layerId: string }[] = await ok(gis.get(`${P}/admin/layers/tile-queue`));
  expect(queue.map((q) => q.layerId)).not.toContain(layer.layerId);
  const layers: { id: string; source?: { minzoom?: number; maxzoom?: number } }[] = await ok(a.get(`${P}/projects/${f.projects.pub}/layers`));
  expect(layers.find((l) => l.id === layer.layerId)?.source).toMatchObject({ minzoom: 12, maxzoom: 16 });
});

test('ảnh hiển thị của lớp công khai cache 1 giờ', async () => {
  const a = await anon();
  const r = await a.get(`${P}/layers/${layer.layerId}/image`);
  expect(r.status()).toBe(200);
  expect(r.headers()['cache-control']).toBe('public, max-age=3600');
});

test('lớp ảnh riêng tư: khách 404, người có quyền xem được nhưng không cache công khai', async () => {
  const priv = await createImageLayer(f, 'private');
  const gis = await login(f.users.gis.email);
  await ok(uploadTiles(gis, priv, [{ ...T, data: WEBP_1x1 }], { done: '1' }));
  const a = await anon();
  expect((await a.get(`${P}/layers/${priv.layerId}/tiles/${T.z}/${T.x}/${T.y}`)).status()).toBe(404);
  expect((await a.get(`${P}/layers/${priv.layerId}/image`)).status()).toBe(404);
  const r = await gis.get(`${P}/layers/${priv.layerId}/tiles/${T.z}/${T.x}/${T.y}`);
  expect(r.status()).toBe(200);
  expect(r.headers()['cache-control']).toBe('private, no-store');
  const e = await gis.get(`${P}/layers/${priv.layerId}/tiles/${EMPTY.z}/${EMPTY.x}/${EMPTY.y}`);
  expect(e.status()).toBe(204);
  expect(e.headers()['cache-control']).toBe('private, no-store');
});

test('ẩn lớp (chuyển riêng tư) → tile công khai ngừng phục vụ ngay ở API', async () => {
  const admin = await login(f.users.admin.email);
  const a = await anon();
  const url = `${P}/layers/${layer.layerId}/tiles/${T.z}/${T.x}/${T.y}?v=${layer.clipKey}`;
  expect((await a.get(url)).status()).toBe(200);
  await ok(admin.patch(`${P}/admin/layers/${layer.layerId}`, { data: { visibility: 'private' } }));
  expect((await a.get(url)).status()).toBe(404);
  await ok(admin.patch(`${P}/admin/layers/${layer.layerId}`, { data: { visibility: 'public' } }));
  expect((await a.get(url)).status()).toBe(200);
});

test('kiểm tra quyền xem lớp ảnh (/access): công khai → 204 no-store; ẩn/không tồn tại/không phải ảnh → 404; cookie không làm thay đổi kết quả', async () => {
  const a = await anon();
  const url = `${P}/layers/${layer.layerId}/access`;
  const r = await a.get(url);
  expect(r.status()).toBe(204);
  expect(r.headers()['cache-control']).toContain('no-store');
  expect((await a.get(`${P}/layers/00000000-0000-4000-8000-000000000000/access`)).status()).toBe(404);
  expect((await a.get(`${P}/layers/khong-phai-uuid/access`)).status()).toBe(404);
  const admin = await login(f.users.admin.email);
  await ok(admin.patch(`${P}/admin/layers/${layer.layerId}`, { data: { visibility: 'private' } }));
  try {
    expect((await a.get(url)).status()).toBe(404);
    // người có quyền xem lớp riêng tư vẫn nhận 404: route chỉ trả lời "còn công khai không"
    expect((await admin.get(url)).status()).toBe(404);
  } finally {
    await ok(admin.patch(`${P}/admin/layers/${layer.layerId}`, { data: { visibility: 'public' } }));
  }
  expect((await a.get(url)).status()).toBe(204);
});
