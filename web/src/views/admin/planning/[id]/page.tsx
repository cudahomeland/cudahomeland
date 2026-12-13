'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { FormEvent, useEffect, useState } from 'react';
import type { AdminProject } from '@/shared/types';
import { api } from '@/lib/api';
import { useCan } from '../../auth-context';
import LayersSection from '../../projects/[id]/LayersSection';
import FilesSection from '../../projects/[id]/FilesSection';
import { purgeProject } from '../../projects/purge';

/** Một danh mục Quy hoạch: tải bản vẽ → căn chỉnh → công bố lớp (dùng chung quy trình với dự án). */
export default function PlanningCategoryPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const canUpdate = useCan('project.update');
  const canDelete = useCan('project.delete');
  const [cat, setCat] = useState<AdminProject | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ name: string; description: string } | null>(null);

  useEffect(() => {
    api<AdminProject>(`/admin/projects/${id}`).then((p) => {
      if (p.kind !== 'planning') router.replace(`/admin/projects/${id}`);
      else setCat(p);
    }).catch((e) => setError(e.message));
  }, [id, router]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!edit) return;
    try {
      setCat(await api<AdminProject>(`/admin/projects/${id}`, { method: 'PATCH', body: { name: edit.name.trim(), description: edit.description.trim() } }));
      setEdit(null);
    } catch (err) { setError((err as Error).message); }
  }

  async function purge() {
    if (!cat) return;
    try {
      const msg = await purgeProject(cat);
      if (msg) { alert(msg); router.replace('/admin/planning'); }
    } catch (e) { setError((e as Error).message); }
  }

  if (error) return <><p className="alert error">{error}</p><Link href="/admin/planning">← Quy hoạch</Link></>;
  if (!cat) return <p className="muted">Đang tải…</p>;

  return (
    <>
      <div className="page-head">
        <h1>{cat.name}</h1>
        <Link href="/admin/planning">← Quy hoạch</Link>
      </div>
      {edit ? (
        <form className="card form-grid" onSubmit={save}>
          <label>Tên danh mục<input required minLength={2} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
          <label className="full">Mô tả<textarea rows={2} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></label>
          <div className="full row">
            <button className="btn primary">Lưu</button>
            <button type="button" className="btn ghost" onClick={() => setEdit(null)}>Hủy</button>
          </div>
        </form>
      ) : (
        <p className="row wrap">
          {cat.description && <span className="muted">{cat.description}</span>}
          {canUpdate && <button className="btn small" onClick={() => setEdit({ name: cat.name, description: cat.description ?? '' })}>Đổi tên / mô tả</button>}
          {canDelete && <button className="btn small danger" onClick={purge}>Xoá danh mục</button>}
        </p>
      )}
      <p className="alert ok small">
        Các bước: <b>1.</b> Tải bản vẽ ở mục bên dưới → <b>2.</b> Căn chỉnh khớp bản đồ vệ tinh → <b>3.</b> Duyệt &amp; công bố →
        <b> 4.</b> Ở bảng lớp, bấm <b>Sửa</b> và đặt <b>Hiển thị: Công khai</b>. Lớp sẽ xuất hiện trong nút <b>🗺 Quy hoạch</b> ở trang chủ.
      </p>
      <LayersSection projectId={cat.id} planning />
      <FilesSection projectId={cat.id} />
    </>
  );
}
