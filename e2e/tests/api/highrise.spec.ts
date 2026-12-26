// Cao tầng (API): tạo tòa, ranh 3D, nhập bảng căn (lỗi từng dòng, cập nhật, thay toàn bộ), giá ẩn/hiện,
// quyền (Kinh doanh chỉ đổi trạng thái), ảnh mặt bằng, đăng/gỡ, xoá.
import { expect, test } from '@playwright/test';
import { P, PNG_1x1, anon, fixtures, login, ok, uniq } from '../../helpers';

const f = fixtures();
const FOOT = { type: 'Polygon', coordinates: [[[105.83, 21.025], [105.8304, 21.025], [105.8304, 21.0253], [105.83, 21.0253], [105.83, 21.025]]] };

async function makeBuilding(admin: Awaited<ReturnType<typeof login>>, floors = 20) {
  const code = uniq('HH');
  const b = await ok(admin.post(`${P}/admin/highrise`, { data: { projectId: f.projects.pub, code, name: `Tòa ${code}`, block: 'B2.1 HH03', floors, podiumFloors: 2 } }), 201);
  return { id: b.id as string, code };
}

test('tạo tòa → nhập căn → đăng: trang công khai thấy tòa, giá chỉ hiện khi “Hiện giá”', async () => {
  const admin = await login(f.users.admin.email);
  const { id, code } = await makeBuilding(admin);
  // trùng mã tòa trong dự án → 409
  await ok(admin.post(`${P}/admin/highrise`, { data: { projectId: f.projects.pub, code, name: 'x', floors: 5 } }), 409);
  await ok(admin.patch(`${P}/admin/highrise/${id}`, { data: { footprint: FOOT, floorHeight: 3.2 } }));

  const rows = [
    { line: 2, floor: '10', axis: '1', unitType: '3N2VS', areaNet: '73,9', areaGross: '80,81', direction: 'Tây Bắc', price: '3,47 tỷ', pricePublic: 'Có', saleStatus: 'Đang mở bán' },
    { line: 3, floor: '10', axis: '05A', unitType: '1N1VS', areaNet: '47.77', price: '1820000000', pricePublic: 'Không', saleStatus: 'Đã giữ chỗ' },
    { line: 4, code: `${code}-RIENG`, floor: 'T11', axis: '01', unitType: '3N2VS', saleStatus: 'Đã bán' },
  ];
  const r = await ok(admin.post(`${P}/admin/highrise/${id}/units/import`, { data: { rows } }));
  expect(r).toMatchObject({ created: 3, updated: 0, removed: 0 });

  // nháp → công khai chưa thấy
  const pub = await anon();
  expect((await ok(pub.get(`${P}/highrise`))).buildings.some((b: { id: string }) => b.id === id)).toBe(false);
  await ok(pub.get(`${P}/highrise/buildings/${id}`), 404);

  await ok(admin.patch(`${P}/admin/highrise/${id}`, { data: { status: 'published' } }));
  const list = await ok(pub.get(`${P}/highrise`));
  const b = list.buildings.find((x: { id: string }) => x.id === id);
  expect(b).toMatchObject({ floors: 20, podiumFloors: 2, floorHeight: 3.2, unitCount: 3, availableCount: 1, priceFrom: 3470000000 });
  expect(b.footprint.type).toBe('Polygon');

  const d = await ok(pub.get(`${P}/highrise/buildings/${id}`));
  const u1 = d.units.find((u: { axis: string; floor: number }) => u.axis === '01' && u.floor === 10);
  const u2 = d.units.find((u: { axis: string }) => u.axis === '05A');
  const u3 = d.units.find((u: { floor: number }) => u.floor === 11);
  expect(u1).toMatchObject({ code: `${code} 1001`, unitType: '3N2VS', areaNet: 73.9, areaGross: 80.81, direction: 'Tây Bắc', price: 3470000000, saleStatus: 'available' });
  expect(u2).toMatchObject({ code: `${code} 1005A`, price: null, pricePublic: false, saleStatus: 'reserved' });
  expect(u3).toMatchObject({ code: `${code}-RIENG`, saleStatus: 'sold' });
  expect(u1.note).toBeUndefined();

  // nhập lại: cập nhật giá căn 01, ô trống giữ nguyên; thay toàn bộ → xoá căn không có trong file
  const r2 = await ok(admin.post(`${P}/admin/highrise/${id}/units/import`, { data: { rows: [{ floor: '10', axis: '01', price: '3,5 tỷ' }, { floor: '10', axis: '05A' }], replace: true } }));
  expect(r2).toMatchObject({ created: 0, updated: 2, removed: 1 });
  const d2 = await ok(admin.get(`${P}/admin/highrise/${id}`));
  expect(d2.units.length).toBe(2);
  expect(d2.units.find((u: { axis: string }) => u.axis === '01')).toMatchObject({ price: 3500000000, unitType: '3N2VS', areaNet: 73.9 });
});

