'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { catKey, catProjectId, findCat, isUuid, type NewsCategories, type NewsCategory, type NewsSummary, type Page } from '@/shared/types';
import { NewsCard, NewsHero, NewsMini, NewsTop } from '@/components/News';
import { SiteFooter } from '@/components/SiteFooter';
import { qs } from '@/lib/property';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';
const PAGE = 12;
/** Số tin ở khối Tin nổi bật (1 tin lớn + các tin bên cạnh) và khối Xem nhiều nhất */
const FEATURED = 5;
const POPULAR = 5;

export default function NewsPage() {
  return <Suspense fallback={null}><NewsList /></Suspense>;
}

async function getPage(params: Record<string, string | number>): Promise<Page<NewsSummary>> {
  const r = await fetch(`${API}/news${qs(params)}`);
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}

/**
 * Trang Tin tức: tab theo dự án (?du-an=<tên dự án không dấu> hoặc "chung"; link cũ ?du-an=<id> tự đổi sang tên).
 * Không tìm kiếm: khối Tin nổi bật (tin lớn + tin bên cạnh) → Tin mới nhất (bỏ các tin đã hiện ở khối nổi bật) + cột Xem nhiều nhất.
 * Đang tìm kiếm: chỉ hiện kết quả.
 */
function NewsList() {
  const router = useRouter();
  const search = useSearchParams();
  const cat = search.get('du-an') ?? '';
  const [cats, setCats] = useState<NewsCategory[]>([]);
  const [catsLoaded, setCatsLoaded] = useState(false);
  const [all, setAll] = useState(0);
  const [featured, setFeatured] = useState<NewsSummary[]>([]);
  const [popular, setPopular] = useState<NewsSummary[]>([]);
  const [items, setItems] = useState<NewsSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');

  useEffect(() => {
    fetch(`${API}/news-categories`).then((r) => (r.ok ? r.json() : null))
      .then((c: NewsCategories | null) => { if (c) { setCats(c.groups); setAll(c.total); } }).catch(() => undefined)
      .finally(() => setCatsLoaded(true));
  }, []);
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const projectId = catProjectId(catsLoaded ? cats : null, cat);
  // link cũ ?du-an=<id> → ?du-an=<tên dự án>
  useEffect(() => {
    const g = isUuid(cat) ? findCat(cats, cat) : undefined;
    if (g) router.replace(`/tin-tuc?du-an=${catKey(g)}`, { scroll: false });
  }, [cat, cats]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (projectId === null) return;
    let alive = true;
    setLoading(true);
    Promise.all([
      getPage({ projectId, q: query, limit: PAGE, offset: 0 }),
      query ? null : getPage({ projectId, featured: 1, limit: FEATURED }).catch(() => null),
      query ? null : getPage({ projectId, sort: 'views', limit: POPULAR }).catch(() => null),
    ])
      .then(([latest, f, p]) => {
        if (!alive) return;
        setItems(latest.items); setTotal(latest.total); setError(null);
        setFeatured(f?.items ?? []);
        setPopular((p?.items ?? []).filter((x) => x.viewCount > 0));
      })
      .catch(() => alive && setError('Không tải được tin tức. Vui lòng thử lại.'))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [projectId, query]);

  const more = () => {
    if (projectId === null) return;
    setLoading(true);
    getPage({ projectId, q: query, limit: PAGE, offset: items.length })
      .then((p) => { setItems((x) => [...x, ...p.items]); setTotal(p.total); })
      .catch(() => setError('Không tải được tin tức. Vui lòng thử lại.'))
      .finally(() => setLoading(false));
  };
  const pick = (c: string) => router.replace(c ? `/tin-tuc?du-an=${encodeURIComponent(c)}` : '/tin-tuc', { scroll: false });
  const current = findCat(cats, cat);

  // Tin đã hiện ở khối nổi bật thì không lặp lại ở Tin mới nhất
  const shown = new Set(featured.map((n) => n.id));
  const latest = query ? items : items.filter((n) => !shown.has(n.id));
  const bigFirst = !query && featured.length === 0;
  const empty = !loading && !error && items.length === 0;

  return (
    <div className="pd-shell">
      <NewsTop />
      <main className="news-main">
        <div className="news-head">
          <h1>Tin tức{current ? <span> · {current.projectName}</span> : null}</h1>
          <input className="search" placeholder="Tìm bài viết…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Tìm bài viết" />
        </div>

        {cats.length > 0 && (
          <nav className="news-cats" aria-label="Phân loại theo dự án">
            <button aria-pressed={!cat} onClick={() => pick('')}>Tất cả <small>{all}</small></button>
            {cats.map((c) => {
              const key = catKey(c);
              return <button key={key} aria-pressed={current === c} onClick={() => pick(key)}>{c.projectName} <small>{c.count}</small></button>;
            })}
          </nav>
        )}

        {error && <p className="notice">{error}</p>}
        {empty && (
          <div className="pd-card"><p className="muted" style={{ margin: 0 }}>
            {query ? 'Không có bài viết phù hợp.' : 'Chưa có bài viết nào trong mục này.'} {cat && <Link href="/tin-tuc">Xem tất cả tin</Link>}
          </p></div>
        )}

        {!query && featured.length > 0 && (
          <section className="news-featured" aria-label="Tin nổi bật">
            <h2 className="news-section-title"><span>⭐ Tin nổi bật</span></h2>
            <div className={`nf-grid${featured.length === 1 ? ' single' : ''}`}>
              <NewsHero n={featured[0]} />
              {featured.length > 1 && (
                <div className="nf-side">
                  {featured.slice(1).map((n) => <NewsMini key={n.id} n={n} />)}
                </div>
              )}
            </div>
          </section>
        )}

        {!empty && (
          <div className={`news-body${!query && popular.length ? ' with-aside' : ''}`}>
            <section>
              {!query && <h2 className="news-section-title"><span>Tin mới nhất</span></h2>}
              {query && <p className="muted" style={{ marginTop: 0 }}>{total} kết quả cho “{query}”</p>}
              <div className="news-grid-list">
                {latest.map((n, i) => <NewsCard key={n.id} n={n} big={bigFirst && i === 0} />)}
              </div>
              {!query && latest.length === 0 && !loading && <p className="muted">Các tin trong mục này đều đang ở khối Tin nổi bật.</p>}
              {items.length < total && (
                <div className="center" style={{ marginTop: 20 }}>
                  <button className="btn" disabled={loading} onClick={more}>{loading ? 'Đang tải…' : `Xem thêm (${total - items.length})`}</button>
                </div>
              )}
            </section>
            {!query && popular.length > 0 && (
              <aside className="news-aside" aria-label="Xem nhiều nhất">
                <h2 className="news-section-title"><span>🔥 Xem nhiều nhất</span></h2>
                {popular.map((n, i) => <NewsMini key={n.id} n={n} rank={i + 1} />)}
              </aside>
            )}
          </div>
        )}
        {loading && items.length === 0 && <p className="muted center">Đang tải…</p>}
      </main>
      <SiteFooter />
    </div>
  );
}
