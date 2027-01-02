// Website CUDA Home Land – Astro SSR chạy trên Cloudflare (Workers + Static Assets).
// Trang công khai render sẵn ở server (SEO/GEO); bản đồ, 3D, quản trị là React islands.
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import cloudflare from '@astrojs/cloudflare';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';

const r = (p) => fileURLToPath(new URL(p, import.meta.url));
const env = loadEnv(process.env.NODE_ENV ?? 'production', process.cwd(), 'PUBLIC_');

// Mã React cũ đọc process.env.NEXT_PUBLIC_* → thay bằng PUBLIC_* lúc build (file .env hoặc biến môi trường CI)
const PUBLIC_KEYS = [
  'SATELLITE_TILE_URL', 'SATELLITE_ATTRIBUTION', 'SATELLITE_TILE_SIZE', 'STREET_TILE_URL', 'STREET_ATTRIBUTION', 'STREET_TILE_SIZE',
  'LABEL_TILES_URL', 'MAP_GLYPHS_URL', 'TERRAIN_URL', 'CONTACT_PHONE',
];
const define = { 'process.env.NEXT_PUBLIC_API_URL': JSON.stringify('/api/v1') };
for (const k of PUBLIC_KEYS) define[`process.env.NEXT_PUBLIC_${k}`] = JSON.stringify(env[`PUBLIC_${k}`] ?? process.env[`PUBLIC_${k}`] ?? '');

export default defineConfig({
  site: env.PUBLIC_SITE_URL || process.env.PUBLIC_SITE_URL || 'https://cudahomeland.com',
  output: 'server',
  trailingSlash: 'never',
  adapter: cloudflare({ imageService: 'passthrough' }),
  integrations: [react()],
  build: { inlineStylesheets: 'auto' },
  vite: {
    define,
    resolve: {
      alias: [
        { find: /^next\/link$/, replacement: r('./src/shims/next-link.tsx') },
        { find: /^next\/navigation$/, replacement: r('./src/shims/router.ts') },
        { find: /^next\/dynamic$/, replacement: r('./src/shims/next-dynamic.tsx') },
        { find: /^next$/, replacement: r('./src/shims/next.ts') },
        { find: /^@\//, replacement: r('./src') + '/' },
      ],
    },
    ssr: { noExternal: ['proj4'] },
    // Máy chạy thử nhận tên miền thật trong header Host (e2e kiểm tra chuyển hướng .vn/www → cudahomeland.com)
    server: { allowedHosts: ['cudahomeland.com', 'www.cudahomeland.com', 'cudahomeland.vn', 'www.cudahomeland.vn'] },
  },
});
