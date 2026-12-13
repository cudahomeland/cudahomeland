import { forwardRef, type AnchorHTMLAttributes, type MouseEvent } from 'react';
import { navigate } from './router';

type Props = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & {
  href: string | { pathname?: string; query?: Record<string, string> };
  prefetch?: boolean;
  replace?: boolean;
  scroll?: boolean;
};

/** Thay cho next/link: thẻ <a> thật (máy tìm kiếm đọc được); trong khu quản trị chuyển trang không tải lại. */
const Link = forwardRef<HTMLAnchorElement, Props>(function Link({ href, prefetch: _p, replace, scroll: _s, onClick, ...rest }, ref) {
  const url = typeof href === 'string' ? href : `${href.pathname ?? ''}${href.query ? `?${new URLSearchParams(href.query)}` : ''}`;
  function click(e: MouseEvent<HTMLAnchorElement>) {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || rest.target === '_blank') return;
    const target = new URL(url, window.location.href);
    if (target.origin !== window.location.origin) return;
    const here = window.location.pathname;
    const same = target.pathname === here;
    if (!same && !(here.startsWith('/admin') && target.pathname.startsWith('/admin'))) return;
    e.preventDefault();
    navigate(url, replace);
  }
  return <a ref={ref} href={url} onClick={click} {...rest} />;
});

export default Link;
