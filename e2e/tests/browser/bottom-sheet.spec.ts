// Trang chủ trên điện thoại: danh sách dạng bottom sheet 3 nấc (peek 88px · half 45% · full H-8).
// Vuốt bằng sự kiện cảm ứng thật (CDP Input.dispatchTouchEvent), không giả lập bằng chuột.
import { expect, test, type Page } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login, ok, uniq } from '../../helpers';

let projectId: string;
let propertyId: string | undefined;
let projectName: string;

test.beforeAll(async () => {
  const f = fixtures();
  projectId = f.projects.pub;
  const admin = await login(f.users.admin.email, API_URL);
  // Đủ sản phẩm để danh sách trong sheet dài hơn màn hình (kiểm tra cuộn ở nấc full)
  for (let i = 0; i < 8; i++) {
    const p = await ok(admin.post(`${P}/admin/projects/${projectId}/properties`, {
      data: { code: uniq('SHEET-'), location: [105.832 + i * 0.0003, 21.027], price: 2_900_000_000 + i * 1e8, areaM2: 75 },
    }), 201);
    await ok(admin.post(`${P}/admin/properties/${p.id}/publish`));
    propertyId ??= p.id;
  }
  projectName = (await ok(admin.get(`${P}/projects/${projectId}`))).name;
  await admin.dispose();

  // Danh mục quy hoạch công khai có lớp đã công bố → trang chủ hiện nút "Quy hoạch"
  const su = await login(f.users.super.email, API_URL);
  const cat = await ok(su.post(`${P}/admin/projects`, {
    data: { code: uniq('QH-'), name: `Quy hoạch E2E ${uniq()}`, kind: 'planning', status: 'published', visibility: 'public', lng: 105.83, lat: 21.025 },
  }), 201);
  for (const title of ['Quy hoạch sử dụng đất E2E', 'Quy hoạch giao thông E2E']) {
    const l = await ok(su.post(`${P}/admin/projects/${cat.id}/layers`, { data: { title, layerType: 'geojson', visibility: 'public' } }), 201);
    await ok(su.put(`${P}/admin/layers/${l.id}/features`, { data: { geojson: { type: 'FeatureCollection', features: [
      { type: 'Feature', properties: { name: title }, geometry: { type: 'Polygon', coordinates: [[[105.82, 21.02], [105.84, 21.02], [105.84, 21.03], [105.82, 21.03], [105.82, 21.02]]] } },
    ] } } }));
    await ok(su.post(`${P}/admin/layers/${l.id}/publish`));
  }
  await su.dispose();
});

const SHEET = '.main.has-sheet .sidebar';
const PEEK = 88;

/** Kích thước hiện tại: chiều cao vùng .main, chiều cao và mép trên của sheet */
async function geo(page: Page) {
  return page.evaluate((sel) => {
    const main = document.querySelector('.main') as HTMLElement;
    const s = document.querySelector(sel) as HTMLElement;
    const r = s.getBoundingClientRect();
    const box = (q: string) => { const e = document.querySelector(q); if (!e || (e as HTMLElement).hidden) return null; const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; };
    return {
      H: main.clientHeight, h: r.height, top: r.top, scrollTop: s.scrollTop, scrollMax: s.scrollHeight - s.clientHeight,
      snap: /sheet-(peek|half|full)/.exec(main.className)?.[1], mapBottom: (document.querySelector('.map-wrap') as HTMLElement).getBoundingClientRect().bottom,
      basemaps: box('.basemaps'), dial: box('.navdial'),
    };
  }, SHEET);
}

const expected = (snap: string, H: number) => (snap === 'peek' ? PEEK : snap === 'half' ? Math.round(H * 0.45) : H - 8);

/** Chờ sheet dừng ở nấc (class + chiều cao sau hiệu ứng .25s) */
async function expectSnap(page: Page, snap: 'peek' | 'half' | 'full') {
  await expect(page.locator('.main')).toHaveClass(new RegExp(`sheet-${snap}`));
  await expect.poll(async () => { const g = await geo(page); return Math.abs(g.h - expected(snap, g.H)); }, { message: `sheet chưa về nấc ${snap}` }).toBeLessThanOrEqual(1);
}