test('nhập file lỗi: báo từng dòng, không ghi gì', async () => {
  const admin = await login(f.users.admin.email);
  const { id } = await makeBuilding(admin, 15);
  const res = await admin.post(`${P}/admin/highrise/${id}/units/import`, { data: { rows: [
    { line: 2, floor: '16', axis: '01' },
    { line: 3, floor: '3', axis: '01', saleStatus: 'abc' },
    { line: 4, floor: '3', axis: '02', price: 'nhiều tiền' },
    { line: 5, floor: '4', axis: '01' },
    { line: 6, floor: '4', axis: '1' },
  ] } });
  expect(res.status()).toBe(400);
  const body = await res.json();
  const msgs = body.errors.map((e: { line: number; message: string }) => `${e.line}: ${e.message}`).join('\n');
  expect(msgs).toContain('2: Tầng 16 ngoài phạm vi');
  expect(msgs).toContain('3: Trạng thái');
  expect(msgs).toContain('4: Giá');
  expect(msgs).toContain('6: Trùng tầng 4 trục 01');
  expect((await ok(admin.get(`${P}/admin/highrise/${id}`))).units.length).toBe(0);
  // giảm số tầng thấp hơn căn đang có → từ chối
  await ok(admin.post(`${P}/admin/highrise/${id}/units/import`, { data: { rows: [{ floor: '12', axis: '01' }] } }));
  await ok(admin.patch(`${P}/admin/highrise/${id}`, { data: { floors: 10 } }), 400);
});

test('quyền: Kinh doanh chỉ đổi trạng thái căn; không tạo/sửa/xoá tòa; khách không vào quản trị', async () => {
  const admin = await login(f.users.admin.email);
  const { id } = await makeBuilding(admin);
  await ok(admin.post(`${P}/admin/highrise/${id}/units/import`, { data: { rows: [{ floor: '5', axis: '01', price: '2 tỷ' }] } }));
  const unit = (await ok(admin.get(`${P}/admin/highrise/${id}`))).units[0];

  const sales = await login(f.users.sales.email);
  await ok(sales.post(`${P}/admin/highrise`, { data: { projectId: f.projects.pub, code: uniq('X'), name: 'x', floors: 5 } }), 403);
  await ok(sales.patch(`${P}/admin/highrise/${id}`, { data: { name: 'Đổi' } }), 403);
  await ok(sales.delete(`${P}/admin/highrise/${id}`), 403);
  await ok(sales.patch(`${P}/admin/highrise-units/${unit.id}`, { data: { price: '1 tỷ' } }), 403);
  const u = await ok(sales.patch(`${P}/admin/highrise-units/${unit.id}`, { data: { saleStatus: 'deposited' } }));
  expect(u).toMatchObject({ saleStatus: 'deposited', price: 2000000000 });

  const guest = await anon();
  await ok(guest.get(`${P}/admin/highrise`), 401);
  await ok(guest.patch(`${P}/admin/highrise-units/${unit.id}`, { data: { saleStatus: 'sold' } }), 401);
});

