// Tên miền chính của website. Tên miền cũ (cudahomeland.vn) và bản www chuyển vĩnh viễn về đây,
// giữ nguyên đường dẫn và tham số, để Google dồn thứ hạng của link cũ sang tên miền mới.
export const MAIN_HOST = 'cudahomeland.com';
const OLD_HOSTS = new Set(['cudahomeland.vn', 'www.cudahomeland.vn']);

/** Địa chỉ tương ứng trên tên miền chính nếu cần chuyển hướng, ngược lại null. */
export function mainUrl(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  const old = OLD_HOSTS.has(host);
  if (!old && !host.startsWith('www.')) return null;
  const u = new URL(url);
  u.protocol = 'https:';
  u.hostname = old ? MAIN_HOST : host.slice(4);
  u.port = '';
  return u.toString();
}