/** Vuốt dọc bằng cảm ứng: từ y0 tới y1 trong ms mili-giây, chia đều steps bước */
async function swipe(page: Page, x: number, y0: number, y1: number, { ms = 600, steps = 12, hold = 0 } = {}) {
  const cdp = await page.context().newCDPSession(page);
  const pt = (y: number) => [{ x, y, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(y0) });
  if (ms < 100) {
    // Vuốt nhanh: gửi liền các bước, không chờ từng lệnh CDP (mỗi lệnh mất vài chục ms → vận tốc sai)
    await Promise.all(Array.from({ length: steps }, (_, i) =>
      cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(y0 + ((y1 - y0) * (i + 1)) / steps) })));
    // Giữ tay đứng yên (không có touchmove) trước khi nhấc
    if (hold) await page.waitForTimeout(hold);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    return;
  }
  for (let i = 1; i <= steps; i++) {
    await page.waitForTimeout(ms / steps);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(y0 + ((y1 - y0) * i) / steps) });
  }
  // Dừng một chút trước khi nhấc tay để vuốt chậm không bị tính là vuốt nhanh
  if (ms >= 300) {
    await page.waitForTimeout(120);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(y1) });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** Toạ độ một điểm trên nội dung sheet (dưới thanh kéo) */
async function contentPoint(page: Page, below = 60) {
  const g = await geo(page);
  return { x: 187, y: Math.min(g.top + below, 800) };
}

test.describe('Điện thoại 375×812', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.sheet-handle')).toBeVisible({ timeout: 30_000 });
    await expectSnap(page, 'half');
  });

  test('mở trang: nấc half, bản đồ co lại phía trên sheet, nút nền và la bàn nằm trên mép sheet', async ({ page }) => {
    const g = await geo(page);
    expect(Math.abs(g.mapBottom - g.top)).toBeLessThanOrEqual(1);
    expect(g.basemaps!.bottom).toBeLessThanOrEqual(g.top);
    expect(g.dial!.bottom).toBeLessThanOrEqual(g.top);
    // Không có gì rộng hơn màn hình 375px. Với isMobile, nội dung tràn làm giãn layout viewport
    // (innerWidth cũng tăng theo), nên phải so với chiều rộng thiết bị chứ không so với innerWidth
    const w = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }));
    expect(w, 'trang rộng hơn màn hình điện thoại').toEqual({ sw: 375, iw: 375 });
  });

  test('bấm thanh kéo: half → full → half', async ({ page }) => {
    await page.locator('.sheet-handle').tap();
    await expectSnap(page, 'full');
    await page.locator('.sheet-handle').tap();
    await expectSnap(page, 'half');
  });

  test('vuốt chậm trên nội dung: lên → full, xuống → half, xuống tiếp → peek; ở peek nút nền và la bàn vẫn trên mép sheet', async ({ page }) => {
    let p = await contentPoint(page);
    await swipe(page, p.x, p.y, p.y - 280);
    await expectSnap(page, 'full');
    p = await contentPoint(page);
    await swipe(page, p.x, p.y, p.y + 330);
    await expectSnap(page, 'half');
    p = await contentPoint(page, 40);
    await swipe(page, p.x, p.y, p.y + 260);
    await expectSnap(page, 'peek');
    const g = await geo(page);
    expect(Math.abs(g.mapBottom - g.top)).toBeLessThanOrEqual(1);
    expect(g.basemaps!.bottom).toBeLessThanOrEqual(g.top);
    expect(g.dial!.bottom).toBeLessThanOrEqual(g.top);
    // Bấm thanh kéo ở peek → half
    await page.locator('.sheet-handle').tap();
    await expectSnap(page, 'half');
  });

  test('vuốt nhanh một đoạn ngắn: sang nấc kế bên theo hướng vuốt', async ({ page }) => {
    let p = await contentPoint(page);
    await swipe(page, p.x, p.y, p.y + 60, { ms: 50, steps: 3 });
    await expectSnap(page, 'peek');
    p = await contentPoint(page, 30);
    await swipe(page, p.x, p.y, p.y - 60, { ms: 50, steps: 3 });
    await expectSnap(page, 'half');
    p = await contentPoint(page);
    await swipe(page, p.x, p.y, p.y - 60, { ms: 50, steps: 3 });
    await expectSnap(page, 'full');
  });

  test('kéo nhanh rồi giữ tay 200 ms mới nhấc: về nấc gần nhất, không tính là vuốt nhanh', async ({ page }) => {
    // half → kéo lên 120 px (gần half hơn full) → phải ở lại half
    let p = await contentPoint(page);
    await swipe(page, p.x, p.y, p.y - 120, { ms: 50, steps: 3, hold: 200 });
    await expectSnap(page, 'half');
    // half → kéo xuống 80 px (gần half hơn peek) → vẫn half
    p = await contentPoint(page);
    await swipe(page, p.x, p.y, p.y + 80, { ms: 50, steps: 3, hold: 200 });
    await expectSnap(page, 'half');
    // Đối chứng: cùng cú kéo lên nhưng nhấc tay ngay → vuốt nhanh → full
    p = await contentPoint(page);
    await swipe(page, p.x, p.y, p.y - 120, { ms: 50, steps: 3 });
    await expectSnap(page, 'full');
  });

  test('kéo bằng thanh kéo (cảm ứng) rồi bấm thanh kéo: lần bấm sau vẫn có tác dụng', async ({ page }) => {
    const hb = (await page.locator('.sheet-handle').boundingBox())!;
    await swipe(page, hb.x + hb.width / 2, hb.y + hb.height / 2, hb.y + hb.height / 2 - 280);
    await expectSnap(page, 'full');
    await page.locator('.sheet-handle').tap();
    await expectSnap(page, 'half');
  });

  test('chọn dự án (từ nấc full) → half', async ({ page }) => {
    // Ô tìm kiếm bị ẩn trên điện thoại: mở dự án qua liên kết, quay về danh sách (bản đồ đang ở vùng dự án),
    // kéo lên full rồi chọn lại dự án
    await page.goto(`/?project=${projectId}`);
    await page.locator(`${SHEET} button.back`).tap();
    const proj = page.locator(`${SHEET} button.project`, { hasText: projectName }).first();
    await expect(proj).toBeVisible({ timeout: 15_000 });
    await page.locator('.sheet-handle').tap();
    await expectSnap(page, 'full');
    await proj.tap();
    await expect(page.locator(`${SHEET} .project-title`)).toBeVisible();
    await expectSnap(page, 'half');
  });
});

