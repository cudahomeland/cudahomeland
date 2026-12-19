// Header bảo mật cho mọi trang do Astro render (giống cấu hình Next.js cũ).
import { defineMiddleware } from 'astro:middleware';

const CSP = [
  "default-src 'self'",
  // 'unsafe-eval': giao diện widget CesiumJS (knockout); 'wasm-unsafe-eval': bộ giải nén mô hình 3D (Draco/KTX2)
  // static.cloudflareinsights.com: beacon Cloudflare Web Analytics (Cloudflare tự chèn vào trang)
  // blob:: worker của Cesium (dựng lưới mặt đất) nạp mã bằng importScripts(blob:…) — thiếu thì cảnh 3D đen xì, chỉ còn sao
  // www.googletagmanager.com: thẻ Google (Tag Manager/Analytics); số liệu gửi về *.google-analytics.com qua connect-src https:
  "script-src 'self' blob: https://static.cloudflareinsights.com https://www.googletagmanager.com 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https: data: blob:",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  'frame-src \'self\' blob: https://www.youtube-nocookie.com https://www.youtube.com https://maps.google.com https://www.google.com',
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export const onRequest = defineMiddleware(async (ctx, next) => {
  // www.cudahomeland.vn → cudahomeland.vn (một địa chỉ chuẩn cho SEO)
  if (ctx.url.hostname.startsWith("www.")) {
    const u = new URL(ctx.url);
    u.hostname = u.hostname.slice(4);
    return Response.redirect(u.toString(), 301);
  }
  const res = await next();
  // API (Worker Rust) tự đặt header của nó
  if (ctx.url.pathname.startsWith('/api/')) return res;
  const h = res.headers;
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('X-Frame-Options', 'DENY');
  h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self), payment=()');
  if (import.meta.env.PROD) {
    h.set('Content-Security-Policy', CSP);
    h.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  return res;
});
