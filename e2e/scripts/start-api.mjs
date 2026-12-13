#!/usr/bin/env node
// Dựng Worker API cho E2E: xoá dữ liệu cũ → áp migration → tạo SUPER_ADMIN → `wrangler dev` ở cổng 8788.
// Dùng bản build sẵn ../api/build (xem wrangler.e2e.toml). Dữ liệu ở e2e/.wrangler/state (bị .gitignore).
import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const state = join(root, '.wrangler', 'state');
// Đường dẫn tương đối (thư mục dự án có dấu cách; npx trên Windows chạy qua shell)
const stateRel = '.wrangler/state';
const port = process.env.E2E_API_PORT || '8788';
// Mật khẩu ngẫu nhiên cho D1 cục bộ mỗi lần chạy; test đọc lại từ .wrangler/password (bị .gitignore)
const password = process.env.E2E_PASSWORD || randomBytes(18).toString('base64url');
const email = process.env.E2E_SUPER_ADMIN || 'e2e-super@example.test';

if (!existsSync(join(root, '..', 'api', 'build', 'index.js'))) {
  console.error('Chưa có api/build/index.js – chạy api/dev.cmd (hoặc worker-build --release trong api/) trước.');
  process.exit(1);
}

rmSync(state, { recursive: true, force: true });
mkdirSync(state, { recursive: true });
writeFileSync(join(root, '.wrangler', 'password'), password, { mode: 0o600 });

const win = process.platform === 'win32';
const env = { ...process.env, WRANGLER_HIDE_BANNER: 'true', CI: '1' };
const wrangler = (args, opts = {}) =>
  execFileSync('npx', ['wrangler', ...args, '-c', 'wrangler.e2e.toml', '--persist-to', stateRel], { cwd: root, env, shell: win, stdio: 'inherit', ...opts });

wrangler(['d1', 'migrations', 'apply', 'vreg-e2e', '--local', '--force']);

const salt = randomBytes(16);
const key = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const hash = `scrypt:16384:8:1:${salt.toString('base64')}:${key.toString('base64')}`;
const now = new Date().toISOString();
const seed = join(state, 'seed.sql');
const seedRel = '.wrangler/state/seed.sql';
writeFileSync(
  seed,
  `INSERT INTO users (id, email, full_name, password_hash, role, is_active, created_at, updated_at)
   VALUES ('${randomUUID()}', '${email}', 'E2E Super Admin', '${hash}', 'SUPER_ADMIN', 1, '${now}', '${now}');\n`,
);
wrangler(['d1', 'execute', 'vreg-e2e', '--local', '--file', seedRel]);

const child = spawn('npx', ['wrangler', 'dev', '-c', 'wrangler.e2e.toml', '--local', '--port', port, '--persist-to', stateRel, '--show-interactive-dev-session=false'], {
  cwd: root, env, shell: win, stdio: 'inherit',
});
const stop = () => child.kill();
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
child.on('exit', (code) => process.exit(code ?? 0));
