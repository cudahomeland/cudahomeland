// Nút định vị trên điện thoại: luôn bấm được; cho phép vị trí → chấm xanh + bản đồ bay tới; bị chặn → hiện hướng dẫn bật lại.
import { expect, test } from '@playwright/test';

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const HERE = { latitude: 20.9555, longitude: 105.7801 }; // gần KĐT Thanh Hà

for (const path of ['/', '/cao-tang']) {
  test(`định vị (${path}): cho phép → chấm vị trí, bản đồ tới đúng chỗ`, async ({ browser }) => {
    const ctx = await browser.newContext({ ...PHONE, baseURL: test.info().project.use.baseURL, geolocation: HERE, permissions: ['geolocation'] });
    const page = await ctx.newPage();
    await page.goto(path);
    const btn = page.getByRole('button', { name: 'Vị trí của tôi' });
    await expect(btn).toBeEnabled();
    await btn.click();
    await expect(page.locator('.locate-dot')).toBeVisible();
    // chấm vị trí nằm trong phần bản đồ đang thấy (không bị bảng dưới che)
    await page.waitForTimeout(1600);
    const dot = (await page.locator('.locate-dot').boundingBox())!;
    const map = (await page.locator('.maplibregl-map').first().boundingBox())!;
    expect(dot.y).toBeGreaterThan(map.y);
    expect(dot.y + dot.height).toBeLessThan(map.y + map.height);
    await expect(page.locator('.locate-tip')).toHaveCount(0);
    await page.screenshot({ path: `test-results/locate-ok${path === '/' ? '-home' : '-caotang'}.png` });
    await ctx.close();
  });
}

test('định vị bị chặn → nút vẫn bấm được, hiện hướng dẫn bật quyền vị trí; bấm lại vẫn hỏi', async ({ browser }) => {
  const ctx = await browser.newContext({ ...PHONE, baseURL: test.info().project.use.baseURL, geolocation: HERE });
  await ctx.addInitScript(() => {
    // giả lập người dùng đã từ chối quyền vị trí
    navigator.geolocation.getCurrentPosition = (_ok, err) => setTimeout(() => err?.({ code: 1, message: 'denied', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError), 50);
  });
  const page = await ctx.newPage();
  await page.goto('/');
  const btn = page.getByRole('button', { name: 'Vị trí của tôi' });
  await btn.click();
  const tip = page.locator('.locate-tip');
  await expect(tip).toContainText('chưa cho phép vị trí');
  await page.screenshot({ path: 'test-results/locate-denied.png' });
  await tip.getByRole('button', { name: 'Đóng' }).click();
  await expect(tip).toHaveCount(0);
  await expect(btn).toBeEnabled();
  await btn.click();
  await expect(tip).toBeVisible();
  await ctx.close();
});
