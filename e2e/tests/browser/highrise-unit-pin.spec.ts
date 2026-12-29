// Vị trí căn trên mặt bằng: quản trị chấm vị trí từng trục lên ảnh mặt bằng tầng → trang Cao tầng ghim căn đang xem
// trên mô hình 3D và trên ảnh mặt bằng; đang xem căn thì ẩn nhãn tòa.
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();

test('chấm vị trí trục căn trong quản trị → trang Cao tầng ghim căn 1511, ẩn nhãn tòa', async ({ page }) => {
  test.setTimeout(240_000);
  const admin = await login(f.users.admin.email, API_URL);
  const code = uniq('GHIM');
  const ox = Math.random() * 0.03; const oy = Math.random() * 0.02;
  const x0 = 105.829 + ox, y0 = 21.0245 + oy;
  const b = await ok(admin.post(`${P}/admin/highrise`, { data: { projectId: f.projects.pub, code, name: code, floors: 15, podiumFloors: 1 } }), 201);
  await ok(admin.patch(`${P}/admin/highrise/${b.id}`, { data: { footprint: { type: 'Polygon', coordinates: [[[x0, y0], [x0 + 0.0006, y0], [x0 + 0.0006, y0 + 0.0003], [x0, y0 + 0.0003], [x0, y0]]] } } }));
  const rows = [];
  for (let fl = 2; fl <= 15; fl++) for (let a = 1; a <= 12; a++) rows.push({ floor: String(fl), axis: String(a), unitType: '2 ngủ', areaGross: '68,86', price: '2,8 tỷ', pricePublic: 'Có', saleStatus: 'Đang mở bán' });
  await ok(admin.post(`${P}/admin/highrise/${b.id}/units/import`, { data: { rows } }));

  // ảnh mặt bằng 1200×600: 12 căn, hàng trên trục 01–06, hàng dưới 07–12
  await page.goto('about:blank');
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 1200; c.height = 600;
    const x = c.getContext('2d')!;
    x.fillStyle = '#fff'; x.fillRect(0, 0, 1200, 600);
    const colors = ['#fde68a', '#bfdbfe', '#bbf7d0', '#fecaca', '#ddd6fe', '#fed7aa'];
    x.font = 'bold 32px sans-serif';
    for (let i = 0; i < 12; i++) {
      const cx = (i % 6) * 200, cy = i < 6 ? 0 : 340;
      x.fillStyle = colors[i % 6]; x.fillRect(cx + 10, cy + 10, 180, 250);
      x.fillStyle = '#0f172a'; x.fillText(String(i + 1).padStart(2, '0'), cx + 80, cy + 140);
    }
    return c.toDataURL('image/png').split(',')[1];
  });
  const mb = await ok(admin.post(`${P}/admin/highrise/${b.id}/images`, { multipart: { kind: 'floor', title: 'Mặt bằng tầng 2–15', floorFrom: '2', floorTo: '15', file: { name: 'mb.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') } } }), 201);
  // ảnh phủ đúng ranh tòa (~62 × 31 m)
  await ok(admin.patch(`${P}/admin/highrise-images/${mb.id}`, { data: { placement: { lng: x0 + 0.0003, lat: y0 + 0.00015, width: 62.3, rotation: 0 } } }));
  await ok(admin.patch(`${P}/admin/highrise/${b.id}`, { data: { status: 'published' } }));

  // --- quản trị: chấm trục 11 (hàng dưới, cột 5) và 01
  await page.context().addCookies((await admin.storageState()).cookies);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/admin/highrise/${b.id}`);
  const tile = page.locator('.hr-img', { hasText: 'Mặt bằng tầng 2–15' });
  await expect(tile).toContainText('Vị trí căn: 0/12 trục');
  await tile.getByRole('button', { name: 'Chấm vị trí căn' }).click();
  const dlg = page.getByRole('dialog');
  const img = dlg.getByTestId('axis-plan');
  await expect(img.locator('img')).toHaveJSProperty('complete', true);
  await expect(dlg.getByRole('button', { name: '01', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const box = (await img.boundingBox())!;
  await img.click({ position: { x: box.width * (100 / 1200), y: box.height * (135 / 600) } });
  // tự chuyển sang trục 02
  await expect(dlg.getByRole('button', { name: '02', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await dlg.getByRole('button', { name: '11', exact: true }).click();
  await img.click({ position: { x: box.width * (900 / 1200), y: box.height * (475 / 600) } });
  await expect(dlg.locator('.hr-axpt-pin')).toHaveCount(2);
  await expect(dlg).toContainText('Đã chấm 2/12 trục');
  await page.screenshot({ path: 'test-results/axis-points-admin.png' });
  await dlg.getByRole('button', { name: 'Lưu vị trí' }).click();
  await expect(page.getByText('Đã lưu vị trí 2 trục căn.')).toBeVisible();
  await expect(tile).toContainText('Vị trí căn: 2/12 trục');
  const d = await ok(admin.get(`${P}/admin/highrise/${b.id}`));
  const pts = d.images.find((i: { id: string }) => i.id === mb.id).axisPoints;
  expect(pts['11'][0]).toBeCloseTo(0.75, 2);
  expect(pts['11'][1]).toBeCloseTo(475 / 600, 2);
  expect(pts['01'][0]).toBeCloseTo(100 / 1200, 2);

  // --- trang công khai: mở căn 1511
  const pub = await page.context().browser()!.newContext({ viewport: { width: 1440, height: 900 }, baseURL: test.info().project.use.baseURL });
  const p = await pub.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`/cao-tang/du-an-e2e-cong-khai/${code.toLowerCase()}`);
  await expect(p.locator('.hr-labels').first()).toBeVisible();
  await expect(p.locator('.hr-pin')).toBeHidden();
  await p.locator('.hr-unit', { hasText: ` ${code} 1511` }).click();
  await expect(p.locator('.hr-unit-panel').getByRole('heading', { name: / 1511/ })).toBeVisible();
  // nhãn tòa ẩn khi đang xem căn
  await expect(p.locator('.hr-labels').first()).toBeHidden();
  // ghim 3D
  const pin = p.locator('.hr-pin');
  await expect(pin).toBeVisible();
  await expect(pin).toHaveText('1511');
  await expect(pin).toHaveAttribute('aria-label', 'Vị trí căn 1511');
  // ghim trên ảnh mặt bằng bên trái: đúng chỗ trục 11 (75%, 79%)
  const mark = p.locator('.hr-floor .hr-plan-mark');
  await expect(mark).toBeVisible();
  await expect(mark).toHaveText('1511');
  expect(await mark.evaluate((e) => (e as HTMLElement).style.left)).toBe('75%');
  // ghim 3D nằm trong khung bản đồ, ở nửa bên phải của tòa (trục 11 phía đông, ảnh không xoay)
  await p.waitForTimeout(2500);
  const pb = (await pin.boundingBox())!;
  const mapBox = (await p.locator('.maplibregl-canvas').boundingBox())!;
  expect(pb.x).toBeGreaterThan(mapBox.x);
  expect(pb.x + pb.width).toBeLessThan(mapBox.x + mapBox.width);
  await p.screenshot({ path: 'test-results/unit-pin-3d.png' });
  // căn chưa chấm vị trí (1505) → không có ghim, nhãn tòa vẫn ẩn
  await p.locator('.hr-unit', { hasText: ` ${code} 1505` }).click();
  await expect(p.locator('.hr-unit-panel').getByRole('heading', { name: / 1505/ })).toBeVisible();
  await expect(pin).toBeHidden();
  await expect(mark).toHaveCount(0);
  // đóng căn → nhãn tòa hiện lại
  await p.locator('.hr-unit-panel').getByRole('button', { name: /Đóng/ }).click();
  await expect(p.locator('.hr-labels').first()).toBeVisible();
  expect(errors).toEqual([]);
  await pub.close();
});
