# CUDA Home Land – bản Cloudflare

Bản chuyển đổi của website (Next.js + NestJS + PostgreSQL) sang hạ tầng Cloudflare, giữ nguyên giao diện và chức năng:

| Thư mục | Thành phần | Công nghệ |
|---|---|---|
| `api/` | REST API `/api/v1/*` (công khai + quản trị) | **Rust Worker** (`worker` crate) + **D1** (SQLite) + **R2** (lưu file) |
| `web/` | Website + khu quản trị | **Astro** SSR trên Cloudflare Workers (Static Assets) + React islands |
| `tools/` | Tạo tài khoản quản trị, chuyển dữ liệu cũ | Node.js |
| `e2e/` | Kiểm thử đầu-cuối | Playwright |

> **Về "Cloudflare Pages":** adapter Astro hiện tại của Cloudflare chỉ triển khai lên **Workers + Static Assets** – sản phẩm
> Cloudflare khuyến nghị thay cho Pages (cùng gói miễn phí, gắn tên miền, CDN toàn cầu như Pages). Website và API là hai Worker,
> nối với nhau bằng **Service Binding** nên trình duyệt chỉ thấy một tên miền (cookie đăng nhập first-party, không cần CORS).

```
Trình duyệt ──► vreg-web (Astro)  ── /api/v1/* ──► vreg-api (Rust) ──► D1 (dữ liệu) + R2 (file)
                 │  trang SSR: SEO/GEO, sitemap, llms.txt
                 └  React islands: bản đồ MapLibre, 3D Cesium, panorama, quản trị
```

## SEO / GEO (tối ưu cho Google và trợ lý AI)

- Trang công khai **render sẵn ở server**: trang chủ (danh sách dự án, sản phẩm, tin mới), `/tin-tuc`, `/tin-tuc/<slug>`
  (toàn văn bài viết), `/tai-lieu`, `/lien-he`, `/properties/<id>` – máy tìm kiếm và AI không chạy JavaScript vẫn đọc đủ nội dung;
  giao diện tương tác thay thế khối nội dung đó khi nạp xong.
- Mỗi trang có `title`, `description`, `canonical`, Open Graph, Twitter Card, `robots`, `geo.region`.
- Dữ liệu có cấu trúc **JSON-LD** (schema.org): `Organization`, `WebSite`, `RealEstateAgent` (liên hệ), `NewsArticle` + `BreadcrumbList`,
  `RealEstateListing` + `Offer` (giá VNĐ, tình trạng), `ItemList` dự án kèm toạ độ, `DigitalDocument`.
- `/sitemap.xml` (dự án, tin, sản phẩm – tự cập nhật), `/robots.txt` (cho phép Googlebot, GPTBot, ClaudeBot, PerplexityBot…;
  chặn `/admin`, `/api`), `/rss.xml`, **`/llms.txt`** (tóm tắt Markdown cho trợ lý AI trích dẫn đúng nguồn).
- Trang lỗi trả đúng mã 404; trang có tham số lọc gắn `noindex`; header bảo mật + CSP như bản cũ.

## Những gì khác bản cũ

| Bản cũ | Bản Cloudflare |
|---|---|
| PostgreSQL + PostGIS | D1 (SQLite): hình học lưu GeoJSON + khung bao; phép không gian (cắt, đệm, khoảng cách, vector tile) làm bằng crate `geo` trong Worker |
| Thư mục `storage/` | R2 – giữ nguyên cấu trúc khoá file |
| `gis-worker` (sharp, pdf.js, @napi-rs/canvas) xử lý bản vẽ trên máy chủ | **Trình duyệt người quản trị** xử lý: DXF → GeoJSON, PDF → ảnh, ảnh → bản hiển thị, dựng tile lớp ảnh quy hoạch. Khi tải lên, file được xử lý trước rồi gửi kèm kết quả; file "chờ xử lý" (xử lý lại, đổi trang PDF) và lớp ảnh chưa có tile được tab quản trị đang mở tự xử lý (góc phải dưới hiện tiến độ) |
| sharp thu nhỏ ảnh sản phẩm/tin/panorama/chân dung | Trình duyệt thu nhỏ, xoay chiều, xoá EXIF/GPS rồi mới gửi |
| proj4 (VN-2000, UTM) | Tự cài đặt trong Rust: chiếu ngang Mercator (Krüger) + Helmert 7 tham số – sai số dưới mm so với proj4 |
| Redis giới hạn tần suất | Rate Limiting binding của Workers |

