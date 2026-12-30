// Quản trị › Liên hệ: mỗi tin có nút Chia sẻ (bảng chia sẻ của máy) và Sao chép thông tin – không kèm ghi chú nội bộ.
import { expect, test, request } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();

test('tin liên hệ: Chia sẻ gửi đủ thông tin khách, Sao chép vào bộ nhớ tạm, không lộ ghi chú nội bộ', async ({ page, context }) => {
  const admin = await login(f.users.admin.email, API_URL);
  const name = `Khách chia sẻ ${uniq()}`;
  const guest = await request.newContext({ baseURL: API_URL });
  await ok(guest.post(`${P}/contact`, { data: { fullName: name, phone: '0983 072 038', email: 'khach@example.com', message: 'Quan tâm căn 2 ngủ', projectId: f.projects.pub } }), 201);
  const m = (await ok(admin.get(`${P}/admin/contacts?q=${encodeURIComponent(name)}`))).items[0];
  await ok(admin.patch(`${P}/admin/contacts/${m.id}`, { data: { note: 'GHI CHÚ BÍ MẬT' } }));

  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  // giả lập bảng chia sẻ của điện thoại để đọc nội dung được gửi
  await page.addInitScript(() => {
    (window as unknown as { __shared: unknown[] }).__shared = [];
    navigator.share = async (d?: ShareData) => { (window as unknown as { __shared: unknown[] }).__shared.push(d); };
  });
  await context.addCookies((await admin.storageState()).cookies);
  await page.goto('/admin/contacts');
  const row = page.locator('.ct-msg', { hasText: name });
  await row.locator('.ct-msg-head').click();

  await row.getByRole('button', { name: '📤 Chia sẻ' }).click();
  const shared = await page.evaluate(() => (window as unknown as { __shared: { title: string; text: string }[] }).__shared);
  expect(shared).toHaveLength(1);
  expect(shared[0].title).toBe(`Liên hệ: ${name}`);
  const text = shared[0].text;
  for (const s of [`Khách liên hệ: ${name}`, 'SĐT: 0983 072 038', 'Email: khach@example.com', 'Dự án quan tâm: ', 'Nội dung: Quan tâm căn 2 ngủ', 'Gửi lúc: ']) expect(text).toContain(s);
  expect(text).not.toContain('BÍ MẬT');

  await row.getByRole('button', { name: '📋 Sao chép thông tin' }).click();
  await expect(row.getByRole('button', { name: '✓ Đã sao chép' })).toBeVisible();
  // Windows lưu xuống dòng dạng \r\n trong bộ nhớ tạm
  expect((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n')).toBe(text);
  await guest.dispose();
});
