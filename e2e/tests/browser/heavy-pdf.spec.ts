// Bản vẽ PDF quá nặng (nét vẽ vài trăm MB, vd QH04-QHSDD-A0FIT 370 MB): trước đây trình duyệt dựng hàng giờ không xong
// (pdf.js hết bộ nhớ, chết lặng lẽ). Nay đo độ nặng trước (đã đọc X / Y) → báo ngay lý do + cách làm, không gửi file lên.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login, ok } from '../../helpers';
import { vectorPdf } from '../pdf-fixtures';

test('PDF nét vẽ quá nặng: báo ngay, không gửi file lên máy chủ', async ({ page }) => {
  test.setTimeout(180_000);
  const f = fixtures();
  const admin = await login(f.users.admin.email, API_URL);
  await page.context().addCookies((await admin.storageState()).cookies);
  const file = path.join(os.tmpdir(), `qua-nang-${Date.now()}.pdf`);
  fs.writeFileSync(file, vectorPdf(90));
  const sent: string[] = [];
  page.on('request', (r) => { if (/\/admin\/projects\/[^/]+\/files/.test(r.url()) && r.method() !== 'GET') sent.push(r.url()); });

  await page.goto(`/admin/projects/${f.projects.pub}`);
  const t0 = Date.now();
  await page.locator('input[type=file][accept*=".pdf"]').first().setInputFiles(file);
  const err = page.locator('.alert.error');
  await expect(err).toContainText('Bản vẽ PDF quá lớn để dựng trên trình duyệt', { timeout: 60_000 });
  await expect(err).toContainText(/nét vẽ nặng 9\d MB/);
  await expect(err).toContainText('PNG/JPG');
  expect(Date.now() - t0).toBeLessThan(60_000); // vài giây, không phải hàng giờ
  await expect(page.locator('.drawing-upload')).toHaveCount(0);
  expect(sent).toEqual([]);
  await expect(page.getByRole('button', { name: /Tải bản vẽ/ })).toBeEnabled();
  const files: Array<{ originalName: string }> = await ok(admin.get(`${P}/admin/projects/${f.projects.pub}/files`));
  expect(files.some((x) => x.originalName === path.basename(file))).toBe(false);
  fs.rmSync(file, { force: true });
  await admin.dispose();
});

test('PDF nét vẽ vừa: hiện đã đọc / tổng, thời gian dự kiến dựng, rồi xong', async ({ page }) => {
  test.setTimeout(240_000);
  const f = fixtures();
  const admin = await login(f.users.admin.email, API_URL);
  await page.context().addCookies((await admin.storageState()).cookies);
  const name = `net-ve-${Date.now()}.pdf`;
  await page.goto(`/admin/projects/${f.projects.pub}`);
  const panel = page.locator('.drawing-upload');
  // ghi lại mọi trạng thái bảng tiến độ (các bước có thể qua nhanh)
  await page.evaluate(() => {
    const w = window as unknown as { __seen: string[] };
    w.__seen = [];
    new MutationObserver(() => { const p = document.querySelector('.drawing-upload'); if (p) w.__seen.push((p as HTMLElement).innerText); })
      .observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await page.locator('input[type=file][accept*=".pdf"]').first().setInputFiles({ name, mimeType: 'application/pdf', buffer: vectorPdf(2) });
  await expect(page.getByText(new RegExp(`Đã tải lên "${name.replace('.', '\\.')}"`))).toBeVisible({ timeout: 200_000 });
  await expect(panel).toHaveCount(0);
  // bản vẽ nhẹ dựng nhanh → kiểm tra các trạng thái bảng tiến độ đã hiện, sau khi xong
  const seen = (await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen)).join('\n');
  expect(seen).toMatch(/Đang đo độ nặng bản vẽ PDF/);
  expect(seen).toMatch(/Đã đọc [\d,.]+ (B|KB|MB) \/ [\d,.]+ MB/);
  expect(seen).toMatch(/Đang dựng trang 1 của file PDF \(nét vẽ 2 MB\)/);
  expect(seen).toMatch(/Dự kiến dựng xong trong khoảng 38 giây/);
  expect(seen).toMatch(/còn khoảng \d+ giây/);
  expect(seen).toMatch(/\d+%/);
  const files: Array<{ originalName: string; status: string }> = await ok(admin.get(`${P}/admin/projects/${f.projects.pub}/files`));
  expect(files.find((x) => x.originalName === name)?.status).toBe('ready');
  await admin.dispose();
});
