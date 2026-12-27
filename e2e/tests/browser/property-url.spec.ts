// Link sản phẩm thân thiện SEO: /san-pham/<tên-không-dấu> (đặt khi công bố, trùng tên thêm -2…, đổi tiêu đề không đổi link);
// link cũ /properties/<id>, /san-pham/<tên>-<8 ký tự đầu id>, /san-pham/<8 ký tự> và chữ hoa → 301 về link mới.
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();

test('link /san-pham/<tên>: không đuôi mã; link cũ → 301; trùng tên thêm -2; đổi tiêu đề giữ link', async ({ page, request }) => {
  const admin = await login(f.users.admin.email, API_URL);
  const tag = uniq().toLowerCase();
  const title = `Chính chủ gửi bán lô góc B2.1 ${tag}`;
  const p = await ok(admin.post(`${P}/admin/projects/${f.projects.pub}/properties`, {
    data: { code: uniq('URL-'), title, location: [105.83, 21.025], price: 14e9 },
  }), 201);
  const pub = await ok(admin.post(`${P}/admin/properties/${p.id}/publish`));
  const slug = `chinh-chu-gui-ban-lo-goc-b2-1-${tag}`;
  expect(pub.slug).toBe(slug);
  const detail = await ok(request.get(`${API_URL}${P}/properties/${slug}`));
  expect(detail.id).toBe(p.id);
  expect(detail.slug).toBe(slug);

  const r = await request.get(`/san-pham/${slug}`, { maxRedirects: 0 });
  expect(r.status()).toBe(200);
  const html = await r.text();
  expect(html).toMatch(new RegExp(`rel="canonical" href="[^"]*/san-pham/${slug}"`));
  expect(html).toContain(title);

  const short = p.id.slice(0, 8);
  for (const old of [`/properties/${p.id}`, `/san-pham/${slug}-${short}`, `/san-pham/ten-cu-${short}`, `/san-pham/${short}`, `/san-pham/${slug.toUpperCase()}`]) {
    const x = await request.get(old, { maxRedirects: 0 });
    expect(x.status(), old).toBe(301);
    expect(new URL(x.headers().location, 'http://x').pathname, old).toBe(`/san-pham/${slug}`);
  }

  // đổi tiêu đề sau khi công bố → link giữ nguyên
  await ok(admin.patch(`${P}/admin/properties/${p.id}`, { data: { title: `Lô góc mới ${tag}` } }));
  expect((await request.get(`/san-pham/${slug}`, { maxRedirects: 0 })).status()).toBe(200);

  // tin khác trùng tên → thêm -2
  const p2 = await ok(admin.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code: uniq('URL-'), title, location: [105.83, 21.025] } }), 201);
  expect((await ok(admin.post(`${P}/admin/properties/${p2.id}/publish`))).slug).toBe(`${slug}-2`);

  // trang công khai mở bằng link mới
  await page.goto(`/san-pham/${slug}`);
  await expect(page.locator('h1').first()).toContainText(`Lô góc mới ${tag}`);
  await expect(page).toHaveURL(new RegExp(`/san-pham/${slug}$`));
});
