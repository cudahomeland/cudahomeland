// Tải nhiều ảnh sản phẩm: bảng tiến độ cho biết đang tải tấm thứ mấy / tổng, dung lượng, tốc độ, thời gian còn lại;
// gửi song song 3 file một lúc; từng file có trạng thái riêng (xong / lỗi); ảnh xong tấm nào hiện ngay tấm đó.
import { deflateSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();

/** PNG nhiễu w×h (nén kém → file đủ lớn để thấy tiến độ). */
function noisyPng(w: number, h: number, seed: number): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  let s = seed;
  for (let y = 0; y < h; y++) for (let i = 1; i <= w * 3; i++) { s = (s * 1664525 + 1013904223) >>> 0; raw[y * (w * 3 + 1) + i] = s >>> 24; }
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t: string, d: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t, 'latin1'), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

test('tải 3 ảnh + 1 file hỏng: thấy 1/4…, %, tốc độ, còn bao lâu; xong 3/4, 1 lỗi; số ảnh tăng dần', async ({ page }) => {
  test.setTimeout(240_000);
  const admin = await login(f.users.admin.email, API_URL);
  await page.context().addCookies((await admin.storageState()).cookies);
  const p = await ok(admin.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code: uniq('UPL-'), location: [105.83, 21.025] } }), 201);
  await page.goto(`/admin/properties/${p.id}`);
  await expect(page.getByRole('heading', { name: 'Ảnh và tài liệu (0)' })).toBeVisible();

  // Mạng tải lên chậm (~2 MB/s) để thấy tiến độ
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 20, downloadThroughput: 50e6, uploadThroughput: 2e6 });

  const files = [0, 1, 2].map((i) => ({ name: `anh-${i + 1}.png`, mimeType: 'image/png', buffer: noisyPng(1200, 900, 77 + i) }));
  files.splice(1, 0, { name: 'hong.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('khong phai anh') });
  await page.locator('input[type=file][accept*=".webp"]').setInputFiles(files);

  const panel = page.locator('.upload-panel');
  await expect(panel.getByText(/Đang tải \d\/4 file/)).toBeVisible();
  await expect(panel.getByText(/\d+(\.\d)? (KB|MB)\/s/)).toBeVisible({ timeout: 30_000 });
  await expect(panel.getByText(/còn khoảng/)).toBeVisible();
  // gửi song song: nhiều file cùng đang tải một lúc
  await expect.poll(() => panel.locator('.upload-item.uploading').count(), { timeout: 30_000 }).toBeGreaterThan(1);
  // ảnh xong tấm nào hiện tấm đó, không chờ cả lượt
  await expect(page.getByRole('heading', { name: /Ảnh và tài liệu \([1-3]\)/ })).toBeVisible({ timeout: 60_000 });

  await expect(panel.getByText('Đã tải xong 3/4 file')).toBeVisible({ timeout: 120_000 });
  await expect(panel.getByText('1 lỗi')).toBeVisible();
  await expect(panel.locator('.upload-item.done')).toHaveCount(3);
  await expect(panel.locator('.upload-item.error')).toContainText('hong.jpg');
  expect(await panel.locator('.upload-item.error').textContent()).not.toMatch(/Không đọc được ảnh.*Không đọc được ảnh/);
  await expect(page.getByRole('heading', { name: 'Ảnh và tài liệu (3)' })).toBeVisible();
  const w = await panel.locator('.upload-bar i').evaluate((el) => (el as HTMLElement).style.width);
  expect(w).toBe('100%');
  // gửi cùng lúc vẫn chỉ có đúng 1 ảnh bìa
  const media = (await ok(admin.get(`${P}/admin/properties/${p.id}`))).media as { isCover: boolean }[];
  expect(media.filter((m) => m.isCover)).toHaveLength(1);
  await panel.getByRole('button', { name: 'Đóng' }).click();
  await expect(panel).toHaveCount(0);
});

test('ảnh gốc lớn được nén còn ≤ 2560 px JPEG trước khi gửi; ảnh nhỏ giữ nguyên', async ({ page }) => {
  test.setTimeout(180_000);
  const admin = await login(f.users.admin.email, API_URL);
  await page.context().addCookies((await admin.storageState()).cookies);
  const p = await ok(admin.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code: uniq('NEN-'), location: [105.83, 21.025] } }), 201);
  await page.goto(`/admin/properties/${p.id}`);
  const big = noisyPng(3200, 1200, 5);
  const small = noisyPng(800, 600, 6);
  await page.locator('input[type=file][accept*=".webp"]').setInputFiles([
    { name: 'mat-bang-lon.png', mimeType: 'image/png', buffer: big },
    { name: 'anh-nho.png', mimeType: 'image/png', buffer: small },
  ]);
  await expect(page.locator('.upload-panel').getByText('Đã tải xong 2/2 file')).toBeVisible({ timeout: 120_000 });
  const media = (await ok(admin.get(`${P}/admin/properties/${p.id}`))).media as { originalName: string; mimeType: string; sizeBytes: number; width: number; height: number }[];
  const b = media.find((m) => m.originalName.startsWith('mat-bang-lon'))!;
  expect(b).toMatchObject({ originalName: 'mat-bang-lon.jpg', mimeType: 'image/jpeg', width: 2560, height: 960 });
  expect(b.sizeBytes).toBeLessThan(big.length / 2);
  expect(media.find((m) => m.originalName === 'anh-nho.png')).toMatchObject({ mimeType: 'image/png', sizeBytes: small.length, width: 800 });
});
