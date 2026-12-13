// Chuyển mọi request /api/v1/* tới Worker API (cùng tên miền → cookie phiên first-party, không cần CORS).
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { apiFetch } from '@/server/api';

export const prerender = false;

// Ảnh bản đồ (tile + ảnh lớp quy hoạch) công khai: cache tại máy chủ biên Cloudflare gần người xem nhất,
// lần sau không phải gọi Worker API / D1 / R2 → phóng to, kéo bản đồ mượt như bản đồ nền.
const EDGE_CACHEABLE = /^layers\/[0-9a-f-]{36}\/(tiles\/\d+\/\d+\/\d+|image)$/i;
const EDGE_TTL = 30 * 24 * 3600; // URL có ?v=<phiên bản> → nội dung cố định

type CfCaches = CacheStorage & { default: Cache };
type Ctx = { waitUntil(p: Promise<unknown>): void };

async function edgeCache(): Promise<Cache | null> {
  try {
    return (globalThis.caches as CfCaches | undefined)?.default ?? null;
  } catch {
    return null;
  }
}

// Thời gian nhớ kết quả "lớp còn công khai" tại mỗi máy chủ biên (giây). Ẩn lớp → tối đa chừng này giây sau
// khách không còn thấy ảnh. 0 = luôn hỏi API (dùng khi chạy e2e).
function accessTtl(): number {
  const v = Number((env as Record<string, unknown>).LAYER_ACCESS_TTL ?? 60);
  return Number.isFinite(v) && v >= 0 ? v : 60;
}

function waitUntilOf(locals: unknown): ((p: Promise<unknown>) => void) | null {
  const l = locals as { cfContext?: Ctx; runtime?: { ctx?: Ctx } };
  const ctx = l.cfContext ?? l.runtime?.ctx;
  return ctx ? (p) => ctx.waitUntil(p) : null;
}

async function layerStillPublic(cache: Cache, url: URL, path: string, locals: unknown): Promise<boolean> {
  const id = path.split('/')[1];
  const ttl = accessTtl();
  const markerKey = new Request(`${url.origin}/__edge/layer-public/${id}`, { method: 'GET' });
  if (ttl > 0 && (await cache.match(markerKey))) return true;
  let ok = false;
  try {
    ok = (await apiFetch(`/layers/${id}/access`, { method: 'GET' })).status === 204;
  } catch {
    return false; // API không trả lời → không mạo hiểm trả ảnh có thể đã bị ẩn
  }
  if (ok && ttl > 0) {
    const put = cache.put(markerKey, new Response('1', { headers: { 'Cache-Control': `public, max-age=${ttl}` } })).catch(() => {});
    const wu = waitUntilOf(locals);
    if (wu) wu(put);
    else await put;
  }
  return ok;
}

export const ALL: APIRoute = async ({ request, params, locals }) => {
  const url = new URL(request.url);
  const path = params.path ?? '';
  const cacheable = request.method === 'GET' && EDGE_CACHEABLE.test(path) && !request.headers.has('range');
  const cache = cacheable ? await edgeCache() : null;
  // Khoá cache chỉ gồm URL (không cookie) – chỉ phản hồi "public" mới được lưu nên không lộ ảnh lớp riêng tư
  const cacheKey = new Request(url.toString(), { method: 'GET' });
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      // Lớp có thể vừa bị ẩn/gỡ công bố → kiểm tra quyền xem (kết quả nhớ ngắn hạn) trước khi trả bản cache
      if (await layerStillPublic(cache, url, path, locals)) return hit;
      await cache.delete(cacheKey).catch(() => false);
    }
  }

  const headers = new Headers(request.headers);
  headers.delete('host');
  // Chống CSRF ngay tại cổng: request ghi từ trình duyệt phải đến từ chính website này.
  const origin = headers.get('origin');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    if (origin && origin !== url.origin) {
      return Response.json({ statusCode: 403, error: 'Forbidden', message: 'Origin không hợp lệ' }, { status: 403 });
    }
    headers.delete('origin'); // đã kiểm tra ở trên; API phía sau không biết tên miền website
  }
  const init: RequestInit & { duplex?: string } = {
    method: request.method,
    headers,
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
    redirect: 'manual',
  };
  if (init.body) init.duplex = 'half';
  init.signal = request.signal;
  let res: Response;
  try {
    res = await apiFetch(`/${path}${url.search}`, init);
  } catch (e) {
    // Worker API không trả lời (đang khởi động lại, quá giới hạn CPU, Service Binding lỗi) → JSON 503, không lộ stack trace
    if (request.signal.aborted) return new Response(null, { status: 499 }); // trình duyệt đã huỷ (zoom/kéo bản đồ)
    console.error('API không phản hồi', e);
    return Response.json(
      { statusCode: 503, error: 'Service Unavailable', message: 'Máy chủ dữ liệu tạm thời không phản hồi, vui lòng thử lại' },
      { status: 503, headers: { 'Retry-After': '5', 'Cache-Control': 'no-store' } },
    );
  }
  const out = new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });

  const cc = out.headers.get('cache-control') ?? '';
  if (cache && (out.status === 200 || out.status === 204) && /\bpublic\b/.test(cc) && !out.headers.has('set-cookie')) {
    // Lưu bản sao ở biên với TTL dài hơn (s-maxage chỉ áp dụng cho cache Cloudflare, trình duyệt vẫn theo max-age);
    // ô trống của bộ tile đang dựng (max-age ngắn) giữ nguyên thời hạn ngắn.
    const maxAge = Number(/max-age=(\d+)/.exec(cc)?.[1] ?? 0);
    const stored = out.clone();
    const h = new Headers(stored.headers);
    h.set('Cache-Control', maxAge >= 86400 ? `${cc}, s-maxage=${EDGE_TTL}` : cc);
    const put = cache.put(cacheKey, new Response(stored.body, { status: stored.status, headers: h })).catch(() => {});
    const wu = waitUntilOf(locals);
    if (wu) wu(put);
    else await put;
  }
  return out;
};
