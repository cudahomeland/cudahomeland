// Người dùng: tự đổi mật khẩu, Super Admin đổi mật khẩu / xóa người dùng (chuyển tin đăng), nút hiện mật khẩu.
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, anon, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();
const newPw = () => randomBytes(12).toString('hex');
const signIn = async (email: string, password: string) => {
  const ctx = await anon(API_URL);
  return { ctx, status: (await ctx.post(`${P}/auth/login`, { data: { email, password } })).status() };
};

async function makeUser(role = 'SALES', projectIds: string[] = [f.projects.pub]) {
  const sup = await login(f.users.super.email, API_URL);
  const email = `u-${uniq().toLowerCase()}@example.test`;
  const password = newPw();
  const u = await ok(sup.post(`${P}/admin/users`, { data: { email, fullName: `Nhân viên ${uniq()}`, role, password } }), 201);
  await ok(sup.put(`${P}/admin/users/${u.id}/projects`, { data: { projectIds } }));
  return { sup, id: u.id as string, name: u.fullName as string, email, password };
}

test('API: tự đổi mật khẩu cần đúng mật khẩu cũ, giữ phiên hiện tại, đăng xuất thiết bị khác, giới hạn số lần sai', async () => {
  const u = await makeUser();
  const a = (await signIn(u.email, u.password)).ctx;
  const b = (await signIn(u.email, u.password)).ctx;
  const next = newPw();
  const change = (currentPassword: string, newPassword: string) => a.post(`${P}/auth/password`, { data: { currentPassword, newPassword } });
  await ok((await anon(API_URL)).post(`${P}/auth/password`, { data: { currentPassword: 'x', newPassword: next } }), 401);
  await ok(change('sai-mat-khau', next), 400);
  await ok(change(u.password, 'ngan'), 400);
  await ok(change(u.password, u.password), 400);
  await ok(change(u.password, next), 204);
  await ok(a.get(`${P}/auth/me`));
  await ok(b.get(`${P}/auth/me`), 401);
  expect((await signIn(u.email, u.password)).status).toBe(401);
  expect((await signIn(u.email, next)).status).toBe(200);
  for (let i = 0; i < 5; i++) await ok(change('sai-mat-khau', newPw()), 400);
  await ok(change(next, newPw()), 429);
});

test('API: xóa người dùng – chỉ Super Admin, không tự xóa, còn tin phải chọn người nhận hợp lệ', async ({ request }) => {
  const u = await makeUser();
  const s = (await signIn(u.email, u.password)).ctx;
  const prop = await ok(s.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code: uniq('XOA-'), location: [105.83, 21.025], visibility: 'public' } }), 201);
  await ok(u.sup.post(`${P}/admin/properties/${prop.id}/publish`));
  const del = (ctx: typeof s, id: string, to?: string) => ctx.delete(`${P}/admin/users/${id}${to ? `?transferTo=${to}` : ''}`);

  await ok(del(await login(f.users.admin.email, API_URL), u.id), 403);
  await ok(del(s, u.id), 403);
  await ok(del(u.sup, f.users.super.id), 400);
  expect((await ok(del(u.sup, u.id), 409)).message).toContain('1 tin đăng');
  await ok(del(u.sup, u.id, u.id), 400);
  const outside = await makeUser('SALES', []);
  expect((await ok(del(u.sup, u.id, outside.id), 400)).message).toContain('chưa được cấp dự án');
  const customer = await makeUser('CUSTOMER', []);
  await ok(del(u.sup, u.id, customer.id), 400);

  const receiver = await makeUser();
  await ok(del(u.sup, u.id, receiver.id), 204);
  await ok(s.get(`${P}/auth/me`), 401);
  expect((await signIn(u.email, u.password)).status).toBe(401);
  const list = await ok(u.sup.get(`${P}/admin/users`)) as { id: string; propertyCount: number }[];
  expect(list.some((x) => x.id === u.id)).toBe(false);
  expect(list.find((x) => x.id === receiver.id)!.propertyCount).toBe(1);
  expect((await ok(request.get(`${API_URL}${P}/properties/${prop.id}`))).agent.name).toBe(receiver.name);
  const log = await ok(u.sup.get(`${P}/admin/audit-logs?entityId=${u.id}`)) as { action: string; detail: { email: string } }[];
  expect(log.find((x) => x.action === 'user.delete')!.detail.email).toBe(u.email);
  await ok(del(u.sup, u.id), 404);
  // không có tin → xóa thẳng; tạo lại cùng email được
  await ok(del(u.sup, outside.id), 204);
  await ok(u.sup.post(`${P}/admin/users`, { data: { email: outside.email, fullName: 'Tạo lại', role: 'SALES', password: newPw() } }), 201);
});