test.describe('Điện thoại 375×812 – trong dự án', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('ở full: vuốt lên cuộn nội dung, sheet không thu; vuốt xuống khi chưa ở đầu chỉ cuộn; ở đầu kéo xuống mới thu', async ({ page }) => {
    await page.goto(`/?project=${projectId}`);
    await expect(page.locator(`${SHEET} .project-title`)).toBeVisible({ timeout: 30_000 });
    await expectSnap(page, 'half');
    await page.locator('.sheet-handle').tap();
    await expectSnap(page, 'full');
    await expect(page.locator(`${SHEET} .prop-card`).nth(7)).toBeAttached({ timeout: 15_000 });
    let g = await geo(page);
    expect(g.scrollMax, 'nội dung dự án phải dài hơn sheet để kiểm tra cuộn').toBeGreaterThan(150);
    // Vuốt lên: cuộn nội dung
    await swipe(page, 187, 600, 300);
    await expect.poll(async () => (await geo(page)).scrollTop).toBeGreaterThan(50);
    await expectSnap(page, 'full');
    // Vuốt xuống ngắn khi chưa ở đầu: chỉ cuộn ngược, sheet vẫn full
    g = await geo(page);
    await swipe(page, 187, 300, 340);
    await expectSnap(page, 'full');
    expect((await geo(page)).scrollTop).toBeLessThan(g.scrollTop);
    // Cuộn hẳn về đầu rồi kéo xuống → thu lại
    await page.locator(SHEET).evaluate((s) => { s.scrollTop = 0; });
    await swipe(page, 187, 200, 560);
    await expect(page.locator('.main')).not.toHaveClass(/sheet-full/);
  });

  test('mở thẻ sản phẩm từ danh sách → peek, thẻ hiện trên bản đồ', async ({ page }) => {
    await page.goto(`/?project=${projectId}`);
    await expect(page.locator(`${SHEET} .project-title`)).toBeVisible({ timeout: 30_000 });
    await page.locator('.sheet-handle').tap();
    await expectSnap(page, 'full');
    const item = page.locator(`${SHEET} .prop-card`).first();
    await expect(item).toBeVisible({ timeout: 15_000 });
    await item.tap();
    await expect(page.locator('.pcard')).toBeVisible();
    await expectSnap(page, 'peek');
  });

  test('liên kết ?project=&property= mở thẻ sản phẩm ở nấc peek', async ({ page }) => {
    await page.goto(`/?project=${projectId}&property=${propertyId}`);
    await expect(page.locator('.pcard')).toBeVisible({ timeout: 30_000 });
    await expectSnap(page, 'peek');
    // Thẻ đã tải xong nội dung; không còn dòng khoảng cách tới trung tâm Hà Nội (bỏ ở a224abd)
    await expect(page.locator('.pcard')).toContainText('Xem chi tiết', { timeout: 15_000 });
    await expect(page.locator('.pcard')).not.toContainText('Trung tâm Hà Nội');
    await expect(page.locator('.pcard')).not.toContainText('chim bay');
  });
});

