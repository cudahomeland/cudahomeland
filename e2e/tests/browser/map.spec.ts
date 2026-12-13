// Bản đồ trên trình duyệt thật: zoom/kéo liên tục không sinh lỗi 5xx hay lỗi JS;
// proxy /api/v1 trả lỗi JSON gọn gàng (không phải trang lỗi kèm stack trace) khi API mất kết nối.
import { expect, test, type Page, type Response } from '@playwright/test';
import { WEB_DOWN_URL } from '../../env';
import { P, fixtures, login, ok, uniq, type Fixtures } from '../../helpers';

let f: Fixtures;
test.beforeAll(async () => {
  f = fixtures();
  // Một lớp công khai có dữ liệu ở trung tâm dự án pub để bản đồ thật sự tải tile/feature khi zoom vào
  const su = await login(f.users.super.email);
  const lots = Array.from({ length: 64 }, (_, i) => {
    const x = 105.826 + (i % 8) * 0.001, y = 21.021 + Math.floor(i / 8) * 0.001;
    return { type: 'Feature', properties: { ma_lo: `Z-${i}` }, geometry: { type: 'Polygon', coordinates: [[[x, y], [x + 0.0008, y], [x + 0.0008, y + 0.0008], [x, y + 0.0008], [x, y]]] } };
  });
  const l = await ok(su.post(`${P}/admin/projects/${f.projects.pub}/layers`, { data: { title: `Lô zoom ${uniq()}`, layerType: 'geojson', visibility: 'public' } }), 201);
  await ok(su.put(`${P}/admin/layers/${l.id}/features`, { data: { geojson: { type: 'FeatureCollection', features: lots } } }));
  expect((await su.post(`${P}/admin/layers/${l.id}/publish`)).ok()).toBeTruthy();
});

/** Ghi lại lỗi JS và phản hồi API 5xx trên trang. */
function watch(page: Page) {
  const pageErrors: string[] = [];
  const serverErrors: string[] = [];
  const apiCalls: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('response', (r: Response) => {
    const u = new URL(r.url());
    if (!u.pathname.startsWith('/api/v1/')) return;
    apiCalls.push(u.pathname + u.search);
    if (r.status() >= 500) serverErrors.push(`${r.status()} ${u.pathname}${u.search}`);
  });
  return { pageErrors, serverErrors, apiCalls };
}

async function mapCanvas(page: Page) {
  const canvas = page.locator('canvas.maplibregl-canvas').first();
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  const box = (await canvas.boundingBox())!;
  return { canvas, cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
}

test('zoom vào/ra và kéo bản đồ liên tục: không lỗi 5xx, không lỗi JS, có tải lại theo khung nhìn', async ({ page }) => {
  const w = watch(page);
  await page.goto(`/?project=${f.projects.pub}`);
  const { cx, cy } = await mapCanvas(page);
  await page.waitForLoadState('networkidle').catch(() => undefined);
  const before = w.apiCalls.length;
  await page.mouse.move(cx, cy);
  // Cuộn nhanh liên tục (giống người dùng zoom mạnh tay) – request cũ bị huỷ giữa chừng
  for (let i = 0; i < 12; i++) {
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(80);
  }
  await page.waitForTimeout(1500);
  for (let i = 0; i < 4; i++) {
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 150 * (i % 2 ? -1 : 1), cy + 90, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(150);
  }
  for (let i = 0; i < 12; i++) {
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(80);
  }
  await page.waitForTimeout(2000);
  expect(w.serverErrors, 'phản hồi 5xx khi zoom/kéo').toEqual([]);
  expect(w.pageErrors, 'lỗi JS khi zoom/kéo').toEqual([]);
  const after = w.apiCalls.slice(before);
  expect(after.length, 'bản đồ phải gọi API theo khung nhìn mới sau khi zoom').toBeGreaterThan(0);
  expect(after.some((u) => u.includes('bbox='))).toBeTruthy();
});

test('phím +/- và double-click zoom không gây lỗi', async ({ page }) => {
  const w = watch(page);
  await page.goto('/');
  const { canvas, cx, cy } = await mapCanvas(page);
  await canvas.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('Equal');
  await page.mouse.dblclick(cx, cy);
  for (let i = 0; i < 5; i++) await page.keyboard.press('Minus');
  await page.waitForTimeout(1500);
  expect(w.serverErrors).toEqual([]);
  expect(w.pageErrors).toEqual([]);
});

test.describe('API mất kết nối', () => {
  test.skip(!!process.env.E2E_API_URL, 'chỉ chạy khi E2E tự dựng server cục bộ (cần bản web trỏ vào API không tồn tại)');

  test('proxy /api/v1 trả JSON 502/503, không phải trang lỗi kèm stack trace', async ({ request }) => {
    for (const path of ['/projects?bbox=105,20,106,22', '/projects/boundaries?bbox=105,20,106,22&zoom=12', '/properties/map?bbox=105,20,106,22', '/layers/00000000-0000-4000-8000-000000000000/vt/14/13104/7176']) {
      const r = await request.get(`${WEB_DOWN_URL}${P}${path}`);
      const body = await r.text();
      expect([502, 503], `${path} → ${r.status()}`).toContain(r.status());
      expect(r.headers()['content-type'], path).toContain('application/json');
      expect(body, 'không được lộ stack trace').not.toMatch(/at Module|node_modules|\.ts:\d+/);
      expect(JSON.parse(body)).toMatchObject({ statusCode: r.status() });
    }
  });

  test('trang chủ vẫn render (SSR) và bản đồ không văng lỗi JS khi API mất kết nối', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const r = await page.goto(`${WEB_DOWN_URL}/`);
    expect(r!.status()).toBe(200);
    await expect(page.locator('canvas.maplibregl-canvas').first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(2000);
    expect(errors).toEqual([]);
  });
});
