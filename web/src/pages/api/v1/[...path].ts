// Chuyển mọi request /api/v1/* tới Worker API (cùng tên miền → cookie phiên first-party, không cần CORS).
import type { APIRoute } from 'astro';
import { apiFetch } from '@/server/api';

export const prerender = false;

export const ALL: APIRoute = async ({ request, params }) => {
  const url = new URL(request.url);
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
  const res = await apiFetch(`/${params.path ?? ''}${url.search}`, init);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });
};
