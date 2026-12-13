#!/usr/bin/env node
// Tạo tài khoản quản trị đầu tiên (SUPER_ADMIN) cho cơ sở dữ liệu D1.
// Mật khẩu băm scrypt cùng định dạng với Worker (scrypt:N:r:p:salt:key).
//
//   node tools/create-admin.mjs <email> "<Họ tên>"            → in câu lệnh SQL
//   node tools/create-admin.mjs <email> "<Họ tên>" --local    → ghi thẳng vào D1 cục bộ (wrangler dev)
//   node tools/create-admin.mjs <email> "<Họ tên>" --remote   → ghi vào D1 trên Cloudflare
//
// Mật khẩu được hỏi khi chạy (không ghi vào lịch sử lệnh), tối thiểu 10 ký tự.
import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const [email, fullName, mode] = process.argv.slice(2);
if (!email || !fullName || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error('Cách dùng: node tools/create-admin.mjs <email> "<Họ tên>" [--local|--remote] [--env dev]');
  process.exit(1);
}

async function askPassword() {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD;
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const ask = (q) => new Promise((r) => rl.question(q, r));
  const p1 = await ask('Mật khẩu (≥ 10 ký tự): ');
  const p2 = await ask('Nhập lại mật khẩu: ');
  rl.close();
  if (p1 !== p2) throw new Error('Hai lần nhập không khớp');
  return p1;
}

const password = await askPassword();
if (password.length < 10) {
  console.error('Mật khẩu tối thiểu 10 ký tự');
  process.exit(1);
}
const salt = randomBytes(16);
const key = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const hash = `scrypt:16384:8:1:${salt.toString('base64')}:${key.toString('base64')}`;
const now = new Date().toISOString();
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const sql = `INSERT INTO users (id, email, full_name, password_hash, role, is_active, created_at, updated_at)
VALUES (${q(randomUUID())}, ${q(email.trim().toLowerCase())}, ${q(fullName)}, ${q(hash)}, 'SUPER_ADMIN', 1, ${q(now)}, ${q(now)});\n`;

if (mode !== '--local' && mode !== '--remote') {
  process.stdout.write(sql);
  process.exit(0);
}
const dir = mkdtempSync(join(tmpdir(), 'vreg-admin-'));
const file = join(dir, 'admin.sql');
writeFileSync(file, sql);
const apiDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'api');
const envIdx = process.argv.indexOf('--env');
const envArgs = envIdx > 0 ? ['--env', process.argv[envIdx + 1]] : [];
const db = envArgs.length && envArgs[1] === 'dev' ? 'vreg-dev' : 'vreg';
execFileSync('npx', ['wrangler', 'd1', 'execute', db, mode, '--file', file, ...envArgs], { cwd: apiDir, stdio: 'inherit', shell: process.platform === 'win32' });
console.log(`Đã tạo tài khoản quản trị ${email}`);