// Thanh đầu trang không được làm giãn trang trên điện thoại (trước đây 375 → 406, trình duyệt thu nhỏ cả trang).
// Với isMobile, nội dung tràn làm innerWidth giãn theo → so với chiều rộng thiết bị.
for (const width of [360, 375, 390]) {
  test.describe(`Chiều rộng trang chủ ${width}px`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });

    test('trang không rộng hơn màn hình; thanh đầu trang không làm giãn trang', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('.sheet-handle')).toBeVisible({ timeout: 30_000 });
      const w = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }));
      expect(w, 'trang rộng hơn màn hình điện thoại').toEqual({ sw: width, iw: width });
      const bar = await page.locator('header.topbar').evaluate((h) => ({ right: h.getBoundingClientRect().right, overflowX: getComputedStyle(h).overflowX, sw: h.scrollWidth, cw: h.clientWidth }));
      expect(bar.right).toBeLessThanOrEqual(width);
      // Nếu nội dung thanh đầu trang dài hơn màn hình thì phải tự cuộn bên trong
      if (bar.sw > bar.cw) expect(['auto', 'scroll']).toContain(bar.overflowX);
      // Nút Quy hoạch/Phân tích sát mép trên bản đồ: không đè thanh đầu trang, không đè nút zoom bên phải
      await expect(page.locator('.maplibregl-ctrl-zoom-in')).toBeVisible({ timeout: 30_000 });
      const r = await page.evaluate(() => {
        const rect = (q: string) => { const b = document.querySelector(q)!.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom }; };
        return { tools: rect('.map-tools'), map: rect('.map-wrap'), top: rect('header.topbar'), zoom: rect('.maplibregl-ctrl-top-right') };
      });
      const overlap = (a: typeof r.tools, b: typeof r.tools) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
      expect(r.tools.t).toBeGreaterThanOrEqual(r.top.b);
      expect(r.tools.t - r.map.t).toBeLessThanOrEqual(12);
      expect(overlap(r.tools, r.zoom), `.map-tools đè nút zoom ${JSON.stringify(r)}`).toBe(false);
      expect(r.tools.r).toBeLessThanOrEqual(width);

      // Mở "Quy hoạch": bảng lớp quy hoạch nằm trọn trong màn hình (trước đây tràn khỏi mép trái)
      await page.locator('.planning-menu > button.map-tool').tap();
      const panel = page.locator('.planning-panel');
      await expect(panel).toBeVisible();
      const pr = await panel.evaluate((e) => {
        const b = e.getBoundingClientRect(); const s = getComputedStyle(e);
        return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, maxH: parseFloat(s.maxHeight), vh: innerHeight,
          sheetTop: document.querySelector('.main.has-sheet .sidebar')!.getBoundingClientRect().top };
      });
      expect(pr.l, 'bảng Quy hoạch tràn mép trái').toBeGreaterThanOrEqual(0);
      expect(pr.r, 'bảng Quy hoạch tràn mép phải').toBeLessThanOrEqual(width);
      expect(pr.b, 'bảng Quy hoạch tràn mép dưới').toBeLessThanOrEqual(pr.vh);
      expect(pr.w).toBeLessThanOrEqual(Math.min(290, width - 24));
      // Dù nhiều lớp (cao tới max-height) bảng vẫn không chui xuống dưới sheet (sheet z-index cao hơn sẽ che mất)
      expect(pr.t + pr.maxH, `bảng Quy hoạch cao tối đa tới ${Math.round(pr.t + pr.maxH)}px, mép sheet ở ${Math.round(pr.sheetTop)}px`).toBeLessThanOrEqual(pr.sheetTop);
      // Bấm lại thì đóng
      await page.locator('.planning-menu > button.map-tool').tap();
      await expect(panel).toBeHidden();
      {
        // Từ 360px: mọi liên kết trên thanh đầu trang hiện đủ, không phải cuộn
        const links = await page.locator('header.topbar > a').evaluateAll((as) => as
          .filter((a) => getComputedStyle(a).display !== 'none')
          .map((a) => ({ t: a.textContent?.trim(), r: Math.round(a.getBoundingClientRect().right) })));
        for (const l of links) expect(l.r, `liên kết "${l.t}" bị cắt`).toBeLessThanOrEqual(width);
      }
    });
  });
}

