// Trang /cao-tang: khối 3D, chọn tòa → tầng → căn, bảng hàng, link chia sẻ, điện thoại; quản trị: nhập file, sửa căn.
import { expect, test, type Page } from '@playwright/test';
import { API_URL } from '../../env';
import { P, anon, fixtures, login, ok, uniq } from '../../helpers';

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
  // mỗi lần chạy đặt cụm tòa ở vị trí riêng: các tòa thử của bài khác không chồng lên nhau
  const ox = Math.random() * 0.03; const oy = Math.random() * 0.02;
  const codes: string[] = [];
  for (const [i, s] of ['A', 'B'].entries()) {
    const code = `${blk.replace(/^B9 /, '')}${s}`;
    const b = await ok(admin.post(`${P}/admin/highrise`, { data: { projectId: f.projects.pub, code, name: `Tòa ${code}`, block: blk, floors: 25, podiumFloors: 3 } }), 201);
    await ok(admin.patch(`${P}/admin/highrise/${b.id}`, { data: { footprint: ring(105.829 + ox + i * 0.0009, 21.0245 + oy) } }));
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
    const mb = await ok(admin.post(`${P}/admin/highrise/${b.id}/images`, { multipart: { kind: 'floor', title: 'Mặt bằng tầng 4–25', floorFrom: '4', floorTo: '25', file: { name: 'mb.png', mimeType: 'image/png', buffer: png } } }), 201);
    // đặt ảnh trùng ranh tòa → mặt sàn tầng cắt trong khối 3D phủ ảnh mặt bằng
    await ok(admin.patch(`${P}/admin/highrise-images/${mb.id}`, { data: { placement: { lng: 105.829 + ox + i * 0.0009 + 0.00025, lat: 21.0245 + oy + 0.000125, width: 58, rotation: 0 } } }));
    await ok(admin.post(`${P}/admin/highrise/${b.id}/images`, { multipart: { kind: 'layout', title: 'Layout căn 3N2VS', axes: '01, 05', file: { name: 'l.png', mimeType: 'image/png', buffer: await planPng(page, 'LAYOUT 3N2VS') } } }), 201);
    await ok(admin.patch(`${P}/admin/highrise/${b.id}`, { data: { status: 'published' } }));
    ids.push(b.id);
    codes.push(code);
  }
  return { admin, ids, codes, blk };
}