test('ảnh mặt bằng / layout: tải, sửa tầng, ảnh nháp không công khai, xoá tòa xoá cả ảnh', async () => {
  const admin = await login(f.users.admin.email);
  const { id } = await makeBuilding(admin);
  const up = (fields: Record<string, string>) => admin.post(`${P}/admin/highrise/${id}/images`, {
    multipart: { ...fields, file: { name: 'mb.png', mimeType: 'image/png', buffer: PNG_1x1 } },
  });
  await ok(up({ kind: 'floor' }), 400); // thiếu tầng
  await ok(up({ kind: 'layout', floorFrom: '3' }), 400); // thiếu trục
  const plan = await ok(up({ kind: 'floor', title: 'Mặt bằng 3–18', floorFrom: '3', floorTo: '18' }), 201);
  const lay = await ok(up({ kind: 'layout', axes: '1, 05a' }), 201);
  expect(plan).toMatchObject({ kind: 'floor', floorFrom: 3, floorTo: 18 });
  expect(lay.axes).toEqual(['01', '05A']);
  await ok(admin.patch(`${P}/admin/highrise-images/${plan.id}`, { data: { floorFrom: '20', floorTo: '3' } }), 400);
  expect(await ok(admin.patch(`${P}/admin/highrise-images/${plan.id}`, { data: { floorFrom: '3', floorTo: '17' } }))).toMatchObject({ floorTo: 17 });
  // vị trí ảnh trên bản đồ (vẽ ranh theo ảnh, phủ mặt bằng lên sàn 3D)
  expect(plan.placement).toBeNull();
  await ok(admin.patch(`${P}/admin/highrise-images/${plan.id}`, { data: { placement: { lng: 105.83, lat: 21.025, width: 0.2, rotation: 0 } } }), 400);
  await ok(admin.patch(`${P}/admin/highrise-images/${plan.id}`, { data: { placement: { lng: 105.83 } } }), 400);
  const placed = await ok(admin.patch(`${P}/admin/highrise-images/${plan.id}`, { data: { placement: { lng: 105.8302, lat: 21.02515, width: 58.456, rotation: -12 } } }));
  expect(placed.placement).toEqual({ lng: 105.8302, lat: 21.02515, width: 58.46, rotation: 348 });

  const guest = await anon();
  expect((await guest.get(`${P}/highrise-images/${plan.id}`)).status()).toBe(404);
  expect((await admin.get(`${P}/highrise-images/${plan.id}?size=thumb`)).status()).toBe(200);
  await ok(admin.patch(`${P}/admin/highrise/${id}`, { data: { status: 'published' } }));
  const pd = await ok(guest.get(`${P}/highrise/buildings/${id}`));
  expect(pd.images.find((i: { id: string }) => i.id === plan.id).placement.width).toBe(58.46);
  const img = await guest.get(`${P}/highrise-images/${plan.id}`);
  expect(img.status()).toBe(200);
  expect(img.headers()['cache-control']).toContain('public');

  await ok(admin.delete(`${P}/admin/highrise-images/${lay.id}`));
  await ok(admin.delete(`${P}/admin/highrise/${id}`));
  expect((await guest.get(`${P}/highrise-images/${plan.id}`)).status()).toBe(404);
  await ok(admin.get(`${P}/admin/highrise/${id}`), 404);
});

