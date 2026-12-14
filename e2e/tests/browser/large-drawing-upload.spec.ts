// Tải bản vẽ PDF lớn qua giao diện quản trị: file gốc + kết quả xử lý > 30 MB → gửi làm hai lần
// (file gốc, rồi kết quả qua /admin/files/:id/artifacts) để Worker API không vượt giới hạn bộ nhớ 128 MB.
// Trước đây gửi một lần ~60 MB → production báo "Không kết nối được máy chủ API".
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
  page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/v1\/admin\/(projects\/[^/]+\/files|files\/[^/]+\/(claim|artifacts))$/.test(r.url())) posts.push(new URL(r.url()).pathname.replace(/[0-9a-f-]{36}/g, ':id')); });

  await page.goto(`/admin/projects/${f.projects.pub}`);
  const input = page.locator('input[type=file][accept*=".pdf"]').first();
  await input.setInputFiles({ name: 'ban-ve-lon.pdf', mimeType: 'application/pdf', buffer: pdf });
  await expect(page.getByText(/Đã tải lên "ban-ve-lon\.pdf"/)).toBeVisible({ timeout: 200_000 });

  expect(posts).toEqual([
    '/api/v1/admin/projects/:id/files',
    '/api/v1/admin/files/:id/claim',
    '/api/v1/admin/files/:id/artifacts',
  ]);

  const files: Array<{ originalName: string; status: string; metadata: Record<string, unknown> }> =
    await ok(admin.get(`${P}/admin/projects/${f.projects.pub}/files`));
  const up = files.find((x) => x.originalName === 'ban-ve-lon.pdf');
  expect(up?.status).toBe('ready');
  expect(up?.metadata.pageThumbs).toBe(1);
  await admin.dispose();
});
