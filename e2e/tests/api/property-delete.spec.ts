// Xoá hẳn sản phẩm (ADMIN/SUPER_ADMIN): từng cái (DELETE /admin/properties/:id) hoặc hàng loạt (bulk action "delete").
// Ảnh, lịch sử bị xoá theo; mã sản phẩm dùng lại được; SALES/GIS không xoá được tin của người khác nhưng xoá được tin
// do chính mình đăng; nhật ký ghi lại.
import { expect, test } from '@playwright/test';
import { P, PNG_1x1, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();

async function makeProperty(admin: Awaited<ReturnType<typeof login>>, code = uniq('DEL-')) {
  const p = await ok(admin.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code, location: [105.83, 21.025], price: 2e9, areaM2: 90 } }), 201);
  const m = await ok(admin.post(`${P}/admin/properties/${p.id}/media`, {
    multipart: {
      file: { name: 'anh.png', mimeType: 'image/png', buffer: PNG_1x1 },
      display: { name: 'display.png', mimeType: 'image/png', buffer: PNG_1x1 },
      thumb: { name: 'thumb.png', mimeType: 'image/png', buffer: PNG_1x1 },
      width: '1', height: '1',
    },
  }), 201);
  await ok(admin.post(`${P}/admin/properties/${p.id}/publish`));
  return { id: p.id as string, code, mediaId: m.id as string };
}

test('ADMIN xoá một sản phẩm: biến mất khỏi quản trị + trang công khai, ảnh mất, mã dùng lại được, có nhật ký', async () => {
  const admin = await login(f.users.admin.email);
  const p = await makeProperty(admin);
  expect((await admin.get(`${P}/media/${p.mediaId}/thumb`)).status()).toBe(200);

  const r = await ok(admin.delete(`${P}/admin/properties/${p.id}`));
  expect(r.code).toBe(p.code);
  await ok(admin.get(`${P}/admin/properties/${p.id}`), 404);
  await ok(admin.get(`${P}/properties/${p.id}`), 404);
  expect((await admin.get(`${P}/media/${p.mediaId}/thumb`)).status()).toBe(404);
  const list = await ok(admin.get(`${P}/admin/properties?q=${p.code}`));
  expect(list.items.length).toBe(0);
  // mã cũ tạo lại được
  await ok(admin.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code: p.code, location: [105.83, 21.025] } }), 201);

  const su = await login(f.users.super.email);
  const logs = await ok(su.get(`${P}/admin/audit-logs?entityId=${f.projects.pub}&limit=50`));
  const items = logs.items ?? logs;
  expect(JSON.stringify(items)).toContain(p.code);
});

test('xoá hàng loạt: ADMIN xoá được; SALES/GIS bị từ chối với tin người khác, gọi xoá lẻ → 403/404', async () => {
  const admin = await login(f.users.admin.email);
  const a = await makeProperty(admin);
  const b = await makeProperty(admin);
  const url = `${P}/admin/projects/${f.projects.pub}/properties/bulk`;

  for (const who of [f.users.sales.email, f.users.gis.email]) {
    const u = await login(who);
    const r = await ok(u.post(url, { data: { ids: [a.id], action: 'delete' } }));
    expect(r.done).toBe(0);
    expect(r.skipped.map((s: { id: string; reason: string }) => s.reason).join(' ')).toMatch(/quyền|Không thuộc/);
    // GIS thấy tin nhưng không được xoá (403); Kinh doanh không thấy tin người khác (404)
    expect((await u.delete(`${P}/admin/properties/${a.id}`)).status()).toBe(who === f.users.sales.email ? 404 : 403);
    await u.dispose();
  }
  await ok(admin.get(`${P}/admin/properties/${a.id}`));

  const r = await ok(admin.post(url, { data: { ids: [a.id, b.id], action: 'delete' } }));
  expect(r.done).toBe(2);
  expect(r.skipped).toEqual([]);
  await ok(admin.get(`${P}/admin/properties/${a.id}`), 404);
  await ok(admin.get(`${P}/admin/properties/${b.id}`), 404);
  // xoá lại → không còn trong dự án
  const again = await ok(admin.post(url, { data: { ids: [a.id], action: 'delete' } }));
  expect(again.done).toBe(0);
});

test('người đăng (SALES/GIS) xoá được tin của chính mình – lẻ và hàng loạt, cả tin đang công bố', async () => {
  const admin = await login(f.users.admin.email);
  const url = `${P}/admin/projects/${f.projects.pub}/properties/bulk`;
  for (const who of [f.users.sales.email, f.users.gis.email]) {
    const u = await login(who);
    const mk = async () => (await ok(u.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code: uniq('OWN-'), location: [105.83, 21.025] } }), 201)).id as string;
    const one = await mk();
    const own = await mk();
    const other = await makeProperty(admin);
    // tin đang công bố của mình cũng xoá được
    await ok(admin.post(`${P}/admin/properties/${one}/publish`));
    const r1 = await ok(u.delete(`${P}/admin/properties/${one}`));
    expect(r1.ok).toBe(true);
    await ok(admin.get(`${P}/admin/properties/${one}`), 404);
    // hàng loạt: tin của mình xoá, tin người khác bỏ qua
    const r = await ok(u.post(url, { data: { ids: [own, other.id], action: 'delete' } }));
    expect(r.done).toBe(1);
    expect(r.skipped.length).toBe(1);
    expect(r.skipped[0].id).toBe(other.id);
    await ok(admin.get(`${P}/admin/properties/${own}`), 404);
    await ok(admin.get(`${P}/admin/properties/${other.id}`));
    await u.dispose();
  }
});
