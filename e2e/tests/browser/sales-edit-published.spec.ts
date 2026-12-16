// Kinh doanh (SALES) sửa tin của mình đang công bố → tin tạm ẩn, về "Chờ duyệt" → Super Admin công bố lại.
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, PDF, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();

async function published(code: string) {
  const sales = await login(f.users.sales.email, API_URL);
  const sup = await login(f.users.super.email, API_URL);
  const p = await ok(sales.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code, title: `Tin ${code}`, location: [105.83, 21.025], price: 3e9, visibility: 'public' } }), 201);
  await ok(sup.post(`${P}/admin/properties/${p.id}/publish`));
  return { sales, sup, id: p.id as string };
}
const status = async (a: Awaited<ReturnType<typeof login>>, id: string) => (await ok(a.get(`${P}/admin/properties/${id}`))).status;

test('API: SALES sửa thông tin / ảnh tin đang công bố → Chờ duyệt, ẩn công khai; đổi trạng thái bán thì không; Super Admin công bố lại', async ({ request }) => {
  const { sales, sup, id } = await published(uniq('KD-'));
  expect((await request.get(`${API_URL}${P}/properties/${id}`)).status()).toBe(200);

  // chỉ đổi trạng thái bán → vẫn công bố
  await ok(sales.patch(`${P}/admin/properties/${id}`, { data: { saleStatus: 'reserved' } }));
  expect(await status(sales, id)).toBe('published');

  // sửa giá → Chờ duyệt, trang công khai không còn
  const r = await ok(sales.patch(`${P}/admin/properties/${id}`, { data: { price: 3.2e9 } }));
  expect(r.status).toBe('review');
  expect(r.price).toBe(3.2e9);
  expect((await request.get(`${API_URL}${P}/properties/${id}`)).status()).toBe(404);
  // SALES không tự công bố được
  await ok(sales.post(`${P}/admin/properties/${id}/publish`), 403);
  // Super Admin duyệt → công bố lại với giá mới
  await ok(sup.post(`${P}/admin/properties/${id}/publish`));
  expect((await ok(request.get(`${API_URL}${P}/properties/${id}`))).price).toBe(3.2e9);

  // thêm tài liệu/ảnh khi đang công bố → cũng về Chờ duyệt
  await ok(sales.post(`${P}/admin/properties/${id}/media`, { multipart: { file: { name: 'phap-ly.pdf', mimeType: 'application/pdf', buffer: PDF } } }), 201);
  expect(await status(sales, id)).toBe('review');
  const hist = (await ok(sup.get(`${P}/admin/properties/${id}`))).history as { field: string; newValue: string }[];
  expect(hist.some((h) => h.field === 'status' && h.newValue === 'review')).toBe(true);

  // Super Admin / Admin sửa tin đang công bố → vẫn công bố
  await ok(sup.post(`${P}/admin/properties/${id}/publish`));
  await ok(sup.patch(`${P}/admin/properties/${id}`, { data: { price: 3.3e9 } }));
  expect(await status(sup, id)).toBe('published');

  // SALES khác không sửa được tin không phải của mình
  const sales2 = await login(f.users.sales2.email, API_URL);
  expect([403, 404]).toContain((await sales2.patch(`${P}/admin/properties/${id}`, { data: { price: 1 } })).status());
});

test('giao diện: SALES thấy cảnh báo, sửa được tin đang công bố, lưu xong báo chờ duyệt', async ({ page }) => {
  const code = uniq('KDUI-');
  const { sales, id } = await published(code);
  await page.context().addCookies((await sales.storageState()).cookies);
  await page.goto(`/admin/properties/${id}`);
  await expect(page.getByText(/Tin đang công bố\. Nếu bạn sửa thông tin/)).toBeVisible();
  const title = page.getByLabel('Tên hiển thị');
  await expect(title).toBeEnabled();
  await title.fill(`Tin ${code} (đã sửa)`);
  await page.getByRole('button', { name: 'Lưu thay đổi' }).click();
  await expect(page.getByText(/chuyển về "Chờ duyệt" và tạm ẩn khỏi website/)).toBeVisible();
  await expect(page.getByText(/Tin đang chờ Super Admin duyệt/)).toBeVisible();
  expect(await status(sales, id)).toBe('review');
});
