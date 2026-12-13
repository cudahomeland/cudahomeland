// Bản vẽ / lớp ảnh: upload kiểm tra nội dung, hàng đợi xử lý, khoá claim, quyền dựng tile.
import { expect, test } from '@playwright/test';
import { P, PDF, PNG_1x1, WEBP_1x1, fixtures, login, ok, type Fixtures } from '../../helpers';

let f: Fixtures;
test.beforeAll(() => {
  f = fixtures();
});
const up = (name: string, buffer: Buffer, extra: Record<string, string> = {}) => ({ multipart: { file: { name, mimeType: 'application/octet-stream', buffer }, ...extra } });

test('chặn đổi đuôi; DWG đánh dấu chưa hỗ trợ', async () => {
  const gis = await login(f.users.gis.email);
  const url = `${P}/admin/projects/${f.projects.pub}/files`;
  const bad = await ok(gis.post(url, up('ban-ve.png', PDF)), 400);
  expect(bad.message).toContain('PDF');
  await ok(gis.post(url, up('virus.exe', Buffer.from('MZ'))), 400);
  const dwg = await ok(gis.post(url, up('ban-ve.dwg', Buffer.from('AC1032\0\0\0\0\0\0'))), 201);
  expect(dwg.status).toBe('unsupported');
});

test('PNG chưa có kết quả xử lý → vào hàng đợi; claim chỉ một lần', async () => {
  const gis = await login(f.users.gis.email);
  const file = await ok(gis.post(`${P}/admin/projects/${f.projects.pub}/files`, up('anh.png', PNG_1x1)), 201);
  expect(file.status).toBe('queued');
  const queue: { id: string }[] = await ok(gis.get(`${P}/admin/files/queue`));
  expect(queue.map((q) => q.id)).toContain(file.id);
  const claimed = await ok(gis.post(`${P}/admin/files/${file.id}/claim`));
  expect(claimed.status).toBe('processing');
  await ok(gis.post(`${P}/admin/files/${file.id}/claim`), 409);
  // file gốc để trình duyệt xử lý
  const orig = await gis.get(`${P}/admin/files/${file.id}/original`);
  expect(orig.status()).toBe(200);
  expect(Buffer.compare(await orig.body(), PNG_1x1)).toBe(0);
});

test('người ngoài phạm vi không thấy file (404)', async () => {
  const gis = await login(f.users.gis.email);
  const su = await login(f.users.super.email);
  const file = await ok(su.post(`${P}/admin/projects/${f.projects.other}/files`, up('khac.png', PNG_1x1)), 201);
  await ok(gis.get(`${P}/admin/files/${file.id}`), 404);
  await ok(gis.post(`${P}/admin/files/${file.id}/claim`), 404);
  const queue: { id: string }[] = await ok(gis.get(`${P}/admin/files/queue`));
  expect(queue.map((q) => q.id)).not.toContain(file.id);
});

test('SALES không upload bản vẽ / tile được', async () => {
  const sales = await login(f.users.sales.email);
  await ok(sales.post(`${P}/admin/projects/${f.projects.pub}/files`, up('anh.png', PNG_1x1)), 403);
  await ok(sales.get(`${P}/admin/layers/tile-queue`), 403);
  const r = await sales.post(`${P}/admin/layers/00000000-0000-4000-8000-000000000000/tiles`, { multipart: { tiles: '0/0/0', '0/0/0': { name: 't.webp', mimeType: 'image/webp', buffer: WEBP_1x1 } } });
  expect(r.status()).toBe(403);
});

test('tile công khai của lớp không tồn tại → 404, toạ độ tile sai → 404', async () => {
  const gis = await login(f.users.gis.email);
  expect((await gis.get(`${P}/layers/00000000-0000-4000-8000-000000000000/tiles/0/0/0`)).status()).toBe(404);
  expect((await gis.get(`${P}/layers/00000000-0000-4000-8000-000000000000/tiles/1/5/5`)).status()).toBe(404);
});

test('lớp GeoJSON: tạo, công bố, đọc feature + vector tile công khai', async () => {
  const gis = await login(f.users.gis.email);
  const admin = await login(f.users.admin.email);
  const layer = await ok(gis.post(`${P}/admin/projects/${f.projects.pub}/layers`, { data: { title: 'Lô đất E2E', layerType: 'geojson', visibility: 'public' } }), 201);
  const fc = {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: { ma_lo: 'A-01' }, geometry: { type: 'Polygon', coordinates: [[[105.83, 21.025], [105.831, 21.025], [105.831, 21.026], [105.83, 21.026], [105.83, 21.025]]] } }],
  };
  await ok(gis.put(`${P}/admin/layers/${layer.id}/features`, { data: { geojson: fc } }));
  await ok(gis.post(`${P}/admin/layers/${layer.id}/publish`), 403); // GIS_EDITOR không có layer.publish
  const pub = await admin.post(`${P}/admin/layers/${layer.id}/publish`);
  expect(pub.ok(), await pub.text()).toBeTruthy();
  expect.soft(pub.status(), 'NestJS trả 200 cho publish (HttpCode 200)').toBe(200);
  const a = await login(f.users.sales.email);
  const feats = await ok(a.get(`${P}/layers/${layer.id}/features?bbox=105.82,21.02,105.84,21.03`));
  expect(JSON.stringify(feats)).toContain('A-01');
  // tile z=16 chứa điểm 105.83, 21.025
  const z = 16, n = 2 ** z;
  const x = Math.floor(((105.8305 + 180) / 360) * n);
  const lat = (21.0255 * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * n);
  const t = await a.get(`${P}/layers/${layer.id}/vt/${z}/${x}/${y}`);
  expect([200, 204]).toContain(t.status());
  if (t.status() === 200) expect((await t.body()).length).toBeGreaterThan(10);
});
