import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { request, type APIRequestContext, type APIResponse, expect } from '@playwright/test';
import { API_URL, WEB_URL, password } from './env';

export const P = '/api/v1';

export type Fixtures = {
  projects: { pub: string; internal: string; other: string; draft: string };
  users: Record<'super' | 'admin' | 'gis' | 'sales' | 'sales2', { id: string; email: string }>;
};

export const FIXTURES_FILE = join(dirname(fileURLToPath(import.meta.url)), '.wrangler', 'fixtures.json');
export const fixtures = (): Fixtures => JSON.parse(readFileSync(FIXTURES_FILE, 'utf8'));

/** Context không đăng nhập; Origin hợp lệ giống trình duyệt cùng tên miền. */
export async function anon(baseURL = API_URL): Promise<APIRequestContext> {
  return request.newContext({ baseURL, extraHTTPHeaders: { Origin: WEB_URL } });
}

/** Context đã đăng nhập (cookie vreg_session lưu trong context). */
export async function login(email: string, baseURL = API_URL): Promise<APIRequestContext> {
  const ctx = await anon(baseURL);
  const r = await ctx.post(`${P}/auth/login`, { data: { email, password: password() } });
  expect(r.status(), `đăng nhập ${email}: ${await r.text()}`).toBe(200);
  return ctx;
}

/** Kiểm tra mã trạng thái, kèm nội dung phản hồi khi sai để dễ đọc báo lỗi. */
export async function ok(r: APIResponse | Promise<APIResponse>, status = 200): Promise<any> {
  const res = await r;
  const text = await res.text();
  expect(res.status(), `${res.url()} → ${text.slice(0, 500)}`).toBe(status);
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return text;
  }
}

export const uniq = (p = '') => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();

// File mẫu tối thiểu (đúng "magic bytes")
export const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
export const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
// WebP 1×1 (lossy)
export const WEBP_1x1 = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
