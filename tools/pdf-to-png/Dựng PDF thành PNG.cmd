@echo off
chcp 65001 >nul
rem Kéo thả một hoặc nhiều file PDF vào file này để dựng thành ảnh PNG (cùng thư mục với file PDF).
cd /d "%~dp0"
if not exist node_modules\mupdf (
  echo Lần đầu dùng: đang cài MuPDF...
  call npm install --no-audit --no-fund
)
node --max-old-space-size=8000 "%~dp0pdf-to-png.mjs" %*
echo.
pause
