// Căn chỉnh: gõ tay kinh độ, vĩ độ cho điểm khống chế (thay vì chỉ bấm trên bản đồ)
import { expect, test } from '@playwright/test';
import { P, PNG_1x1, fixtures, login, ok, uniq } from '../../helpers';

test('gõ toạ độ bản đồ bằng số cho điểm khống chế', async ({ page }) => {
  const f = fixtures();
  const gis = await login(f.users.gis.email);
  const file = await ok(gis.post(`${P}/admin/projects/${f.projects.pub}/files`, {
    multipart: {
      file: { name: `toa-do-${uniq()}.png`, mimeType: 'image/png', buffer: Buffer.concat([PNG_1x1, Buffer.from(uniq())]) },
      status: 'ready', metadata: JSON.stringify({ kind: 'image', format: 'png', width: 2000, height: 1500, displayWidth: 2000, displayHeight: 1500 }),
      display: { name: 'display.png', mimeType: 'image/png', buffer: PNG_1x1 },
    },
  }), 201);
  const job = await ok(gis.post(`${P}/admin/files/${file.id}/georeference`, { data: { transformType: 'affine' } }), 201);
  const pts = [[0, 0, 105.825, 21.0285], [2000, 0, 105.835, 21.0285], [2000, 1500, 105.835, 21.0215]];
  await ok(gis.post(`${P}/admin/georeference/${job.id}/control-points`, {
    data: { points: pts.map(([x, y, lng, lat], i) => ({ id: String.fromCharCode(65 + i), src: [x, y], dst: [lng, lat], enabled: true })) },
  }));
  await page.context().addCookies((await gis.storageState()).cookies);
  await page.goto(`/admin/georeference/${job.id}`);
  const a = page.getByLabel('Toạ độ bản đồ điểm A (kinh độ, vĩ độ)');
  await expect(a).toHaveValue('105.8250000, 21.0285000');

  // kinh, vĩ như bảng
  await a.fill('105.8573488, 20.8893535');
  await a.press('Enter');
  await expect(a).toHaveValue('105.8573488, 20.8893535');
  // dán từ Google Maps (vĩ, kinh)
  const b = page.getByLabel('Toạ độ bản đồ điểm B (kinh độ, vĩ độ)');
  await b.fill('20.8374292, 105.8105821');
  await b.press('Tab');
  await expect(b).toHaveValue('105.8105821, 20.8374292');
  // độ phút giây kiểu Google Maps
  const c = page.getByLabel('Toạ độ bản đồ điểm C (kinh độ, vĩ độ)');
  await c.fill(`20°48'14.4"N 105°48'20.6"E`);
  await c.press('Enter');
  await expect(c).toHaveValue('105.8057222, 20.8040000');
  // sai → báo lỗi, không đổi
  await a.fill('abc');
  await a.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'Toạ độ không đúng' })).toBeVisible();
  await a.press('Escape');
  await expect(a).toHaveValue('105.8573488, 20.8893535');
  // Hoàn tác trả lại giá trị cũ của C
  await page.getByRole('button', { name: /Hoàn tác/ }).click();
  await expect(c).toHaveValue('105.8350000, 21.0215000');
  await page.getByRole('button', { name: /Làm lại/ }).click();

  // lưu nháp → máy chủ giữ đúng số đã gõ
  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect.poll(async () => {
    const j = await ok(gis.get(`${P}/admin/georeference/${job.id}`));
    return JSON.stringify((j.job ?? j).controlPoints.map((p: { dst: number[] }) => p.dst));
  }, { timeout: 15_000 }).toBe(JSON.stringify([[105.8573488, 20.8893535], [105.8105821, 20.8374292], [105.80572222222222, 20.804]]));
});
