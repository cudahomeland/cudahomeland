---
name: ban-giao
description: Quy trình bàn giao sau khi xong một phần việc của bản Cloudflare (Rust Worker + Astro) — tự review, tự viết/chạy e2e Playwright, sửa lỗi, chạy local để test, tự commit + push lên GitHub (repo cudahomeland), rồi hỏi người dùng có deploy lên Cloudflare không. Dùng khi người dùng nói "bàn giao", "xong rồi", "/ban-giao", hoặc khi vừa hoàn thành một tính năng/sửa lỗi trong thư mục cloudflare/.
---

# Bàn giao bản Cloudflare

Áp dụng cho repo `cloudflare/` (repo git riêng: `github.com/cudahomeland/cudahomeland`, nhánh `main`).
**Không** commit vào repo cũ `batdongsan.tv` (thư mục cha). Mọi lệnh git chạy với `git -C cloudflare` hoặc `cd cloudflare`.

Giữ danh sách việc (update_plan) theo đúng 4 bước dưới đây. Trả lời người dùng bằng tiếng Việt.

## 1. Tự review và viết test (không nhờ phiên khác)

Người dùng yêu cầu (2026-12-14): **không** gửi việc sang phiên "CUDA Homeland website e2e tests" nữa — tự làm để đỡ mất thời gian.

1. Tự review diff: `git -C cloudflare diff`; soát lỗi logic, thứ tự CSS (luật @media phải đặt SAU luật gốc), desktop không bị ảnh hưởng.
2. Viết/cập nhật e2e trong `cloudflare/e2e/tests/` (API: `tests/api/`, trình duyệt: `tests/browser/`; giao diện điện thoại gom ở `bottom-sheet.spec.ts`, `analysis-mobile.spec.ts`). Thay đổi UI điện thoại: kiểm ở 360/375/390 (isMobile, hasTouch) và desktop 1366.
3. Chạy test liên quan: trong `cloudflare/e2e` — `npx playwright test tests/browser/<file>.spec.ts` (chạy nền nếu > 2 phút). Tự dựng API 8788 + web 4322, không đụng dev server 8787/4321.

## 2. Sửa lỗi

- Test đỏ → kiểm chứng lỗi thật hay test sai, sửa rồi chạy lại tới khi đạt.
- Sau khi sửa: `cargo check --target wasm32-unknown-unknown --release` trong `cloudflare/api` (PATH cần `%USERPROFILE%.cargoin`), `npx tsc --noEmit` trong `cloudflare/web`.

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
4. Chỉ khi người dùng đồng ý deploy: làm theo skill **deploy** (`.claude/skills/deploy/SKILL.md`): migration, API rồi web, kiểm tra sau deploy và tự smoke test production ở chế độ chỉ đọc.
