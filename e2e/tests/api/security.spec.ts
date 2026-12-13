// Bảo mật tầng API: header, dạng lỗi, chống CSRF theo Origin, khoá đăng nhập, cookie phiên.
import { expect, request, test } from '@playwright/test';
import { API_URL, SUPER_ADMIN, password } from '../../env';
import { P, anon, ok } from '../../helpers';

test.describe('Header và dạng lỗi', () => {
  test('mọi phản hồi có header bảo mật + X-Request-Id', async () => {
    const a = await anon();
    const r = await a.get(`${P}/health`);
    expect(r.status()).toBe(200);
    const h = r.headers();
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['x-frame-options']).toBe('DENY');
    expect(h['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(h['content-security-policy']).toContain("default-src 'none'");
    expect(h['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('X-Request-Id hợp lệ từ client được giữ nguyên', async () => {
    const a = await anon();
    const r = await a.get(`${P}/health`, { headers: { 'x-request-id': 'e2e-trace-12345' } });
    expect(r.headers()['x-request-id']).toBe('e2e-trace-12345');
  });

  test('404 trả JSON cùng dạng NestJS', async () => {
    const a = await anon();
    const body = await ok(a.get(`${P}/khong-ton-tai`), 404);
    expect(body).toMatchObject({ statusCode: 404, error: 'Not Found' });
    expect(body.message).toContain('/api/v1/khong-ton-tai');
  });

  test('ngoài /api/v1 → 404', async () => {
    const a = await anon();
    expect((await a.get('/')).status()).toBe(404);
  });

  test('JSON hỏng → 400, không phải 500', async () => {
    const a = await anon();
    const r = await a.post(`${P}/auth/login`, { headers: { 'content-type': 'application/json' }, data: '{"email":' });
    expect(r.status()).toBe(400);
  });
});

test.describe('Chống CSRF theo Origin', () => {
  test('request ghi từ Origin lạ bị chặn 403', async () => {
    const evil = await request.newContext({ baseURL: API_URL, extraHTTPHeaders: { Origin: 'https://evil.example' } });
    const body = await ok(evil.post(`${P}/auth/login`, { data: { email: SUPER_ADMIN, password: password() } }), 403);
    expect(body.message).toContain('Origin');
  });

  test('GET từ Origin lạ vẫn được (chỉ chặn ghi)', async () => {
    const evil = await request.newContext({ baseURL: API_URL, extraHTTPHeaders: { Origin: 'https://evil.example' } });
    expect((await evil.get(`${P}/projects`)).status()).toBe(200);
  });
});

test.describe('Đăng nhập', () => {
  test('cookie phiên HttpOnly + SameSite=Lax, không Secure ở môi trường development', async () => {
    const a = await anon();
    const r = await a.post(`${P}/auth/login`, { data: { email: SUPER_ADMIN, password: password() } });
    expect(r.status()).toBe(200);
    const cookie = r.headers()['set-cookie'];
    expect(cookie).toMatch(/^vreg_session=[A-Za-z0-9_-]{40,};/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Secure');
    const me = await r.json();
    expect(me).toMatchObject({ email: SUPER_ADMIN, role: 'SUPER_ADMIN' });
    expect(me).not.toHaveProperty('passwordHash');
    expect(me.permissions).toContain('user.manage');
  });

  test('sai mật khẩu và email không tồn tại trả cùng một thông báo', async () => {
    const a = await anon();
    const wrong = await ok(a.post(`${P}/auth/login`, { data: { email: SUPER_ADMIN, password: 'sai-mat-khau-1' } }), 401);
    const ghost = await ok(a.post(`${P}/auth/login`, { data: { email: 'khong-co@example.test', password: 'sai-mat-khau-1' } }), 401);
    expect(wrong.message).toBe(ghost.message);
  });

  test('email/mật khẩu không hợp lệ → 400', async () => {
    const a = await anon();
    await ok(a.post(`${P}/auth/login`, { data: { email: 'abc', password: 'x' } }), 400);
    await ok(a.post(`${P}/auth/login`, { data: { email: SUPER_ADMIN, password: '' } }), 400);
    await ok(a.post(`${P}/auth/login`, { data: { email: SUPER_ADMIN, password: 'x'.repeat(201) } }), 400);
  });

  test('sai 5 lần → khoá 15 phút (429 + Retry-After), kể cả khi sau đó nhập đúng', async () => {
    const victim = `lock-${Date.now()}@example.test`;
    const a = await request.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.77' } });
    for (let i = 0; i < 5; i++) await ok(a.post(`${P}/auth/login`, { data: { email: victim, password: 'sai-mat-khau-1' } }), 401);
    const r = await a.post(`${P}/auth/login`, { data: { email: victim, password: 'sai-mat-khau-1' } });
    expect(r.status()).toBe(429);
    expect(r.headers()['retry-after']).toBe('900');
  });

  test('cookie rác / quá dài không gây lỗi máy chủ', async () => {
    const a = await anon();
    for (const v of ['x', 'a'.repeat(5000), '%%%', '']) {
      const r = await a.get(`${P}/auth/me`, { headers: { cookie: `vreg_session=${v}` } });
      expect(r.status()).toBe(401);
    }
  });
});
