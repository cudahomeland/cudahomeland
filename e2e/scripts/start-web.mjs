#!/usr/bin/env node
// Chạy website Astro cho E2E ở cổng 4322, nối vào Worker API E2E (8788).
// Astro chỉ cho MỘT `astro dev` mỗi thư mục → chép mã nguồn web sang e2e/.web
// (dùng chung node_modules qua junction/symlink) để không đụng dev server đang chạy ở cloudflare/web.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', '..', 'web');
// Không đặt trong .wrangler/ – plugin Cloudflare của Vite bỏ qua file trong thư mục đó.
const port0 = process.env.E2E_WEB_PORT || '4322';
const dst = join(here, '..', port0 === '4322' ? '.web' : `.web-${port0}`); // mỗi cổng một bản sao (Astro: 1 dev server / thư mục)
const port = process.env.E2E_WEB_PORT || '4322';
const apiPort = process.env.E2E_API_PORT || '8788';
const SKIP = new Set(['node_modules', '.astro', '.cloudflare', 'dist', '.wrangler']);
const SKIP_PUBLIC = new Set(['cesium', 'pdfjs']); // predev chép lại từ node_modules

if (!existsSync(join(src, 'node_modules'))) {
  console.error('Chưa cài thư viện cho web: cd ../web && npm install');
  process.exit(1);
}
for (const d of ['src', 'public', 'scripts']) rmSync(join(dst, d), { recursive: true, force: true });
mkdirSync(dst, { recursive: true });
cpSync(src, dst, {
  recursive: true,
  filter: (p) => {
    const rel = relative(src, p).split(sep);
    if (SKIP.has(rel[0])) return false;
    if (rel[0] === 'public' && SKIP_PUBLIC.has(rel[1])) return false;
    return true;
  },
});
if (!existsSync(join(dst, 'node_modules'))) symlinkSync(join(src, 'node_modules'), join(dst, 'node_modules'), 'junction');

const win = process.platform === 'win32';
const child = spawn('npm', ['run', 'dev', '--', '--port', port, '--strictPort'], {
  cwd: dst,
  env: { ...process.env, API_DEV_URL: `http://localhost:${apiPort}` },
  shell: win,
  stdio: 'inherit',
});
const stop = () => child.kill();
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
child.on('exit', (code) => process.exit(code ?? 0));
