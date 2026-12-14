// Tải bản vẽ PDF lớn qua giao diện quản trị: file gốc + kết quả xử lý > 30 MB → không gửi multipart lớn:
// file gốc gửi thô (PUT …/files/raw, ghi luồng thẳng vào R2), ảnh kết quả lớn gửi thô từng cái (PUT …/staged/:name),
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
  await input.setInputFiles({ name: 'ban-ve-lon.pdf', mimeType: 'application/pdf', buffer: pdf });
  await expect(page.getByText(/Đã tải lên "ban-ve-lon\.pdf"/)).toBeVisible({ timeout: 200_000 });

  const files: Array<{ originalName: string; status: string; metadata: Record<string, unknown> }> =
    await ok(admin.get(`${P}/admin/projects/${f.projects.pub}/files`));
  const up = files.find((x) => x.originalName === 'ban-ve-lon.pdf');
  const createdId = (up as unknown as { id: string }).id;
  for (const x of raw) {
    if (x.path.endsWith('/files/raw') || x.path.includes(`/files/${createdId}/`)) posts.push(`${x.method} ${x.path.replace(/[0-9a-f-]{36}/g, ':id')}`);
  }
  expect(posts[0]).toBe('PUT /api/v1/admin/projects/:id/files/raw');
  expect(posts[1]).toBe('POST /api/v1/admin/files/:id/claim');
  expect(posts.at(-1)).toBe('POST /api/v1/admin/files/:id/artifacts');
  expect(posts.slice(2, -1).length, posts.join(' | ')).toBeGreaterThan(0);
  for (const s of posts.slice(2, -1)) expect(s).toMatch(/^PUT \/api\/v1\/admin\/files\/:id\/staged\/(rendered|display)$/);

  expect(up?.status).toBe('ready');
  expect(up?.metadata.pageThumbs).toBe(1);
  // Ảnh gửi riêng có trên máy chủ
  for (const kind of ['preview', 'rendered']) {
    const r = await admin.get(`${P}/admin/files/${(up as unknown as { id: string }).id}/${kind}`);
    expect(r.status(), kind).toBe(200);
  }
  await admin.dispose();
});
