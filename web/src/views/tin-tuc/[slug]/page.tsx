'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { projectHref, type NewsDetail, type NewsSummary, type Page } from '@/shared/types';
import { NewsCard, NewsMini, NewsTop, recordNewsView } from '@/components/News';
import { SiteFooter } from '@/components/SiteFooter';
import { SocialLinksBar, useSocialLinks } from '@/components/Social';
import { fmtNewsDate, headingsOf, Markdown } from '@/lib/markdown';
import { fmtViews } from '@/lib/property';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';

/** Số phút đọc ước tính (~220 chữ / phút). */
const readMinutes = (text: string) => Math.max(1, Math.round(text.trim().split(/\s+/).filter(Boolean).length / 220));

/** Chữ cái đầu in to chỉ khi bài mở đầu bằng một đoạn văn đủ dài (đoạn ngắn 1 dòng trông lạ). */
function dropCap(content: string): boolean {
  const paras = content.replace(/\r\n?/g, '\n').trim().split(/\n\s*\n/);
  const first = paras[0]?.trim() ?? '';
  return first.length >= 160 && !/^(#|[-*+]\s|\d+[.)]\s|>|!\[|\[|https?:\/\/)/.test(first);
}

/** Trang đọc một bài tin tức: khối tiêu đề trên ảnh bìa, bài viết + cột bên (chia sẻ, dự án, tin mới), tin liên quan. */
export default function NewsArticlePage() {
  const { slug } = useParams<{ slug: string }>();
  const [n, setN] = useState<NewsDetail | null>(null);
  const [latest, setLatest] = useState<NewsSummary[]>([]);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`${API}/news/${encodeURIComponent(slug)}`)
      .then((r) => {
        if (r.status === 404) { setMissing(true); return null; }
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })
      .then((d: NewsDetail | null) => {
        if (!d) return;
        setN(d);
        document.title = `${d.title} · CUDA Home Land`;
        recordNewsView(d.id).then((v) => { if (v !== null) setN((c) => (c ? { ...c, viewCount: v } : c)); });
      })
      .catch(() => setError('Không tải được bài viết. Vui lòng thử lại.'));
    fetch(`${API}/news?limit=6`).then((r) => (r.ok ? r.json() : null))
      .then((p: Page<NewsSummary> | null) => p && setLatest(p.items)).catch(() => undefined);
  }, [slug]);

  if (missing || error || !n) {
    return (
      <div className="pd-shell">
        <NewsTop />
        <main className="news-main">
          {missing && (
            <div className="pd-card">
              <h1>Không tìm thấy bài viết</h1>
              <p className="muted">Bài viết không tồn tại hoặc đã bị gỡ.</p>
              <Link href="/tin-tuc">← Tất cả tin tức</Link>
            </div>
          )}
          {error && <p className="notice">{error}</p>}
          {!missing && !error && <p className="muted center">Đang tải…</p>}
        </main>
      </div>
    );
  }

  const toc = headingsOf(n.content);
  const others = latest.filter((x) => x.id !== n.id).slice(0, 5);
  const initial = (n.authorName || 'C').trim().charAt(0).toUpperCase();

  return (
    <div className="pd-shell article-page">
      <ReadingProgress />
      <NewsTop />

      <header className="art-hero">
        <div className={`art-hero-inner${n.coverLargeUrl ? ' with-cover' : ''}`}>
          <div className="art-hero-text">
          <nav className="art-crumb">
            <Link href="/tin-tuc">Tin tức</Link>
            <span>›</span>
            {n.projects.length ? n.projects.map((p, i) => (
              <span key={p.id}>{i > 0 && ', '}<Link href={`/tin-tuc?du-an=${p.id}`}>{p.name}</Link></span>
            )) : <Link href="/tin-tuc?du-an=chung">Tin chung</Link>}
          </nav>
          {n.featured && <span className="art-badge">⭐ Tin nổi bật</span>}
          <h1 className={n.title.length > 90 ? 'long' : n.title.length > 60 ? 'mid' : undefined}>{n.title}</h1>
          {n.summary && <p className="art-lead">{n.summary}</p>}
          <div className="art-meta">
            <span className="art-avatar" aria-hidden>{initial}</span>
            <span className="art-meta-text">
              <b>{n.authorName || 'CUDA Home Land'}</b>
              <small>{fmtNewsDate(n.publishedAt, true)} · ⏱ {readMinutes(n.content)} phút đọc · 👁 {fmtViews(n.viewCount)}</small>
            </span>
          </div>
          </div>
          {n.coverLargeUrl && (
            <a className="art-hero-img" href={n.coverLargeUrl} target="_blank" rel="noopener noreferrer" title="Xem ảnh lớn">
              <img src={n.coverLargeUrl} alt="" />
            </a>
          )}
        </div>
      </header>

      <div className="art-layout">
        <article className="art-body">
          {toc.length >= 2 && (
            <nav className="art-toc" aria-label="Mục lục">
              <b>📑 Nội dung chính</b>
              <ol>
                {toc.map((h) => <li key={h.id} className={h.level === 3 ? 'sub' : ''}><a href={`#${h.id}`}>{h.text}</a></li>)}
              </ol>
            </nav>
          )}
          <Markdown source={n.content} className={`md art-md${dropCap(n.content) ? ' drop' : ''}`} anchors />

          <footer className="art-foot">
            {n.projects.length > 0 && (
              <div className="art-foot-tags">
                <span className="muted">Dự án:</span>
                {n.projects.map((p) => <Link key={p.id} className="news-tag" href={`/tin-tuc?du-an=${p.id}`}>{p.name}</Link>)}
              </div>
            )}
            <div className="art-foot-share">
              <span className="muted">Chia sẻ bài viết:</span>
              <ShareButtons title={n.title} />
            </div>
          </footer>
        </article>

        <aside className="art-side">
          <section className="art-card">
            <h3>Chia sẻ</h3>
            <ShareButtons title={n.title} />
          </section>

          {n.projects.map((p) => (
            <section key={p.id} className="art-card art-project">
              <small>Dự án trong bài</small>
              <h3>{p.name}</h3>
              <a className="btn primary" href={projectHref(p)}>📍 Xem trên bản đồ</a>
              <Link className="btn" href={`/tin-tuc?du-an=${p.id}`}>Tin tức dự án</Link>
              <Link className="btn ghost" href={`/tai-lieu?du-an=${p.id}`}>📁 Tài liệu dự án</Link>
            </section>
          ))}

          {others.length > 0 && (
            <section className="art-card">
              <h3>🕒 Tin mới nhất</h3>
              {others.map((x) => <NewsMini key={x.id} n={x} />)}
            </section>
          )}

          <FollowCard />
        </aside>
      </div>

      {n.related.length > 0 && (
        <section className="art-related">
          <h2 className="news-section-title"><span>Có thể bạn quan tâm</span></h2>
          <div className="news-grid-list">
            {n.related.map((r) => <NewsCard key={r.id} n={r} />)}
          </div>
        </section>
      )}

      <div className="art-back">
        <Link href="/tin-tuc" className="btn">← Tất cả tin tức</Link>
      </div>
      <BackToTop />
      <SiteFooter />
    </div>
  );
}

