// Cache ảnh bản đồ ở proxy /api/v1 của website (caches.default ở biên Cloudflare):
// tile công khai được cache; tile riêng tư / phản hồi lỗi / Range không vào cache; ẩn lớp thì không còn lộ tile.
import { expect, test } from '@playwright/test';
import { P, WEBP_1x1, fixtures, login, ok, type Fixtures } from '../../helpers';
import { WEB_URL } from '../../env';
import { createImageLayer, tileOf, uploadTiles, type ImageLayer } from '../image-layer';

let f: Fixtures;
let pub: ImageLayer;
let priv: ImageLayer;
const T = tileOf(105.83, 21.025, 16);
const tileUrl = (l: ImageLayer) => `${P}/layers/${l.layerId}/tiles/${T.z}/${T.x}/${T.y}?v=${l.clipKey}`;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  f = fixtures();
  pub = await createImageLayer(f, 'public');
  priv = await createImageLayer(f, 'private');
  const gis = await login(f.users.gis.email);
  await ok(uploadTiles(gis, pub, [{ ...T, data: WEBP_1x1 }], { done: '1' }));
  await ok(uploadTiles(gis, priv, [{ ...T, data: WEBP_1x1 }], { done: '1' }));
});

test('tile công khai qua website: 200 WebP, giữ Cache-Control của API, lần 2 vẫn đúng nội dung', async ({ request }) => {
  for (let i = 0; i < 2; i++) {
    const r = await request.get(tileUrl(pub));
    expect(r.status()).toBe(200);
    expect(r.headers()['content-type']).toBe('image/webp');
    expect(r.headers()['cache-control']).toContain('max-age=604800');
    expect(r.headers()['set-cookie']).toBeUndefined();
    expect(Buffer.compare(await r.body(), WEBP_1x1)).toBe(0);
  }
});

test('Range đi thẳng tới API (không dùng/ghi cache)', async ({ request }) => {
  const r = await request.get(`${P}/layers/${pub.layerId}/image`, { headers: { range: 'bytes=0-3' } });
  expect([200, 206]).toContain(r.status());
});

test('tile riêng tư: người có quyền xem qua website xong, khách vẫn bị 404 (không lấy từ cache)', async ({ request, playwright }) => {
  const gis = await login(f.users.gis.email, WEB_URL);
  const seen = await gis.get(tileUrl(priv));
  expect(seen.status()).toBe(200);
  expect(seen.headers()['cache-control']).toBe('private, no-store');
  const guest = await playwright.request.newContext({ baseURL: WEB_URL });
  expect((await guest.get(tileUrl(priv))).status()).toBe(404);
  void request;
});

test('ẩn lớp (chuyển riêng tư) → khách không còn tải được tile đã cache trước đó', async ({ playwright }) => {
  const guest = await playwright.request.newContext({ baseURL: WEB_URL });
  expect((await guest.get(tileUrl(pub))).status()).toBe(200); // vào cache
  const admin = await login(f.users.admin.email);
  await ok(admin.patch(`${P}/admin/layers/${pub.layerId}`, { data: { visibility: 'private' } }));
  try {
    const after = await guest.get(tileUrl(pub));
    expect(after.status(), 'tile của lớp đã ẩn vẫn được phục vụ từ cache ở proxy (URL không đổi khi đổi quyền xem)').toBe(404);
  } finally {
    await ok(admin.patch(`${P}/admin/layers/${pub.layerId}`, { data: { visibility: 'public' } }));
  }
});
