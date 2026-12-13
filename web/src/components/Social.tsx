'use client';

import { useEffect, useState } from 'react';
import { SOCIAL_NETWORKS, type SiteSettings, type SocialLinks, type SocialNetwork } from '@/shared/types';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';

export const SOCIAL_LABEL: Record<SocialNetwork, string> = { facebook: 'Facebook', tiktok: 'TikTok', youtube: 'YouTube' };

/** Biểu tượng từng kênh (SVG đơn sắc, tô bằng currentColor). */
export function SocialIcon({ net, size = 18 }: { net: SocialNetwork; size?: number }) {
  const p = { width: size, height: size, viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': true } as const;
  if (net === 'facebook') {
    return <svg {...p}><path d="M13.5 21v-7.5h2.6l.4-3h-3V8.6c0-.9.3-1.5 1.6-1.5h1.6V4.4c-.3 0-1.2-.1-2.3-.1-2.3 0-3.9 1.4-3.9 4v2.2H7.9v3h2.6V21h3z" /></svg>;
  }
  if (net === 'tiktok') {
    return <svg {...p}><path d="M16.6 3c.3 2.2 1.6 3.6 3.9 3.8v2.7c-1.4.1-2.6-.3-3.9-1.1v5.3c0 6.7-7.3 8.8-10.2 4C4.5 14.6 5.6 9 11.6 8.8v2.8c-.5.1-1 .2-1.4.3-1.4.5-2.2 1.4-2 3 .5 3.1 6.1 4 5.6-2V3h2.8z" /></svg>;
  }
  return <svg {...p}><path d="M21.6 7.2a2.5 2.5 0 0 0-1.8-1.8C18.2 5 12 5 12 5s-6.2 0-7.8.4A2.5 2.5 0 0 0 2.4 7.2C2 8.8 2 12 2 12s0 3.2.4 4.8a2.5 2.5 0 0 0 1.8 1.8C5.8 19 12 19 12 19s6.2 0 7.8-.4a2.5 2.5 0 0 0 1.8-1.8c.4-1.6.4-4.8.4-4.8s0-3.2-.4-4.8zM10 15V9l5.2 3L10 15z" /></svg>;
}

// Tải một lần cho cả trang (nhiều chỗ dùng chung: nút mạng xã hội, trang Liên hệ…)
let cache: Promise<SiteSettings | null> | null = null;
function loadSettings(): Promise<SiteSettings | null> {
  cache ??= fetch(`${API}/site-settings`)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
    .then((s: SiteSettings | null) => { if (!s) cache = null; return s; });
  return cache;
}

/** Cài đặt chung công khai (mạng xã hội, thông tin liên hệ); null khi đang tải / lỗi. */
export function useSiteSettings(): SiteSettings | null {
  const [s, setS] = useState<SiteSettings | null>(null);
  useEffect(() => {
    let alive = true;
    loadSettings().then((x) => alive && setS(x));
    return () => { alive = false; };
  }, []);
  return s;
}

export function useSocialLinks(): SocialLinks | null {
  return useSiteSettings()?.social ?? null;
}

/** Các nút kênh mạng xã hội; kênh chưa nhập đường dẫn thì không hiện, không có kênh nào thì không hiện gì. */
export function SocialLinksBar({ className = '' }: { className?: string }) {
  const links = useSocialLinks();
  const items = SOCIAL_NETWORKS.filter((n) => links?.[n]);
  if (!items.length) return null;
  return (
    <span className={`social ${className}`.trim()}>
      {items.map((n) => (
        <a key={n} href={links![n]!} target="_blank" rel="noopener noreferrer" className={`social-btn ${n}`}
          title={`${SOCIAL_LABEL[n]} CUDA Home Land`} aria-label={`${SOCIAL_LABEL[n]} CUDA Home Land`}>
          <SocialIcon net={n} />
        </a>
      ))}
    </span>
  );
}