/** Nút chia sẻ: Facebook, sao chép liên kết, chia sẻ của điện thoại (nếu có). */
function ShareButtons({ title }: { title: string }) {
  const [copied, setCopied] = useState(false);
  const [canShare, setCanShare] = useState(false);
  useEffect(() => setCanShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function'), []);
  const url = () => window.location.href.split('#')[0];
  const copy = () => {
    navigator.clipboard?.writeText(url()).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => undefined);
  };
  return (
    <span className="share">
      <button type="button" className="share-btn fb" title="Chia sẻ lên Facebook"
        onClick={() => window.open(`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url())}`, '_blank', 'noopener,noreferrer,width=640,height=560')}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M13.5 21v-7.5h2.6l.4-3h-3V8.6c0-.9.3-1.5 1.6-1.5h1.6V4.4c-.3 0-1.2-.1-2.3-.1-2.3 0-3.9 1.4-3.9 4v2.2H7.9v3h2.6V21h3z" /></svg>
        Facebook
      </button>
      <button type="button" className="share-btn" onClick={copy}>{copied ? '✓ Đã sao chép' : '🔗 Sao chép link'}</button>
      {canShare && <button type="button" className="share-btn" onClick={() => navigator.share({ title, url: url() }).catch(() => undefined)}>↗ Gửi…</button>}
    </span>
  );
}

/** Thẻ "Theo dõi chúng tôi" – chỉ hiện khi đã nhập đường dẫn mạng xã hội. */
function FollowCard() {
  const links = useSocialLinks();
  if (!links || !Object.values(links).some(Boolean)) return null;
  return (
    <section className="art-card art-follow">
      <h3>Theo dõi CUDA Home Land</h3>
      <p className="muted small">Cập nhật tin dự án, bảng hàng và tiến độ mới nhất.</p>
      <SocialLinksBar />
    </section>
  );
}

/** Thanh tiến độ đọc ở mép trên màn hình. */
function ReadingProgress() {
  const [p, setP] = useState(0);
  useEffect(() => {
    const on = () => {
      const el = document.documentElement;
      const max = el.scrollHeight - el.clientHeight;
      setP(max > 0 ? Math.min(1, el.scrollTop / max) : 0);
    };
    on();
    window.addEventListener('scroll', on, { passive: true });
    window.addEventListener('resize', on);
    return () => { window.removeEventListener('scroll', on); window.removeEventListener('resize', on); };
  }, []);
  return <div className="read-progress" style={{ transform: `scaleX(${p})` }} aria-hidden />;
}

function BackToTop() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const on = () => setShow(window.scrollY > 600);
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);
  if (!show) return null;
  return <button type="button" className="to-top" title="Lên đầu trang" aria-label="Lên đầu trang" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>↑</button>;
}
