'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type { AdminNews, AdminProject, Page } from '@/shared/types';
import { api, NEWS_STATUS_LABEL } from '@/lib/api';
import { fmtNewsDate } from '@/lib/markdown';
import { qs } from '@/lib/property';
import { useCan } from '../auth-context';

const PAGE = 30;
const EMPTY = { q: '', projectId: '', status: '' };

/** Danh sách bài tin tức: lọc theo dự án / trạng thái, bấm vào để sửa. */
export default function AdminNewsPage() {
  const router = useRouter();
  const canManage = useCan('news.manage');
  const [projects, setProjects] = useState<AdminProject[]>([]);
  const [f, setF] = useState(EMPTY);
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<Page<AdminNews> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<AdminProject[]>('/admin/projects')
      .then((ps) => setProjects(ps.filter((p) => p.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name, 'vi'))))
      .catch(() => undefined);
  }, []);

  const load = useCallback(async () => {
    try {
      setData(await api<Page<AdminNews>>(`/admin/news${qs({ ...f, limit: PAGE, offset })}`));
      setError(null);
    } catch (e) { setError((e as Error).message); }
  }, [f, offset]);
  useEffect(() => {
    const t = setTimeout(load, f.q ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, f.q]);

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setF((x) => ({ ...x, [k]: e.target.value }));
    setOffset(0);
  };
  const items = data?.items ?? [];

  if (!canManage) return <p className="alert error">Tài khoản của bạn không có quyền quản lý tin tức.</p>;

  return (
    <div className="props-admin">
      <div className="page-head">
        <h1>Tin tức {data && <span className="muted" style={{ fontWeight: 400 }}>({data.total})</span>}</h1>
        <div className="row">
          <Link className="btn ghost" href="/tin-tuc" target="_blank">Xem trang Tin tức ↗</Link>
          <Link className="btn primary" href="/admin/news/new">+ Viết bài mới</Link>
        </div>
      </div>

      <section className="card">
        <div className="prop-filters news">
          <input placeholder="Tìm theo tiêu đề…" value={f.q} onChange={set('q')} aria-label="Tìm kiếm" />
          <select value={f.projectId} onChange={set('projectId')} aria-label="Dự án">
            <option value="">Mọi dự án</option>
            <option value="none">Tin chung (không thuộc dự án)</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select value={f.status} onChange={set('status')} aria-label="Trạng thái">
            <option value="">Nháp + Đã đăng</option>
            <option value="draft">Nháp</option>
            <option value="published">Đã đăng</option>
            <option value="archived">Đã xoá (lưu trữ)</option>
          </select>
        </div>
        {error && <p className="alert error">{error}</p>}

        {!data ? <p className="muted">Đang tải…</p> : items.length === 0 ? (
          <p className="muted">Chưa có bài viết nào{Object.values(f).some(Boolean) ? ' phù hợp bộ lọc' : ''}. Bấm <b>+ Viết bài mới</b> để bắt đầu.</p>
        ) : (
          <table className="table compact listing">
            <thead>
              <tr><th>Ảnh</th><th>Tiêu đề</th><th>Dự án</th><th>Trạng thái</th><th className="num">Lượt xem</th><th>Ngày đăng</th><th>Cập nhật</th></tr>
            </thead>
            <tbody>
              {items.map((n) => (
                <tr key={n.id} className="clickable" onClick={() => router.push(`/admin/news/${n.id}`)}>
                  <td>{n.coverUrl ? <img className="listing-thumb" src={n.coverUrl} alt="" loading="lazy" /> : <span className="listing-thumb empty" />}</td>
                  <td>{n.featured && <span title="Tin nổi bật">⭐ </span>}<b>{n.title}</b>{n.authorName && <div className="muted" style={{ fontSize: 12 }}>{n.authorName}</div>}</td>
                  <td>{n.projects.length ? n.projects.map((p) => p.name).join(', ') : <span className="muted">Tin chung</span>}</td>
                  <td><span className={`badge s-${n.status}`}>{NEWS_STATUS_LABEL[n.status]}</span></td>
                  <td className="num">{n.viewCount.toLocaleString('vi-VN')}</td>
                  <td>{fmtNewsDate(n.publishedAt) || '—'}</td>
                  <td>{fmtNewsDate(n.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data && data.total > PAGE && (
          <div className="pager">
            <button className="btn small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>← Trước</button>
            <span>{offset + 1}–{Math.min(offset + PAGE, data.total)} / {data.total}</span>
            <button className="btn small" disabled={offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>Sau →</button>
          </div>
        )}
      </section>
    </div>
  );
}
