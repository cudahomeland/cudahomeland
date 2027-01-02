// Tab dự án ở Tin tức / Kho tài liệu: link ?du-an=<tên dự án không dấu> thay cho id; link cũ ?du-an=<id> chuyển 301 sang link mới.
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, PDF, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();
let title: string;
let docTitle: string;
let projectName: string;

test.beforeAll(async () => {
  const admin = await login(f.users.admin.email, API_URL);
  title = `Tin tab dự án ${uniq()}`;
  const n = await ok(admin.post(`${P}/admin/news`, { data: { title, summary: 'Tóm tắt', content: 'Nội dung', projectIds: [f.projects.pub] } }), 201);
  await ok(admin.post(`${P}/admin/news/${n.id}/publish`));
  docTitle = `Tài liệu tab dự án ${uniq()}`;
  const d = await ok(admin.post(`${P}/admin/documents`, { data: { title: docTitle, projectIds: [f.projects.pub], category: 'van-ban' } }), 201);
  await ok(admin.post(`${P}/admin/documents/${d.id}/file`, { multipart: { file: { name: 'a.pdf', mimeType: 'application/pdf', buffer: PDF } } }), 201);
  await ok(admin.post(`${P}/admin/documents/${d.id}/publish`));
  const projects = await ok(admin.get(`${P}/projects`));
  projectName = projects.find((p: { id: string }) => p.id === f.projects.pub).name;
});

test('Tin tức: bấm tab dự án → link ?du-an=<tên>; mở thẳng link đó; link cũ ?du-an=<id> → 301', async ({ page, request }) => {
  await page.goto('/tin-tuc');
  await page.locator('.news-cats').getByRole('button', { name: projectName }).click();
  await expect(page).toHaveURL(/\/tin-tuc\?du-an=[a-z0-9-]+$/);
  const url = new URL(page.url());
  const slug = url.searchParams.get('du-an')!;
  expect(slug).not.toBe(f.projects.pub);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(projectName);
  await expect(page.getByText(title).first()).toBeVisible();

  await page.goto(`/tin-tuc?du-an=${slug}`);
  await expect(page.locator('.news-cats').getByRole('button', { name: projectName })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(title).first()).toBeVisible();

  const r = await request.get(`/tin-tuc?du-an=${f.projects.pub}`, { maxRedirects: 0 });
  expect(r.status()).toBe(301);
  expect(r.headers().location).toBe(`/tin-tuc?du-an=${slug}`);
  // SSR đã lọc đúng dự án theo tên
  expect(await (await request.get(`/tin-tuc?du-an=${slug}`)).text()).toContain(title);

  // link "Tin tức dự án" trong bài cũng dùng tên
  await page.goto('/tin-tuc');
  await page.getByRole('link', { name: title }).first().click();
  await expect(page.locator(`a[href="/tin-tuc?du-an=${slug}"]`).first()).toBeVisible();
});

test('Kho tài liệu: tab dự án dùng tên; link cũ ?du-an=<id>&loai= → 301 giữ loại', async ({ page, request }) => {
  await page.goto('/tai-lieu');
  await page.locator('.news-cats').getByRole('button', { name: projectName }).click();
  await expect(page).toHaveURL(/\/tai-lieu\?du-an=[a-z0-9-]+$/);
  const slug = new URL(page.url()).searchParams.get('du-an')!;
  await expect(page.getByText(docTitle).first()).toBeVisible();

  const r = await request.get(`/tai-lieu?du-an=${f.projects.pub}&loai=van-ban`, { maxRedirects: 0 });
  expect(r.status()).toBe(301);
  expect(r.headers().location).toBe(`/tai-lieu?du-an=${slug}&loai=van-ban`);
  await page.goto(`/tai-lieu?du-an=${slug}&loai=van-ban`);
  await expect(page.getByText(docTitle).first()).toBeVisible();
});
