---
name: ban-giao
description: Quy trình bàn giao sau khi xong một phần việc của bản Cloudflare (Rust Worker + Astro) — gửi phiên "CUDA Homeland website e2e tests" review và viết e2e, sửa lỗi được báo, chạy local để test, tự commit + push lên GitHub (repo cudahomeland), rồi hỏi người dùng đã test chưa và có deploy lên Cloudflare không. Dùng khi người dùng nói "bàn giao", "xong rồi gửi review", "/ban-giao", hoặc khi vừa hoàn thành một tính năng/sửa lỗi trong thư mục cloudflare/.
---

# Bàn giao bản Cloudflare

Áp dụng cho repo `cloudflare/` (repo git riêng: `github.com/cudahomeland/cudahomeland`, nhánh `main`).
**Không** commit vào repo cũ `batdongsan.tv` (thư mục cha). Mọi lệnh git chạy với `git -C cloudflare` hoặc `cd cloudflare`.

Giữ danh sách việc (update_plan) theo đúng 4 bước dưới đây. Trả lời người dùng bằng tiếng Việt.

## 1. Gửi phiên e2e review và viết test

1. Tìm phiên review: `ListAgents`, chọn phiên có tên chứa "e2e" (hiện là **CUDA Homeland website e2e tests**). Không tìm thấy → báo người dùng và dừng bước này.
2. Soạn tin (SendMessage tới đúng tên phiên) gồm:
   - Phạm vi thay đổi: `git -C cloudflare status --short` và `git -C cloudflare diff --stat` (so với commit gần nhất), tóm tắt các module/route/trang mới.
   - Cách chạy local (xem bước 3) và tài khoản thử: chỉ nói tạo bằng `tools/create-admin.mjs`, **không** gửi mật khẩu thật.
   - Điểm cần chú ý khi review (thay đổi rủi ro, hạn chế đã biết).
   - Yêu cầu: review mã, viết/cập nhật e2e trong `cloudflare/e2e/` theo `e2e/PLAN.md`, chạy test, **gửi lại danh sách lỗi** (file:dòng, cách tái hiện). Nhắc phiên review không sửa `api/src` hay `web/src` — phiên build sửa.
3. Kết thúc lượt và chờ phiên kia trả lời (thông báo tự đến; không poll, không tự đoán kết quả).

## 2. Sửa lỗi được báo

- Kiểm chứng từng lỗi trước khi sửa (đọc mã / tái hiện). Lỗi không đúng → trả lời phiên review lý do.
- Sau khi sửa: `cargo check --target wasm32-unknown-unknown --release` trong `cloudflare/api` (PATH cần `%USERPROFILE%\.cargo\bin`), `npx tsc --noEmit` và `npm run build` trong `cloudflare/web`.
- Gửi lại phiên review danh sách đã sửa để chạy lại e2e; lặp tới khi phiên review báo đạt (hoặc chỉ còn lỗi người dùng cần quyết định).

## 3. Chạy local để test

- API: `preview_start` cấu hình `cf-api` (chạy `cloudflare/api/dev.cmd`, cổng 8787). Lần đầu / có migration mới:
  `npx wrangler d1 migrations apply vreg --local` trong `cloudflare/api`.
- Web: `preview_start` cấu hình `cf-web` (`astro dev`, cổng 4321; tự gọi API ở 8787).
- Kiểm tra nhanh: `/`, `/tin-tuc`, `/tai-lieu`, `/lien-he`, `/admin`, `/sitemap.xml`, `/llms.txt`, `/api/v1/health` trả 200; không lỗi console. Chụp màn hình trang chủ làm bằng chứng.
- Báo người dùng link http://localhost:4321 và http://localhost:4321/admin.

## 4. Commit + push, rồi hỏi người dùng

1. `git -C cloudflare add -A` (kiểm tra không có `.dev.vars`, `.env`, `tools/out/`, `public/cesium` – đã có trong `.gitignore`), commit message tiếng Việt mô tả thay đổi, kết thúc bằng dòng attribution theo nhắc nhở hệ thống.
2. `git -C cloudflare push origin main`. Push lỗi (xác thực, xung đột) → báo nguyên văn lỗi, không force-push.
3. Kết thúc bằng **một câu hỏi** cho người dùng: đã test trên local chưa, có deploy lên Cloudflare không (AskUserQuestion: "Đã test, deploy luôn" / "Chưa, để mình test" / "Không deploy").
4. Chỉ khi người dùng đồng ý deploy: làm theo mục "Triển khai lên Cloudflare" trong `cloudflare/README.md`
   (`wrangler d1 migrations apply vreg --remote`, `wrangler deploy` cho `api/`, `npm run deploy` cho `web/`). Cần `database_id` thật trong
   `api/wrangler.toml` — chưa có thì hỏi người dùng trước khi tạo tài nguyên mới (`wrangler d1 create`, `r2 bucket create`).
