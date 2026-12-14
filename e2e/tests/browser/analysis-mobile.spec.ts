// Phân tích → "Chọn điểm trên bản đồ" trên điện thoại: bảng thu thành thanh nhỏ (pickbar), sheet về peek
// để chừa bản đồ cho người dùng chạm; chạm bằng cảm ứng thật (CDP Input.dispatchTouchEvent qua touchscreen.tap).
import { expect, test, type Page } from '@playwright/test';

type Box = { l: number; r: number; t: number; b: number };
const overlap = (a: Box | null, b: Box | null) => !!a && !!b && a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;

async function boxes(page: Page) {
  return page.evaluate(() => {
    const box = (q: string): Box | null => {
      const e = document.querySelector(q) as HTMLElement | null;
      if (!e || e.hidden || getComputedStyle(e).display === 'none') return null;
      const b = e.getBoundingClientRect();
      return b.width ? { l: b.left, r: b.right, t: b.top, b: b.bottom } : null;
    };
    const main = document.querySelector('.main')!;
    return {
      panel: box('.analysis-panel'), pickbar: box('.analysis-pickbar'), dial: box('.navdial'), basemaps: box('.basemaps'),
      map: box('.map-wrap'), topbar: box('header.topbar'), sheet: box('.main.has-sheet .sidebar'),
      snap: /sheet-(peek|half|full)/.exec(main.className)?.[1] ?? null, vw: innerWidth,
    };
  });
}

/** La bàn hình tròn: kiểm tâm la bàn vẫn chạm trúng la bàn (không bị bảng phân tích che) */
const dialReachable = (page: Page) => page.evaluate(() => {
  const d = document.querySelector('.navdial-mode')!.getBoundingClientRect();
  return !!document.elementFromPoint((d.left + d.right) / 2, (d.top + d.bottom) / 2)?.closest('.navdial');
});

async function openAnalysis(page: Page) {
  await page.goto('/');
  await expect(page.locator('.maplibregl-ctrl-zoom-in')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /Phân tích/ }).first().click();
  await expect(page.locator('.analysis-panel')).toBeVisible();
}

