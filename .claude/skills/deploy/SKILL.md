---
name: deploy
description: Deploy bản Cloudflare của CUDA Home Land (Worker API Rust "vreg-api" + website Astro "vreg-web", D1 "vreg", R2 "vreg-files", tên miền chính cudahomeland.com, tên miền cũ cudahomeland.vn chuyển 301 về) lên production rồi kiểm tra sau deploy. Dùng khi người dùng nói "deploy", "deploy luôn", "đẩy lên Cloudflare", "lên production", "/deploy", hoặc ở bước 4 của skill ban-giao khi người dùng đồng ý deploy. Không dùng để chạy local (xem ban-giao bước 3).
---

# Deploy lên Cloudflare

Repo: `cloudflare/` (git riêng `github.com/cudahomeland/cudahomeland`, nhánh `main`). Trả lời người dùng bằng tiếng Việt.
Giữ danh sách việc (update_plan) theo các bước dưới. Chỉ deploy khi người dùng đã đồng ý trong lượt này (một câu "deploy luôn" trước đó không áp dụng cho lần sau).

| Thành phần | Tên trên Cloudflare | Cách deploy |
|---|---|---|
| API Rust | Worker `vreg-api` | `api\deploy.cmd` (wrangler) |
| Website Astro | Worker `vreg-web` (gọi API qua Service Binding `API`) | `npm run deploy` trong `web/` (CLI `cf`, **không** dùng `wrangler deploy`: bị từ chối) |
| CSDL | D1 `vreg` (`database_id` thật trong `api/wrangler.toml`) | `wrangler d1 migrations apply vreg --remote` |
| File | R2 `vreg-files` | `tools/migrate-from-postgres.mjs upload-r2 --remote` |
| Tên miền | zone `cudahomeland.com` (chính) + `cudahomeland.vn` (cũ, chuyển 301), `domains` trong `web/cloudflare.config.ts` | tự gắn khi deploy web |

## 1. Kiểm tra trước khi deploy

1. `git -C cloudflare status --short`: thay đổi chưa commit → commit + push trước (message tiếng Việt, dòng attribution theo nhắc nhở hệ thống). Không commit `.dev.vars`, `.env`, `tools/out/`.
2. Có file mới trong `api/migrations/` so với lần deploy trước → ghi nhớ để chạy bước 2.
3. Build thử:
   - API: `cargo check --target wasm32-unknown-unknown --release` trong `cloudflare/api` (PATH cần `%USERPROFILE%\.cargo\bin`).
   - Web: `npx tsc --noEmit` trong `cloudflare/web`.
4. Nếu các thay đổi chưa chạy e2e (xem skill ban-giao bước 1), nói rõ với người dùng rằng bản này chưa qua e2e trước khi deploy.

## 2. Migration D1 (chỉ khi có migration mới)

```powershell
cd cloudflare\api; npx wrangler d1 migrations apply vreg --remote
```
Migration xoá/đổi cột trên dữ liệu thật → hỏi người dùng trước, nêu rõ bảng bị ảnh hưởng.

## 3. Deploy API trước, web sau

Web gọi API qua Service Binding, nên API mới phải lên trước khi web dùng route mới.

```powershell
& "C:\Users\admin\OneDrive\Desktop\Web cuda homeland\cloudflare\api\deploy.cmd"
```
- Chạy bằng PowerShell (`&`). Gọi `cmd //c deploy.cmd` từ Git Bash sẽ báo không tìm thấy file.
- `deploy.cmd` chỉ được chứa chú thích ASCII: dấu tiếng Việt trong file `.cmd` làm cmd lỗi.
- Thành công khi có dòng `Uploaded vreg-api` và `Current Version ID`. "No targets deployed" là bình thường, vì API không có route riêng.

