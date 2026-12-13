// Gọi API (Worker Rust) từ phía server của Astro qua Service Binding "API".
// Khi chạy `astro dev` không có binding → gọi thẳng API_DEV_URL (mặc định http://localhost:8787).
import { env } from 'cloudflare:workers';

type Fetcher = { fetch: (req: Request) => Promise<Response> };
const DEV_URL = (env as Record<string, unknown>).API_DEV_URL as string | undefined;

export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const binding = (env as Record<string, unknown>).API as Fetcher | undefined;
  if (binding && typeof binding.fetch === 'function' && !DEV_URL) {
    return binding.fetch(new Request(`https://api.internal/api/v1${path}`, init));
  }
  return fetch(`${DEV_URL ?? 'http://localhost:8787'}/api/v1${path}`, init);
}

/** GET JSON; null nếu 404 hoặc lỗi (trang vẫn render, island tự tải lại phía trình duyệt). */
export async function apiGet<T>(path: string): Promise<T | null> {
  try {
    const r = await apiFetch(path, { headers: { accept: 'application/json' } });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  }
}

export const SITE_NAME = 'CUDA Home Land';
export const SITE_TAGLINE = 'An cư đất lành';
export const SITE_DESCRIPTION =
  'CUDA Home Land – bản đồ GIS bất động sản đa dự án trên toàn quốc: tra cứu quy hoạch, lô đất, giá bán, pháp lý, ảnh 360° và mô hình 3D.';

/** Cắt mô tả meta ~160 ký tự theo ranh giới từ. */
export function clip(text: string | null | undefined, max = 160): string {
  const t = (text ?? '').replace(/[#*>\[\]!`_]/g, '').replace(/\(https?:[^)]*\)/g, '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
}

export const fmtPrice = (v: number | null) => {
  if (v == null) return 'Liên hệ';
  if (v >= 1e9) return `${(v / 1e9).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} tỷ`;
  if (v >= 1e6) return `${(v / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 0 })} triệu`;
  return `${v.toLocaleString('vi-VN')} đ`;
};

export const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) : '');