test('máy tính: chọn tòa trên danh sách → tầng → căn; bảng hàng; link chia sẻ mở đúng căn', async ({ page }) => {
  const { codes, ids } = await demo(page);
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
  // bấm tòa → danh sách căn cả tòa (22 tầng × 12 căn), chưa cắt tầng, chưa có tham số tầng
  await expect(page.getByLabel('Chọn tầng')).toHaveValue('0');
  await expect(page.locator('.hr-unit')).toHaveCount(264);
  await expect(page.locator('.hr-floor-sum')).toContainText('cả tòa');
  // cả tòa vẫn hiện mặt bằng (tầng cao nhất có ảnh) như khi chọn tầng
  await expect(page.locator('.hr-floor .hr-plan img')).toBeVisible();
  await expect(page.locator('.hr-floor .hr-plan')).toContainText('Mặt bằng tầng 4–25');
  await expect(page.locator('.hr-units-floor').first()).toHaveText(/Tầng 25/);
  await expect(page).not.toHaveURL(/tang=/);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/highrise-all-floors.png' });
  // chọn tầng → lọc tầng đó, có ảnh mặt bằng
  await page.getByLabel('Chọn tầng').selectOption('25');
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
  await page.locator('.hr-unit', { hasText: ' 2405' }).click();
  const panel = page.locator('.hr-unit-panel');
  await expect(panel.getByRole('heading', { name: / 2405/ })).toBeVisible();
  await expect(panel.locator('.hr-price')).toContainText('tỷ');
  await expect(panel.getByText('DT thông thủy')).toBeVisible();
  await expect(panel.getByRole('note')).toContainText('cần được xác nhận lại trước khi giao dịch');
  // ảnh thiết kế căn (layout trục 05) hiện dưới nút Chia sẻ, đủ cao (không bị ép còn 2 px)
  const design = panel.locator('.hr-design-view');
  await expect(design.getByRole('heading', { name: 'Thiết kế chi tiết căn hộ' })).toBeVisible();
  await expect.poll(async () => (await design.locator('img').first().boundingBox())?.height ?? 0).toBeGreaterThan(150);
  await expect(panel.locator('.hr-plan')).toHaveCount(1); // chỉ ảnh thiết kế căn, bỏ ảnh mặt bằng tầng
  await expect(panel.getByRole('heading', { name: 'Nhận tư vấn căn này' })).toBeVisible();
  // tòa nằm giữa khoảng trống giữa bảng trái và khung căn bên phải
  await expect(page.locator('.hr-map[data-idle]')).toBeAttached({ timeout: 30000 });
  const mid = await page.evaluate(() => {
    const r = (q: string) => document.querySelector(q)!.getBoundingClientRect();
    return { x: Number(document.querySelector<HTMLElement>('.maplibregl-map')!.dataset.selX), from: r('.hr-panel').right, to: r('.hr-unit-panel').left };
  });
  const gap = mid.to - mid.from;
  expect(Math.abs(mid.x - (mid.from + mid.to) / 2), JSON.stringify(mid)).toBeLessThan(gap * 0.2);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/highrise-desktop.png' });
  // căn 04: giá ẩn → Liên hệ
  await page.locator('.hr-unit', { hasText: ' 2404' }).click();
  await expect(panel.locator('.hr-price')).toHaveText(/Liên hệ|Đã bán/);
  const shareUrl = page.url();
  // link gọn: /cao-tang/<dự-án>/<tòa>/<tầng+trục>
  const bslug = codes[1].toLowerCase().replace(/[^a-z0-9]+/g, '-');
  expect(new URL(shareUrl).pathname).toBe(`/cao-tang/du-an-e2e-cong-khai/${bslug}/2404`);
  expect(new URL(shareUrl).search).toBe('');
  // link cũ ?toa=<id>&can=<mã căn> / ?toa=<id>&tang=… → 301 về link mới
  const bid = ids[codes.indexOf(codes[1])];
  for (const [old, want] of [[`/cao-tang?toa=${bid}&can=${encodeURIComponent(`${codes[1]} 2404`)}`, `/cao-tang/du-an-e2e-cong-khai/${bslug}/2404`],
    [`/cao-tang?toa=${bid}&tang=7`, `/cao-tang/du-an-e2e-cong-khai/${bslug}?tang=7`], [`/cao-tang/DU-AN-E2E-CONG-KHAI/${bslug.toUpperCase()}`, `/cao-tang/du-an-e2e-cong-khai/${bslug}`]]) {
    const x = await page.request.get(old, { maxRedirects: 0 });
    expect(x.status(), old).toBe(301);
    expect(x.headers().location, old).toBe(want);
  }
  const ok200 = await page.request.get(`/cao-tang/du-an-e2e-cong-khai/${bslug}/2404`, { maxRedirects: 0 });
  expect(ok200.status()).toBe(200);
  expect(await ok200.text()).toMatch(new RegExp(`rel="canonical" href="[^"]*/cao-tang/du-an-e2e-cong-khai/${bslug}/2404"`));
  expect((await page.request.get('/cao-tang/du-an-e2e-cong-khai/khong-co-toa-nay', { maxRedirects: 0 })).status()).toBe(404);

  // bảng hàng cả tòa → chọn căn tầng 10 trục 03
  await page.getByRole('button', { name: /Bảng hàng/ }).click();
  const dlg = page.locator('.hr-matrix-dialog');
  await expect(dlg.locator('tbody tr')).toHaveCount(22);
  await page.screenshot({ path: 'test-results/highrise-matrix.png' });
  await dlg.locator('tbody tr', { has: page.locator('th', { hasText: /^10$/ }) }).locator('.hr-cell').nth(2).click();
  await expect(panel.getByRole('heading', { name: / 1003/ })).toBeVisible();
  await expect(page.getByLabel('Chọn tầng')).toHaveValue('10');

  // mở link chia sẻ ở thẻ mới → đúng tòa, tầng, căn
  const p2 = await page.context().newPage();
  await p2.goto(shareUrl.replace(/^https?:\/\/[^/]+/, ''));
  await expect(p2.locator('.hr-unit-panel').getByRole('heading', { name: / 2404/ })).toBeVisible();
  await expect(p2.getByLabel('Chọn tầng')).toHaveValue('24');
  expect(errors).toEqual([]);
});

