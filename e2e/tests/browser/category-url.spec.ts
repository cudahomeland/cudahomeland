// Tab dự án: Tin tức /tin-tuc/<tên dự án không dấu> + /tin-tuc/tin-chung; Kho tài liệu ?du-an=<tên>. Link cũ theo id chuyển 301.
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

test('Tin tức: bấm tab dự án → /tin-tuc/<tên>; mở thẳng link đó; Tin chung; link cũ → 301', async ({ page, request }) => {
  await page.goto('/tin-tuc');
  await page.locator('.news-cats').getByRole('button', { name: projectName }).click();
  await expect(page).toHaveURL(/\/tin-tuc\/[a-z0-9-]+$/);
  const slug = new URL(page.url()).pathname.split('/').pop()!;
  expect(slug).not.toBe(f.projects.pub);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(projectName);
  await expect(page.getByText(title).first()).toBeVisible();

  const ssr = await request.get(`/tin-tuc/${slug}`, { maxRedirects: 0 });
  expect(ssr.status()).toBe(200);
  const html = await ssr.text();
  expect(html).toContain(title);
  expect(html).toMatch(new RegExp(`rel="canonical" href="[^"]*/tin-tuc/${slug}"`));
  await page.goto(`/tin-tuc/${slug}`);
  await expect(page.locator('.news-cats').getByRole('button', { name: projectName })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(title).first()).toBeVisible();

  for (const old of [`/tin-tuc?du-an=${f.projects.pub}`, `/tin-tuc?du-an=${slug}`, `/tin-tuc/${f.projects.pub}`]) {
    const r = await request.get(old, { maxRedirects: 0 });
    expect(r.status(), old).toBe(301);
    expect(r.headers().location).toBe(`/tin-tuc/${slug}`);
  }
  const chung = await request.get('/tin-tuc?du-an=chung', { maxRedirects: 0 });
  expect(chung.headers().location).toBe('/tin-tuc/tin-chung');
  expect((await request.get('/tin-tuc/tin-chung', { maxRedirects: 0 })).status()).toBe(200);
  expect(await (await request.get('/sitemap.xml')).text()).toContain(`/tin-tuc/${slug}</loc>`);
  // quay về Tất cả không tải lại trang
  await page.locator('.news-cats').getByRole('button', { name: /Tất cả/ }).click();
  await expect(page).toHaveURL(/\/tin-tuc$/);

  // link "Tin tức dự án" trong bài cũng dùng tên
  await page.goto('/tin-tuc');
  await page.getByRole('link', { name: title }).first().click();
  await expect(page.locator(`a[href="/tin-tuc/${slug}"]`).first()).toBeVisible();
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