test('Kinh doanh tự đăng căn: Nháp → Gửi duyệt → quản trị Duyệt / Trả lại; chỉ sửa/xoá căn của mình; công khai hiện người đăng', async () => {
  const admin = await login(f.users.admin.email);
  const sup = await login(f.users.super.email);
  const sales = await login(f.users.sales.email);
  const sales2 = await login(f.users.sales2.email);
  await ok(sup.patch(`${P}/admin/users/${f.users.sales.id}`, { data: { phone: '0988 221 987' } }));
  const { id, code } = await makeBuilding(admin);
  await ok(admin.patch(`${P}/admin/highrise/${id}`, { data: { footprint: FOOT } }));
  await ok(admin.post(`${P}/admin/highrise/${id}/units/import`, { data: { rows: [{ line: 2, floor: '5', axis: '01', unitType: '2N2VS', price: '2 tỷ', pricePublic: 'Có' }] } }));
  await ok(admin.patch(`${P}/admin/highrise/${id}`, { data: { status: 'published' } }));
  const pub = await anon();

  // Kinh doanh đăng căn: lưu Nháp
  const draft = await ok(sales.post(`${P}/admin/highrise/${id}/units`, { data: { floor: 10, axis: '2', unitType: '3N2VS', areaNet: '73,9', price: '3,47 tỷ', pricePublic: true, direction: 'Đông Nam' } }), 201);
  expect(draft).toMatchObject({ floor: 10, axis: '02', code: `${code} 1002`, status: 'draft', createdBy: f.users.sales.id, price: 3470000000 });
  // Kinh doanh: mã căn tự sinh (bỏ qua mã gửi lên); trục đã có căn → thông tin căn lấy theo căn cùng trục, chỉ giữ giá
  const tplU = await ok(sales2.post(`${P}/admin/highrise/${id}/units`, { data: { floor: 6, axis: '1', code: 'TU-DAT', unitType: '4 ngủ', direction: 'Bắc', price: '2,1 tỷ' } }), 201);
  expect(tplU).toMatchObject({ code: `${code} 601`, unitType: '2N2VS', direction: null, price: 2100000000, status: 'draft' });
  await ok(sales2.delete(`${P}/admin/highrise-units/${tplU.id}`));
  // trùng tầng + trục → 409
  await ok(sales2.post(`${P}/admin/highrise/${id}/units`, { data: { floor: 10, axis: '02' } }), 409);
  // tầng ngoài tòa → 400
  await ok(sales.post(`${P}/admin/highrise/${id}/units`, { data: { floor: 99, axis: '01' } }), 400);
  // chưa duyệt: công khai không thấy, số căn không tính
  let d = await ok(pub.get(`${P}/highrise/buildings/${id}`));
  expect(d.units.map((u: { code: string }) => u.code)).toEqual([`${code} 501`]);
  expect(d.unitCount).toBe(1);

  // người khác: chỉ đổi trạng thái bán, không sửa giá, không gửi duyệt, không xoá
  await ok(sales2.patch(`${P}/admin/highrise-units/${draft.id}`, { data: { price: '1 tỷ' } }), 403);
  await ok(sales2.post(`${P}/admin/highrise-units/${draft.id}/workflow`, { data: { action: 'submit' } }), 403);
  await ok(sales2.delete(`${P}/admin/highrise-units/${draft.id}`), 403);
  // Kinh doanh không tự duyệt được
  await ok(sales.post(`${P}/admin/highrise-units/${draft.id}/workflow`, { data: { action: 'approve' } }), 403);
  // chủ căn sửa → vẫn Nháp; gửi duyệt
  expect(await ok(sales.patch(`${P}/admin/highrise-units/${draft.id}`, { data: { price: '3,5 tỷ', status: 'published' } }))).toMatchObject({ price: 3500000000, status: 'draft' });
  expect(await ok(sales.post(`${P}/admin/highrise-units/${draft.id}/workflow`, { data: { action: 'submit' } }))).toMatchObject({ status: 'review' });
  await ok(sales.post(`${P}/admin/highrise-units/${draft.id}/workflow`, { data: { action: 'submit' } }), 409);
  expect((await ok(admin.get(`${P}/admin/highrise/${id}`))).reviewCount).toBe(1);

  // quản trị trả lại kèm lý do → chủ sửa → về Nháp → gửi lại → duyệt
  expect(await ok(admin.post(`${P}/admin/highrise-units/${draft.id}/workflow`, { data: { action: 'reject', note: 'Sai diện tích' } }))).toMatchObject({ status: 'rejected', reviewNote: 'Sai diện tích' });
  expect(await ok(sales.patch(`${P}/admin/highrise-units/${draft.id}`, { data: { areaNet: '74,2' } }))).toMatchObject({ status: 'draft', areaNet: 74.2 });
  await ok(sales.post(`${P}/admin/highrise-units/${draft.id}/workflow`, { data: { action: 'submit' } }));
  expect(await ok(admin.post(`${P}/admin/highrise-units/${draft.id}/workflow`, { data: { action: 'approve' } }))).toMatchObject({ status: 'published', reviewNote: null });

  // đã duyệt: công khai thấy, kèm tên + SĐT người đăng; căn nhập file không có người đăng
  d = await ok(pub.get(`${P}/highrise/buildings/${id}`));
  expect(d.unitCount).toBe(2);
  const pu = d.units.find((u: { id: string }) => u.id === draft.id);
  expect(pu.agent).toMatchObject({ phone: '0988221987' });
  expect(pu.agent.name).toBeTruthy();
  expect(pu.status).toBeUndefined();
  expect(d.units.find((u: { code: string }) => u.code === `${code} 501`).agent).toBeNull();

  // người khác vẫn đổi được trạng thái bán; chủ đổi trạng thái bán → vẫn đã duyệt
  expect(await ok(sales2.patch(`${P}/admin/highrise-units/${draft.id}`, { data: { saleStatus: 'reserved' } }))).toMatchObject({ saleStatus: 'reserved', status: 'published' });
  // chủ sửa giá căn đã duyệt → về Chờ duyệt (ẩn ngoài trang tới khi duyệt lại)
  expect(await ok(sales.patch(`${P}/admin/highrise-units/${draft.id}`, { data: { price: '3,6 tỷ' } }))).toMatchObject({ status: 'review' });
  expect((await ok(pub.get(`${P}/highrise/buildings/${id}`))).units).toHaveLength(1);
  // quản trị đăng căn → đã duyệt ngay
  expect(await ok(admin.post(`${P}/admin/highrise/${id}/units`, { data: { floor: 11, axis: '01' } }), 201)).toMatchObject({ status: 'published' });
  // chủ xoá căn của mình
  await ok(sales.delete(`${P}/admin/highrise-units/${draft.id}`));
  expect((await ok(admin.get(`${P}/admin/highrise/${id}`))).units.some((u: { id: string }) => u.id === draft.id)).toBe(false);
  await ok(sup.patch(`${P}/admin/users/${f.users.sales.id}`, { data: { phone: '' } }));
});