// Dòng ghi nguồn bản đồ (attribution) trên điện thoại: thu gọn thành nút ⓘ, không che nút nền và la bàn
const ATTRIB = '.map-wrap .maplibregl-ctrl-attrib';
const attribState = (page: Page) => page.evaluate((sel) => {
  const a = document.querySelector(sel) as HTMLElement;
  const box = (e: Element | null) => { if (!e || (e as HTMLElement).hidden) return null; const b = e.getBoundingClientRect(); return b.width ? { l: b.left, r: b.right, t: b.top, b: b.bottom } : null; };
  const inner = a.querySelector('.maplibregl-ctrl-attrib-inner') as HTMLElement;
  return { open: a.classList.contains('maplibregl-compact-show'), compact: a.classList.contains('maplibregl-compact'),
    h: a.getBoundingClientRect().height, textShown: !!inner && inner.getBoundingClientRect().width > 0 && getComputedStyle(inner).display !== 'none',
    a: box(a), basemaps: box(document.querySelector('.basemaps')), dial: box(document.querySelector('.navdial')) };
}, ATTRIB);
type R = { l: number; r: number; t: number; b: number } | null;
const hit = (x: R, y: R) => !!x && !!y && x.l < y.r && y.l < x.r && x.t < y.b && y.t < x.b;
/** Điểm trên nút ⓘ mà chạm vào lại trúng phần tử khác (bị che). Nút tròn: tâm + 4 điểm trên trục, cách mép 6px */
const attribButtonCovered = (page: Page) => page.evaluate((sel) => {
  const b = document.querySelector(`${sel} .maplibregl-ctrl-attrib-button`)!.getBoundingClientRect();
  const cx = (b.left + b.right) / 2, cy = (b.top + b.bottom) / 2;
  const pts = [[cx, cy], [b.left + 6, cy], [b.right - 6, cy], [cx, b.top + 6], [cx, b.bottom - 6]];
  return pts.filter(([x, y]) => !document.elementFromPoint(x, y)?.closest('.maplibregl-ctrl-attrib'))
    .map(([x, y]) => { const e = document.elementFromPoint(x, y); return `${Math.round(x)},${Math.round(y)} → ${e?.tagName.toLowerCase()}.${e?.className}`; });
}, ATTRIB);

