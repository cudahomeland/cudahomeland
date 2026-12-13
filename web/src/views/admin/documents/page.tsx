'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { DOCUMENT_CATEGORIES, type AdminDocument, type AdminProject, type DocumentCategory, type Page } from '@/shared/types';
import { api, NEWS_STATUS_LABEL } from '@/lib/api';
import { fmtNewsDate } from '@/lib/markdown';
import { qs } from '@/lib/property';
import { FileBadge, fmtSize } from '@/components/Documents';
import { useCan } from '../auth-context';

const PAGE = 30;
const EMPTY = { q: '', projectId: '', category: '', status: '' };

/** Danh sách tài liệu: lọc theo dự án / loại / trạng thái, bấm vào để sửa. */
export default function AdminDocumentsPage() {
  const router = useRouter();
  const canManage = useCan('documents.manage');
  const [projects, setProjects] = useState<AdminProject[]>([]);
  const [f, setF] = useState(EMPTY);
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<Page<AdminDocument> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<AdminProject[]>('/admin/projects')
      .then((ps) => setProjects(ps.filter((p) => p.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name, 'vi'))))
      .catch(() => undefined);
  }, []);

  const load = useCallback(async () => {
    try {
      setData(await api<Page<AdminDocument>>(`/admin/documents${qs({ ...f, limit: PAGE, offset })}`));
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

  if (!canManage) return <p className="alert error">Tài khoản của bạn không có quyền quản lý kho tài liệu.</p>;

  return (
    <div className="props-admin">
      <div className="page-head">
        <h1>Kho tài liệu {data && <span className="muted" style={{ fontWeight: 400 }}>({data.total})</span>}</h1>
        <div className="row">
          <Link className="btn ghost" href="/tai-lieu" target="_blank">Xem Kho tài liệu ↗</Link>
          <Link className="btn primary" href="/admin/documents/new">+ Thêm tài liệu</Link>
        </div>
      </div>

      <section className="card">
        <div className="prop-filters docs">
          <input placeholder="Tìm theo tên tài liệu / tên file…" value={f.q} onChange={set('q')} aria-label="Tìm kiếm" />
          <select value={f.projectId} onChange={set('projectId')} aria-label="Dự án">
            <option value="">Mọi dự án</option>
            <option value="none">Tài liệu chung (không thuộc dự án)</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select value={f.category} onChange={set('category')} aria-label="Loại tài liệu">
            <option value="">Mọi loại</option>
            {(Object.keys(DOCUMENT_CATEGORIES) as DocumentCategory[]).map((k) => <option key={k} value={k}>{DOCUMENT_CATEGORIES[k]}</option>)}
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
          <p className="muted">Chưa có tài liệu nào{Object.values(f).some(Boolean) ? ' phù hợp bộ lọc' : ''}. Bấm <b>+ Thêm tài liệu</b> để bắt đầu.</p>
        ) : (
          <table className="table compact listing">
            <thead>
              <tr><th>File</th><th>Tên tài liệu</th><th>Dự án</th><th>Loại</th><th>Trạng thái</th><th className="num">Lượt tải</th><th>Cập nhật</th></tr>
            </thead>
            <tbody>
              {items.map((d) => (
                <tr key={d.id} className="clickable" onClick={() => router.push(`/admin/documents/${d.id}`)}>
                  <td>{d.fileExt ? <FileBadge ext={d.fileExt} /> : <span className="muted small">Chưa có</span>}</td>
                  <td><b>{d.title}</b>{d.fileName && <div className="muted" style={{ fontSize: 12 }}>
                    {d.files.length > 1
                      ? <>{d.files.length} file · {fmtSize(d.files.reduce((n, f) => n + f.size, 0))}</>
                      : <>{d.fileName} · {fmtSize(d.fileSize)}</>}
                  </div>}</td>
                  <td>{d.projects.length ? d.projects.map((p) => p.name).join(', ') : <span className="muted">Tài liệu chung</span>}</td>
                  <td>{DOCUMENT_CATEGORIES[d.category]}</td>
                  <td><span className={`badge s-${d.status}`}>{NEWS_STATUS_LABEL[d.status]}</span></td>
                  <td className="num">{d.downloadCount.toLocaleString('vi-VN')}</td>
                  <td>{fmtNewsDate(d.updatedAt)}</td>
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
