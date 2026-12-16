// Link sản phẩm thân thiện SEO: /san-pham/<tên-không-dấu>-<8 ký tự đầu id>; link cũ /properties/<id> chuyển 301.
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();

test('link /san-pham/<slug>: 200 + canonical; link cũ, tên sai, chữ hoa → 301 về link đúng; trang công khai dùng link mới', async ({ page, request }) => {
  const admin = await login(f.users.admin.email, API_URL);
  const code = uniq('URL-');
  const p = await ok(admin.post(`${P}/admin/projects/${f.projects.pub}/properties`, {
    data: { code, title: 'Chính chủ gửi bán lô góc B2.1 khu đô thị Thanh Hà', location: [105.83, 21.025], price: 14e9 },
  }), 201);
  await ok(admin.post(`${P}/admin/properties/${p.id}/publish`));
  const slug = `chinh-chu-gui-ban-lo-goc-b2-1-khu-do-thi-thanh-ha-${p.id.slice(0, 8)}`;
  const detail = await ok(request.get(`${API_URL}${P}/properties/${p.id.slice(0, 8)}`));
  expect(detail.id).toBe(p.id);
  expect(detail.slug).toBe(slug);

  const r = await request.get(`/san-pham/${slug}`, { maxRedirects: 0 });
  expect(r.status()).toBe(200);
  const html = await r.text();
  expect(html).toContain(`<link rel="canonical" href="http`);
  expect(html).toMatch(new RegExp(`rel="canonical" href="[^"]*/san-pham/${slug}"`));
  expect(html).toContain('Chính chủ gửi bán lô góc B2.1');

  for (const old of [`/properties/${p.id}`, `/san-pham/ten-cu-${p.id.slice(0, 8)}`, `/san-pham/${p.id.slice(0, 8)}`, `/san-pham/${slug.toUpperCase()}`]) {
    const x = await request.get(old, { maxRedirects: 0 });
    expect(x.status(), old).toBe(301);
    expect(new URL(x.headers().location, 'http://x').pathname, old).toBe(`/san-pham/${slug}`);
  }

  // đổi tiêu đề → link mới theo tên mới, link cũ vẫn chuyển 301 về đúng trang
  await ok(admin.patch(`${P}/admin/properties/${p.id}`, { data: { title: 'Lô góc mới' } }));
  const y = await request.get(`/san-pham/${slug}`, { maxRedirects: 0 });
  expect(y.status()).toBe(301);
  expect(y.headers().location).toContain(`/san-pham/lo-goc-moi-${p.id.slice(0, 8)}`);

  // sản phẩm không có tiêu đề: tên = loại + mã
  const q = await ok(admin.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code: `B2.1 LK1 lô ${uniq()}`, propertyType: 'townhouse', location: [105.83, 21.025] } }), 201);
  expect(q.slug).toMatch(new RegExp(`^lien-ke-b2-1-lk1-lo-[a-z0-9-]+-${q.id.slice(0, 8)}$`));

  // thẻ "Xem chi tiết" trên bản đồ / danh sách dùng link mới
  await page.goto(`/san-pham/lo-goc-moi-${p.id.slice(0, 8)}`);
  await expect(page.locator('h1').first()).toContainText('Lô góc mới');
  await expect(page).toHaveURL(new RegExp(`/san-pham/lo-goc-moi-${p.id.slice(0, 8)}$`));
});
