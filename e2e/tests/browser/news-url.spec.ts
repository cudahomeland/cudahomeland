// Link bài viết: đủ cả tiêu đề (không cắt giữa chừng), đổi tiêu đề thì link đổi theo, link cũ chuyển 301 về link mới.
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, anon, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();
const TITLE = 'Xã Bình Minh lấy ý kiến nhân dân về phương án bồi thường, hỗ trợ, tái định cư phục vụ hai dự án giao thông';

test('link bài dài giữ đủ tiêu đề; link cũ bị cắt và link trước khi đổi tiêu đề chuyển 301 về link mới', async ({ page, request }) => {
  const admin = await login(f.users.admin.email, API_URL);
  const tag = uniq().toLowerCase();
  const n = await ok(admin.post(`${P}/admin/news`, { data: { title: `${TITLE} ${tag}`, content: 'Nội dung', projectIds: [f.projects.pub] } }), 201);
  await ok(admin.post(`${P}/admin/news/${n.id}/publish`));
  const code = (n.slug as string).split('-').pop()!;
  const pub = await anon(API_URL);
  const slug = (await ok(pub.get(`${P}/news/${n.slug}`))).slug as string;
  expect(slug).toBe(`xa-binh-minh-lay-y-kien-nhan-dan-ve-phuong-an-boi-thuong-ho-tro-tai-dinh-cu-phuc-vu-hai-du-an-giao-thong-${tag}-${code}`);

  // Link kiểu cũ (cắt ở 80 ký tự) → 301 về link đầy đủ
  const old = await request.get(`/tin-tuc/xa-binh-minh-lay-y-kien-nhan-dan-ve-phuong-an-boi-thuong-ho-tro-tai-dinh-cu-phuc-${code}`, { maxRedirects: 0 });
  expect(old.status()).toBe(301);
  expect(old.headers().location).toBe(`/tin-tuc/${slug}`);

  // Đổi tiêu đề → link mới; link trước đó vẫn chuyển về
  await ok(admin.patch(`${P}/admin/news/${n.id}`, { data: { title: `Tiêu đề mới ${tag}` } }));
  const now = (await ok(pub.get(`${P}/news/${code}`))).slug;
  expect(now).toBe(`tieu-de-moi-${tag}-${code}`);
  const prev = await request.get(`/tin-tuc/${slug}`, { maxRedirects: 0 });
  expect(prev.status()).toBe(301);
  expect(prev.headers().location).toBe(`/tin-tuc/${now}`);
  const list = (await ok(pub.get(`${P}/news?q=${tag}`))).items as { slug: string }[];
  expect(list.map((x) => x.slug)).toContain(now);

  // mã không khớp bài nào / mã sai dạng → 404
  expect((await request.get(`/tin-tuc/abc-zzzzzz`, { maxRedirects: 0 })).status()).toBe(404);
  expect((await request.get(`/tin-tuc/abc-%25`, { maxRedirects: 0 })).status()).toBe(404);

  // tiêu đề dài: chữ nhỏ hơn, không chiếm quá 4 dòng ở màn hình 1366
  await ok(admin.patch(`${P}/admin/news/${n.id}`, { data: { title: `${TITLE} ${tag}` } }));
  await page.setViewportSize({ width: 1366, height: 800 });
  await page.goto(`/tin-tuc/${code}`);
  const h1 = page.locator('.art-hero h1');
  await expect(h1).toHaveClass(/long/);
  const lines = await h1.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
  expect(lines).toBeLessThanOrEqual(4);
  await expect(page).toHaveURL(new RegExp(`/tin-tuc/xa-binh-minh.*-${code}$`));
});
