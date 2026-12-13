// Phân quyền theo vai trò (RBAC) và phạm vi dự án; phiên bị thu hồi.
import { expect, test } from '@playwright/test';
import { password } from '../../env';
import { P, anon, fixtures, login, ok, uniq, type Fixtures } from '../../helpers';

let f: Fixtures;
test.beforeAll(() => {
  f = fixtures();
});

test('API công khai chỉ trả dự án public + published', async () => {
  const a = await anon();
  const list: { id: string }[] = await ok(a.get(`${P}/projects`));
  const ids = list.map((p) => p.id);
  expect(ids).toContain(f.projects.pub);
  expect(ids).toContain(f.projects.other);
  expect(ids).not.toContain(f.projects.internal);
  expect(ids).not.toContain(f.projects.draft);
  expect(list[0]).not.toHaveProperty('visibility');
  await ok(a.get(`${P}/projects/${f.projects.internal}`), 404);
  await ok(a.get(`${P}/projects/${f.projects.draft}`), 404);
  await ok(a.get(`${P}/projects/${f.projects.pub}`));
});

test('chưa đăng nhập → 401 ở mọi route quản trị', async () => {
  const a = await anon();
  for (const path of ['/admin/projects', '/admin/users', '/admin/audit-logs', '/admin/news', '/admin/documents', '/admin/contacts', '/admin/files/queue', '/admin/layers/tile-queue']) {
    expect((await a.get(`${P}${path}`)).status(), path).toBe(401);
  }
});

test('ma trận quyền theo vai trò', async () => {
  const gis = await login(f.users.gis.email);
  const sales = await login(f.users.sales.email);
  const admin = await login(f.users.admin.email);
  // Quản lý người dùng: chỉ SUPER_ADMIN
  await ok(admin.get(`${P}/admin/users`), 403);
  await ok(gis.get(`${P}/admin/users`), 403);
  // Tạo dự án: ADMIN được, GIS/SALES không
  await ok(gis.post(`${P}/admin/projects`, { data: { code: uniq('X-'), name: 'Không được tạo' } }), 403);
  await ok(sales.post(`${P}/admin/projects`, { data: { code: uniq('X-'), name: 'Không được tạo' } }), 403);
  // Nhật ký: ADMIN được, GIS không
  await ok(admin.get(`${P}/admin/audit-logs`));
  await ok(gis.get(`${P}/admin/audit-logs`), 403);
  // Tin tức / tài liệu / liên hệ / cài đặt: SALES không
  for (const path of ['/admin/news', '/admin/documents', '/admin/contacts', '/admin/site-settings']) {
    expect((await sales.get(`${P}${path}`)).status(), path).toBe(403);
  }
  // Xoá hẳn dự án (purge): chỉ SUPER_ADMIN
  await ok(admin.post(`${P}/admin/projects/${f.projects.draft}/purge`, { data: {} }), 403);
});

test('dự án ngoài phạm vi trả 404 (không lộ sự tồn tại)', async () => {
  const admin = await login(f.users.admin.email);
  await ok(admin.get(`${P}/admin/projects/${f.projects.pub}`));
  await ok(admin.get(`${P}/admin/projects/${f.projects.other}`), 404);
  await ok(admin.get(`${P}/admin/projects/${f.projects.other}/layers`), 404);
  await ok(admin.get(`${P}/admin/projects/${f.projects.other}/files`), 404);
  await ok(admin.patch(`${P}/admin/projects/${f.projects.other}`, { data: { name: 'Đổi tên trộm' } }), 404);
  const list: { id: string }[] = await ok(admin.get(`${P}/admin/projects`));
  expect(list.map((p) => p.id)).not.toContain(f.projects.other);
  const su = await login(f.users.super.email);
  await ok(su.get(`${P}/admin/projects/${f.projects.other}`));
});

test('id không phải UUID → 400/404, không 500', async () => {
  const su = await login(f.users.super.email);
  for (const path of ['/admin/projects/abc', "/admin/projects/' OR 1=1 --", '/admin/files/xyz', '/admin/georeference/xyz', '/properties/xyz', '/documents/xyz/file']) {
    const s = (await su.get(`${P}${encodeURI(path)}`)).status();
    expect([400, 404], `${path} → ${s}`).toContain(s);
  }
});

test('đăng xuất thu hồi phiên phía máy chủ', async () => {
  const su = await login(f.users.super.email);
  const cookie = (await su.storageState()).cookies.find((c) => c.name === 'vreg_session')!;
  const r = await su.post(`${P}/auth/logout`);
  expect(r.status()).toBe(204);
  expect(r.headers()['set-cookie']).toContain('Max-Age=0');
  // Dùng lại cookie cũ (vd: bị đánh cắp) → 401
  const a = await anon();
  expect((await a.get(`${P}/auth/me`, { headers: { cookie: `vreg_session=${cookie.value}` } })).status()).toBe(401);
});

test('khoá tài khoản → phiên đang mở bị vô hiệu ngay', async () => {
  const su = await login(f.users.super.email);
  const email = `e2e-lock-${uniq().toLowerCase()}@example.test`;
  const u = await ok(su.post(`${P}/admin/users`, { data: { email, fullName: 'E2E bị khoá', role: 'SALES', password: password() } }), 201);
  const victim = await login(email);
  await ok(victim.get(`${P}/auth/me`));
  await ok(su.patch(`${P}/admin/users/${u.id}`, { data: { isActive: false } }));
  expect((await victim.get(`${P}/auth/me`)).status()).toBe(401);
  // không đăng nhập lại được
  const a = await anon();
  expect((await a.post(`${P}/auth/login`, { data: { email, password: password() } })).status()).toBe(401);
});

test('tạo người dùng: email trùng → 409, mật khẩu yếu → 400', async () => {
  const su = await login(f.users.super.email);
  await ok(su.post(`${P}/admin/users`, { data: { email: f.users.gis.email.toUpperCase(), fullName: 'Trùng', role: 'SALES', password: password() } }), 409);
  await ok(su.post(`${P}/admin/users`, { data: { email: `weak-${uniq().toLowerCase()}@example.test`, fullName: 'Yếu', role: 'SALES', password: '123' } }), 400);
  await ok(su.post(`${P}/admin/users`, { data: { email: `role-${uniq().toLowerCase()}@example.test`, fullName: 'Vai trò lạ', role: 'GOD', password: password() } }), 400);
});

test('nhật ký ghi lại đăng nhập thất bại', async () => {
  const a = await anon();
  await a.post(`${P}/auth/login`, { data: { email: f.users.gis.email, password: 'sai-mat-khau-9' } });
  const su = await login(f.users.super.email);
  const logs: { action: string; entityId: string | null }[] = await ok(su.get(`${P}/admin/audit-logs?entityType=user&entityId=${f.users.gis.id}`));
  expect(logs.some((l) => l.action === 'auth.login_failed')).toBeTruthy();
});
