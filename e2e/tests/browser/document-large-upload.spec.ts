// Kho tài liệu: file lớn hơn 50 MB (bản vẽ quy hoạch PDF) được gửi theo từng phần 8 MB và lưu nguyên vẹn.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, PDF, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();

test('PDF 70 MB: tải theo từng phần, lưu đủ byte; API chặn sai định dạng / quá lớn / SALES', async ({ page }, info) => {
  test.setTimeout(240_000);
  const admin = await login(f.users.admin.email, API_URL);
  await page.context().addCookies((await admin.storageState()).cookies);

  const body = Buffer.alloc(70 * 1024 * 1024 + 12345);
  PDF.copy(body);
  for (let i = PDF.length; i < body.length; i += 4096) body[i] = (i * 31) & 0xff;
  const dir = info.outputPath('big');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'BC_QHC Xa Binh Minh_T102026_A.pdf');
  writeFileSync(file, body);

  const tag = uniq('LON');
  await page.goto('/admin/documents/new');
  await page.getByLabel(/Tên tài liệu/).fill(`Quy hoạch lớn ${tag}`);
  const calls: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/multipart')) calls.push(`${r.method()} ${new URL(r.url()).pathname.replace(/[0-9a-f-]{36}/g, ':id')}`); });
  // mạng chậm 8 MB/s để thấy khung tiến độ: đã gửi / tổng, tốc độ, còn khoảng, đã chạy
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: 8 * 1024 * 1024 });
  await page.locator('input[type=file]').setInputFiles(file);
  const panel = page.locator('.doc-upload');
  await expect(panel).toContainText('BC_QHC Xa Binh Minh_T102026_A.pdf · 70');
  await expect(panel).toContainText(/Đã gửi [\d,.]+ (KB|MB) \/ 70[\d,.]* MB/, { timeout: 60_000 });
  await expect(panel).toContainText(/[\d,.]+ (KB|MB)\/s/);
  await expect(panel).toContainText(/còn khoảng \d+ giây/);
  await expect(panel).toContainText(/Đã chạy \d+ giây/);
  await expect(panel.locator('.upload-pct')).toHaveText(/^\d+%$/);
  await page.screenshot({ path: 'test-results/doc-upload-progress.png' });
  await expect(page.getByText('Đã tải file lên.')).toBeVisible({ timeout: 200_000 });
  await expect(panel).toHaveCount(0);

  expect(calls[0]).toBe('POST /api/v1/admin/documents/:id/multipart');
  expect(calls.filter((c) => c.startsWith('PUT'))).toHaveLength(9);
  expect(calls.at(-1)).toBe('POST /api/v1/admin/documents/:id/multipart/:id/complete');

  const id = page.url().match(/documents\/([0-9a-f-]{36})/)![1];
  const doc = await ok(admin.get(`${P}/admin/documents/${id}`));
  expect(doc.files).toHaveLength(1);
  expect(doc.files[0].size).toBe(body.length);
  const got = await admin.get(`${P}/documents/${id}/file`);
  expect(got.status()).toBe(200);
  const buf = await got.body();
  expect(createHash('sha256').update(buf).digest('hex')).toBe(createHash('sha256').update(body).digest('hex'));

  // API: đuôi PDF nhưng nội dung không phải PDF → từ chối; khai quá 500 MB → 413; SALES không có quyền
  const st = await ok(admin.post(`${P}/admin/documents/${id}/multipart`, { data: { name: 'gia.pdf', size: 10 } }));
  const part = await ok(admin.put(`${P}/admin/documents/${id}/multipart/${st.fileId}/1?uploadId=${encodeURIComponent(st.uploadId)}&name=gia.pdf`, { data: Buffer.from('khong phai pdf') }));
  await ok(admin.post(`${P}/admin/documents/${id}/multipart/${st.fileId}/complete`, { data: { uploadId: st.uploadId, name: 'gia.pdf', sha256: 'a'.repeat(64), parts: [part] } }), 400);
  await ok(admin.post(`${P}/admin/documents/${id}/multipart`, { data: { name: 'x.pdf', size: 600 * 1024 * 1024 } }), 413);
  await ok(admin.post(`${P}/admin/documents/${id}/multipart`, { data: { name: 'x.exe', size: 10 } }), 400);
  const sales = await login(f.users.sales.email, API_URL);
  await ok(sales.post(`${P}/admin/documents/${id}/multipart`, { data: { name: 'x.pdf', size: 10 } }), 403);
  expect((await ok(admin.get(`${P}/admin/documents/${id}`))).files).toHaveLength(1);
});
