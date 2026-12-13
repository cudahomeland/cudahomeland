# Kế hoạch E2E – bản Cloudflare (Rust Worker + D1/R2 + Astro trên Pages)

Thư mục này do session review sở hữu; session build không sửa ở đây, session review không sửa `cloudflare/api/src` hay frontend.

## 1. Môi trường chạy test

| Thành phần | Local | Ghi chú |
|---|---|---|
| API | `wrangler dev` (Miniflare: D1 + R2 local, `--persist-to .wrangler/e2e`) | cần `wrangler.toml` với binding `DB`, `FILES`, (tuỳ) `WRITE_LIMITER`/`UPLOAD_LIMITER`, var `ENVIRONMENT=development`, `CORS_ORIGIN` |
| Frontend | `astro dev` hoặc `astro build && wrangler pages dev dist` | Worker **không có CORS** → frontend phải gọi API cùng origin (proxy `/api/*` → worker, hoặc Pages Functions/route). Test chạy qua origin của Pages. |
| Dữ liệu | `wrangler d1 migrations apply --local` + `e2e/seed.sql` | migration chỉ seed `projects`; cần seed thêm user mỗi vai trò (SUPER_ADMIN, ADMIN, GIS_EDITOR, SALES), phân quyền dự án, tin/tài liệu/sản phẩm mẫu. Hash mật khẩu sinh 1 lần bằng `hash_password` (định dạng `scrypt:16384:8:1:…`), mật khẩu sinh ngẫu nhiên mỗi lần chạy (scripts/start-api.mjs → .wrangler/password). |
| Reset | xoá `.wrangler/e2e` rồi migrate + seed trước mỗi lần chạy (globalSetup) | test chạy `workers: 1` như bản cũ vì dùng chung DB |

Công cụ: **Playwright** cho cả hai tầng — `request` fixture cho API (thay supertest), `page` cho trình duyệt. Một `playwright.config.ts`, 2 project: `api` và `browser` (Chromium CI, Edge local như `tests/browser`).

## 2. Tầng API (port từ `apps/api/test/*.e2e-spec.ts`, ~3.300 dòng)

Giữ nguyên kịch bản vì Worker giữ cùng path/JSON. Thứ tự port theo rủi ro:

1. **security** – header bảo mật (nosniff, X-Frame-Options, CSP), Origin lạ → 403, rate limit 429 + `Retry-After`, 404 dạng `{statusCode,message,error}`.
2. **auth-projects** – login/logout/me, cookie `vreg_session` (HttpOnly, SameSite=Lax, Secure khi production), khoá 15' sau 5 lần sai, phiên hết hạn/thu hồi, RBAC 4 vai trò, phạm vi dự án trả **404** (không 403) ngoài scope, mật khẩu hash cũ từ Postgres vẫn đăng nhập được.
3. **properties** – CRUD, chuyển trạng thái submit/publish/unpublish/archive/restore, SALES chỉ thấy sản phẩm của mình, import CSV, bulk, lượt xem chống đếm trùng.
4. **documents / news** – publish/draft/archive, nhiều file, ZIP bundle (kiểm `Content-Length` khớp số byte nhận, giải nén được, tên trùng `a (2).pdf`), Range request trên PDF.
5. **map-layers / analysis / scene / settings / contacts / project-purge** – GeoJSON vào/ra, vector tile `vt/z/x/y` (giải mã MVT, so số feature), radius/compare, upload 3D/360, purge xoá hết object R2 theo prefix.

Điểm khác Postgres cần test riêng: so sánh thời gian bằng chuỗi ISO, `batch` > 500 câu lệnh (mất nguyên tử), bộ lọc bbox + `geo` thay PostGIS (kết quả giao/cắt phải khớp snapshot của bản cũ trên cùng dữ liệu `du-lieu-mau`).

## 3. Tầng trình duyệt (Astro)

Port + mở rộng `tests/browser/{public,admin}.spec.ts`:

- **Công khai**: trang chủ + bản đồ (tải tile, click lô → panel), `/tin-tuc` + bài đọc (video YouTube, chú thích ảnh), `/tai-lieu` (lọc theo dự án/loại, tải file, tải ZIP), `/lien-he` (gửi form → xuất hiện trong admin), trang sản phẩm.
- **SEO/GEO** (mục tiêu chính của bản Astro): mỗi trang có `<title>`, meta description, canonical, `og:*`, JSON-LD hợp lệ (`Organization`, `NewsArticle`, `RealEstateListing`/`Place` có `geo`), `sitemap.xml` + `robots.txt`, trang render đủ nội dung khi **tắt JavaScript** (SSG/SSR thật, không phải shell rỗng), slug tiếng Việt, 404 trả status 404.
- **Admin**: đăng nhập, tạo dự án → lớp bản đồ → sản phẩm → publish → thấy ngoài trang công khai; quyền theo vai trò ẩn/hiện menu.
- Smoke hiệu năng nhẹ: Lighthouse CI (SEO ≥ 95, Performance ≥ 80 trên trang chủ/tin/tài liệu).

## 4. CI

Job mới trong `.github/workflows/ci.yml`: `cargo build --target wasm32-unknown-unknown` → `wrangler dev` (local) → migrate + seed → `npx playwright test -c cloudflare/e2e`. Lưu report + trace khi fail.

## 5. Mốc phối hợp với session build

| Mốc của session build | Việc của session review |
|---|---|
| Worker đủ module + `wrangler.toml` chạy được | dựng config/seed, port nhóm 1–2, rồi 3–5 |
| Từng nhóm trang Astro xong | viết spec trình duyệt + SEO cho nhóm đó |
| Deploy staging | chạy lại toàn bộ với `E2E_BASE_URL` |
