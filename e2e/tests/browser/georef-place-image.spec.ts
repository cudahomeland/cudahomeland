// Căn chỉnh bản vẽ ảnh: "Đặt ảnh lên bản đồ" như mục Cao tầng – kéo ✥ dời, kéo ↻ xoay + phóng, gõ số, làm mờ;
// Áp dụng → 4 điểm khống chế ở 4 góc ảnh, phép đồng dạng (ảnh giữ nguyên hình dạng, không méo).
import { expect, test } from '@playwright/test';
import { P, PNG_1x1, fixtures, login, ok, uniq } from '../../helpers';

const R = 6371008.8;
const dist = (a: number[], b: number[]) => {
  const k = Math.PI / 180, x = (b[0] - a[0]) * k * Math.cos(((a[1] + b[1]) / 2) * k), y = (b[1] - a[1]) * k;
  return Math.hypot(x, y) * R;
};

test('đặt ảnh bằng tay trên bản đồ 2D → 4 điểm góc, phép đồng dạng, đúng bề rộng và góc xoay', async ({ page }) => {
  const f = fixtures();
  const gis = await login(f.users.gis.email);
  const file = await ok(gis.post(`${P}/admin/projects/${f.projects.pub}/files`, {
    multipart: {
      file: { name: `dat-anh-${uniq()}.png`, mimeType: 'image/png', buffer: Buffer.concat([PNG_1x1, Buffer.from(uniq())]) },
      status: 'ready', metadata: JSON.stringify({ kind: 'image', format: 'png', width: 2000, height: 1500, displayWidth: 2000, displayHeight: 1500 }),
      display: { name: 'display.png', mimeType: 'image/png', buffer: PNG_1x1 },
    },
  }), 201);
  const job = await ok(gis.post(`${P}/admin/files/${file.id}/georeference`, { data: { transformType: 'affine' } }), 201);
  // đã có 1 điểm cũ → khi Áp dụng phải hỏi trước khi thay
  await ok(gis.post(`${P}/admin/georeference/${job.id}/control-points`, { data: { points: [{ id: 'A', src: [10, 10], dst: [105.8, 21.0], enabled: true }] } }));
  await page.context().addCookies((await gis.storageState()).cookies);
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`/admin/georeference/${job.id}`);

  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1000); // khung bản đồ ban đầu (theo điểm đã có) đã bay xong
  await page.getByRole('button', { name: '🖼 Đặt ảnh lên bản đồ' }).click();
  await page.waitForTimeout(900); // bay tới khung ảnh
  const bar = page.getByRole('group', { name: 'Đặt ảnh lên bản đồ' });
  await expect(bar).toBeVisible();
  await expect(page.getByRole('button', { name: /Thêm cặp điểm/ })).toBeDisabled();
  // bản đồ 2D: không nghiêng, không xoay
  const move = page.locator('.hr-ov-handle.move');
  const rot = page.locator('.hr-ov-handle.rot');
  await expect(move).toBeVisible();
  await expect(rot).toBeVisible();

  // kéo ✥ → tâm ảnh dời theo
  await expect(rot).toBeInViewport();
  const m0 = (await move.boundingBox())!;
  await page.mouse.move(m0.x + m0.width / 2, m0.y + m0.height / 2);
  await page.mouse.down();
  await page.mouse.move(m0.x + m0.width / 2 - 60, m0.y + m0.height / 2 + 30, { steps: 8 });
  await page.mouse.up();
  const m1 = (await move.boundingBox())!;
  expect(Math.round(m1.x - m0.x)).toBe(-60);
  // kéo ↻ → góc xoay / bề rộng đổi
  const w0 = await bar.getByLabel('Bề rộng ảnh').inputValue();
  const r0 = (await rot.boundingBox())!;
  await page.mouse.move(r0.x + r0.width / 2, r0.y + r0.height / 2);
  await page.mouse.down();
  await page.mouse.move(r0.x + r0.width / 2 - 40, r0.y + r0.height / 2 + 40, { steps: 8 });
  await page.mouse.up();
  await expect(bar.getByLabel('Bề rộng ảnh')).not.toHaveValue(w0);
  await expect(bar.getByLabel('Góc xoay ảnh')).not.toHaveValue('0');

  // gõ số cho chính xác + làm mờ
  await bar.getByLabel('Góc xoay ảnh').fill('30');
  await bar.getByLabel('Bề rộng ảnh').fill('400');
  await bar.getByLabel('Độ đậm ảnh').fill('0.3');
  await expect(bar).toContainText('30%');
  await page.waitForTimeout(800);
  await page.screenshot({ path: 'test-results/georef-place.png' });

  page.once('dialog', (d) => { expect(d.message()).toContain('Thay 1 điểm'); d.accept(); });
  await bar.getByRole('button', { name: 'Áp dụng vị trí' }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByLabel('Phép biến đổi')).toHaveValue('similarity');
  for (const id of ['A', 'B', 'C', 'D']) await expect(page.getByLabel(`Toạ độ bản đồ điểm ${id} (kinh độ, vĩ độ)`)).toBeVisible();
  await expect(page.locator('.result-grid').first()).toContainText(/RMSE\)0(\.0+)? m/);

  // Hoàn tác trả lại điểm cũ, Làm lại đặt lại 4 góc
  await page.getByRole('button', { name: /Hoàn tác/ }).click();
  await expect(page.getByLabel('Toạ độ bản đồ điểm B (kinh độ, vĩ độ)')).toHaveCount(0);
  await page.getByRole('button', { name: /Làm lại/ }).click();
  await expect(page.getByLabel('Toạ độ bản đồ điểm D (kinh độ, vĩ độ)')).toBeVisible();

  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect.poll(async () => (await ok(gis.get(`${P}/admin/georeference/${job.id}`))).job.controlPoints.length, { timeout: 15_000 }).toBe(4);
  const j = (await ok(gis.get(`${P}/admin/georeference/${job.id}`))).job;
  expect(j.transformType).toBe('similarity');
  const [A, B, C, D] = j.controlPoints as { src: number[]; dst: number[] }[];
  expect(A.src).toEqual([0, 0]); expect(C.src).toEqual([2000, 1500]);
  // rộng 400 m, cao 300 m (giữ tỉ lệ ảnh), góc xoay 30° theo chiều kim đồng hồ
  expect(Math.abs(dist(A.dst, B.dst) - 400)).toBeLessThan(1.5);
  expect(Math.abs(dist(B.dst, C.dst) - 300)).toBeLessThan(1.5);
  expect(Math.abs(dist(A.dst, C.dst) - 500)).toBeLessThan(2);
  const k = Math.cos((A.dst[1] * Math.PI) / 180);
  const ang = (Math.atan2(-(B.dst[1] - A.dst[1]), (B.dst[0] - A.dst[0]) * k) * 180) / Math.PI;
  expect(Math.abs(ang - 30)).toBeLessThan(0.3);
  expect(dist(D.dst, A.dst)).toBeGreaterThan(290);

  expect(errors).toEqual([]);
});
