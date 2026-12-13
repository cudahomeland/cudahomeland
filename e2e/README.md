# E2E – bản Cloudflare

Playwright kiểm thử API Rust Worker (D1 + R2 cục bộ) và website Astro. Kế hoạch đầy đủ: [PLAN.md](PLAN.md).

## Chạy

```powershell
cd cloudflare/e2e
npm install
npm test               # API + trình duyệt
npm run test:api       # chỉ API
npm run test:browser   # chỉ trình duyệt / SEO
npm run report         # xem báo cáo HTML (trace khi lỗi)
```

`npm test` tự dựng môi trường riêng, không đụng dev server đang chạy ở 8787/4321:

| | Cổng | Cách dựng |
|---|---|---|
| API | 8788 | `scripts/start-api.mjs`: xoá `.wrangler/state` → migrate → tạo SUPER_ADMIN → `wrangler dev -c wrangler.e2e.toml` (chạy bản đã build `../api/build`, không tự build lại) |
| Web | 4322 | `scripts/start-web.mjs`: chép `../web` sang `.web/` (dùng chung `node_modules`) → `astro dev` nối API 8788 |

Cần có sẵn `../api/build/index.js` (chạy `api/dev.cmd` một lần) và `../web/node_modules`.
Dữ liệu mẫu (dự án, người dùng mỗi vai trò) do `global-setup.ts` tạo qua chính API mỗi lần chạy.
Mật khẩu tài khoản test sinh ngẫu nhiên mỗi lần dựng API (lưu ở `.wrangler/password`, bị .gitignore); chạy trên staging thì đặt `E2E_PASSWORD` và `E2E_SUPER_ADMIN`.

Đã có server 8788/4322 chạy sẵn thì bỏ qua bước dựng: `$env:E2E_API_URL="http://localhost:8788"; npx playwright test`.

## Cấu trúc

- `tests/api/` – bảo mật (header, Origin, khoá đăng nhập, cookie), RBAC + phạm vi dự án, tin/tài liệu/sản phẩm/liên hệ, bản vẽ + lớp bản đồ.
- `tests/browser/` – SEO/GEO khi tắt JS (meta, JSON-LD, sitemap, robots, llms.txt, 404), proxy `/api/v1`, luồng trang công khai và quản trị.
