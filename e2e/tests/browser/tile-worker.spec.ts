// Dựng tile lớp ảnh quy hoạch trong Web Worker: trước đây vẽ + nén WebP hàng nghìn ô trên luồng chính
// → Chrome báo "Trang không phản hồi" ở trang quản trị (nhất là khi đang xử lý bản vẽ tải lên cùng lúc).
import { deflateSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login } from '../../helpers';
import { createImageLayer, tileOf } from '../image-layer';
import { noisyPdf } from '../pdf-fixtures';

/** PNG RGB nhiễu W×H (khớp kích thước khai báo trong createImageLayer). */
function noisyPng(w: number, h: number): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  let s = 987654321;
  for (let y = 0; y < h; y++) {
    const o = y * (w * 3 + 1);
    for (let i = 1; i <= w * 3; i++) { s = (s * 1664525 + 1013904223) >>> 0; raw[o + i] = s >>> 24; }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

test('tab quản trị dựng tile trong Web Worker, trang vẫn phản hồi, tile có trên máy chủ', async ({ page }) => {
  test.setTimeout(180_000);
  const f = fixtures();
  const layer = await createImageLayer(f, 'private', noisyPng(2000, 1500));
  const admin = await login(f.users.admin.email, API_URL);
  await page.context().addCookies((await admin.storageState()).cookies);

  const workers: string[] = [];
  page.on('worker', (w) => workers.push(w.url()));
  await page.goto(`/admin/projects/${layer.projectId}`);
  // Đo khoảng dừng lớn nhất của luồng chính trong lúc dựng tile
  await page.evaluate(() => {
    const w = window as unknown as { __gap: number };
    w.__gap = 0;
    const built: string[] = ((window as unknown as { __built: string[] }).__built = []);
    window.addEventListener('vreg:tiles-built', (e) => built.push((e as CustomEvent<{ layerId: string }>).detail.layerId));
    const errs: string[] = ((window as unknown as { __errs: string[] }).__errs = []);
    const origWarn = console.warn;
    console.warn = (...a: unknown[]) => { errs.push(a.map(String).join(' ')); origWarn(...a); };
    let last = performance.now();
    setInterval(() => { const n = performance.now(); w.__gap = Math.max(w.__gap, n - last); last = n; }, 50);
  });
  await page.waitForFunction((id) => (window as unknown as { __built?: string[] }).__built?.includes(id), layer.layerId, { timeout: 150_000 });

  expect(workers.some((u) => u.includes('tiles.worker')), `worker: ${workers.join(', ')}`).toBe(true);
  const gap = await page.evaluate(() => (window as unknown as { __gap: number }).__gap);
  expect(gap, `luồng chính bị chặn ${Math.round(gap)} ms`).toBeLessThan(1500);

  const t = tileOf(105.83, 21.025, 16);
  const r = await admin.get(`${P}/layers/${layer.layerId}/tiles/${t.z}/${t.x}/${t.y}?v=${layer.clipKey}`);
  expect(r.status()).toBe(200);
  expect(r.headers()['content-type']).toBe('image/webp');
  await admin.dispose();
});

test('đang dựng tile mà tải bản vẽ lên: dựng tile tạm dừng, tải xong thì dựng tiếp', async ({ page }) => {
  test.setTimeout(300_000);
  const f = fixtures();
  const layer = await createImageLayer(f, 'private', noisyPng(2000, 1500));
  const admin = await login(f.users.admin.email, API_URL);
  await page.context().addCookies((await admin.storageState()).cookies);

  // Mốc thời gian: các lượt gửi tile, lúc bắt đầu/kết thúc tải bản vẽ
  const tilePosts: number[] = [];
  let uploadSent = 0;
  page.on('request', (r) => {
    if (r.method() !== 'POST') return;
    if (/\/admin\/layers\/[^/]+\/tiles$/.test(r.url())) tilePosts.push(Date.now());
    if (/\/admin\/projects\/[^/]+\/files$/.test(r.url())) uploadSent = Date.now();
  });
  const workerUp = new Promise<void>((ok) => page.on('worker', (w) => { if (w.url().includes('tiles.worker')) ok(); }));
  await page.goto(`/admin/projects/${layer.projectId}`);
  await page.evaluate(() => {
    const b: string[] = ((window as unknown as { __built: string[] }).__built = []);
    window.addEventListener('vreg:tiles-built', (e) => b.push((e as CustomEvent<{ layerId: string }>).detail.layerId));
  });
  await workerUp;

  const picked = Date.now();
  const input = page.locator('input[type=file][accept*=".pdf"]').first();
  await input.setInputFiles({ name: 'ban-ve-khi-dung-tile.pdf', mimeType: 'application/pdf', buffer: noisyPdf(2400, 1800) });
  await expect(page.getByText(/Đã tải lên "ban-ve-khi-dung-tile\.pdf"/)).toBeVisible({ timeout: 200_000 });
  const uploaded = Date.now();

  // Từ lúc chọn file (+1 s cho lượt gửi đang dở) tới khi gửi bản vẽ: không gửi thêm tile nào
  const during = tilePosts.filter((t) => t > picked + 1000 && t < uploadSent);
  expect(uploadSent).toBeGreaterThan(picked);
  expect(during, 'dựng tile phải tạm dừng khi đang xử lý bản vẽ tải lên').toEqual([]);

  // Sau khi tải xong, lớp ảnh vẫn được dựng tiếp tới khi xong
  await page.waitForFunction((id) => (window as unknown as { __built: string[] }).__built.includes(id), layer.layerId, { timeout: 120_000 });
  expect(tilePosts.some((t) => t >= uploaded)).toBe(true);
  await admin.dispose();
});
