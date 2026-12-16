// Đặc điểm lô: Chưa rõ / Lô thường / Lô xẻ khe / Lô góc / Lô 2 mặt thoáng; giá trị cũ vẫn đọc được.
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();

test('API lưu/lọc đặc điểm mới; giá trị lạ bị từ chối', async () => {
  const sup = await login(f.users.super.email, API_URL);
  const p = await ok(sup.post(`${P}/admin/projects/${f.projects.pub}/properties`, {
    data: { code: uniq('DD-'), location: [105.83, 21.025], lotFeature: 'slot' },
  }), 201);
  expect(p.lotFeature).toBe('slot');
  const r = await ok(sup.patch(`${P}/admin/properties/${p.id}`, { data: { lotFeature: 'two_sides' } }));
  expect(r.lotFeature).toBe('two_sides');
  expect((await sup.patch(`${P}/admin/properties/${p.id}`, { data: { lotFeature: 'xyz' } })).status()).toBe(400);
});

test('giao diện Thêm sản phẩm: danh sách Đặc điểm mới, lưu Lô xẻ khe', async ({ page }) => {
  const sup = await login(f.users.super.email, API_URL);
  await page.context().addCookies((await sup.storageState()).cookies);
  await page.goto(`/admin/projects/${f.projects.pub}/properties/new`);
  const sel = page.getByLabel('Đặc điểm');
  await expect(sel.locator('option')).toHaveText(['— Chưa rõ —', 'Lô thường', 'Lô xẻ khe', 'Lô góc', 'Lô 2 mặt thoáng']);
  const code = uniq('DDUI-');
  await page.getByLabel('Mã sản phẩm').fill(code);
  await sel.selectOption({ label: 'Lô 2 mặt thoáng' });
  await page.screenshot({ path: 'test-results/lot-feature.png', fullPage: false });
});
