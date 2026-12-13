@echo off
rem Build va deploy API Worker "vreg-api" len Cloudflare (worker-build --release).
rem Thêm Rust (cargo, worker-build) và MinGW (dlltool) vào PATH của phiên này.
setlocal
set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
for /d %%D in ("%LOCALAPPDATA%\Microsoft\WinGet\Packages\BrechtSanders.WinLibs*") do set "PATH=%%D\mingw64\bin;%PATH%"
set WRANGLER_HIDE_BANNER=true
cd /d "%~dp0"
npx wrangler deploy %*
