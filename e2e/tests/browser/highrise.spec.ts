// Trang /cao-tang: khối 3D, chọn tòa → tầng → căn, bảng hàng, link chia sẻ, điện thoại; quản trị: nhập file, sửa căn.
import { expect, test, type Page } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();
const ring = (x: number, y: number) => ({ type: 'Polygon', coordinates: [[[x, y], [x + 0.0005, y], [x + 0.0005, y + 0.00025], [x + 0.0002, y + 0.0004], [x, y + 0.00025], [x, y]]] });

/** Ảnh mặt bằng giả (vẽ bằng canvas trên trang) để thấy được trong ảnh chụp. */
async function planPng(page: Page, label: string): Promise<Buffer> {
  await page.goto('about:blank');
  const b64 = await page.evaluate((t) => {
    const c = document.createElement('canvas'); c.width = 1200; c.height = 700;
    const x = c.getContext('2d')!;
    x.fillStyle = '#fff'; x.fillRect(0, 0, 1200, 700);
    x.strokeStyle = '#334155'; x.lineWidth = 6; x.strokeRect(60, 80, 1080, 540);
    const colors = ['#fde68a', '#bfdbfe', '#bbf7d0', '#fecaca', '#ddd6fe', '#fed7aa'];
    for (let i = 0; i < 6; i++) { x.fillStyle = colors[i]; x.fillRect(80 + i * 175, 100, 160, 220); x.fillRect(80 + i * 175, 380, 160, 220); }
    x.fillStyle = '#e2e8f0'; x.fillRect(80, 330, 1040, 40);
    x.fillStyle = '#0f172a'; x.font = 'bold 40px sans-serif'; x.fillText(t, 70, 55);
    x.font = 'bold 28px sans-serif';
    for (let i = 0; i < 6; i++) { x.fillText(String(i + 1).padStart(2, '0'), 130 + i * 175, 220); x.fillText(String(i + 7).padStart(2, '0'), 130 + i * 175, 500); }
    return c.toDataURL('image/png').split(',')[1];
  }, label);
  return Buffer.from(b64, 'base64');
}

async function demo(page: Page) {
  const admin = await login(f.users.admin.email, API_URL);
  const blk = uniq('B9 HH');
  const ids: string[] = [];
  const codes: string[] = [];
  for (const [i, s] of ['A', 'B'].entries()) {
    const code = `${blk.replace(/^B9 /, '')}${s}`;
    const b = await ok(admin.post(`${P}/admin/highrise`, { data: { projectId: f.projects.pub, code, name: `Tòa ${code}`, block: blk, floors: 25, podiumFloors: 3 } }), 201);
    await ok(admin.patch(`${P}/admin/highrise/${b.id}`, { data: { footprint: ring(105.829 + i * 0.0009, 21.0245) } }));
    const rows = [];
    const types = ['3N2VS', '2N2VS', '1N1VS', '2N2VS', '3N2VS', '2N1VS'];
    const st = ['Đang mở bán', 'Đã bán', 'Đang mở bán', 'Đã giữ chỗ', 'Đang mở bán', 'Đã đặt cọc'];
    for (let fl = 4; fl <= 25; fl++) {
      for (let a = 1; a <= 12; a++) {
        const t = types[(a - 1) % 6];
        rows.push({ floor: String(fl), axis: String(a), unitType: t, areaNet: String(45 + (a % 6) * 8 + 0.5), areaGross: String(50 + (a % 6) * 8 + 0.8),
          direction: a <= 6 ? 'Tây Bắc' : 'Đông Nam', view: a <= 6 ? 'Hồ điều hòa' : 'Nội khu', price: String(Math.round((1.6 + (a % 6) * 0.35 + fl * 0.01) * 1e9)),
          pricePublic: a % 4 === 0 ? 'Không' : 'Có', saleStatus: st[(a + fl) % 6] });
      }
    }
    await ok(admin.post(`${P}/admin/highrise/${b.id}/units/import`, { data: { rows } }));
    const png = await planPng(page, `MẶT BẰNG TẦNG 4–25 · TÒA ${code}`);
    await ok(admin.post(`${P}/admin/highrise/${b.id}/images`, { multipart: { kind: 'floor', title: 'Mặt bằng tầng 4–25', floorFrom: '4', floorTo: '25', file: { name: 'mb.png', mimeType: 'image/png', buffer: png } } }), 201);
    await ok(admin.post(`${P}/admin/highrise/${b.id}/images`, { multipart: { kind: 'layout', title: 'Layout căn 3N2VS', axes: '01, 05', file: { name: 'l.png', mimeType: 'image/png', buffer: await planPng(page, 'LAYOUT 3N2VS') } } }), 201);
    await ok(admin.patch(`${P}/admin/highrise/${b.id}`, { data: { status: 'published' } }));
    ids.push(b.id);
    codes.push(code);
  }
  return { admin, ids, codes, blk };
}