for (const width of [360, 375]) {
  test.describe(`Phân tích – chọn điểm trên điện thoại ${width}px`, () => {
    test.use({ viewport: { width, height: 812 }, hasTouch: true, isMobile: true });

    test('bấm Chọn điểm: pickbar, sheet peek, không đè la bàn / nút nền; chạm bản đồ đặt tâm, bảng mở lại có kết quả', async ({ page }) => {
      await openAnalysis(page);
      await page.getByRole('button', { name: 'Chọn điểm trên bản đồ' }).tap();

      // Đang chọn: chỉ còn thanh nhỏ, sheet thu về peek
      const pickbar = page.locator('.analysis-pickbar');
      await expect(pickbar).toBeVisible();
      await expect(pickbar).toContainText('Chạm lên bản đồ để chọn tâm');
      await expect(page.locator('.analysis-panel')).toHaveClass(/picking/);
      await expect(page.locator('.analysis-panel .analysis-head')).toBeHidden();
      await expect(page.locator('.main')).toHaveClass(/sheet-peek/);
      await page.waitForTimeout(400); // sheet trượt xong (.25s)
      const g = await boxes(page);
      expect(g.panel!.l).toBeGreaterThanOrEqual(0);
      expect(g.panel!.r).toBeLessThanOrEqual(width);
      expect(g.panel!.t).toBeGreaterThanOrEqual(g.topbar!.b);
      expect(g.panel!.b - g.panel!.t, 'thanh chọn điểm quá cao').toBeLessThanOrEqual(60);
      expect(overlap(g.panel, g.dial), 'thanh chọn điểm đè la bàn').toBe(false);
      expect(overlap(g.panel, g.basemaps), 'thanh chọn điểm đè nút nền').toBe(false);
      // Phần bản đồ trống để chạm: từ dưới thanh tới mép sheet ít nhất 60% chiều cao màn hình
      expect(g.sheet!.t - g.panel!.b).toBeGreaterThan(0.6 * 812);

      // Chạm lên bản đồ (giữa vùng trống, tránh la bàn và nút nền)
      const x = Math.round(width * 0.4), y = Math.round((g.panel!.b + Math.min(g.dial!.t, g.basemaps!.t)) / 2);
      await page.touchscreen.tap(x, y);

      // Tâm được đặt, bảng mở lại đầy đủ, có bảng kết quả
      await expect(page.locator('.analysis-panel')).not.toHaveClass(/picking/);
      await expect(pickbar).toHaveCount(0);
      await expect(page.locator('.analysis-panel .analysis-body')).toContainText('Tâm: điểm đã chọn');
      await expect(page.locator('.analysis-table')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.analysis-table tbody tr').first()).toBeVisible();
      const after = await boxes(page);
      expect(after.panel!.l).toBeGreaterThanOrEqual(0);
      expect(after.panel!.r).toBeLessThanOrEqual(width);
      expect(overlap(after.panel, after.dial), `bảng phân tích đè la bàn (nấc ${after.snap})`).toBe(false);
      expect(await dialReachable(page)).toBe(true);
    });

    test('bấm Huỷ trên thanh chọn điểm: thoát chọn điểm, bảng mở lại, chưa có tâm', async ({ page }) => {
      await openAnalysis(page);
      await page.getByRole('button', { name: 'Chọn điểm trên bản đồ' }).tap();
      await expect(page.locator('.analysis-pickbar')).toBeVisible();
      await page.locator('.analysis-pickbar button', { hasText: 'Huỷ' }).tap();
      await expect(page.locator('.analysis-panel')).not.toHaveClass(/picking/);
      await expect(page.locator('.analysis-pickbar')).toHaveCount(0);
      await expect(page.locator('.analysis-panel .analysis-head')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Chọn điểm trên bản đồ' })).toBeVisible();
      await expect(page.locator('.analysis-panel .analysis-body')).not.toContainText('Tâm: điểm đã chọn');
      // Chạm bản đồ sau khi huỷ không đặt tâm
      const g = await boxes(page);
      await page.touchscreen.tap(Math.round(width * 0.4), Math.round((g.map!.t + g.map!.b) / 2 + 40));
      await page.waitForTimeout(600);
      await expect(page.locator('.analysis-panel .analysis-body')).not.toContainText('Tâm: điểm đã chọn');
    });

    for (const snap of ['peek', 'half'] as const) {
      test(`bảng phân tích (không chọn điểm) không đè la bàn / nút nền ở nấc ${snap}`, async ({ page }) => {
        await openAnalysis(page);
        // Đặt nấc sheet bằng thanh kéo: half (mặc định) hoặc kéo xuống peek
        if (snap === 'peek') {
          const hb = (await page.locator('.sheet-handle').boundingBox())!;
          const cdp = await page.context().newCDPSession(page);
          const pt = (yy: number) => [{ x: hb.x + hb.width / 2, y: yy, id: 1 }];
          const y0 = hb.y + hb.height / 2;
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(y0) });
          for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(y0 + 30 * i) });
          await page.waitForTimeout(150);
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(y0 + 300) });
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await cdp.detach();
        }
        await expect(page.locator('.main')).toHaveClass(new RegExp(`sheet-${snap}`));
        await page.waitForTimeout(400);
        const g = await boxes(page);
        expect(g.panel!.l).toBeGreaterThanOrEqual(0);
        expect(g.panel!.r).toBeLessThanOrEqual(width);
        expect(g.panel!.t).toBeGreaterThanOrEqual(g.topbar!.b);
        expect(g.panel!.b, 'bảng phân tích chui xuống dưới sheet').toBeLessThanOrEqual(g.sheet!.t);
        expect(overlap(g.panel, g.dial), `bảng phân tích đè la bàn ${JSON.stringify({ panel: g.panel, dial: g.dial })}`).toBe(false);
        expect(overlap(g.panel, g.basemaps), 'bảng phân tích đè nút nền').toBe(false);
        expect(await dialReachable(page)).toBe(true);
      });
    }
  });
}

test.describe('Phân tích – máy tính', () => {
  test.use({ viewport: { width: 1366, height: 800 } });

  test('chọn điểm: không có thanh nhỏ, bảng giữ nguyên chỗ; bấm bản đồ đặt tâm', async ({ page }) => {
    await openAnalysis(page);
    const before = await page.locator('.analysis-panel').evaluate((e) => { const s = getComputedStyle(e); return { top: s.top, right: s.right }; });
    expect(before).toEqual({ top: '52px', right: '52px' });
    await page.getByRole('button', { name: 'Chọn điểm trên bản đồ' }).click();
    await expect(page.getByRole('button', { name: /Bấm lên bản đồ… \(huỷ\)/ })).toBeVisible();
    // Thanh nhỏ chỉ dành cho điện thoại: có trong DOM nhưng ẩn; tiêu đề và thân bảng vẫn hiện
    await expect(page.locator('.analysis-pickbar')).toBeHidden();
    await expect(page.locator('.analysis-panel .analysis-head')).toBeVisible();
    await expect(page.locator('.analysis-panel .analysis-body')).toBeVisible();
    const during = await page.locator('.analysis-panel').evaluate((e) => { const s = getComputedStyle(e); return { top: s.top, right: s.right, transform: s.transform }; });
    expect(during).toEqual({ top: '52px', right: '52px', transform: 'none' });
    // Bấm bản đồ (nửa trái, tránh bảng) → đặt tâm
    const map = (await page.locator('.map-wrap').boundingBox())!;
    // Bản đồ có thể còn đang bay tới vùng mặc định: cú bấm đầu chỉ dừng hiệu ứng → bấm lại tới khi đặt được tâm
    await expect(async () => {
      await page.mouse.click(map.x + map.width * 0.25, map.y + map.height * 0.5);
      await expect(page.locator('.analysis-panel .analysis-body')).toContainText('Tâm: điểm đã chọn', { timeout: 2_000 });
    }).toPass({ timeout: 15_000 });
    await expect(page.locator('.analysis-table')).toBeVisible({ timeout: 15_000 });
  });
});
