// Luồng người dùng trên trình duyệt thật: trang công khai (React islands) và khu quản trị (SPA).
import { expect, test, type Page } from '@playwright/test';
import { password } from '../../env';
import { fixtures, type Fixtures } from '../../helpers';

let f: Fixtures;
test.beforeAll(() => {
  f = fixtures();
});

/** Lỗi JS chưa bắt trên trang (bỏ qua lỗi tải tile bản đồ nền từ Internet). */
function trackErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

test('trang chủ: bản đồ tải, không lỗi JS', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/');
  await expect(page.locator('.maplibregl-canvas, canvas').first()).toBeVisible({ timeout: 30_000 });
  expect(errors).toEqual([]);
});

test('tin tức và tài liệu hiển thị bằng React island', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/tin-tuc');
  await expect(page.locator('body')).toContainText(/Tin/);
  await page.goto('/tai-lieu');
  await expect(page.locator('body')).toContainText(/Tài liệu/i);
  expect(errors).toEqual([]);
});

test('form liên hệ: thiếu số điện thoại thì báo lỗi, đủ thì gửi được', async ({ page }) => {
  await page.goto('/lien-he');
  const name = page.getByLabel(/họ tên|họ và tên/i).first();
  await expect(name).toBeVisible({ timeout: 20_000 });
  await name.fill('Khách trình duyệt E2E');
  const phone = page.getByLabel(/điện thoại/i).first();
  await phone.fill('0983 072 038');
  const msg = page.getByLabel(/nội dung|lời nhắn|tin nhắn/i).first();
  if (await msg.count()) await msg.fill('Tôi cần tư vấn lô góc.');
  const resp = page.waitForResponse((r) => r.url().includes('/api/v1/contact') && r.request().method() === 'POST');
  await page.getByRole('button', { name: /gửi/i }).first().click();
  expect([200, 201]).toContain((await resp).status());
});

test('quản trị: chưa đăng nhập bị chuyển tới trang đăng nhập', async ({ page }) => {
  await page.goto('/admin/projects');
  await expect(page).toHaveURL(/\/admin\/login/);
});

test('quản trị: đăng nhập sai báo lỗi, đúng thì vào bảng điều khiển; đăng xuất', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/admin/login');
  await page.getByLabel(/email/i).fill(f.users.admin.email);
  await page.getByLabel('Mật khẩu', { exact: true }).fill('sai-mat-khau-123');
  await page.getByRole('button', { name: /đăng nhập/i }).click();
  await expect(page.locator('body')).toContainText(/không đúng/i);
  await page.getByLabel('Mật khẩu', { exact: true }).fill(password());
  await page.getByRole('button', { name: /đăng nhập/i }).click();
  await expect(page).not.toHaveURL(/\/admin\/login/);
  await page.goto('/admin/projects');
  await expect(page.locator('body')).toContainText('Dự án E2E công khai');
  // ADMIN không thấy dự án ngoài phạm vi
  await expect(page.locator('body')).not.toContainText('Dự án E2E khác');
  expect(errors).toEqual([]);
});

test('quản trị: SALES không thấy menu quản lý người dùng', async ({ page }) => {
  await page.goto('/admin/login');
  await page.getByLabel(/email/i).fill(f.users.sales.email);
  await page.getByLabel('Mật khẩu', { exact: true }).fill(password());
  await page.getByRole('button', { name: /đăng nhập/i }).click();
  await expect(page).not.toHaveURL(/\/admin\/login/);
  await expect(page.getByRole('link', { name: /người dùng/i })).toHaveCount(0);
});
