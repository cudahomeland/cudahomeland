'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { DOCUMENT_CATEGORIES, catKey, catProjectId, findCat, isUuid, type DocumentCategory, type DocumentGroups, type DocumentSummary, type Page } from '@/shared/types';
import { NewsTop } from '@/components/News';
import { SiteFooter } from '@/components/SiteFooter';
import { DocumentRow } from '@/components/Documents';
import { qs } from '@/lib/property';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';
const PAGE = 20;

export default function DocumentsPage() {
  return <Suspense fallback={null}><DocumentList /></Suspense>;
}

/** Kho tài liệu: tab theo dự án (?du-an=<tên dự án không dấu> hoặc "chung"; link cũ ?du-an=<id> tự đổi sang tên), lọc theo loại (?loai=), tìm kiếm, nút Xem thêm. */
function DocumentList() {
  const router = useRouter();
  const search = useSearchParams();
  const cat = search.get('du-an') ?? '';
  const loaiRaw = search.get('loai') ?? '';
  const loai = loaiRaw in DOCUMENT_CATEGORIES ? (loaiRaw as DocumentCategory) : '';
  const [groups, setGroups] = useState<DocumentGroups['groups']>([]);
  const [groupsLoaded, setGroupsLoaded] = useState(false);
  const [all, setAll] = useState(0);
  const [items, setItems] = useState<DocumentSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');

  useEffect(() => {
    fetch(`${API}/document-groups`).then((r) => (r.ok ? r.json() : null))
      .then((g: DocumentGroups | null) => { if (g) { setGroups(g.groups); setAll(g.total); } }).catch(() => undefined)
      .finally(() => setGroupsLoaded(true));
  }, []);
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const projectId = catProjectId(groupsLoaded ? groups : null, cat);
  async function fetchPage(offset: number) {
    const r = await fetch(`${API}/documents${qs({ projectId, category: loai, q: query, limit: PAGE, offset })}`);
    if (!r.ok) throw new Error(String(r.status));
    return (await r.json()) as Page<DocumentSummary>;
  }

  useEffect(() => {
    if (projectId === null) return;
    let alive = true;
    setLoading(true);
    fetchPage(0)
      .then((p) => { if (alive) { setItems(p.items); setTotal(p.total); setError(null); } })
      .catch(() => alive && setError('Không tải được danh sách tài liệu. Vui lòng thử lại.'))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, loai, query]);

  const more = () => {
    if (projectId === null) return;
    setLoading(true);
    fetchPage(items.length)
      .then((p) => { setItems((x) => [...x, ...p.items]); setTotal(p.total); })
      .catch(() => setError('Không tải được danh sách tài liệu. Vui lòng thử lại.'))
      .finally(() => setLoading(false));
  };
  const go = (duAn: string, l: string) => {
    const p = new URLSearchParams();
    if (duAn) p.set('du-an', duAn);
    if (l) p.set('loai', l);
    router.replace(p.size ? `/tai-lieu?${p}` : '/tai-lieu', { scroll: false });
  };
  const current = findCat(groups, cat);
  // link cũ ?du-an=<id> → ?du-an=<tên dự án>
  useEffect(() => {
    const g = isUuid(cat) ? findCat(groups, cat) : undefined;
    if (g) go(catKey(g), loai);
  }, [cat, groups]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="pd-shell">
      <NewsTop />
      <main className="news-main">
        <div className="news-head">
          <h1>Kho tài liệu{current ? <span> · {current.projectName}</span> : null}</h1>
          <input className="search" placeholder="Tìm tài liệu…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Tìm tài liệu" />
        </div>

        {groups.length > 0 && (
          <nav className="news-cats" aria-label="Phân loại theo dự án">
            <button aria-pressed={!cat} onClick={() => go('', loai)}>Tất cả <small>{all}</small></button>
            {groups.map((c) => {
              const key = catKey(c);
              return <button key={key} aria-pressed={current === c} onClick={() => go(key, loai)}>{c.projectName} <small>{c.count}</small></button>;
            })}
          </nav>
        )}
        <nav className="doc-types" aria-label="Loại tài liệu">
          <button aria-pressed={!loai} onClick={() => go(cat, '')}>Mọi loại</button>
          {(Object.keys(DOCUMENT_CATEGORIES) as DocumentCategory[]).map((k) => (
            <button key={k} aria-pressed={loai === k} onClick={() => go(cat, k)}>{DOCUMENT_CATEGORIES[k]}</button>
          ))}
        </nav>

        {error && <p className="notice">{error}</p>}
        {!loading && !error && items.length === 0 && (
          <div className="pd-card"><p className="muted" style={{ margin: 0 }}>
            {query ? 'Không có tài liệu phù hợp.' : 'Chưa có tài liệu nào trong mục này.'}{' '}
            {(cat || loai) && <Link href="/tai-lieu">Xem tất cả tài liệu</Link>}
          </p></div>
        )}

        <div className="doc-list">
          {items.map((d) => <DocumentRow key={d.id} d={d} />)}
        </div>

        {items.length < total && (
          <div className="center" style={{ marginTop: 20 }}>
            <button className="btn" disabled={loading} onClick={more}>{loading ? 'Đang tải…' : `Xem thêm (${total - items.length})`}</button>
          </div>
        )}
        {loading && items.length === 0 && <p className="muted center">Đang tải…</p>}
      </main>
      <SiteFooter />
    </div>
  );
}