test('đăng nhập: nút con mắt hiện/ẩn mật khẩu; tự đổi mật khẩu từ thanh trên cùng', async ({ page }) => {
  const u = await makeUser();
  await page.goto('/admin/login');
  await page.getByLabel(/email/i).fill(u.email);
  const pw = page.getByLabel('Mật khẩu', { exact: true });
  await pw.fill(u.password);
  await expect(pw).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Hiện mật khẩu' }).click();
  await expect(pw).toHaveAttribute('type', 'text');
  await expect(pw).toHaveValue(u.password);
  await page.getByRole('button', { name: 'Ẩn mật khẩu' }).click();
  await expect(pw).toHaveAttribute('type', 'password');
  await pw.press('Enter');
  await expect(page).not.toHaveURL(/login/);

  const next = newPw();
  await page.getByRole('button', { name: 'Đổi mật khẩu' }).click();
  const dlg = page.getByRole('dialog', { name: 'Đổi mật khẩu của tôi' });
  await dlg.getByLabel('Mật khẩu hiện tại').fill('sai-mat-khau');
  await dlg.getByLabel(/Mật khẩu mới/).fill(next);
  await dlg.getByRole('button', { name: 'Đổi mật khẩu' }).click();
  await expect(dlg.getByText('Mật khẩu hiện tại không đúng')).toBeVisible();
  await dlg.getByLabel('Mật khẩu hiện tại').fill(u.password);
  await dlg.getByRole('button', { name: 'Đổi mật khẩu' }).click();
  await expect(dlg.getByText('Đã đổi mật khẩu.')).toBeVisible();
  await dlg.getByRole('button', { name: 'Đóng' }).click();
  await expect(dlg).toBeHidden();
  expect((await signIn(u.email, next)).status).toBe(200);
});

test('trang Người dùng: đổi mật khẩu cho nhân viên, xóa kèm chuyển tin; không có nút xóa chính mình', async ({ page }) => {
  const u = await makeUser();
  const s = (await signIn(u.email, u.password)).ctx;
  await ok(s.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code: uniq('XOA-'), location: [105.83, 21.025] } }), 201);
  await page.context().addCookies((await u.sup.storageState()).cookies);
  await page.goto('/admin/users');
  const row = page.locator('tr', { hasText: u.email });
  const next = newPw();
  await row.getByRole('button', { name: 'Đổi mật khẩu' }).click();
  const dlg = page.getByRole('dialog', { name: 'Đổi mật khẩu người dùng' });
  await expect(dlg).toContainText(u.email);
  await dlg.getByLabel(/Mật khẩu mới/).fill(next);
  await dlg.getByRole('button', { name: 'Đổi mật khẩu' }).click();
  await expect(page.getByRole('status')).toContainText(`Đã đổi mật khẩu cho ${u.name}`);
  expect((await signIn(u.email, next)).status).toBe(200);

  await expect(page.locator('tr', { hasText: f.users.super.email }).getByRole('button', { name: 'Xóa' })).toHaveCount(0);
  await row.getByRole('button', { name: 'Xóa' }).click();
  const del = page.getByRole('dialog', { name: 'Xóa người dùng' });
  await expect(del.getByLabel(/Chuyển 1 tin đăng/)).toHaveValue(f.users.super.id);
  await page.keyboard.press('Escape');
  await expect(del).toBeHidden();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Xóa' }).click();
  await del.getByRole('button', { name: 'Xóa người dùng' }).click();
  await expect(page.getByRole('status')).toContainText('Đã chuyển 1 tin đăng');
  await expect(row).toHaveCount(0);
});
