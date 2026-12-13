// Cấu hình dùng chung cho E2E.
// Mật khẩu: E2E_PASSWORD nếu có (chạy trên staging), ngược lại đọc mật khẩu ngẫu nhiên do scripts/start-api.mjs
// sinh cho D1 cục bộ mỗi lần chạy (.wrangler/password, bị .gitignore). Không có mật khẩu nào nằm trong mã nguồn.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const API_PORT = Number(process.env.E2E_API_PORT || 8788);
export const WEB_PORT = Number(process.env.E2E_WEB_PORT || 4322);
export const API_URL = process.env.E2E_API_URL || `http://localhost:${API_PORT}`;
export const WEB_URL = process.env.E2E_WEB_URL || `http://localhost:${WEB_PORT}`;
/** Bản web thứ hai trỏ vào cổng API không tồn tại (test proxy khi API mất kết nối); chỉ có khi chạy cục bộ. */
export const WEB_DOWN_PORT = Number(process.env.E2E_WEB_DOWN_PORT || 4323);
export const WEB_DOWN_URL = `http://localhost:${WEB_DOWN_PORT}`;
export const SUPER_ADMIN = process.env.E2E_SUPER_ADMIN || 'e2e-super@example.test';

export const PASSWORD_FILE = join(dirname(fileURLToPath(import.meta.url)), '.wrangler', 'password');

/** Đọc lúc dùng (file chỉ có sau khi start-api.mjs chạy). */
export function password(): string {
  if (process.env.E2E_PASSWORD) return process.env.E2E_PASSWORD;
  if (existsSync(PASSWORD_FILE)) return readFileSync(PASSWORD_FILE, 'utf8').trim();
  throw new Error('Chưa có mật khẩu E2E: chạy qua `npm test` (tự sinh) hoặc đặt biến E2E_PASSWORD');
}