for (const width of [360, 375]) {
  test.describe(`Ghi nguồn bản đồ ${width}px`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });

    test('ban đầu thu gọn, không đè nút nền / la bàn; bấm ⓘ thì mở và vẫn mở sau khi bản đồ idle / đổi nền; bấm lại thì đóng', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('.maplibregl-ctrl-zoom-in')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator(ATTRIB)).toHaveClass(/maplibregl-compact\b/);
      // Bản đồ tải xong (idle) vẫn đóng
      await expect.poll(async () => (await attribState(page)).open, { timeout: 10_000 }).toBe(false);
      await page.waitForTimeout(1500);
      let s = await attribState(page);
      expect(s.open).toBe(false);
      expect(s.textShown, 'chữ ghi nguồn vẫn hiện khi đóng').toBe(false);
      expect(s.h).toBeLessThanOrEqual(30);
      expect(hit(s.a, s.basemaps), `ghi nguồn đè nút Vệ tinh/Bản đồ ${JSON.stringify(s)}`).toBe(false);
      // La bàn là hình tròn: so khung chữ nhật dễ báo nhầm → kiểm nút ⓘ bấm trúng được (không bị la bàn che)
      expect(await attribButtonCovered(page), 'nút ⓘ (đang đóng) bị che').toEqual([]);

      // Bấm ⓘ → mở, chữ hiện
      await page.locator(`${ATTRIB} .maplibregl-ctrl-attrib-button`).tap();
      await expect(page.locator(ATTRIB)).toHaveClass(/maplibregl-compact-show/);
      expect((await attribState(page)).textShown).toBe(true);
      // Bản đồ chạy lại (phóng to → idle) và đổi nền (styledata) → vẫn mở
      await page.locator('.maplibregl-ctrl-zoom-in').tap();
      await page.waitForTimeout(1500);
      // Đang mở ghi nguồn vẫn phải đổi được nền (khối chữ không được phủ lên nút Vệ tinh/Bản đồ)
      await page.locator('.basemaps button', { hasText: 'Bản đồ' }).tap({ timeout: 5_000 });
      await page.waitForTimeout(2000);
      await expect(page.locator(ATTRIB)).toHaveClass(/maplibregl-compact-show/);
      await page.locator('.basemaps button', { hasText: 'Vệ tinh' }).tap();
      await page.waitForTimeout(1500);
      await expect(page.locator(ATTRIB)).toHaveClass(/maplibregl-compact-show/);

      // Đang mở: nút ⓘ vẫn phải bấm được để đóng lại (không bị la bàn che)
      expect(await attribButtonCovered(page), 'nút ⓘ (đang mở) bị che – không đóng lại được').toEqual([]);
      // Bấm lại → đóng
      await page.locator(`${ATTRIB} .maplibregl-ctrl-attrib-button`).tap({ timeout: 5_000 });
      await expect(page.locator(ATTRIB)).not.toHaveClass(/maplibregl-compact-show/);
      s = await attribState(page);
      expect(s.textShown).toBe(false);

      // Mở lại rồi chạm lên bản đồ → đóng, và vẫn đóng sau khi bản đồ idle
      await page.locator(`${ATTRIB} .maplibregl-ctrl-attrib-button`).tap();
      await expect(page.locator(ATTRIB)).toHaveClass(/maplibregl-compact-show/);
      const map = (await page.locator('.map-wrap').boundingBox())!;
      await page.touchscreen.tap(Math.round(width * 0.4), Math.round(map.y + map.height * 0.45));
      await expect(page.locator(ATTRIB)).not.toHaveClass(/maplibregl-compact-show/);
      await page.locator('.maplibregl-ctrl-zoom-out').tap();
      await page.waitForTimeout(1500);
      await expect(page.locator(ATTRIB)).not.toHaveClass(/maplibregl-compact-show/);
    });
  });
}

test.describe('Ghi nguồn bản đồ – máy tính', () => {
  test.use({ viewport: { width: 1366, height: 800 } });

  test('máy tính: dòng ghi nguồn hiện đầy đủ như cũ, không bị tự thu', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.maplibregl-ctrl-zoom-in')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(2500); // qua vài lần idle/styledata
    const s = await attribState(page);
    expect(s.textShown, 'chữ ghi nguồn bị ẩn trên máy tính').toBe(true);
    // Nền vệ tinh mặc định luôn ghi nguồn Esri (dòng OpenStreetMap chỉ có khi nhãn vector OpenFreeMap đã tải)
    await expect(page.locator(`${ATTRIB} .maplibregl-ctrl-attrib-inner`)).toContainText('Esri');
  });
});

test.describe('Máy tính', () => {
  test.use({ viewport: { width: 1366, height: 800 } });

  test('không có bottom sheet: không có .sheet-handle, không có biến --sheet-h', async ({ page }) => {
    await page.goto('/');
    // Trang chủ trên máy tính mở với danh sách thu gọn; chờ ứng dụng mount xong
    await expect(page.locator('.navdial')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.sheet-handle')).toHaveCount(0);
    await expect(page.locator('.main')).not.toHaveClass(/has-sheet/);
    expect(await page.locator('.main').evaluate((m) => m.style.getPropertyValue('--sheet-h'))).toBe('');
    // Nút Quy hoạch/Phân tích giữ vị trí cũ trên máy tính (top 12px, cách phải 52px)
    expect(await page.locator('.map-tools').evaluate((e) => { const s = getComputedStyle(e); return [s.top, s.right]; })).toEqual(['12px', '52px']);
    // Bảng Quy hoạch trên máy tính vẫn canh phải theo nút (right: 0, rộng 290px)
    await page.locator('.planning-menu > button.map-tool').click();
    const panel = page.locator('.planning-panel');
    await expect(panel).toBeVisible();
    const s = await panel.evaluate((e) => { const c = getComputedStyle(e); const b = e.getBoundingClientRect(); const m = e.parentElement!.getBoundingClientRect(); return { right: c.right, width: c.width, alignedRight: Math.abs(b.right - m.right) < 1, inView: b.left >= 0 && b.right <= innerWidth }; });
    expect(s).toEqual({ right: '0px', width: '290px', alignedRight: true, inView: true });
  });
});
