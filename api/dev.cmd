@echo off
rem Chạy API Worker cục bộ (D1 + R2 giả lập) tại http://localhost:8787
rem Thêm Rust (cargo, worker-build) và MinGW (dlltool) vào PATH của phiên này.
setlocal
set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
for /d %%D in ("%LOCALAPPDATA%\Microsoft\WinGet\Packages\BrechtSanders.WinLibs*") do set "PATH=%%D\mingw64\bin;%PATH%"
set WRANGLER_HIDE_BANNER=true
cd /d "%~dp0"
npx wrangler dev --local --port 8787 %*
