// Link dự án thân thiện SEO: /du-an/<tên-không-dấu>; link cũ /?project=<id>[&property=…] chuyển 301.
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();
const slugify = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 80).replace(/-+$/, '');

async function project(request: import('@playwright/test').APIRequestContext) {
  const list = await ok(request.get(`${API_URL}${P}/projects?limit=2000`)) as { id: string; name: string }[];
  const p = list.find((x) => x.id === f.projects.pub)!;
  return { ...p, slug: slugify(p.name) };
}

test('SSR /du-an/<slug>: 200, canonical, tiêu đề; link cũ / id / chữ hoa → 301; không có → 404; sitemap', async ({ request }) => {
  const p = await project(request);
  expect(p.slug).toMatch(/^[a-z0-9-]+$/);
  const r = await request.get(`/du-an/${p.slug}`, { maxRedirects: 0 });
  expect(r.status()).toBe(200);
  const html = await r.text();
  expect(html).toMatch(new RegExp(`rel="canonical" href="[^"]*/du-an/${p.slug}"`));
  expect(html).toMatch(new RegExp(`<h1[^>]*>${p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</h1>`));
  expect(html).toMatch(new RegExp(`<title>${p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} · `));
  expect(html).toContain('"@type":"Place"');

  const admin = await login(f.users.admin.email, API_URL);
  const prop = await ok(admin.post(`${P}/admin/projects/${p.id}/properties`, { data: { code: uniq('DA-'), location: [105.83, 21.025] } }), 201);
  await ok(admin.post(`${P}/admin/properties/${prop.id}/publish`));

  const cases: [string, string][] = [
    [`/?project=${p.id}`, `/du-an/${p.slug}`],
    [`/?project=${p.id}&property=${prop.id}`, `/du-an/${p.slug}?property=${prop.id}`],
    [`/du-an/${p.id}`, `/du-an/${p.slug}`],
    [`/du-an/${p.id.slice(0, 8)}`, `/du-an/${p.slug}`],
    [`/du-an/${p.slug.toUpperCase()}`, `/du-an/${p.slug}`],
  ];
  for (const [from, to] of cases) {
    const x = await request.get(from, { maxRedirects: 0 });
    expect(x.status(), from).toBe(301);
    const loc = new URL(x.headers().location, 'http://x');
    expect(loc.pathname + loc.search, from).toBe(to);
  }
  expect((await request.get('/du-an/khong-co-du-an-nay', { maxRedirects: 0 })).status()).toBe(404);
  // dự án nội bộ không có trang công khai
  expect((await request.get(`/du-an/${f.projects.internal}`, { maxRedirects: 0 })).status()).toBe(404);

  const sitemap = await (await request.get('/sitemap.xml')).text();
  expect(sitemap).toContain(`/du-an/${p.slug}</loc>`);
  expect(sitemap).not.toContain('?project=');
  // trang sản phẩm trỏ về trang dự án mới
  const ph = await (await request.get(`/san-pham/${prop.id.slice(0, 8)}`)).text();
  expect(ph).toContain(`href="/du-an/${p.slug}"`);
});

test('bản đồ: mở /du-an/<slug> chọn sẵn dự án; bỏ chọn → "/"; chọn lại → /du-an/<slug>', async ({ page, request }) => {
  const p = await project(request);
  await page.goto(`/du-an/${p.slug}`);
  await expect(page.getByRole('button', { name: '← Tất cả dự án' })).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveTitle(new RegExp(p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  await expect(page).toHaveURL(new RegExp(`/du-an/${p.slug}$`));
  await page.getByRole('button', { name: '← Tất cả dự án' }).click();
  await expect(page).toHaveURL(/\/$/);
  // link cũ → về link mới, dự án vẫn được mở
  await page.goto(`/?project=${p.id}`);
  await expect(page).toHaveURL(new RegExp(`/du-an/${p.slug}$`));
  await expect(page.getByRole('button', { name: '← Tất cả dự án' })).toBeVisible({ timeout: 20_000 });
});
