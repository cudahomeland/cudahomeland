'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { newsListHref, type NewsSummary } from '@/shared/types';
import { fmtNewsDate } from '@/lib/markdown';
import { fmtViews } from '@/lib/property';
import { SocialLinksBar } from './Social';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';

/** Thanh đầu trang cho các trang Tin tức và Kho tài liệu. */
export function NewsTop() {
  const path = usePathname() ?? '';
  const cur = (href: string) => (path === href || path.startsWith(href + '/') ? 'page' as const : undefined);
  return (
    <header className="pd-top">
      <a href="/" className="logo" title="Về trang chủ"><img src="/logo.png" alt="CUDA Home Land" width={161} height={40} /></a>
      <nav className="row" style={{ gap: 16 }}>
        <Link href="/cao-tang" aria-current={cur('/cao-tang')}>Cao tầng</Link>
        <Link href="/tin-tuc" aria-current={cur('/tin-tuc')}>Tin tức</Link>
        <Link href="/tai-lieu" aria-current={cur('/tai-lieu')}>Kho tài liệu</Link>
        <Link href="/lien-he" aria-current={cur('/lien-he')}>Liên hệ</Link>
        <SocialLinksBar />
      </nav>
    </header>
  );
}

/** Thẻ một bài viết trong danh sách. */
export function NewsCard({ n, big = false }: { n: NewsSummary; big?: boolean }) {
  return (
    <Link href={`/tin-tuc/${n.slug}`} className={`news-card${big ? ' big' : ''}`}>
      <div className="news-card-img">
        {n.coverUrl ? <img src={n.coverUrl} alt="" loading="lazy" /> : <img src="/logo.png" alt="" className="placeholder" />}
      </div>
      <div className="news-card-body">
        <div className="news-tags">
          {n.projects.length ? n.projects.map((p) => <span key={p.id} className="news-tag">{p.name}</span>) : <span className="news-tag">Tin chung</span>}
        </div>
        <h3>{n.title}</h3>
        {n.summary && <p>{n.summary}</p>}
        <small className="muted">{fmtNewsDate(n.publishedAt)} · 👁 {fmtViews(n.viewCount)}</small>
      </div>
    </Link>
  );
}

const tagsOf = (n: NewsSummary) => (n.projects.length ? n.projects.map((p) => p.name) : ['Tin chung']);

/** Tin nổi bật lớn: ảnh phủ toàn khung, tiêu đề nằm trên ảnh. */
export function NewsHero({ n }: { n: NewsSummary }) {
  return (
    <Link href={`/tin-tuc/${n.slug}`} className="news-hero-card">
      {n.coverUrl ? <img src={n.coverUrl.replace('?size=thumb', '')} alt="" /> : <img src="/logo.png" alt="" className="placeholder" />}
      <div className="news-hero-text">
        <div className="news-tags">{tagsOf(n).map((t) => <span key={t} className="news-tag">{t}</span>)}</div>
        <h3>{n.title}</h3>
        {n.summary && <p>{n.summary}</p>}
        <small>{fmtNewsDate(n.publishedAt)} · 👁 {fmtViews(n.viewCount)}</small>
      </div>
    </Link>
  );
}

/** Dòng tin ngắn (ảnh nhỏ + tiêu đề) cho cột bên; rank: số thứ tự ở khối Xem nhiều nhất. */
export function NewsMini({ n, rank }: { n: NewsSummary; rank?: number }) {
  return (
    <Link href={`/tin-tuc/${n.slug}`} className="news-mini">
      {rank !== undefined ? <span className="news-rank">{rank}</span>
        : n.coverUrl ? <img src={n.coverUrl} alt="" loading="lazy" /> : <img src="/logo.png" alt="" className="placeholder" />}
      <span>
        <b>{n.title}</b>
        <small className="muted">{tagsOf(n).join(', ')} · {rank !== undefined ? `👁 ${fmtViews(n.viewCount)}` : fmtNewsDate(n.publishedAt)}</small>
      </span>
    </Link>
  );
}

/** Ghi nhận một lượt xem bài viết; trả về số lượt xem mới (null nếu lỗi). */
export function recordNewsView(id: string): Promise<number | null> {
  return fetch(`${API}/news/${encodeURIComponent(id)}/view`, { method: 'POST' })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => (d && typeof d.viewCount === 'number' ? d.viewCount : null))
    .catch(() => null);
}

/** Tin mới nhất của dự án đang chọn (cột bên trái trang bản đồ). Không có tin thì không hiện gì. */
export function ProjectNews({ projectId, projectName }: { projectId: string; projectName: string }) {
  const [items, setItems] = useState<NewsSummary[]>([]);
  const [total, setTotal] = useState(0);
  useEffect(() => {
    let alive = true;
    setItems([]);
    fetch(`${API}/news?projectId=${encodeURIComponent(projectId)}&limit=2`)
      .then((r) => (r.ok ? r.json() : null))
      .then((p) => { if (alive && p) { setItems(p.items); setTotal(p.total); } })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [projectId]);
  if (!items.length) return null;
  return (
    <div className="side-news">
      <h3>Tin tức dự án</h3>
      {items.map((n) => (
        <Link key={n.id} href={`/tin-tuc/${n.slug}`} className="side-news-item">
          {n.coverUrl && <img src={n.coverUrl} alt="" loading="lazy" />}
          <span><b>{n.title}</b><small className="muted">{fmtNewsDate(n.publishedAt)}</small></span>
        </Link>
      ))}
      {total > items.length && <Link href={newsListHref({ id: projectId, name: projectName })} className="small">Xem tất cả {total} tin →</Link>}
    </div>
  );
}
