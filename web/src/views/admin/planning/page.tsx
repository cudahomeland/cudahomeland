'use client';

import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import type { AdminMapLayer, AdminProject } from '@/shared/types';
import { api } from '@/lib/api';
import { useCan } from '../auth-context';

interface Row { cat: AdminProject; total: number; published: number }

/** Mã danh mục tự sinh từ tên: "Quy hoạch thoát nước" → QH-QUY-HOACH-THOAT-NUOC */
function codeFrom(name: string): string {
  const slug = name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'D')
    .toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  return `QH-${slug || Date.now().toString(36).toUpperCase()}`;
}

/** Danh mục Quy hoạch: bản đồ quy hoạch chung (không thuộc dự án), khách bật/tắt trên bản đồ trang chủ. */
export default function PlanningPage() {
  const canCreate = useCan('project.create');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const cats = await api<AdminProject[]>('/admin/projects?kind=planning');
      cats.sort((a, b) => a.name.localeCompare(b.name, 'vi'));
      const counts = await Promise.all(cats.map((c) => api<AdminMapLayer[]>(`/admin/projects/${c.id}/layers`).catch(() => [])));
      setRows(cats.map((cat, i) => ({
        cat,
        total: counts[i].filter((l) => l.status !== 'archived').length,
        published: counts[i].filter((l) => l.status === 'published' && l.visibility === 'public').length,
      })));
      setError(null);
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (name.trim().length < 2) return;
    setBusy(true);
    try {
      await api('/admin/projects', { method: 'POST', body: {
        code: codeFrom(name.trim()), name: name.trim(), kind: 'planning', projectType: 'Quy hoạch', status: 'published', visibility: 'public',
      } });
      setName('');
      await load();
    } catch (err) { setError((err as Error).message); }
    setBusy(false);
  }

  return (
    <>
      <div className="page-head"><h1>Quy hoạch</h1></div>
      <p className="muted">
        Bản đồ quy hoạch dùng chung cho cả website, không thuộc dự án nào. Vào từng danh mục để tải bản vẽ (DWG, DXF, PDF, JPG, PNG),
        căn chỉnh và công bố. Lớp đã công bố ở chế độ <b>Công khai</b> sẽ có trong nút <b>🗺 Quy hoạch</b> trên bản đồ trang chủ –
        khách tự chọn lớp muốn xem.
      </p>
      {error && <p className="alert error">{error}</p>}
      {!rows && !error && <p className="muted">Đang tải…</p>}
      {rows && (
        <div className="planning-grid">
          {rows.map(({ cat, total, published }) => (
            <Link key={cat.id} href={`/admin/planning/${cat.id}`} className="card planning-card">
              <b>{cat.name}</b>
              {cat.description && <span className="muted small">{cat.description}</span>}
              <span className="small">{total} lớp · <b>{published}</b> đang hiện trên trang chủ</span>
            </Link>
          ))}
        </div>
      )}
      {canCreate && (
        <form className="card row wrap" onSubmit={create}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Tên danh mục mới, VD: Quy hoạch thoát nước" minLength={2} maxLength={255} style={{ flex: 1, minWidth: 240 }} />
          <button className="btn" disabled={busy || name.trim().length < 2}>{busy ? 'Đang tạo…' : '+ Thêm danh mục'}</button>
        </form>
      )}
    </>
  );
}
