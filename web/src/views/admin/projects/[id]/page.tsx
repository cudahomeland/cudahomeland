'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type { AdminProject, AuditLogEntry } from '@/shared/types';
import { api } from '@/lib/api';
import { useCan } from '../../auth-context';
import { ProjectForm, toBody, toFormValues } from '../ProjectForm';
import LayersSection from './LayersSection';
import { purgeProject } from '../purge';
import FilesSection from './FilesSection';

export default function ProjectDetailPage() {
  const { id } = useParams<{ id: string }>();
  const canUpdate = useCan('project.update');
  const canArchive = useCan('project.archive');
  const canDelete = useCan('project.delete');
  const router = useRouter();
  const canAudit = useCan('audit.read');
  const [project, setProject] = useState<AdminProject | null>(null);
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const load = useCallback(() => {
    api<AdminProject>(`/admin/projects/${id}`).then((p) => {
      // Danh mục Quy hoạch có trang riêng (vd: đi từ đường dẫn của trang căn chỉnh)
      if (p.kind === 'planning') router.replace(`/admin/planning/${id}`);
      else setProject(p);
    }).catch((e) => setError(e.message));
    if (canAudit) api<AuditLogEntry[]>(`/admin/audit-logs?entityId=${id}&limit=20`).then(setLogs).catch(() => undefined);
  }, [id, canAudit, router]);
  useEffect(load, [load]);

  async function archive() {
    if (!project || !confirm(`Lưu trữ dự án "${project.name}"? Dự án sẽ bị ẩn khỏi bản đồ công khai (có thể khôi phục bằng cách đổi trạng thái).`)) return;
    try {
      setProject(await api<AdminProject>(`/admin/projects/${id}`, { method: 'DELETE' }));
      setVersion((x) => x + 1);
      load();
    } catch (e) { setError((e as Error).message); }
  }

  async function purge() {
    if (!project) return;
    try {
      const msg = await purgeProject(project);
      if (msg) { alert(msg); router.replace('/admin/projects'); }
    } catch (e) { setError((e as Error).message); }
  }

  if (error) return <><p className="alert error">{error}</p><Link href="/admin/projects">← Danh sách</Link></>;
  if (!project) return <p className="muted">Đang tải…</p>;

  return (
    <>
      <div className="page-head">
        <h1>{project.name}</h1>
        <Link href="/admin/projects">← Danh sách</Link>
      </div>
      <ProjectForm
        key={`${project.id}-${version}`}
        initial={toFormValues(project)}
        readOnly={!canUpdate}
        submitLabel="Lưu thay đổi"
        onSubmit={async (v) => {
          setProject(await api<AdminProject>(`/admin/projects/${id}`, { method: 'PATCH', body: toBody(v) }));
          load();
        }}
      />
      {((canArchive && project.status !== 'archived') || canDelete) && (
        <p className="row wrap">
          {canArchive && project.status !== 'archived' && <button className="btn danger" onClick={archive}>Lưu trữ dự án</button>}
          {canDelete && <button className="btn danger" onClick={purge}>Xoá vĩnh viễn dự án</button>}
        </p>
      )}
      <section className="card row wrap" style={{ justifyContent: 'space-between' }}>
        <div>
          <h2 style={{ marginBottom: 4 }}>Sản phẩm &amp; lô đất</h2>
          <span className="muted">Danh sách căn/lô, giá, trạng thái bán, nhập CSV, ảnh và lịch sử thay đổi.</span>
        </div>
        <span className="row wrap">
          <Link className="btn primary" href={`/admin/projects/${project.id}/properties`}>Quản lý sản phẩm</Link>
          <Link className="btn" href={`/admin/projects/${project.id}/properties?tab=parcels`}>Lô đất</Link>
        </span>
      </section>
      <section className="card row wrap" style={{ justifyContent: 'space-between' }}>
        <div>
          <h2 style={{ marginBottom: 4 }}>3D &amp; ảnh 360</h2>
          <span className="muted">Mô hình GLB / 3D Tiles, dựng khối công trình, ảnh panorama 360 và quy trình duyệt.</span>
        </div>
        <span className="row wrap">
          <Link className="btn primary" href={`/admin/projects/${project.id}/scene`}>Mô hình 3D</Link>
          <Link className="btn" href={`/admin/projects/${project.id}/scene?tab=panoramas`}>Panorama 360</Link>
        </span>
      </section>
      <LayersSection projectId={project.id} />
      <FilesSection projectId={project.id} />
      {canAudit && (
        <section className="card">
          <h2>Lịch sử thao tác</h2>
          {logs.length === 0 ? <p className="muted">Chưa có.</p> : (
            <table className="table compact">
              <tbody>
                {logs.map((l) => (
                  <tr key={l.id}>
                    <td>{new Date(l.createdAt).toLocaleString('vi-VN')}</td>
                    <td>{l.actorEmail ?? '—'}</td>
                    <td><code>{l.action}</code></td>
                    <td className="detail">{JSON.stringify(l.detail)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </>
  );
}