test('bấm thẳng vào tầng trên khối 3D để xem tầng đó', async ({ page }) => {
  test.setTimeout(150_000);
  const { ids } = await demo(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/cao-tang?toa=${ids[0]}&tang=20`);
  await expect(page.getByLabel('Chọn tầng')).toHaveValue('20');
  await expect.poll(() => page.evaluate(() => !!document.querySelector<HTMLElement>('.hr-label')?.style.transform), { timeout: 30000 }).toBe(true);
  await page.waitForTimeout(1500);
  await expect(page.locator('.hr-map[data-idle]')).toBeAttached({ timeout: 30000 });
  // dò từ nhãn tòa xuống chân tòa tới khi nhãn nổi báo Tầng 1
  const tip = page.locator('.hr-floor-tip');
  let low: { x: number; y: number } | null = null;
  // mỗi cột dò từ dưới lên: điểm đầu tiên trúng tòa là tầng thấp nhất của cột đó
  for (let x = 420; x < 1400 && !low; x += 40) {
    for (let y = 860; y > 80; y -= 8) {
      await page.mouse.move(x, y);
      if (await tip.isVisible()) { const tt = await tip.innerText(); if (/^Tầng 1 /.test(tt)) low = { x, y }; break; }
    }
  }
  expect(low).not.toBeNull();
  await page.mouse.move(low!.x, low!.y);
  await expect(tip).toContainText('Tầng 1');
  await page.mouse.click(low!.x, low!.y);
  await expect(page.getByLabel('Chọn tầng')).toHaveValue('1');
  await expect(page).toHaveURL(/tang=1(&|$)/);
});

test('nút bản đồ giống trang chủ: +/−, định vị, vòng hướng 2D/3D, tự xoay 360°', async ({ page }) => {
  const { ids } = await demo(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/cao-tang?toa=${ids[0]}`);
  await expect(page.locator('.hr-map[data-idle]')).toBeAttached({ timeout: 30000 });
  await page.waitForTimeout(1500);
  await expect(page.locator('.hr-map[data-idle]')).toBeAttached({ timeout: 30000 });
  await expect(page.locator('.maplibregl-ctrl-zoom-in')).toBeVisible();
  await expect(page.locator('.maplibregl-ctrl-geolocate')).toBeVisible();
  const dial = page.getByRole('group', { name: 'Điều hướng bản đồ' });
  await expect(dial).toBeVisible();
  await expect(dial.getByRole('button', { name: 'Chuyển sang 2D' })).toBeVisible();
  await dial.getByRole('button', { name: 'Chuyển sang 2D' }).click();
  await expect(dial.getByRole('button', { name: 'Chuyển sang 3D' })).toBeVisible();
  await dial.getByRole('button', { name: 'Chuyển sang 3D' }).click();
  await expect(dial.getByRole('button', { name: 'Chuyển sang 2D' })).toBeVisible();
  const ring = dial.locator('.navdial-ring');
  await dial.getByRole('button', { name: 'Nhìn về hướng Đông' }).click();
  await expect.poll(() => ring.getAttribute('style')).toContain('rotate(-90deg)');
  const pano = dial.locator('.navdial-pano');
  await pano.click();
  await expect(pano).toHaveAttribute('aria-pressed', 'true');
  const s1 = await ring.getAttribute('style');
  await page.waitForTimeout(800);
  expect(await ring.getAttribute('style')).not.toBe(s1);
  await pano.click();
  await expect(pano).toHaveAttribute('aria-pressed', 'false');
});