**Hạn chế cần biết**

- **DWG** chưa đọc trực tiếp – lưu thành DXF trong AutoCAD rồi tải lên (bản cũ cũng cần cài bộ chuyển đổi riêng).
- **Không quét virus** (không có ClamAV trên Workers). File vẫn được kiểm tra đúng định dạng thật (magic bytes).
- Dựng tile lớp ảnh cần trình duyệt tạo được WebP: **Chrome, Edge, Firefox** (Safari không hỗ trợ).
- Tìm kiếm `LIKE` của SQLite không phân biệt hoa/thường chỉ với chữ không dấu.
- Nhập CSV/thửa đất rất lớn (hàng chục nghìn dòng) có thể chạm giới hạn truy vấn của D1 → chia nhỏ file.
- Khuyến nghị **gói Workers Paid (5 USD/tháng)**: giới hạn CPU 30 giây+/request (gói miễn phí 10 ms – không đủ cho băm mật khẩu
  scrypt, cắt hình, công bố bản vẽ CAD nhiều đối tượng). Sau khi nâng gói, bỏ `#` ở mục `[limits]` trong `api/wrangler.toml`.

## Chạy trên máy (Windows)

Yêu cầu: Node.js ≥ 20, Rust (đã cài: `rustup` + `wasm32-unknown-unknown`, `worker-build`), Wrangler (đã đăng nhập).

```powershell
# 1) Tạo CSDL D1 cục bộ + tài khoản quản trị đầu tiên
cd cloudflare\api
npx wrangler d1 migrations apply vreg --local
node ..\tools\create-admin.mjs ban@congty.vn "Họ Tên" --local

# 2) Chạy API (cổng 8787) – script tự thêm Rust/MinGW vào PATH
.\dev.cmd

# 3) Cửa sổ khác: chạy website (cổng 4321)
cd cloudflare\web
npm install
npm run dev
```

Mở http://localhost:4321 (website) và http://localhost:4321/admin (quản trị).

## Triển khai lên Cloudflare

```powershell
cd cloudflare\api
npx wrangler d1 create vreg                 # chép database_id vào wrangler.toml
npx wrangler r2 bucket create vreg-files
npx wrangler d1 migrations apply vreg --remote
node ..\tools\create-admin.mjs ban@congty.vn "Họ Tên" --remote
.\deploy.cmd                             # build Rust + deploy Worker API "vreg-api"

cd ..\web
copy .env.example .env                      # sửa PUBLIC_SITE_URL, nguồn ảnh vệ tinh…
npx cf auth login                           # lần đầu: CLI "cf" của Cloudflare (adapter Astro mới deploy bằng cf)
npm run deploy                              # Worker website "vreg-web" (tự tạo KV SESSION của Astro)
```

Tên miền chính `cudahomeland.com` (zone trên Cloudflare) được gắn tự động khi deploy web, qua `domains` trong `web/cloudflare.config.ts`. Tên miền cũ `cudahomeland.vn` và các bản `www` vẫn gắn vào website nhưng chuyển 301 (POST: 308) về `https://cudahomeland.com` giữ nguyên đường dẫn (`web/src/lib/mainHost.ts`). Quy trình deploy đầy đủ: `.claude/skills/deploy/SKILL.md`.
Gửi `https://<tên miền>/sitemap.xml` cho Google Search Console.

## Chuyển dữ liệu từ hệ thống cũ

```powershell
cd cloudflare\tools
npm install
node migrate-from-postgres.mjs export --database-url postgresql://vreg:...@localhost:5432/vreg   # chỉ đọc Postgres
node migrate-from-postgres.mjs import-d1 --remote
node migrate-from-postgres.mjs upload-r2 --storage ..\..\storage --remote
```

Phiên đăng nhập cũ không chuyển – người dùng đăng nhập lại (mật khẩu giữ nguyên). Kho file rất lớn nên dùng `rclone` với
S3 API của R2 thay cho `upload-r2`. Sau khi chuyển, các lớp ảnh quy hoạch sẽ được dựng lại tile tự động khi người quản trị mở
khu quản trị lần đầu.
