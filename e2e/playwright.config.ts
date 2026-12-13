// E2E bản Cloudflare.
//   npm test                 → dựng API riêng (8788, D1/R2 cục bộ mới) + astro dev riêng (4322) rồi chạy hết
//   npm run test:api         → chỉ API
//   E2E_WEB_URL=https://staging.example E2E_API_URL=https://staging.example npm test   → chạy trên môi trường khác
// Trên Windows dùng sẵn Microsoft Edge; CI đặt PW_BROWSER_CHANNEL=chromium.
import { defineConfig } from '@playwright/test';
import { API_PORT, API_URL, WEB_DOWN_PORT, WEB_DOWN_URL, WEB_PORT, WEB_URL } from './env';

const local = !process.env.E2E_API_URL;

export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  fullyParallel: false,
  globalSetup: './global-setup.ts',
  reporter: [['list'], ['html', { outputFolder: 'report', open: 'never' }]],
  outputDir: 'results',
  use: {
    locale: 'vi-VN',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'api', testMatch: /api\/.*\.spec\.ts/, use: { baseURL: API_URL } },
    {
      name: 'browser',
      testMatch: /browser\/.*\.spec\.ts/,
      use: {
        baseURL: WEB_URL,
        channel: process.env.PW_BROWSER_CHANNEL === 'chromium' ? undefined : process.env.PW_BROWSER_CHANNEL || 'msedge',
      },
    },
  ],
  webServer: local
    ? [
        { command: 'node scripts/start-api.mjs', url: `${API_URL}/api/v1/health`, reuseExistingServer: false, timeout: 240_000, stdout: 'pipe' },
        {
          command: 'node scripts/start-web.mjs',
          url: `${WEB_URL}/robots.txt`,
          // LAYER_ACCESS_TTL=0: proxy hỏi lại quyền xem lớp ảnh mỗi lần trúng cache → ẩn lớp có hiệu lực ngay
          env: { E2E_WEB_PORT: String(WEB_PORT), E2E_API_PORT: String(API_PORT), LAYER_ACCESS_TTL: '0' },
          reuseExistingServer: false,
          timeout: 240_000,
          stdout: 'pipe',
        },
        // Website nối vào một cổng API không có ai nghe → kiểm tra proxy /api/v1 khi API mất kết nối
        // (giống lúc `wrangler dev` đang build lại, hoặc Worker API lỗi ở production)
        {
          command: 'node scripts/start-web.mjs',
          url: `${WEB_DOWN_URL}/robots.txt`,
          env: { E2E_WEB_PORT: String(WEB_DOWN_PORT), E2E_API_PORT: '9' },
          reuseExistingServer: false,
          timeout: 240_000,
          stdout: 'pipe',
        },
      ]
    : undefined,
});
