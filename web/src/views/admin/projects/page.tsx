'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { AdminProject } from '@/shared/types';
import { VISIBILITIES, WORKFLOW_STATUSES } from '@/shared/types';
import { api, STATUS_LABEL, VISIBILITY_LABEL } from '@/lib/api';
import { useCan } from '../auth-context';
import { purgeProject } from './purge';

export default function ProjectsPage() {
  const canCreate = useCan('project.create');
  const canDelete = useCan('project.delete');
  const [notice, setNotice] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [items, setItems] = useState<AdminProject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState({ q: '', province: '', status: '', visibility: '' });

  useEffect(() => {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]).toString();
    const t = setTimeout(() => {
      api<AdminProject[]>(`/admin/projects${qs ? '?' + qs : ''}`).then((d) => { setItems(d); setError(null); }).catch((e) => setError(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [f, reload]);

  async function purge(p: AdminProject) {
    setNotice(null);
    try {
      const msg = await purgeProject(p);
      if (msg) { setNotice(msg); setReload((x) => x + 1); }
    } catch (e) { setError((e as Error).message); }
  }

  return (
    <>
      <div className="page-head">
        <h1>Dự án</h1>
        {canCreate && <Link className="btn primary" href="/admin/projects/new">+ Tạo dự án</Link>}
      </div>

      <div className="filters">
        <input placeholder="Tìm theo tên hoặc mã…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        <input placeholder="Tỉnh/thành" value={f.province} onChange={(e) => setF({ ...f, province: e.target.value })} />
        <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
          <option value="">Mọi trạng thái</option>
          {WORKFLOW_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </select>
        <select value={f.visibility} onChange={(e) => setF({ ...f, visibility: e.target.value })}>
          <option value="">Mọi chế độ hiển thị</option>
          {VISIBILITIES.map((v) => <option key={v} value={v}>{VISIBILITY_LABEL[v]}</option>)}
        </select>
      </div>

      {error && <p className="alert error">{error}</p>}
      {notice && <p className="alert ok">{notice}</p>}
      {!items && !error && <p className="muted">Đang tải…</p>}
      {items && items.length === 0 && <p className="muted">Không có dự án nào phù hợp (hoặc bạn chưa được cấp quyền dự án nào).</p>}
      {items && items.length > 0 && (
        <table className="table">
          <thead>
            <tr><th>Mã</th><th>Tên dự án</th><th>Tỉnh/thành</th><th>Trạng thái</th><th>Hiển thị</th><th>Cập nhật</th>{canDelete && <th />}</tr>
          </thead>
          <tbody>
            {items.map((p) => (
              <tr key={p.id}>
                <td><code>{p.code}</code></td>
                <td><Link href={`/admin/projects/${p.id}`}>{p.name}</Link></td>
                <td>{p.province ?? '—'}</td>
                <td><span className={`badge s-${p.status}`}>{STATUS_LABEL[p.status]}</span></td>
                <td><span className={`badge v-${p.visibility}`}>{VISIBILITY_LABEL[p.visibility]}</span></td>
                <td>{new Date(p.updatedAt).toLocaleString('vi-VN')}</td>
                {canDelete && <td><button className="btn small danger" onClick={() => purge(p)} title="Xoá vĩnh viễn dự án và toàn bộ dữ liệu">Xoá</button></td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
