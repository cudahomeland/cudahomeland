// Tải bản vẽ PDF lớn qua giao diện quản trị: file gốc + kết quả xử lý > 30 MB → không gửi multipart lớn:
// file gốc gửi theo phần 8 MB (R2 multipart; …/files/multipart), ảnh kết quả lớn gửi thô từng cái (PUT …/staged/:name),
// phần còn lại qua /artifacts. Trước đây multipart 60–78 MB làm Worker API bị cắt kết nối
// ("Không kết nối được máy chủ API").
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login, ok } from '../../helpers';
import { noisyPdf } from '../pdf-fixtures';

test('PDF lớn: gửi file gốc rồi kết quả xử lý riêng, file sẵn sàng', async ({ page }) => {
  test.setTimeout(240_000);
  const f = fixtures();
  const admin = await login(f.users.admin.email, API_URL);
  await page.context().addCookies((await admin.storageState()).cookies);

  const pdf = noisyPdf(3200, 2400); // ~23 MB
  const posts: string[] = [];
  // Chỉ ghi yêu cầu của file vừa tải (tab quản trị có thể đang xử lý nền file "chờ xử lý" khác của dự án)
  const raw: { method: string; path: string }[] = [];
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (['POST', 'PUT'].includes(r.method()) && /^\/api\/v1\/admin\/(projects\/[^/]+\/files|files\/)/.test(path)) raw.push({ method: r.method(), path });
  });

  await page.goto(`/admin/projects/${f.projects.pub}`);
  const input = page.locator('input[type=file][accept*=".pdf"]').first();
  // Mạng chậm 4 MB/s để thấy bảng tiến độ khi đang gửi
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: 4 * 1024 * 1024 });
  await input.setInputFiles({ name: 'ban-ve-lon.pdf', mimeType: 'application/pdf', buffer: pdf });

  // Bảng tiến độ: đang xử lý trên máy (đồng hồ chạy) → gửi file gốc (%, đã gửi / tổng, tốc độ)
  const panel = page.locator('.drawing-upload');
  await expect(panel).toContainText('ban-ve-lon.pdf');
  await expect(panel).toContainText(/Đã chạy \d+ giây/);
  await expect(panel).toContainText('Đang gửi file gốc lên máy chủ', { timeout: 150_000 });
  await expect(panel.locator('.upload-pct')).toHaveText(/^\d+%$/);
  await expect(panel).toContainText(/Đã gửi [\d,.]+ (KB|MB) \/ [\d,.]+ MB/);
  await expect(panel).toContainText(/\/s/);
  await expect(page.getByRole('button', { name: 'Đang tải bản vẽ…' })).toBeDisabled();

  await expect(page.getByText(/Đã tải lên "ban-ve-lon\.pdf"/)).toBeVisible({ timeout: 200_000 });
  await expect(panel).toHaveCount(0);

  const files: Array<{ originalName: string; status: string; metadata: Record<string, unknown> }> =
    await ok(admin.get(`${P}/admin/projects/${f.projects.pub}/files`));
  const up = files.find((x) => x.originalName === 'ban-ve-lon.pdf');
  const createdId = (up as unknown as { id: string }).id;
  for (const x of raw) {
    if (x.path.endsWith('/files/multipart') || x.path.includes(`/${createdId}/`)) posts.push(`${x.method} ${x.path.replace(/[0-9a-f-]{36}/g, ':id')}`);
  }
  const msg = posts.join(' | ');
  // File gốc ~23 MB → 3 phần 8 MB: bắt đầu → các phần → ghép
  expect(posts[0], msg).toBe('POST /api/v1/admin/projects/:id/files/multipart');
  const parts = posts.filter((x) => /^PUT \/api\/v1\/admin\/projects\/:id\/files\/multipart\/:id\/\d+$/.test(x));
  expect(parts.length, msg).toBe(Math.ceil(pdf.length / (8 * 1024 * 1024)));
  const iComplete = posts.indexOf('POST /api/v1/admin/projects/:id/files/multipart/:id/complete');
  const iClaim = posts.indexOf('POST /api/v1/admin/files/:id/claim');
  expect(iComplete, msg).toBeGreaterThan(0);
  expect(iClaim, msg).toBeGreaterThan(iComplete);
  expect(posts.at(-1), msg).toBe('POST /api/v1/admin/files/:id/artifacts');
  const staged = posts.slice(iClaim + 1, -1);
  expect(staged.length, msg).toBeGreaterThan(0);
  for (const x of staged) expect(x).toMatch(/^(PUT|POST) \/api\/v1\/admin\/files\/:id\/staged\/(rendered|display)(\/multipart(\/(\d+|complete))?)?$/);

  expect(up?.status).toBe('ready');
  expect(up?.metadata.pageThumbs).toBe(1);
  // Ảnh gửi riêng có trên máy chủ
  for (const kind of ['preview', 'rendered']) {
    const r = await admin.get(`${P}/admin/files/${(up as unknown as { id: string }).id}/${kind}`);
    expect(r.status(), kind).toBe(200);
  }
  await admin.dispose();
});
