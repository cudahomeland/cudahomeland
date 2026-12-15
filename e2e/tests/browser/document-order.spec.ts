// Kho tài liệu: quản trị tự sắp thứ tự (nút ↑ ↓ ⤒, kéo thả) → trang công khai hiển thị đúng thứ tự đó.
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, PDF, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();

async function makeDocs(admin: Awaited<ReturnType<typeof login>>, tag: string, names: string[]) {
  const ids: Record<string, string> = {};
  for (const n of names) {
    const d = await ok(admin.post(`${P}/admin/documents`, { data: { title: `${tag} ${n}`, projectIds: [f.projects.pub] } }), 201);
    await ok(admin.post(`${P}/admin/documents/${d.id}/file`, { multipart: { file: { name: `${n}.pdf`, mimeType: 'application/pdf', buffer: PDF } } }), 201);
    await ok(admin.post(`${P}/admin/documents/${d.id}/publish`));
    ids[n] = d.id;
  }
  return ids;
}
const order = async (a: Awaited<ReturnType<typeof login>>, path: string, tag: string) =>
  ((await ok(a.get(`${P}${path}?q=${encodeURIComponent(tag)}&limit=50`))).items as { title: string }[]).map((d) => d.title.replace(`${tag} `, ''));

test('API: đổi thứ tự (lên đầu / trước / sau), công khai + quản trị cùng thứ tự; tài liệu mới lên đầu; SALES bị chặn', async () => {
  const admin = await login(f.users.admin.email, API_URL);
  const tag = uniq('THUTU');
  const ids = await makeDocs(admin, tag, ['A', 'B', 'C']);
  expect(await order(admin, '/documents', tag)).toEqual(['C', 'B', 'A']); // mới trước

  await ok(admin.post(`${P}/admin/documents/${ids.A}/move`, { data: { position: 'top' } }));
  expect(await order(admin, '/documents', tag)).toEqual(['A', 'C', 'B']);
  await ok(admin.post(`${P}/admin/documents/${ids.C}/move`, { data: { afterId: ids.B } }));
  expect(await order(admin, '/documents', tag)).toEqual(['A', 'B', 'C']);
  await ok(admin.post(`${P}/admin/documents/${ids.B}/move`, { data: { beforeId: ids.A } }));
  expect(await order(admin, '/documents', tag)).toEqual(['B', 'A', 'C']);
  expect(await order(admin, '/admin/documents', tag)).toEqual(['B', 'A', 'C']);

  const d = await makeDocs(admin, tag, ['D']);
  expect(await order(admin, '/documents', tag)).toEqual(['D', 'B', 'A', 'C']);
  // số thứ tự: C lên số 1 (đầu kho) → đứng đầu nhóm
  await ok(admin.post(`${P}/admin/documents/${ids.C}/move`, { data: { position: 1 } }));
  expect(await order(admin, '/documents', tag)).toEqual(['C', 'D', 'B', 'A']);
  // số rất lớn → xuống cuối kho
  await ok(admin.post(`${P}/admin/documents/${ids.C}/move`, { data: { position: 99999 } }));
  expect(await order(admin, '/documents', tag)).toEqual(['D', 'B', 'A', 'C']);

  await ok(admin.post(`${P}/admin/documents/${d.D}/move`, { data: {} }), 400);
  await ok(admin.post(`${P}/admin/documents/${d.D}/move`, { data: { position: 0 } }), 400);
  await ok(admin.post(`${P}/admin/documents/${d.D}/move`, { data: { beforeId: '00000000-0000-4000-8000-000000000000' } }), 400);
  const sales = await login(f.users.sales.email, API_URL);
  await ok(sales.post(`${P}/admin/documents/${ids.A}/move`, { data: { position: 'top' } }), 403);
});

test('giao diện: nút ↓, ⤒ và kéo thả đổi thứ tự; trang /tai-lieu hiện đúng thứ tự', async ({ page }) => {
  const admin = await login(f.users.admin.email, API_URL);
  await page.context().addCookies((await admin.storageState()).cookies);
  const tag = uniq('KEO');
  await makeDocs(admin, tag, ['A', 'B', 'C']); // hiển thị: C, B, A
  await page.goto('/admin/documents');
  await page.getByPlaceholder(/Tìm theo tên tài liệu/).fill(tag);
  const titles = () => page.locator('table.listing tbody tr td:nth-child(3) b').allTextContents();
  await expect.poll(titles).toEqual([`${tag} C`, `${tag} B`, `${tag} A`]);

  await page.getByRole('button', { name: `Đưa "${tag} C" xuống` }).click();
  await expect.poll(titles).toEqual([`${tag} B`, `${tag} C`, `${tag} A`]);
  await page.getByRole('button', { name: `Đưa "${tag} A" lên đầu` }).click();
  await expect.poll(titles).toEqual([`${tag} A`, `${tag} B`, `${tag} C`]);

  // chờ lượt lưu trước xong (trong lúc lưu tạm khoá kéo/nút)
  await expect(page.getByRole('button', { name: `Đưa "${tag} A" xuống` })).toBeEnabled();
  // kéo C lên trên A
  const rows = page.locator('table.listing tbody tr');
  const from = (await rows.nth(2).locator('.drag-handle').boundingBox())!;
  const to = (await rows.nth(0).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y - 10, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect.poll(titles).toEqual([`${tag} C`, `${tag} A`, `${tag} B`]);
  await expect(page).toHaveURL(/\/admin\/documents$/); // bấm nút / kéo không mở trang sửa
  await expect(page.getByRole('button', { name: `Đưa "${tag} A" xuống` })).toBeEnabled(); // đã lưu + tải lại

  expect(await order(admin, '/documents', tag)).toEqual(['C', 'A', 'B']);

  // gõ số thứ tự: B (đang ở vị trí thứ 3 trong kết quả lọc) → vị trí của C
  const posC = await page.getByLabel(`Số thứ tự của "${tag} C"`).inputValue();
  const posB = page.getByLabel(`Số thứ tự của "${tag} B"`);
  await posB.fill(posC);
  await posB.press('Enter');
  await expect.poll(titles).toEqual([`${tag} B`, `${tag} C`, `${tag} A`]);
  expect(await order(admin, '/documents', tag)).toEqual(['B', 'C', 'A']);
  // ô số hiện vị trí trong toàn kho (đang lọc vẫn đúng số): B đúng bằng số cũ của C, C ngay sau
  await expect(posB).toHaveValue(posC);
  await expect(page.getByLabel(`Số thứ tự của "${tag} C"`)).toHaveValue(String(Number(posC) + 1));
  await page.goto(`/tai-lieu?q=${encodeURIComponent(tag)}`);
  const pub = await page.getByText(new RegExp(`${tag} [ABC]`)).allTextContents();
  expect(pub.map((t) => t.trim().replace(`${tag} `, '')).filter((t) => /^[ABC]$/.test(t)).slice(0, 3)).toEqual(['B', 'C', 'A']);
});
