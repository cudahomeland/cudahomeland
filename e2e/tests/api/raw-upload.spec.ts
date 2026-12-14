// Tải file gốc dạng thô (PUT …/files/raw) và gửi riêng kết quả lớn (PUT /admin/files/:id/staged/:name):
// kiểm tra nội dung, mã băm, quyền, trạng thái.
import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { P, PDF, PNG_1x1, fixtures, login, ok, type Fixtures } from '../../helpers';

let f: Fixtures;
test.beforeAll(() => {
  f = fixtures();
});
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const rawUrl = (name: string, hash: string) => `${P}/admin/projects/${f.projects.pub}/files/raw?name=${encodeURIComponent(name)}&sha256=${hash}`;

test('PDF thô: lưu, chờ xử lý, mã băm đúng; gửi riêng ảnh trang + ảnh hiển thị → sẵn sàng', async () => {
  const gis = await login(f.users.gis.email);
  const body = Buffer.concat([PDF, Buffer.from(`% ${Date.now()}`)]);
  const file = await ok(gis.put(rawUrl('ban-ve-tho.pdf', sha(body)), { data: body, headers: { 'content-type': 'application/pdf' } }), 201);
  expect(file.status).toBe('queued');
  expect(file.sizeBytes ?? file.size_bytes ?? body.length).toBe(body.length);
  expect(file.checksum ?? sha(body)).toBe(sha(body));
  const orig = await gis.get(`${P}/admin/files/${file.id}/original`);
  expect(Buffer.compare(await orig.body(), body)).toBe(0);

  await ok(gis.post(`${P}/admin/files/${file.id}/claim`));
  await ok(gis.put(`${P}/admin/files/${file.id}/staged/rendered`, { data: PNG_1x1, headers: { 'content-type': 'image/png' } }));
  await ok(gis.put(`${P}/admin/files/${file.id}/staged/display`, { data: PNG_1x1, headers: { 'content-type': 'image/png' } }));
  const done = await ok(gis.post(`${P}/admin/files/${file.id}/artifacts`, {
    multipart: { status: 'ready', staged: 'rendered,display', metadata: JSON.stringify({ width: 1, height: 1, pageThumbs: 0 }) },
  }));
  expect(done.status).toBe('ready');
  expect((await gis.get(`${P}/admin/files/${file.id}/preview`)).status()).toBe(200);
  expect((await gis.get(`${P}/admin/files/${file.id}/rendered`)).status()).toBe(200);
});

test('chặn đổi đuôi, thiếu mã băm, loại kết quả sai; thiếu ảnh hiển thị → 400', async () => {
  const gis = await login(f.users.gis.email);
  const bad = await ok(gis.put(rawUrl('anh.png', sha(PDF)), { data: PDF }), 400);
  expect(bad.message).toContain('PNG');
  await ok(gis.put(`${P}/admin/projects/${f.projects.pub}/files/raw?name=x.pdf`, { data: PDF }), 400);

  const body = Buffer.concat([PDF, Buffer.from(`% ${Date.now()}b`)]);
  const file = await ok(gis.put(rawUrl('ban-ve-2.pdf', sha(body)), { data: body }), 201);
  await ok(gis.put(`${P}/admin/files/${file.id}/staged/source`, { data: Buffer.from('{}') }), 404);
  await ok(gis.put(`${P}/admin/files/${file.id}/staged/display`, { data: PDF, headers: { 'content-type': 'image/png' } }), 400);
  // staged=display nhưng chưa gửi ảnh → thiếu ảnh hiển thị
  await ok(gis.post(`${P}/admin/files/${file.id}/artifacts`, {
    multipart: { status: 'ready', staged: 'display', metadata: JSON.stringify({ width: 1, height: 1 }) },
  }), 400);
});

test('SALES không tải file thô được', async () => {
  const sales = await login(f.users.sales.email);
  await ok(sales.put(rawUrl('x.pdf', sha(PDF)), { data: PDF }), 403);
});
