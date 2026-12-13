// Đổi lớp nền Vệ tinh ↔ Bản đồ: Bản đồ dùng vector OpenFreeMap, không lỗi MapLibre (style sai, ô lỗi).
// (Lỗi cũ: bản đồ đường dùng tile.openstreetmap.org – DNS nhà mạng VN không phân giải được → bản đồ trắng.)
import { expect, test, type Page } from '@playwright/test';

const VECTOR_TILE = /tiles\.openfreemap\.org\/planet\/.+\.pbf/;
const EXTERNAL = /openfreemap\.org|arcgisonline\.com|openstreetmap\.org/;

function watch(page: Page) {
  const hosts = new Set<string>();
  const vectorOk: string[] = [];
  const failed: string[] = [];
  const errors: string[] = [];
  page.on('request', (r) => hosts.add(new URL(r.url()).host));
  page.on('response', (r) => {
    if (!EXTERNAL.test(r.url())) return;
    if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`);
    else if (VECTOR_TILE.test(r.url())) vectorOk.push(r.url());
  });
  page.on('requestfailed', (r) => { if (EXTERNAL.test(r.url()) && r.failure()?.errorText !== 'net::ERR_ABORTED') failed.push(`${r.failure()?.errorText} ${r.url()}`); });
  // lỗi style MapLibre (thuộc tính/biểu thức sai) và lỗi tải ô đều ra console.error
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => errors.push(e.message));
  return { hosts, vectorOk, failed, errors };
}

async function open(page: Page) {
  await page.goto('/');
  await expect(page.locator('canvas.maplibregl-canvas').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(2000);
}

test('chế độ Bản đồ: vẽ từ vector OpenFreeMap, không gọi tile.openstreetmap.org / ô ảnh raster', async ({ page }) => {
  test.skip(!!process.env.E2E_OFFLINE, 'cần Internet để tải bản đồ nền');
  const w = watch(page);
  await open(page);
  await page.getByRole('button', { name: /^Bản đồ$/ }).first().click();
  await page.waitForTimeout(3000);
  expect([...w.hosts]).not.toContain('tile.openstreetmap.org');
  expect([...w.hosts].filter((h) => h.includes('openfreemap'))).not.toHaveLength(0);
  // các lớp street-* đang hiện, ảnh vệ tinh ẩn
  const vis = await page.evaluate(() => {
    const m = (window as unknown as { __map?: { getLayoutProperty(id: string, p: string): string } }).__map;
    return m ? { road: m.getLayoutProperty('street-road', 'visibility'), sat: m.getLayoutProperty('base-satellite', 'visibility') } : null;
  });
  if (vis) expect(vis).toEqual({ road: 'visible', sat: 'none' });
  expect(w.failed, 'ô bản đồ lỗi').toEqual([]);
  expect(w.errors, 'lỗi MapLibre/JS').toEqual([]);
});

test('Vệ tinh → Bản đồ → Vệ tinh → Bản đồ liên tục: không lỗi', async ({ page }) => {
  test.skip(!!process.env.E2E_OFFLINE, 'cần Internet để tải bản đồ nền');
  const w = watch(page);
  await open(page);
  for (const name of [/^Bản đồ$/, /^Vệ tinh$/, /^Bản đồ$/, /^Vệ tinh$/, /^Bản đồ$/]) {
    await page.getByRole('button', { name }).first().click();
    await page.waitForTimeout(800);
  }
  await page.waitForTimeout(2000);
  expect(w.failed).toEqual([]);
  expect(w.errors).toEqual([]);
});