test('máy tính: nút Thu gọn ẩn/hiện bảng bên trái', async ({ page }) => {
  const { ids } = await demo(page);
  await page.goto(`/cao-tang?toa=${ids[0]}`);
  await expect(page.locator('.hr-unit').first()).toBeVisible();
  await page.getByRole('button', { name: '⟨ Thu gọn' }).click();
  await expect(page.locator('.hr-panel')).toBeHidden();
  const open = page.locator('.hr-collapse');
  await expect(open).toContainText('Tòa ');
  await page.waitForTimeout(800);
  await page.screenshot({ path: 'test-results/highrise-collapsed.png' });
  await open.click();
  await expect(page.locator('.hr-unit').first()).toBeVisible();
  await expect(page.getByRole('button', { name: '⟨ Thu gọn' })).toBeVisible();
  await page.screenshot({ path: 'test-results/highrise-expanded.png' });
});

test('điện thoại: bảng dưới kéo lên/xuống, chọn căn mở bảng chi tiết', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, baseURL: test.info().project.use.baseURL });
  const page = await ctx.newPage();
  const { ids } = await demo(page);
  await page.goto(`/cao-tang?toa=${ids[0]}`);
  await expect(page.locator('.hr-unit').first()).toBeVisible();
  const w = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(w).toBeLessThanOrEqual(390);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/highrise-mobile.png' });
  // màn nét (3×): ảnh mặt bằng tải bản gốc, không dùng bản nhỏ 480 px (bị mờ)
  const planImg = page.locator('.hr-floor .hr-plan img');
  await expect.poll(() => planImg.evaluate((im: HTMLImageElement) => (im.complete ? im.currentSrc : ''))).toMatch(/\/highrise-images\/[0-9a-f-]+$/);
  // dòng ghi nguồn bản đồ thu về nút ⓘ, không chiếm chỗ trên bản đồ
  await expect(page.locator('.maplibregl-ctrl-attrib-button')).toBeVisible();
  await expect(page.locator('.maplibregl-ctrl-attrib-inner')).toBeHidden();
  const mapH = async () => (await page.locator('.hr-map').boundingBox())!.height;
  let handle = page.locator('.hr-unit-panel .sheet-handle');
  const swipe = async (dy: number) => {
    const hb = (await handle.boundingBox())!;
    const x = hb.x + hb.width / 2, y = hb.y + hb.height / 2;
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let k = 1; k <= 8; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (dy * k) / 8 }] });
    await page.waitForTimeout(200); // dừng tay → không tính là vuốt nhanh
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(500);
  };

  // chọn căn → khung căn mở cao; kéo khung xuống → thấy tòa nhà 3D; đóng → về danh sách nửa màn hình
  await page.locator('.hr-unit').nth(2).click();
  const unitPanel = page.locator('.hr-unit-panel');
  await expect(unitPanel.locator('.hr-price')).toBeVisible();
  await expect(unitPanel).toHaveClass(/sheet-full/);
  const selY = async () => Number(await page.locator('.hr-map').evaluate((e) => (e as HTMLElement).dataset.selY));
  const towerAbove = async () => {
    await page.waitForTimeout(1300);
    const top = (await unitPanel.boundingBox())!.y, mapTop = (await page.locator('.hr-map').boundingBox())!.y;
    const y = await selY();
    expect(y).toBeGreaterThan(mapTop);
    expect(y).toBeLessThan(top);
  };
  await towerAbove();
  await page.screenshot({ path: 'test-results/highrise-mobile-unit.png' });
  const unitMap = await mapH();
  const unitTop = async () => (await unitPanel.boundingBox())!.y;
  const topFull = await unitTop();
  await swipe(560);
  await expect(unitPanel).toHaveClass(/sheet-peek/);
  await expect(unitPanel.locator('header h2')).toBeInViewport(); // vẫn thấy mã căn
  // khung căn trượt xuống để lộ bản đồ; bản đồ giữ nguyên cỡ suốt lúc kéo (co giãn liên tục làm lộ nền trắng)
  expect(await unitTop()).toBeGreaterThan(topFull + 300);
  expect(await mapH()).toBe(unitMap);
  await towerAbove();
  await page.waitForTimeout(800);
  await page.screenshot({ path: 'test-results/highrise-mobile-unit-peek.png' });
  await swipe(-300);
  await expect(unitPanel).toHaveClass(/sheet-(half|full)/);
  await unitPanel.getByRole('button', { name: 'Đóng' }).click();
  await expect(unitPanel).toHaveCount(0);
  await expect(page.locator('.hr-main.sheet-half')).toBeVisible();
  await expect(page.locator('.hr-panel')).toBeVisible();

  // vuốt thanh kéo xuống: bảng thu nhỏ, bản đồ dài ra; vuốt lên lại: bảng mở
  handle = page.locator('.hr-panel .sheet-handle');
  const before = await mapH();
  await swipe(320);
  await expect(page.locator('.hr-main.sheet-peek')).toBeVisible();
  await expect(page.locator('.hr-peek')).toContainText('Tòa ');
  expect(await mapH()).toBeGreaterThan(before + 150);
  await page.screenshot({ path: 'test-results/highrise-mobile-peek.png' });
  await swipe(-600);
  await expect(page.locator('.hr-main.sheet-full')).toBeVisible();
  await expect(page.locator('.hr-unit').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/highrise-mobile-full.png' });
  await page.locator('.hr-panel .sheet-handle').click(); // bấm thanh kéo → về nửa màn hình
  await expect(page.locator('.hr-main.sheet-half')).toBeVisible();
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
  await expect(page.locator('.hr-matrix .hr-cell:not(.add)')).toHaveCount(3);

  await page.locator('.hr-matrix .hr-cell:not(.add)').first().click();
  await page.getByLabel(/Giá \(VNĐ\)/).fill('2,6 tỷ');
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(page.locator('.hr-matrix .hr-cell:not(.add)').first()).toContainText('2,6 tỷ');
  await page.screenshot({ path: 'test-results/highrise-admin.png', fullPage: true });

  // Ảnh thiết kế chi tiết căn: tải ngay trong hộp sửa căn, dùng cho mọi tầng cùng trục
  await page.locator('.hr-matrix .hr-cell:not(.add)').first().click();
  const ud = page.getByRole('dialog');
  await ud.locator('.hr-design input[type=file]').setInputFiles({ name: 'tk.png', mimeType: 'image/png', buffer: await planPng(await page.context().newPage(), 'THIET KE CAN') });
  await ud.getByRole('button', { name: 'Tải ảnh thiết kế' }).click();
  await expect(page.getByText(/Đã tải ảnh thiết kế cho mọi căn trục/)).toBeVisible();
  await page.locator('.hr-matrix .hr-cell:not(.add)').first().click();
  await expect(page.getByRole('dialog').locator('.hr-design-item')).toHaveCount(1);
  await page.getByRole('dialog').getByRole('button', { name: 'Đóng' }).click();

  // Ảnh mặt bằng làm nền để vẽ ranh: chọn ảnh, chỉnh góc xoay, lưu vị trí
  const plan = await planPng(await page.context().newPage(), 'MAT BANG');
  const bid = page.url().split('/').pop()!;
  await ok(admin.post(`${P}/admin/highrise/${bid}/images`, { multipart: { kind: 'floor', title: 'MB điển hình', floorFrom: '5', floorTo: '6', file: { name: 'mb.png', mimeType: 'image/png', buffer: plan } } }), 201);
  await page.reload();
  await page.getByLabel('Ảnh mặt bằng làm nền').selectOption({ label: 'MB điển hình (tầng 5–6)' });
  await expect(page.locator('.hr-ov-handle.move')).toBeVisible();
  await expect(page.locator('.hr-ov-handle.rot')).toBeVisible();
  const before = await page.locator('.hr-ov-handle.rot').boundingBox();
  await page.getByLabel('Góc xoay ảnh').fill('15');
  await expect.poll(async () => (await page.locator('.hr-ov-handle.rot').boundingBox())?.y).not.toBe(before?.y);
  // kéo tay nắm dời ảnh
  const mv = (await page.locator('.hr-ov-handle.move').boundingBox())!;
  await page.mouse.move(mv.x + mv.width / 2, mv.y + mv.height / 2);
  await page.mouse.down();
  await page.mouse.move(mv.x + 60, mv.y + 30, { steps: 6 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Lưu vị trí ảnh' }).click();
  await expect(page.getByText('Đã lưu vị trí ảnh.')).toBeVisible();
  const d = await ok(admin.get(`${P}/admin/highrise/${bid}`));
  const placed = d.images.find((i: { title: string }) => i.title === 'MB điển hình').placement;
  expect(placed.rotation).toBe(15);
  expect(placed.width).toBeGreaterThan(20);
  await page.waitForTimeout(1500);
  await page.locator('.hr-admin-map').screenshot({ path: 'test-results/highrise-admin-overlay.png' });
});

test('Kinh doanh đăng căn trong quản trị → quản trị duyệt → trang Cao tầng hiện căn kèm nhân viên tư vấn', async ({ browser }) => {
  const admin = await login(f.users.admin.email, API_URL);
  const sup = await login(f.users.super.email, API_URL);
  await ok(sup.patch(`${P}/admin/users/${f.users.sales.id}`, { data: { phone: '0912 345 678' } }));
  const code = uniq('KD');
  const b = await ok(admin.post(`${P}/admin/highrise`, { data: { projectId: f.projects.pub, code, name: `Tòa ${code}`, floors: 12, podiumFloors: 1 } }), 201);
  const x = 105.84 + Math.random() * 0.02;
  await ok(admin.patch(`${P}/admin/highrise/${b.id}`, { data: { footprint: ring(x, 21.03) } }));
  await ok(admin.post(`${P}/admin/highrise/${b.id}/units/import`, { data: { rows: [{ floor: '5', axis: '1', unitType: '2N2VS', price: '2 tỷ', pricePublic: 'Có' }, { floor: '5', axis: '2', unitType: '2N2VS' }] } }));
  await ok(admin.patch(`${P}/admin/highrise/${b.id}`, { data: { status: 'published' } }));

  // Kinh doanh: bấm ô trống "+" tầng 8 trục 02 → điền → Gửi duyệt
  const sctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  await sctx.addCookies((await (await login(f.users.sales.email, API_URL)).storageState()).cookies);
  const sp = await sctx.newPage();
  await sp.goto(`/admin/highrise/${b.id}`);
  await expect(sp.getByRole('button', { name: '＋ Đăng căn hộ' })).toBeVisible();
  await expect(sp.getByRole('button', { name: 'Đăng lên trang Cao tầng' })).toHaveCount(0); // không phải quyền của Kinh doanh
  await sp.getByRole('button', { name: 'Đăng căn tầng 8 trục 02' }).click();
  const dlg = sp.getByRole('dialog');
  await expect(dlg.getByLabel('Tầng *')).toHaveValue('8');
  await expect(dlg.getByLabel('Trục căn *')).toHaveValue('02');
  // trục 02 đã có căn ở tầng 5 → tự điền loại căn, khoá thông tin; mã căn tự sinh; chỉ nhập giá
  await expect(dlg).toContainText(`Mã căn tự sinh: ${code} 802`);
  await expect(dlg.getByLabel('Loại căn')).toHaveValue('2N2VS');
  await expect(dlg.getByLabel('Loại căn')).toBeDisabled();
  await expect(dlg.getByLabel('Hướng')).toBeDisabled();
  await dlg.getByLabel(/^Giá/).fill('4,15 tỷ');
  await sp.screenshot({ path: 'test-results/highrise-sales-add.png' });
  await dlg.getByRole('button', { name: 'Gửi duyệt' }).click();
  await expect(sp.getByText(`Đã gửi duyệt căn ${code} 802`)).toBeVisible();
  await expect(sp.locator('.hr-cell.wf-review')).toHaveCount(1);
  await expect(sp.locator('.hr-pending')).toContainText('Chờ duyệt');
  // căn của người khác: chỉ đổi trạng thái bán
  await sp.locator('.hr-matrix tbody tr', { has: sp.locator('th', { hasText: /^5$/ }) }).locator('.hr-cell').first().click();
  await expect(sp.getByRole('dialog').getByLabel('Loại căn')).toBeDisabled();
  await sp.getByRole('dialog').getByRole('button', { name: 'Đóng' }).click();
  await sp.screenshot({ path: 'test-results/highrise-sales-list.png', fullPage: true });

  // chưa duyệt: ngoài trang chưa có
  const pub = await anon();
  expect((await ok(pub.get(`${P}/highrise/buildings/${b.id}`))).units).toHaveLength(2);

  // Quản trị: thấy "1 căn chờ duyệt" → Duyệt
  const actx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  await actx.addCookies((await admin.storageState()).cookies);
  const ap = await actx.newPage();
  await ap.goto(`/admin/highrise/${b.id}`);
  await expect(ap.getByText('1 căn chờ duyệt')).toBeVisible();
  const row = ap.locator('.hr-pending tr', { hasText: `${code} 802` });
  await expect(row).toContainText('4,15 tỷ');
  await ap.screenshot({ path: 'test-results/highrise-admin-review.png', fullPage: true });
  await row.getByRole('button', { name: 'Duyệt' }).click();
  await expect(ap.getByText(`Đã duyệt căn ${code} 802`)).toBeVisible();
  await expect(ap.locator('.hr-pending')).toHaveCount(0);

  // Trang Cao tầng: căn hiện, bấm vào thấy nhân viên tư vấn
  const page = await browser.newPage({ baseURL: test.info().project.use.baseURL });
  await page.goto(`/cao-tang?toa=${b.id}&tang=8`);
  await page.locator('.hr-unit', { hasText: `${code} 802` }).click();
  const agent = page.locator('.hr-unit-panel .pcard-agent');
  await expect(agent).toContainText('Nhân viên tư vấn');
  await expect(agent).toContainText('0912 345 678');
  await page.screenshot({ path: 'test-results/highrise-public-agent.png' });
  await ok(sup.patch(`${P}/admin/users/${f.users.sales.id}`, { data: { phone: '' } }));
  await sctx.close(); await actx.close(); await page.close();
});

test('nhãn tòa trên bản đồ: chưa có căn đang bán → chỉ hiện tên tòa (bấm được); có căn bán → hiện “Còn N căn”', async ({ page }) => {
  const admin = await login(f.users.admin.email, API_URL);
  const code = uniq('TRONG');
  const ox = Math.random() * 0.03; const oy = Math.random() * 0.02;
  const b = await ok(admin.post(`${P}/admin/highrise`, { data: { projectId: f.projects.pub, code, name: code, floors: 12 } }), 201);
  await ok(admin.patch(`${P}/admin/highrise/${b.id}`, { data: { footprint: ring(105.829 + ox, 21.0245 + oy), status: 'published' } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/cao-tang');
  const label = page.locator('.hr-label', { has: page.locator('.hr-label-head', { hasText: code }) });
  await expect(label).toHaveCount(1);
  await expect(label.locator('.hr-label-chips')).toBeHidden();
  await expect(label).not.toContainText('Còn 0');
  await label.locator('.hr-label-head').dispatchEvent('click');
  await expect(page).toHaveURL(new RegExp(`/cao-tang/du-an-e2e-cong-khai/${code.toLowerCase()}$`));

  await ok(admin.post(`${P}/admin/highrise/${b.id}/units/import`, { data: { rows: [{ floor: '5', axis: '1', unitType: '2 ngủ', price: '2 tỷ', pricePublic: 'Có', saleStatus: 'Đang mở bán' }] } }));
  // trình duyệt mới (danh sách tòa được giữ 30 giây trong bộ nhớ đệm)
  const ctx2 = await page.context().browser()!.newContext({ viewport: { width: 1440, height: 900 }, baseURL: test.info().project.use.baseURL });
  const p2 = await ctx2.newPage();
  await p2.goto('/cao-tang');
  await expect(p2.locator('.hr-label', { has: p2.locator('.hr-label-head', { hasText: code }) }).locator('.hr-label-chips')).toContainText('Còn 1 căn');
  await ctx2.close();
});
