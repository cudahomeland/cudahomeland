// Căn hộ 3D: quản trị vẽ ranh sàn + tường trên ảnh layout căn → trang Cao tầng có nút "Thiết kế 3D" mở căn hộ 3D xoay được.
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();

test('dựng 3D từ ảnh layout trong quản trị → khách bấm "Thiết kế 3D" xem căn 1511', async ({ page }) => {
  test.setTimeout(240_000);
  const admin = await login(f.users.admin.email, API_URL);
  const code = uniq('CAN3D');
  const x0 = 105.70 + Math.random() * 0.03, y0 = 20.90 + Math.random() * 0.02; // xa các tòa của bài khác
  const b = await ok(admin.post(`${P}/admin/highrise`, { data: { projectId: f.projects.pub, code, name: code, floors: 15, podiumFloors: 1 } }), 201);
  await ok(admin.patch(`${P}/admin/highrise/${b.id}`, { data: { footprint: { type: 'Polygon', coordinates: [[[x0, y0], [x0 + 0.0006, y0], [x0 + 0.0006, y0 + 0.0003], [x0, y0 + 0.0003], [x0, y0]]] } } }));
  const rows = [];
  for (let fl = 2; fl <= 15; fl++) for (let a = 10; a <= 12; a++) rows.push({ floor: String(fl), axis: String(a), unitType: '2 ngủ', areaGross: '68,86', price: '2,8 tỷ', pricePublic: 'Có', saleStatus: 'Đang mở bán' });
  await ok(admin.post(`${P}/admin/highrise/${b.id}/units/import`, { data: { rows } }));

  // ảnh layout 1000×700: căn 800×560 px (tỉ lệ 10 × 7), 2 phòng ngủ trái, khách + bếp phải
  await page.goto('about:blank');
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 1000; c.height = 700;
    const x = c.getContext('2d')!;
    x.fillStyle = '#fff'; x.fillRect(0, 0, 1000, 700);
    x.fillStyle = '#fde68a'; x.fillRect(100, 70, 350, 280);
    x.fillStyle = '#bfdbfe'; x.fillRect(100, 350, 350, 280);
    x.fillStyle = '#bbf7d0'; x.fillRect(450, 70, 450, 560);
    x.strokeStyle = '#111'; x.lineWidth = 8; x.strokeRect(100, 70, 800, 560);
    x.beginPath(); x.moveTo(450, 70); x.lineTo(450, 630); x.moveTo(100, 350); x.lineTo(450, 350); x.stroke();
    x.fillStyle = '#0f172a'; x.font = 'bold 30px sans-serif';
    x.fillText('NGỦ 1', 220, 220); x.fillText('NGỦ 2', 220, 500); x.fillText('KHÁCH + BẾP', 580, 360);
    return c.toDataURL('image/png').split(',')[1];
  });
  const lay = await ok(admin.post(`${P}/admin/highrise/${b.id}/images`, { multipart: { kind: 'layout', title: 'Layout trục 11', axes: '11', file: { name: 'lay.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') } } }), 201);
  await ok(admin.patch(`${P}/admin/highrise/${b.id}`, { data: { status: 'published' } }));
  // ảnh mặt bằng tầng không bắt buộc; chỉ dựng 3D trên ảnh layout
  await ok(admin.patch(`${P}/admin/highrise-images/${lay.id}`, { data: { model3d: { ring: [[0.1, 0.1], [0.5, 0.1], [0.5, 0.5]], area: 60 } } }), 200);

  // --- quản trị: dựng 3D
  await page.context().addCookies((await admin.storageState()).cookies);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/admin/highrise/${b.id}`);
  const tile = page.locator('.hr-img', { hasText: 'Layout trục 11' });
  await expect(tile).toContainText('3D: 0 nét tường');
  await tile.getByRole('button', { name: 'Sửa 3D' }).click();
  const dlg = page.getByRole('dialog');
  const img = dlg.getByTestId('model3d-plan');
  await expect(img.locator('img')).toHaveJSProperty('complete', true);
  await expect(dlg.getByLabel('Diện tích căn')).toHaveValue('60');
  await dlg.getByLabel('Diện tích căn').fill('68,86');
  // vẽ lại ranh sàn: kéo hình chữ nhật theo tường bao
  await dlg.getByRole('button', { name: /Vẽ lại ranh sàn/ }).click();
  const box = (await img.boundingBox())!;
  const at = (x: number, y: number) => ({ x: box.x + box.width * (x / 1000), y: box.y + box.height * (y / 700) });
  const s0 = at(100, 70), s1 = at(900, 630);
  await page.mouse.move(s0.x, s0.y); await page.mouse.down(); await page.mouse.move((s0.x + s1.x) / 2, (s0.y + s1.y) / 2, { steps: 4 }); await page.mouse.move(s1.x, s1.y, { steps: 4 }); await page.mouse.up();
  // 800 × 560 px = 68,86 m² → 9,92 × 6,94 m
  await expect(dlg.getByTestId('model3d-info')).toContainText('sàn 9,92 × 6,94 m');
  await expect(dlg.getByRole('button', { name: '╱ Tường' })).toHaveAttribute('aria-pressed', 'true');

  // tường ngăn dọc (bám vào ranh trên/dưới), hơi lệch tay → bám thẳng góc
  const w0 = at(450, 72); await page.mouse.click(w0.x, w0.y);
  const w1 = at(453, 628); await page.mouse.move(w1.x, w1.y);
  await expect(dlg.locator('.m3d-len')).toHaveText('6,94 m');
  await page.mouse.click(w1.x, w1.y);
  await page.keyboard.press('Escape');
  await expect(dlg).toBeVisible();
  // tường ngăn 2 phòng ngủ: chừa cửa (ngắt nét bằng bấm đúp)
  for (const [x, y] of [[102, 350], [380, 350]]) { const p = at(x, y); await page.mouse.click(p.x, p.y); }
  const pd = at(380, 350); await page.mouse.dblclick(pd.x, pd.y);
  await expect(dlg.getByTestId('model3d-info')).toContainText('2 nét tường · 0 khối tường');
  // thêm một nét thừa rồi xoá bằng công cụ Xoá tường, hoàn tác
  for (const [x, y] of [[600, 200], [800, 200]]) { const p = at(x, y); await page.mouse.click(p.x, p.y); }
  await page.keyboard.press('Enter');
  await expect(dlg.getByTestId('model3d-info')).toContainText('3 nét tường');
  await dlg.getByRole('button', { name: '⌫ Xoá tường' }).click();
  const pe = at(700, 200); await page.mouse.click(pe.x, pe.y);
  await expect(dlg.getByTestId('model3d-info')).toContainText('2 nét tường · 0 khối tường');
  // tường dày bị vẽ viền (rỗng) → nút tô kín tự nhận ra, bấm là thành khối đặc
  await dlg.getByRole('button', { name: '╱ Tường' }).click();
  for (const [x, y] of [[600, 400], [800, 400], [800, 420], [600, 420], [600, 400]]) { const p = at(x, y); await page.mouse.click(p.x, p.y); }
  await page.keyboard.press('Escape');
  await expect(dlg.getByTestId('model3d-info')).toContainText('6 nét tường · 0 khối tường');
  await dlg.getByRole('button', { name: '⚡ Tô kín 1 tường rỗng' }).click();
  await expect(dlg.getByTestId('model3d-info')).toContainText('2 nét tường · 1 khối tường');
  // tô tường bằng cách kéo hình chữ nhật
  await dlg.getByRole('button', { name: '▮ Tô tường' }).click();
  const r0 = at(600, 500), r1 = at(800, 515);
  await page.mouse.move(r0.x, r0.y); await page.mouse.down(); await page.mouse.move(r1.x, r1.y, { steps: 5 }); await page.mouse.up();
  await expect(dlg.getByTestId('model3d-info')).toContainText('2 nét tường · 2 khối tường');
  // viền kín khác → công cụ Tô vùng kín bấm vào giữa
  await dlg.getByRole('button', { name: '╱ Tường' }).click();
  for (const [x, y] of [[600, 560], [700, 560], [700, 576], [600, 576], [600, 560]]) { const p = at(x, y); await page.mouse.click(p.x, p.y); }
  await page.keyboard.press('Escape');
  await dlg.getByRole('button', { name: '🪣 Tô vùng kín' }).click();
  const pf = at(650, 568); await page.mouse.click(pf.x, pf.y);
  await expect(dlg.getByTestId('model3d-info')).toContainText('2 nét tường · 3 khối tường');
  // bấm vào trong phòng → không tô
  const pr = at(250, 200); await page.mouse.click(pr.x, pr.y);
  await expect(dlg.getByRole('status')).toContainText('rộng quá');
  await dlg.getByLabel('Tường bao theo ranh').uncheck();
  // cửa sổ kính, lan can ban công 1 m, cửa ra vào: Tô tường + chọn loại, kéo hình chữ nhật
  await dlg.getByRole('button', { name: '▮ Tô tường' }).click();
  const dragRect = async (x0: number, y0: number, x1: number, y1: number) => {
    const a = at(x0, y0), c = at(x1, y1);
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(c.x, c.y, { steps: 5 }); await page.mouse.up();
  };
  await dlg.getByRole('radio', { name: 'Cửa sổ kính' }).click();
  await dragRect(104, 140, 116, 260);
  await dlg.getByRole('radio', { name: 'Lan can ban công 1 m' }).click();
  await dragRect(500, 614, 700, 626);
  await dlg.getByRole('radio', { name: 'Cửa ra vào' }).click();
  await dragRect(884, 280, 896, 360);
  await expect(dlg.getByTestId('model3d-info')).toContainText('3 khối tường · 1 cửa sổ · 1 lan can · 1 cửa ra vào');
  await page.screenshot({ path: 'test-results/unit3d-admin.png' });

  // xem thử 3D
  await dlg.getByRole('button', { name: '🧊 Xem thử 3D' }).click();
  const prev = page.locator('.u3d-dialog');
  await expect(prev.getByTestId('unit-3d')).toHaveAttribute('data-ready', '1');
  await prev.getByRole('button', { name: 'Đóng' }).click();
  await expect(prev).toHaveCount(0);

  await dlg.getByRole('button', { name: 'Lưu mô hình 3D' }).click();
  await expect(page.getByText('Đã lưu mô hình 3D (2 nét tường, 3 khối tường, 1 cửa sổ · 1 lan can · 1 cửa ra vào).')).toBeVisible();
  await expect(tile).toContainText('3D: 2 nét tường · 3 khối');
  const saved = (await ok(admin.get(`${P}/admin/highrise/${b.id}`))).images.find((i: { id: string }) => i.id === lay.id).model3d;
  expect(saved.area).toBe(68.86);
  expect(saved.height).toBe(2.8);
  expect(saved.ring).toHaveLength(4);
  expect(saved.solids).toHaveLength(3);
  expect(saved.outer).toBe(false);
  expect(saved.openings.map((o: { k: string }) => o.k)).toEqual(['window', 'railing', 'door']);
  expect(saved.solids[0]).toHaveLength(4);
  const v = saved.walls[0];
  expect(v[0][0]).toBeCloseTo(0.45, 2); expect(v[1][0]).toBeCloseTo(0.45, 2); // thẳng góc
  expect(v[0][1]).toBeCloseTo(0.1, 2); expect(v[1][1]).toBeCloseTo(0.9, 2); // bám ranh
  expect(saved.walls[1][0][0]).toBeCloseTo(0.1, 2); // bám ranh trái

  // --- trang công khai
  const pub = await page.context().browser()!.newContext({ viewport: { width: 1440, height: 900 }, baseURL: test.info().project.use.baseURL });
  const p = await pub.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`/cao-tang/du-an-e2e-cong-khai/${code.toLowerCase()}/1511`);
  const panel = p.locator('.hr-unit-panel');
  await expect(panel.getByRole('heading', { name: / 1511/ })).toBeVisible();
  await panel.getByRole('button', { name: '🧊 Thiết kế 3D' }).click();
  const d3 = p.getByRole('dialog', { name: `Thiết kế 3D – căn ${code} 1511` });
  await expect(d3.getByTestId('unit-3d')).toHaveAttribute('data-ready', '1');
  await expect(d3.getByRole('button', { name: '⟳ Tự xoay' })).toHaveAttribute('aria-pressed', 'true');
  await p.waitForTimeout(800);
  await p.screenshot({ path: 'test-results/unit3d-public.png' });
  // canvas đã vẽ (không trống)
  const painted = await d3.locator('canvas').evaluate((c: HTMLCanvasElement) => {
    const t = document.createElement('canvas'); t.width = 64; t.height = 64;
    const x = t.getContext('2d')!; x.drawImage(c, 0, 0, 64, 64);
    const d = x.getImageData(0, 0, 64, 64).data; let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0) n++;
    return n;
  });
  expect(painted).toBeGreaterThan(200);
  // kéo xoay → tắt tự xoay
  const cb = (await d3.locator('canvas').boundingBox())!;
  await p.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2); await p.mouse.down(); await p.mouse.move(cb.x + cb.width / 2 + 120, cb.y + cb.height / 2, { steps: 6 }); await p.mouse.up();
  await expect(d3.getByRole('button', { name: '⟳ Tự xoay' })).toHaveAttribute('aria-pressed', 'false');
  await d3.getByRole('button', { name: '⬇ Nhìn từ trên' }).click();
  await p.waitForTimeout(900);
  await p.screenshot({ path: 'test-results/unit3d-top.png' });
  await p.keyboard.press('Escape');
  await expect(d3).toHaveCount(0);

  // căn không có mô hình 3D: không có nút
  await p.goto(`/cao-tang/du-an-e2e-cong-khai/${code.toLowerCase()}/1510`);
  await expect(p.locator('.hr-unit-panel').getByRole('heading', { name: / 1510/ })).toBeVisible();
  await expect(p.getByRole('button', { name: '🧊 Thiết kế 3D' })).toHaveCount(0);
  expect(errors).toEqual([]);
  await pub.close();

  // máy chủ từ chối dữ liệu sai
  const bad = await admin.patch(`${P}/admin/highrise-images/${lay.id}`, { data: { model3d: { ring: [[0.1, 0.1], [0.2, 0.2]], area: 60 } } });
  expect(bad.status()).toBe(400);
  // dọn tòa thử (các bài khác đếm tòa trong cùng dự án)
  await ok(admin.delete(`${P}/admin/highrise/${b.id}`));
});
