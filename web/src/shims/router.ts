// Bộ định tuyến tối giản thay cho next/navigation.
// - Trong khu quản trị (/admin/*): điều hướng không tải lại trang (history API) – AdminApp vẽ lại theo URL.
// - Các trang công khai: tải trang mới (Astro render sẵn ở server, tốt cho SEO).
import { createContext, useContext, useMemo, useSyncExternalStore } from 'react';

const EVENT = 'vreg:navigate';
const isBrowser = typeof window !== 'undefined';

/** URL ban đầu khi render ở server (Astro truyền vào qua RouteProvider). */
export const ServerUrlContext = createContext<string>('/');
export const ParamsContext = createContext<Record<string, string>>({});

function subscribe(cb: () => void) {
  window.addEventListener('popstate', cb);
  window.addEventListener(EVENT, cb);
  return () => {
    window.removeEventListener('popstate', cb);
    window.removeEventListener(EVENT, cb);
  };
}

function useHref(): string {
  const server = useContext(ServerUrlContext);
  return useSyncExternalStore(
    isBrowser ? subscribe : () => () => undefined,
    () => window.location.pathname + window.location.search,
    () => server,
  );
}

// Chuyển trang không tải lại: trong khu quản trị, hoặc chỉ đổi tham số lọc (?…) trên cùng một trang
const spa = (from: string, to: string) => from === to || (from.startsWith("/admin") && to.startsWith("/admin"));

/** force: người gọi biết trang đích dùng chung màn hình hiện tại (vd tab Tin tức /tin-tuc ↔ /tin-tuc/<nhóm>) → không tải lại. */
export function navigate(href: string, replace = false, scroll = true, force = false) {
  const url = new URL(href, window.location.href);
  if (url.origin !== window.location.origin || !(force || spa(window.location.pathname, url.pathname))) {
    if (replace) window.location.replace(url.href);
    else window.location.assign(url.href);
    return;
  }
  const target = url.pathname + url.search + url.hash;
  if (replace) window.history.replaceState(null, '', target);
  else window.history.pushState(null, '', target);
  if (!url.hash && scroll) window.scrollTo(0, 0);
  window.dispatchEvent(new Event(EVENT));
}

export function usePathname(): string {
  return useHref().split('?')[0];
}

export function useSearchParams(): URLSearchParams {
  const href = useHref();
  const q = href.includes('?') ? href.slice(href.indexOf('?')) : '';
  return useMemo(() => new URLSearchParams(q), [q]);
}

export function useParams<T extends Record<string, string> = Record<string, string>>(): T {
  return useContext(ParamsContext) as T;
}

const router = {
  push: (href: string, o?: { scroll?: boolean; spa?: boolean }) => navigate(href, false, o?.scroll ?? true, o?.spa),
  replace: (href: string, o?: { scroll?: boolean; spa?: boolean }) => navigate(href, true, o?.scroll ?? true, o?.spa),
  back: () => window.history.back(),
  forward: () => window.history.forward(),
  refresh: () => window.location.reload(),
  prefetch: () => undefined,
};

export function useRouter() {
  return router;
}

export function notFound(): never {
  throw new Error('NOT_FOUND');
}

export function redirect(href: string): never {
  if (isBrowser) navigate(href, true);
  throw new Error('REDIRECT');
}