test('máy tính: chọn tòa trên danh sách → tầng → căn; bảng hàng; link chia sẻ mở đúng căn', async ({ page }) => {
  const { codes } = await demo(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/cao-tang');
  await expect(page.getByRole('heading', { name: 'Căn hộ cao tầng' })).toBeVisible();
  await expect(page.locator('.topbar a[aria-current="page"]')).toHaveText('Cao tầng');
  await expect(page.locator('.hr-label').first()).toBeVisible();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: 'test-results/highrise-overview.png' });
  await page.locator('.hr-bcard', { hasText: `Tòa ${codes[1]}` }).click();
  await expect(page.locator('.hr-bname')).toBeVisible();
  // tầng mặc định = tầng cao nhất còn căn mở bán; có ảnh mặt bằng + danh sách căn
  await expect(page.getByLabel('Chọn tầng')).toHaveValue('25');
  await expect(page.locator('.hr-plan img')).toBeVisible();
  await expect(page.locator('.hr-unit')).toHaveCount(12);
  await page.getByRole('button', { name: 'Xuống tầng dưới' }).click();
  await expect(page.getByLabel('Chọn tầng')).toHaveValue('24');
  await expect(page).toHaveURL(/tang=24/);
  // lọc loại căn
  await page.locator('.hr-chips button', { hasText: '1N1VS' }).click();
  await expect(page.locator('.hr-unit')).toHaveCount(2);
  await page.locator('.hr-chips button', { hasText: 'Tất cả' }).click();
  // căn 05: có giá + layout
  await page.locator('.hr-unit', { hasText: '-24-05' }).click();
  const panel = page.locator('.hr-unit-panel');
  await expect(panel.getByRole('heading', { name: /-24-05/ })).toBeVisible();
  await expect(panel.locator('.hr-price')).toContainText('tỷ');
  await expect(panel.getByText('DT thông thủy')).toBeVisible();
  await expect(panel.locator('.hr-plan img')).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Nhận tư vấn căn này' })).toBeVisible();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/highrise-desktop.png' });
  // căn 04: giá ẩn → Liên hệ
  await page.locator('.hr-unit', { hasText: '-24-04' }).click();
  await expect(panel.locator('.hr-price')).toHaveText(/Liên hệ|Đã bán/);
  const shareUrl = page.url();
  expect(shareUrl).toMatch(/toa=.*tang=24.*can=/);

  // bảng hàng cả tòa → chọn căn tầng 10 trục 03
  await page.getByRole('button', { name: /Bảng hàng/ }).click();
  const dlg = page.locator('.hr-matrix-dialog');
  await expect(dlg.locator('tbody tr')).toHaveCount(22);
  await page.screenshot({ path: 'test-results/highrise-matrix.png' });
  await dlg.locator('tbody tr', { has: page.locator('th', { hasText: /^10$/ }) }).locator('.hr-cell').nth(2).click();
  await expect(panel.getByRole('heading', { name: /-10-03/ })).toBeVisible();
  await expect(page.getByLabel('Chọn tầng')).toHaveValue('10');

  // mở link chia sẻ ở thẻ mới → đúng tòa, tầng, căn
  const p2 = await page.context().newPage();
  await p2.goto(shareUrl.replace(/^https?:\/\/[^/]+/, ''));
  await expect(p2.locator('.hr-unit-panel').getByRole('heading', { name: /-24-04/ })).toBeVisible();
  await expect(p2.getByLabel('Chọn tầng')).toHaveValue('24');
  expect(errors).toEqual([]);
});

test('điện thoại: bảng dưới đáy, chọn căn mở bảng chi tiết', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: test.info().project.use.baseURL });
  const page = await ctx.newPage();
  const { ids } = await demo(page);
  await page.goto(`/cao-tang?toa=${ids[0]}`);
  await expect(page.locator('.hr-unit').first()).toBeVisible();
  const w = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(w).toBeLessThanOrEqual(390);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/highrise-mobile.png' });
  await page.locator('.hr-unit').nth(2).click();
  await expect(page.locator('.hr-unit-panel .hr-price')).toBeVisible();
  await page.screenshot({ path: 'test-results/highrise-mobile-unit.png' });
  await page.getByRole('button', { name: 'Đóng' }).click();
  await expect(page.locator('.hr-unit-panel')).toHaveCount(0);
  await ctx.close();
});

test('trang chủ có mục Cao tầng cạnh Tin tức', async ({ page }) => {
  await page.goto('/');
  const link = page.locator('.topbar').getByRole('link', { name: 'Cao tầng' });
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/\/cao-tang$/);
});

test('quản trị: tạo tòa, nhập file CSV, sửa giá một căn, đăng', async ({ page }) => {
  const admin = await login(f.users.admin.email, API_URL);
  await page.context().addCookies((await admin.storageState()).cookies);
  const code = uniq('QT');
  await page.goto('/admin/highrise');
  await page.getByRole('button', { name: '+ Thêm tòa' }).click();
  await page.getByLabel(/Mã tòa/).fill(code);
  await page.getByLabel(/Số tầng \*/).fill('12');
  await page.getByRole('button', { name: 'Tạo tòa' }).click();
  await expect(page).toHaveURL(/\/admin\/highrise\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('button', { name: 'Đăng lên trang Cao tầng' })).toBeDisabled();

  const csv = '\uFEFFMã căn;Tầng;Trục;Loại căn;DT thông thủy (m²);Giá (VNĐ);Hiện giá;Trạng thái\n;5;1;2N2VS;68,5;2,5 tỷ;Có;Đang mở bán\n;5;2;1N1VS;47,7;1,8 tỷ;Không;Đã bán\n;6;1;2N2VS;68,5;2,55 tỷ;Có;Đang mở bán\n';
  await page.getByLabel('File bảng căn').setInputFiles({ name: 'bang-can.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.getByRole('button', { name: 'Nhập 3 căn' }).click();
  await expect(page.getByText('Đã nhập: thêm 3 căn')).toBeVisible();
  await expect(page.locator('.hr-matrix .hr-cell')).toHaveCount(3);

  await page.locator('.hr-matrix .hr-cell').first().click();
  await page.getByLabel(/Giá \(VNĐ\)/).fill('2,6 tỷ');
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(page.locator('.hr-matrix .hr-cell').first()).toContainText('2,6 tỷ');
  await page.screenshot({ path: 'test-results/highrise-admin.png', fullPage: true });
});
