// Video YouTube của sản phẩm: ô "Video YouTube" khi đăng/sửa sản phẩm → trang sản phẩm hiện khung video giữa "Liên hệ" và "Vị trí".
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();

test('API: lưu / kiểm tra / xoá link video; trang công khai trả videoUrl', async () => {
  const admin = await login(f.users.admin.email, API_URL);
  const url = `${P}/admin/projects/${f.projects.pub}/properties`;
  const bad = await ok(admin.post(url, { data: { code: uniq('VID-'), location: [105.83, 21.025], videoUrl: 'https://vimeo.com/123' } }), 400);
  expect(bad.message).toContain('YouTube');
  const p = await ok(admin.post(url, { data: { code: uniq('VID-'), location: [105.83, 21.025], videoUrl: 'https://youtu.be/dQw4w9WgXcQ?t=30' } }), 201);
  expect(p.videoUrl).toBe('https://youtu.be/dQw4w9WgXcQ?t=30');
  await ok(admin.post(`${P}/admin/properties/${p.id}/publish`));
  expect((await ok(admin.get(`${P}/properties/${p.id}`))).videoUrl).toBe('https://youtu.be/dQw4w9WgXcQ?t=30');
  for (const v of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtube.com/shorts/dQw4w9WgXcQ', 'https://m.youtube.com/watch?feature=share&v=dQw4w9WgXcQ']) {
    expect((await ok(admin.patch(`${P}/admin/properties/${p.id}`, { data: { videoUrl: v } }))).videoUrl).toBe(v);
  }
  await ok(admin.patch(`${P}/admin/properties/${p.id}`, { data: { videoUrl: 'javascript:alert(1)' } }), 400);
  expect((await ok(admin.patch(`${P}/admin/properties/${p.id}`, { data: { videoUrl: '' } }))).videoUrl).toBeNull();
});

test('form sửa sản phẩm có ô Video YouTube; trang sản phẩm hiện khung video giữa Liên hệ và Vị trí', async ({ page }) => {
  const admin = await login(f.users.admin.email, API_URL);
  await page.context().addCookies((await admin.storageState()).cookies);
  const p = await ok(admin.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code: uniq('VID-'), location: [105.83, 21.025], price: 3e9 } }), 201);
  await ok(admin.post(`${P}/admin/properties/${p.id}/publish`));

  await page.goto(`/admin/properties/${p.id}`);
  const box = page.getByPlaceholder(/youtube\.com\/watch/);
  await box.fill('không phải link');
  await expect(page.getByText('Không nhận ra link video YouTube')).toBeVisible();
  await box.fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m5s');
  await expect(page.getByText('✓ Đã nhận ra video YouTube')).toBeVisible();
  await page.getByRole('button', { name: 'Lưu thay đổi' }).click();
  await expect.poll(async () => (await ok(admin.get(`${P}/admin/properties/${p.id}`))).videoUrl).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m5s');

  await page.goto(`/properties/${p.id}`);
  const frame = page.locator('.pd-video iframe');
  await expect(frame).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&start=65');
  // thứ tự trong cột phải: Liên hệ → Video → Vị trí
  const order = await page.$$eval('aside .pd-card h2', (hs) => hs.map((h) => h.textContent));
  const i = order.indexOf('Video');
  expect(order[i - 1]).toBe('Liên hệ');
  expect(order[i + 1]).toBe('Vị trí');
  // khung 16:9 vừa cột
  const bb = (await page.locator('.pd-video .md-video-frame').boundingBox())!;
  expect(Math.abs(bb.width / bb.height - 16 / 9)).toBeLessThan(0.05);

  // không có video → không hiện khung
  await ok(admin.patch(`${P}/admin/properties/${p.id}`, { data: { videoUrl: null } }));
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Vị trí' })).toBeVisible();
  await expect(page.locator('.pd-video')).toHaveCount(0);
});
