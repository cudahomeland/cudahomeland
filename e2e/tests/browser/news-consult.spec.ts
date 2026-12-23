// Bài viết: ô "Nhận tư vấn" thay ô Chia sẻ ở cột bên – nút Gọi/Zalo, mẫu họ tên + SĐT, dự án điền sẵn theo bài,
// gửi xong vào mục Liên hệ của trang quản trị. Chia sẻ vẫn còn ở cuối bài.
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();

async function article(title: string) {
  const admin = await login(f.users.super.email, API_URL);
  await ok(admin.patch(`${P}/admin/site-settings`, { data: { contact: { hotline: '0988 221 987', zalo: '0988221987' } } }));
  const n = await ok(admin.post(`${P}/admin/news`, { data: { title, content: Array.from({ length: 40 }, (_, i) => `## Mục ${i}\n\n${'Nội dung dài. '.repeat(40)}`).join('\n\n'), projectIds: [f.projects.pub] } }), 201);
  await ok(admin.post(`${P}/admin/news/${n.id}/publish`));
  return { admin, slug: n.slug as string };
}

test('máy tính: ô Nhận tư vấn ở đầu cột; gửi SĐT → vào mục Liên hệ kèm dự án và tên bài', async ({ page }) => {
  const title = `Tin tư vấn ${uniq()}`;
  const { admin, slug } = await article(title);
  await page.setViewportSize({ width: 1366, height: 800 });
  await page.goto(`/tin-tuc/${slug}`);
  const card = page.locator('.art-consult');
  await expect(card.getByRole('heading', { name: 'Nhận tư vấn miễn phí' })).toBeVisible();
  await expect(page.locator('.art-side > *').first()).toHaveClass(/art-consult/);
  await expect(page.locator('.art-side').getByRole('heading', { name: 'Chia sẻ' })).toHaveCount(0);
  await expect(card.getByRole('link', { name: /Gọi 0988 221 987/ })).toHaveAttribute('href', 'tel:0988221987');
  await expect(card.getByRole('link', { name: /Nhắn Zalo/ })).toHaveAttribute('href', 'https://zalo.me/0988221987');
  await expect(card.locator('.consult-project')).toBeVisible();
  // Chia sẻ vẫn còn ở cuối bài
  await expect(page.locator('.art-foot-share').getByRole('button', { name: /Facebook/ })).toBeVisible();

  // cột bên trôi theo khi đọc (cả cột, như trước), tới cuối bài mới cuộn lên cùng
  expect(await page.locator('.art-side').evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
  expect(await card.evaluate((el) => getComputedStyle(el).position)).toBe('static');
  await page.mouse.wheel(0, 1500);
  await expect.poll(async () => Math.round((await page.locator('.art-side').boundingBox())!.y)).toBe(16);
  await page.locator('.art-related, .art-back').first().scrollIntoViewIfNeeded();
  await expect.poll(async () => (await page.locator('.art-side').boundingBox())!.y).toBeLessThan(0);
  await card.scrollIntoViewIfNeeded();

  // gửi thiếu → báo lỗi; đủ → cảm ơn
  await card.getByRole('button', { name: 'Nhận thông tin' }).click();
  await expect(card.getByRole('alert')).toContainText('họ tên');
  const name = `Khách ${uniq()}`;
  await card.getByLabel('Họ và tên').fill(name);
  await card.getByLabel('Số điện thoại').fill('0912 345 678');
  await card.getByRole('button', { name: 'Nhận thông tin' }).click();
  await expect(card.getByRole('status')).toContainText(`Đã gửi, cảm ơn ${name}`);

  const list = await ok(admin.get(`${P}/admin/contacts?q=${encodeURIComponent(name)}`));
  const m = list.items[0];
  expect(m).toMatchObject({ fullName: name, projectId: f.projects.pub });
  expect(m.phone.replace(/\D/g, '')).toBe('0912345678');
  expect(m.message).toContain(title);
});

test('điện thoại: ô Nhận tư vấn hiện sau bài, không che nội dung', async ({ browser }) => {
  const { slug } = await article(`Tin tư vấn ĐT ${uniq()}`);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(`/tin-tuc/${slug}`);
  const card = page.locator('.art-consult');
  await card.scrollIntoViewIfNeeded();
  await expect(card).toBeVisible();
  expect(await card.evaluate((el) => getComputedStyle(el).position)).toBe('static');
  const w = await card.evaluate((el) => el.getBoundingClientRect().width);
  expect(w).toBeLessThanOrEqual(390);
  await ctx.close();
});
