// Trang tài liệu thân thiện SEO: /tai-lieu/<tên-không-dấu>-<8 ký tự đầu id>; nút Xem trong Kho tài liệu mở trang này.
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, PDF, PNG_1x1, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();

async function publishedDoc(title: string, files: [Buffer, string][]) {
  const admin = await login(f.users.admin.email, API_URL);
  const doc = await ok(admin.post(`${P}/admin/documents`, { data: { title, projectIds: [f.projects.pub], category: 'van-ban' } }), 201);
  const [first, ...rest] = files;
  await ok(admin.post(`${P}/admin/documents/${doc.id}/file`, { multipart: { file: { name: first[1], mimeType: 'application/octet-stream', buffer: first[0] } } }), 201);
  for (const [buf, name] of rest) {
    await ok(admin.post(`${P}/admin/documents/${doc.id}/files`, { multipart: { file: { name, mimeType: 'application/octet-stream', buffer: buf } } }), 201);
  }
  await ok(admin.post(`${P}/admin/documents/${doc.id}/publish`));
  return { admin, id: doc.id as string };
}

test('SSR /tai-lieu/<slug>: 200 + canonical + DigitalDocument; tên sai / mã ngắn / chữ hoa → 301; không có → 404; sitemap', async ({ request }) => {
  const tag = uniq().toLowerCase();
  const { admin, id } = await publishedDoc(`Thông báo đất đấu giá Thanh Lương - Bình Minh ${tag}`, [[PDF, 'thong-bao.pdf']]);
  const slug = `thong-bao-dat-dau-gia-thanh-luong-binh-minh-${tag.replace(/[^a-z0-9]+/g, '-')}-${id.slice(0, 8)}`;
  const api = await ok(request.get(`${API_URL}${P}/documents/${id.slice(0, 8)}`));
  expect(api.id).toBe(id);
  expect(api.slug).toBe(slug);

  const r = await request.get(`/tai-lieu/${slug}`, { maxRedirects: 0 });
  expect(r.status()).toBe(200);
  const html = await r.text();
  expect(html).toMatch(new RegExp(`rel="canonical" href="[^"]*/tai-lieu/${slug}"`));
  expect(html).toContain('"@type":"DigitalDocument"');
  expect(html).toContain(`/api/v1/documents/${id}/file`);
  // bộ xem nhúng PDF bằng <iframe> cùng tên miền → file xem ngay (inline=1) cho phép nhúng từ chính website, tải về thì không
  const inl = await request.get(`/api/v1/documents/${id}/file?v=1&inline=1`);
  expect(inl.headers()['content-security-policy']).toContain("frame-ancestors 'self'");
  expect(inl.headers()['x-frame-options']).toBe('SAMEORIGIN');
  const dl = await request.get(`/api/v1/documents/${id}/file?v=1`);
  expect(dl.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(dl.headers()['x-frame-options']).toBe('DENY');

  for (const from of [`/tai-lieu/ten-cu-${id.slice(0, 8)}`, `/tai-lieu/${id.slice(0, 8)}`, `/tai-lieu/${slug.toUpperCase()}`]) {
    const x = await request.get(from, { maxRedirects: 0 });
    expect(x.status(), from).toBe(301);
    expect(new URL(x.headers().location, 'http://x').pathname, from).toBe(`/tai-lieu/${slug}`);
  }
  expect((await request.get('/tai-lieu/khong-co-tai-lieu-0000abcd', { maxRedirects: 0 })).status()).toBe(404);

  // tài liệu bị gỡ công khai → 404
  const hidden = await publishedDoc(`Tài liệu nháp ${uniq()}`, [[PDF, 'a.pdf']]);
  await ok(hidden.admin.post(`${P}/admin/documents/${hidden.id}/unpublish`));
  expect((await request.get(`/tai-lieu/${hidden.id.slice(0, 8)}`, { maxRedirects: 0 })).status()).toBe(404);
  expect((await request.get(`${API_URL}${P}/documents/${hidden.id}`)).status()).toBe(404);

  const sitemap = await (await request.get('/sitemap.xml')).text();
  expect(sitemap).toContain(`/tai-lieu/${slug}</loc>`);
  void admin;
});

test('Kho tài liệu: Xem mở trang /tai-lieu/<slug> với bộ xem; nhiều file lật được; ✕ về Kho tài liệu', async ({ page }) => {
  const tag = uniq();
  const { id } = await publishedDoc(`Bộ sơ đồ E2E ${tag}`, [[PNG_1x1, 'so-do-1.png'], [PDF, 'so-do-2.pdf']]);
  await page.goto('/tai-lieu');
  const row = page.locator('.doc-row', { hasText: `Bộ sơ đồ E2E ${tag}` });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await expect(row.getByRole('link', { name: `Bộ sơ đồ E2E ${tag}` })).toHaveAttribute('href', new RegExp(`^/tai-lieu/bo-so-do-e2e-.*-${id.slice(0, 8)}$`));
  await row.getByRole('link', { name: 'Xem', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/tai-lieu/bo-so-do-e2e-.*-${id.slice(0, 8)}$`));
  const viewer = page.getByRole('dialog', { name: `Bộ sơ đồ E2E ${tag}` });
  await expect(viewer).toBeVisible();
  await expect(viewer).toContainText('1/2');
  await page.keyboard.press('ArrowRight');
  await expect(viewer).toContainText('2/2');
  await expect(viewer.locator('iframe')).toHaveAttribute('src', /inline=1/);
  await page.screenshot({ path: 'test-results/document-url.png' });
  await viewer.getByRole('button', { name: 'Đóng' }).click();
  await expect(page).toHaveURL(/\/tai-lieu$/);
});
