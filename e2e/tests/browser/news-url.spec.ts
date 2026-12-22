// Link bài viết: chỉ gồm tiêu đề không dấu (không mã ở cuối), đủ cả tiêu đề; trùng tiêu đề thì thêm -2;
// đổi tiêu đề thì link đổi theo và link cũ chuyển 301 về link mới.
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, anon, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();
const TITLE = 'Xã Bình Minh lấy ý kiến nhân dân về phương án bồi thường, hỗ trợ, tái định cư phục vụ hai dự án giao thông';
const SLUG = 'xa-binh-minh-lay-y-kien-nhan-dan-ve-phuong-an-boi-thuong-ho-tro-tai-dinh-cu-phuc-vu-hai-du-an-giao-thong';

test('link bài = đủ tiêu đề không mã; trùng tiêu đề thêm -2; đổi tiêu đề → link mới, link cũ 301', async ({ page, request }) => {
  const admin = await login(f.users.admin.email, API_URL);
  const tag = uniq().toLowerCase();
  const make = async (title: string) => {
    const n = await ok(admin.post(`${P}/admin/news`, { data: { title, content: 'Nội dung', projectIds: [f.projects.pub] } }), 201);
    await ok(admin.post(`${P}/admin/news/${n.id}/publish`));
    return n as { id: string; slug: string };
  };
  const a = await make(`${TITLE} ${tag}`);
  expect(a.slug).toBe(`${SLUG}-${tag}`);
  const b = await make(`${TITLE} ${tag}`);
  expect(b.slug).toBe(`${SLUG}-${tag}-2`);
  const pub = await anon(API_URL);
  expect((await ok(pub.get(`${P}/news/${a.slug}`))).id).toBe(a.id);
  expect((await ok(pub.get(`${P}/news/${b.slug}`))).id).toBe(b.id);
  expect((await request.get(`/tin-tuc/${a.slug}`, { maxRedirects: 0 })).status()).toBe(200);

  // Đổi tiêu đề → link mới; link trước đó chuyển 301 (đổi 2 lần vẫn về link mới nhất)
  const n1 = await ok(admin.patch(`${P}/admin/news/${a.id}`, { data: { title: `Tiêu đề mới ${tag}` } }));
  expect(n1.slug).toBe(`tieu-de-moi-${tag}`);
  const n2 = await ok(admin.patch(`${P}/admin/news/${a.id}`, { data: { title: `Tiêu đề lần hai ${tag}` } }));
  expect(n2.slug).toBe(`tieu-de-lan-hai-${tag}`);
  for (const old of [a.slug, n1.slug]) {
    const r = await request.get(`/tin-tuc/${old}`, { maxRedirects: 0 });
    expect(r.status(), old).toBe(301);
    expect(r.headers().location).toBe(`/tin-tuc/${n2.slug}`);
  }
  // sửa nội dung, giữ tiêu đề → link không đổi
  expect((await ok(admin.patch(`${P}/admin/news/${a.id}`, { data: { title: `Tiêu đề lần hai ${tag}`, content: 'Khác' } }))).slug).toBe(n2.slug);
  // bài kia vẫn giữ link -2; link đã trả lại cho tiêu đề cũ thì bài mới đặt tiêu đề đó lấy được link gốc
  const c = await make(`${TITLE} ${tag}`);
  expect(c.slug).toBe(`${SLUG}-${tag}`);
  expect((await request.get(`/tin-tuc/${c.slug}`, { maxRedirects: 0 })).status()).toBe(200);
  expect((await ok(pub.get(`${P}/news?q=${tag}&limit=50`))).items.map((x: { slug: string }) => x.slug)).toEqual(expect.arrayContaining([n2.slug, b.slug, c.slug]));
  expect((await request.get('/tin-tuc/khong-co-bai-nay-abc', { maxRedirects: 0 })).status()).toBe(404);

  // tiêu đề dài: chữ nhỏ hơn, không quá 4 dòng ở màn hình 1366
  await page.setViewportSize({ width: 1366, height: 800 });
  await page.goto(`/tin-tuc/${b.slug}`);
  const h1 = page.locator('.art-hero h1');
  await expect(h1).toHaveClass(/long/);
  const lines = await h1.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
  expect(lines).toBeLessThanOrEqual(4);
});
