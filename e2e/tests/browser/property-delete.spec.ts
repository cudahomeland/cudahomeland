// Nút Xoá sản phẩm ở trang quản trị: thanh thao tác hàng loạt (danh sách) và trang chi tiết; có hộp xác nhận.
// Quản trị xoá mọi tin; Kinh doanh / GIS xoá tin do chính mình đăng.
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();

async function setup(page: import('@playwright/test').Page, email: string) {
  const u = await login(email, API_URL);
  await page.context().addCookies((await u.storageState()).cookies);
  return u;
}

test('danh sách Sản phẩm: chọn 2 sản phẩm → Xoá → xác nhận → biến mất', async ({ page }) => {
  const admin = await setup(page, f.users.admin.email);
  const tag = uniq('XOA');
  const ids: string[] = [];
  for (let i = 0; i < 2; i++) {
    const p = await ok(admin.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code: `${tag}-${i}`, location: [105.83, 21.025], price: 2e9 } }), 201);
    ids.push(p.id);
  }
  await page.goto('/admin/properties');
  await page.getByPlaceholder(/Tìm/).first().fill(tag);
  await expect(page.getByText(`${tag}-0`)).toBeVisible();
  await page.getByLabel(`Chọn ${tag}-0`).check();
  await page.getByLabel(`Chọn ${tag}-1`).check();

  let asked = '';
  page.once('dialog', (d) => { asked = d.message(); void d.accept(); });
  await page.locator('.bulk-bar').getByRole('button', { name: 'Xoá', exact: true }).click();
  await expect(page.getByText(/Xoá: xong 2 sản phẩm/)).toBeVisible();
  expect(asked).toContain('KHÔNG khôi phục');
  await expect(page.getByText(`${tag}-0`)).toHaveCount(0);
  for (const id of ids) await ok(admin.get(`${P}/admin/properties/${id}`), 404);
});

test('trang chi tiết: Xoá → huỷ thì giữ nguyên; xác nhận thì xoá và về danh sách dự án', async ({ page }) => {
  const admin = await setup(page, f.users.admin.email);
  const code = uniq('XOA1-');
  const p = await ok(admin.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code, location: [105.83, 21.025] } }), 201);
  await page.goto(`/admin/properties/${p.id}`);
  const btn = page.getByRole('button', { name: 'Xoá', exact: true }).first();
  page.once('dialog', (d) => void d.dismiss());
  await btn.click();
  await ok(admin.get(`${P}/admin/properties/${p.id}`));

  page.once('dialog', (d) => void d.accept());
  await btn.click();
  await expect(page).toHaveURL(new RegExp(`/admin/projects/${f.projects.pub}/properties`));
  await ok(admin.get(`${P}/admin/properties/${p.id}`), 404);
});

test('Kinh doanh xoá được tin của mình: nút Xoá ở danh sách và trang chi tiết', async ({ page }) => {
  // SALES chỉ thấy sản phẩm do mình tạo
  const sales = await setup(page, f.users.sales.email);
  const tag = uniq('XOA2');
  const a = await ok(sales.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code: `${tag}-0`, location: [105.83, 21.025] } }), 201);
  const b = await ok(sales.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code: `${tag}-1`, location: [105.83, 21.025] } }), 201);

  await page.goto('/admin/properties');
  await page.getByPlaceholder(/Tìm/).first().fill(tag);
  await page.getByLabel(`Chọn ${tag}-0`).check();
  page.once('dialog', (d) => void d.accept());
  await page.locator('.bulk-bar').getByRole('button', { name: 'Xoá', exact: true }).click();
  await expect(page.getByText(/Xoá: xong 1 sản phẩm/)).toBeVisible();
  await ok(sales.get(`${P}/admin/properties/${a.id}`), 404);

  await page.goto(`/admin/properties/${b.id}`);
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Xoá', exact: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`/admin/projects/${f.projects.pub}/properties`));
  await ok(sales.get(`${P}/admin/properties/${b.id}`), 404);
});

test('tin của người khác: người không phải quản trị không thấy nút Xoá ở trang chi tiết', async ({ page }) => {
  const admin = await login(f.users.admin.email, API_URL);
  await setup(page, f.users.gis.email);
  const code = uniq('XOA3-');
  const p = await ok(admin.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code, location: [105.83, 21.025] } }), 201);
  await page.goto(`/admin/properties/${p.id}`);
  await expect(page.getByText(code).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xoá', exact: true })).toHaveCount(0);
});
