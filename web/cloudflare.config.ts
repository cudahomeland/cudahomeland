// Cấu hình Cloudflare cho website (Astro SSR trên Workers + Static Assets).
// Entrypoint và thư mục tài nguyên tĩnh do @astrojs/cloudflare tự điền.
// /api/v1/* được chuyển tới Worker API Rust ("vreg-api") qua Service Binding → cùng tên miền, cookie first-party.
import { bindings, defineConfig } from '@cloudflare/config';

// `astro dev`: gọi thẳng API đang chạy bằng `wrangler dev` (cloudflare/api/dev.cmd) ở cổng 8787
const isDev = process.argv.includes('dev');

export default defineConfig({
  worker: {
    name: 'vreg-web',
    compatibilityDate: '2026-11-01',
    compatibilityFlags: ['nodejs_compat'],
    observability: { enabled: true },
    // Phục vụ file .html trong public/ đúng địa chỉ (vd. file xác minh Google Search Console), không tự chuyển hướng bỏ đuôi .html
    assets: { htmlHandling: 'none' },
    // Tên miền chính cudahomeland.com; cudahomeland.vn và các bản www chuyển 301 về tên miền chính trong middleware.
    domains: ["cudahomeland.com", "www.cudahomeland.com", "cudahomeland.vn", "www.cudahomeland.vn"],
    env: {
      API: bindings.worker({ worker: 'vreg-api' }),
      SITE_NAME: bindings.text('CUDA Home Land'),
      ...(isDev ? { API_DEV_URL: bindings.text(process.env.API_DEV_URL || 'http://localhost:8787') } : {}),
      // Giây nhớ kết quả "lớp ảnh còn công khai" ở biên trước khi trả tile đã cache (0 = luôn kiểm tra – dùng cho e2e)
      LAYER_ACCESS_TTL: bindings.text(process.env.LAYER_ACCESS_TTL || '60'),
    },
  },
});