```powershell
Set-Location "C:\Users\admin\OneDrive\Desktop\Web cuda homeland\cloudflare\web"; npm run deploy
```
- Build Astro rồi `cf deploy --prebuilt`. Thành công khi có `Deployed vreg-web triggers` kèm `cudahomeland.com (custom domain)`.
- Lỗi xác thực → `npx cf auth login` (OAuth device flow): đưa mã/link cho người dùng duyệt, **không** tự duyệt.
- Lệnh có thể chạy quá 2 phút: dùng timeout dài hoặc chạy nền rồi chờ thông báo.

## 4. Đẩy dữ liệu R2 (chỉ khi có file/tile mới dựng ở local)

- Tile ảnh quy hoạch dựng trong trình duyệt admin (`web/src/processing/tiles.ts`, từ ảnh gốc qua `/admin/files/:id/rendered`), lưu ở khoá `projects/<p>/files/<f>/tiles-<layer>-<clipKey>/z/x/y.webp` + `done.json`.
- Đẩy tile trước, `done.json` sau cùng (tách thành 2 thư mục rồi `upload-r2 --storage <dir> --with-tile-cache --remote`), để site không coi một lớp là xong khi tile còn thiếu.
- Sau khi đẩy tile, cập nhật `source_config.minzoom/maxzoom` của lớp trên D1 remote theo D1 local. Nếu không, client không xin zoom mới.
- Ghi đè tile cùng khoá → xoá cache edge (bước 5), vì tile công khai được cache 30 ngày (`s-maxage`).
- Lưu ý D1 local: tên file sqlite trong `api/.wrangler/state/v3/d1/` phụ thuộc `database_id`. Đổi `database_id` thì local sẽ mở DB trống, cần chép file cũ sang tên mới.

## 5. Kiểm tra sau deploy

DNS nhà mạng có thể chậm: kiểm tra bằng `curl --resolve cudahomeland.com:443:<IP>` với IP lấy từ DoH 1.1.1.1, hoặc qua `https://vreg-web.cudahomeland.workers.dev`.
- 200: `/`, `/tin-tuc`, `/tai-lieu`, `/lien-he`, `/sitemap.xml`, `/llms.txt`, `/api/v1/health`; trang không tồn tại → 404.
- `https://cudahomeland.vn/x`, `https://www.cudahomeland.vn/x`, `https://www.cudahomeland.com/x` → 301 về `https://cudahomeland.com/x`.
- Tile: gọi cùng một URL tile 2 lần, lần 2 phải có `CF-Cache-Status: HIT`. Cache edge chỉ chạy trên tên miền riêng, không chạy trên workers.dev.
- Mở trang chủ trong Browser pane: bản đồ hiện, không lỗi console, bấm một tin đăng thấy ảnh. Pane ẩn sẽ bị hãm tốc (đo thời gian không chính xác) → `show_pane` trước khi đo.
- Xoá cache edge khi cần: `npx cf cache purge -z cudahomeland.com --body "{\"purge_everything\":true}" -f` (hoặc `{"prefixes":["cudahomeland.com/api/v1/layers/<id>/"]}` để chỉ xoá tile một lớp; thử `--dry-run` trước).
- **Không** đăng nhập production bằng tài khoản mẫu và không tạo/sửa/xoá dữ liệu thật để thử.

## 6. Tự kiểm tra production và báo cáo

1. Tự smoke test **chỉ đọc** trên `https://cudahomeland.com` bằng trình duyệt built-in (không đăng nhập, không ghi dữ liệu): các trang/chức năng vừa đổi, khổ điện thoại 360/375/390 khi có đổi giao diện, desktop không đổi. Không nhờ phiên khác.
2. Báo người dùng: version ID, link, kết quả kiểm tra, việc còn lại.
3. Bản lỗi → rollback: `npx wrangler rollback` trong `api/` (API) hoặc `npx cf` lệnh rollback của Worker `vreg-web` (tìm bằng `cf cli search "rollback worker deployment"`). Hỏi người dùng trước khi rollback.
