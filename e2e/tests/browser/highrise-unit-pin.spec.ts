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
  for (let fl = 2; fl <= 15; fl++) for (let a = 1; a <= 12; a++) rows.push({ floor: String(fl), axis: String(a), unitType: fl === 14 && a >= 2 && a <= 4 ? '1 ngủ' : '2 ngủ', areaGross: '68,86', price: '2,8 tỷ', pricePublic: 'Có', saleStatus: 'Đang mở bán' });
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
  const u1311 = (await ok(admin.get(`${P}/admin/highrise/${b.id}`))).units.find((u: { floor: number; axis: string }) => u.floor === 13 && u.axis === '11');
  await ok(admin.patch(`${P}/admin/highrise-units/${u1311.id}`, { data: { saleStatus: 'sold' } }));
  await ok(admin.patch(`${P}/admin/highrise/${b.id}`, { data: { status: 'published' } }));

  // --- quản trị: vẽ ranh trục 01 bằng cách bấm 4 góc, trục 11 bằng cách kéo hình chữ nhật
  await page.context().addCookies((await admin.storageState()).cookies);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/admin/highrise/${b.id}`);
  const tile = page.locator('.hr-img', { hasText: 'Mặt bằng tầng 2–15' });
  await expect(tile).toContainText('Ranh căn: 0/12 trục');
  await tile.getByRole('button', { name: 'Vẽ ranh căn' }).click();
  const dlg = page.getByRole('dialog');
  const img = dlg.getByTestId('axis-plan');
  await expect(img.locator('img')).toHaveJSProperty('complete', true);
  await expect(dlg.getByRole('button', { name: '01', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const box = (await img.boundingBox())!;
  const at = (x: number, y: number) => ({ x: box.x + box.width * (x / 1200), y: box.y + box.height * (y / 600) });
  for (const [x, y] of [[10, 10], [190, 10], [190, 260], [10, 260]]) { const p = at(x, y); await page.mouse.click(p.x, p.y); }
  await expect(dlg).toContainText('4 góc');
  const p0 = at(10, 10); await page.mouse.click(p0.x, p0.y); // bấm lại góc đầu → khép ranh
  await expect(dlg.getByRole('button', { name: '02', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await dlg.getByRole('button', { name: '11', exact: true }).click();
  // phóng to bằng lăn chuột tại căn 11 (điểm dưới con trỏ giữ nguyên chỗ) rồi mới kéo ranh
  const c11 = at(900, 470);
  await page.mouse.move(c11.x, c11.y);
  await page.mouse.wheel(0, -100); await expect(dlg).toContainText('120%');
  await page.mouse.wheel(0, -100); await expect(dlg).toContainText('144%');
  const zb = (await img.boundingBox())!;
  expect(zb.width).toBeCloseTo(box.width * 1.44, -1);
  const zat = (x: number, y: number) => ({ x: zb.x + zb.width * (x / 1200), y: zb.y + zb.height * (y / 600) });
  expect(Math.abs(zat(900, 470).x - c11.x)).toBeLessThan(3);
  const s0 = zat(810, 350), s1 = zat(990, 600 - 10);
  await page.mouse.move(s0.x, s0.y); await page.mouse.down(); await page.mouse.move((s0.x + s1.x) / 2, (s0.y + s1.y) / 2, { steps: 4 }); await page.mouse.move(s1.x, s1.y, { steps: 4 }); await page.mouse.up();
  await expect(dlg.locator('.hr-axpt-svg polygon')).toHaveCount(2);
  await expect(dlg).toContainText('Đã vẽ 2/12 căn');
  await dlg.getByRole('button', { name: 'Vừa khung' }).click();
  await expect(dlg).toContainText('100%');
  await page.screenshot({ path: 'test-results/axis-points-admin.png' });
  await dlg.getByRole('button', { name: 'Lưu ranh căn' }).click();
  await expect(page.getByText('Đã lưu ranh 2 căn.')).toBeVisible();
  await expect(tile).toContainText('Ranh căn: 2/12 trục');
  const d = await ok(admin.get(`${P}/admin/highrise/${b.id}`));
  const pts = d.images.find((i: { id: string }) => i.id === mb.id).axisPoints;
  expect(pts['01']).toHaveLength(4);
  expect(pts['11']).toHaveLength(4);
  expect(pts['11'][0][0]).toBeCloseTo(810 / 1200, 2);
  expect(pts['11'][2][1]).toBeCloseTo(590 / 600, 2);
  // trục 05 kiểu cũ (một điểm) vẫn dùng được
  await ok(admin.patch(`${P}/admin/highrise-images/${mb.id}`, { data: { axisPoints: { ...pts, '05': [0.75, 0.25] } } }));

  // --- trang công khai: mở căn 1511
  const pub = await page.context().browser()!.newContext({ viewport: { width: 1440, height: 900 }, baseURL: test.info().project.use.baseURL });
  const p = await pub.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`/cao-tang/du-an-e2e-cong-khai/${code.toLowerCase()}`);
  await expect(p.locator('.hr-labels').first()).toBeVisible();
  await expect(p.locator('.hr-pin-ring')).toBeHidden();
  await p.locator('.hr-unit', { hasText: ` ${code} 1511` }).click();
  await expect(p.locator('.hr-unit-panel').getByRole('heading', { name: / 1511/ })).toBeVisible();
  // nhãn tòa ẩn khi đang xem căn
  await expect(p.locator('.hr-labels').first()).toBeHidden();
  // ranh căn trên mô hình 3D: chỉ viền 4 góc – không nhãn, không vạch nối, không chấm
  const pin = p.locator('.hr-pin-ring');
  await expect(pin).toHaveAttribute('aria-label', `Vị trí căn ${code} 1511`);
  await expect(pin).toHaveText('');
  await expect(pin.locator('g')).toHaveCount(1);
  const ring3d = p.locator('.hr-pin-ring polygon:not(.case)');
  await expect.poll(async () => ((await ring3d.getAttribute('points')) ?? '').trim().split(/\s+/).filter(Boolean).length).toBe(4);
  // ranh trên ảnh mặt bằng bên trái, không nhãn
  await expect(p.locator('.hr-floor .hr-plan-ring polygon:not(.case)')).toHaveAttribute('points', /^0\.675,0\.58/);
  await expect(p.locator('.hr-floor .hr-plan-ring')).toHaveAttribute('aria-label', /1511/);
  const mark = p.locator('.hr-floor .hr-plan-mark');
  await expect(mark).toHaveCount(0);
  // viền 2 lớp (lớp tối + vàng) cùng toạ độ
  await expect(p.locator('.hr-pin-ring polygon.case')).toHaveAttribute('points', (await p.locator('.hr-pin-ring polygon:not(.case)').getAttribute('points'))!);
  // ảnh mặt bằng phủ khít khung chứa lớp viền (không bị thụt lề làm lệch viền)
  const [fr, ir] = await p.locator('.hr-floor .hr-plan-fig').evaluate((e) => [e.getBoundingClientRect().toJSON(), e.querySelector('img')!.getBoundingClientRect().toJSON()]);
  for (const k of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(fr[k] - ir[k])).toBeLessThan(0.6);
  // ghim 3D nằm trong khung bản đồ, ở nửa bên phải của tòa (trục 11 phía đông, ảnh không xoay)
  await p.waitForTimeout(2500);
  const pb = (await p.locator('.hr-pin-ring polygon:not(.case)').boundingBox())!;
  const mapBox = (await p.locator('.maplibregl-canvas').boundingBox())!;
  expect(pb.x).toBeGreaterThan(mapBox.x);
  expect(pb.x + pb.width).toBeLessThan(mapBox.x + mapBox.width);
  await p.screenshot({ path: 'test-results/unit-pin-3d.png' });
  // trục 05 chỉ có một điểm (kiểu cũ, đã bỏ) → không đánh dấu gì
  await p.locator('.hr-unit', { hasText: ` ${code} 1505` }).click();
  await expect(p.locator('.hr-unit-panel').getByRole('heading', { name: / 1505/ })).toBeVisible();
  await expect(pin).toBeHidden();
  await expect(mark).toHaveCount(0);
  await expect(p.locator('.hr-pin-ring')).toBeHidden();
  await expect(p.locator('.hr-floor .hr-plan-ring')).toHaveCount(0);
  // căn chưa vẽ ranh (1507) → không có ghim, nhãn tòa vẫn ẩn
  await p.locator('.hr-unit', { hasText: ` ${code} 1507` }).click();
  await expect(p.locator('.hr-unit-panel').getByRole('heading', { name: / 1507/ })).toBeVisible();
  await expect(pin).toBeHidden();
  await expect(mark).toHaveCount(0);
  await expect(p.locator('.hr-labels').first()).toBeHidden();
  // đóng căn → nhãn tòa hiện lại
  await p.locator('.hr-unit-panel').getByRole('button', { name: /Đóng/ }).click();
  await expect(p.locator('.hr-labels').first()).toBeVisible();

  // chọn tầng 12 → mọi căn đang chào bán có ranh (1201, 1211) cùng nhấp nháy trên 3D và trên ảnh mặt bằng
  await p.getByRole('combobox', { name: 'Chọn tầng' }).selectOption('12');
  await expect(pin).toHaveAttribute('aria-label', `Vị trí căn ${code} 1201, ${code} 1211`);
  await expect(pin.locator('g')).toHaveCount(2);
  // nhãn tòa trên bản đồ đếm căn còn bán theo tầng đang chọn
  const chip = p.locator('.hr-label-chips button');
  await expect(chip).toHaveText('Tầng 12 · còn 12 căn');
  for (const g of await pin.locator('g').all()) await expect.poll(async () => ((await g.locator('polygon:not(.case)').getAttribute('points')) ?? '').trim().split(/\s+/).filter(Boolean).length).toBe(4);
  await expect(p.locator('.hr-floor .hr-plan-ring g')).toHaveCount(2);
  await p.waitForTimeout(1500);
  await p.screenshot({ path: 'test-results/unit-pin-floor.png' });
  // căn đã bán (1311) không nhấp nháy
  await p.getByRole('combobox', { name: 'Chọn tầng' }).selectOption('13');
  await expect(pin).toHaveAttribute('aria-label', `Vị trí căn ${code} 1301`);
  await expect(chip).toHaveText('Tầng 13 · còn 11 căn');
  await expect(pin.locator('g')).toHaveCount(1);
  await expect(p.locator('.hr-floor .hr-plan-ring g')).toHaveCount(1);
  // Cả tòa → không tô căn nào
  await p.getByRole('combobox', { name: 'Chọn tầng' }).selectOption('0');
  await expect(pin).toBeHidden();
  await expect(chip).toHaveText('Còn 167 căn');
  // lọc loại căn → nhãn tòa và dòng tổng đếm theo loại căn (cả tòa, rồi theo tầng)
  await p.locator('.hr-chips').getByRole('button', { name: '1 ngủ' }).click();
  await expect(chip).toHaveText('1 ngủ · còn 3 căn');
  await expect(p.locator('.hr-floor-sum')).toHaveText('Còn 3 căn 1 ngủ / 3 căn 1 ngủ cả tòa');
  await p.getByRole('combobox', { name: 'Chọn tầng' }).selectOption('14');
  await expect(chip).toHaveText('Tầng 14 · 1 ngủ · còn 3 căn');
  await p.locator('.hr-chips').getByRole('button', { name: 'Tất cả' }).click();
  await expect(chip).toHaveText('Tầng 14 · còn 12 căn');
  await expect(p.locator('.hr-floor-sum')).toHaveText('Còn 12 căn / 12 căn tầng 14');
  expect(errors).toEqual([]);
  await pub.close();

  // quản trị: khung vẽ không còn điểm / nhãn trục; điểm kiểu cũ không được tính, bấm Lưu là xoá khỏi máy chủ
  await page.reload();
  await expect(tile).toContainText('Ranh căn: 2/12 trục');
  await tile.getByRole('button', { name: 'Vẽ ranh căn' }).click();
  await expect(dlg.locator('.hr-axpt-svg polygon')).toHaveCount(2);
  await expect(dlg.locator('.hr-axpt-pin')).toHaveCount(0);
  await expect(dlg.getByRole('button', { name: '05', exact: true })).not.toContainText('✓');
  await dlg.getByRole('button', { name: 'Lưu ranh căn' }).click();
  await expect(page.getByText('Đã lưu ranh 2 căn.')).toBeVisible();
  const d2 = await ok(admin.get(`${P}/admin/highrise/${b.id}`));
  expect(Object.keys(d2.images.find((i: { id: string }) => i.id === mb.id).axisPoints).sort()).toEqual(['01', '11']);
});
