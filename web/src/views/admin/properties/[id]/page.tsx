'use client';

import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type { AdminProject, AdminPropertyDetail, GeoJsonGeometry, PropertyMedia } from '@/shared/types';
import { api, formatBytes, STATUS_LABEL, upload, VISIBILITY_LABEL } from '@/lib/api';
import { HISTORY_FIELD_LABEL, historyValue, SaleBadge } from '@/lib/property';
import { useCan } from '../../auth-context';
import PropertyEditor, { EditorPerms } from '../PropertyEditor';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';
const SOURCE_LABEL: Record<string, string> = { manual: 'Sửa tay', import: 'Nhập file', bulk: 'Hàng loạt' };

export default function PropertyPage() {
  const { id } = useParams<{ id: string }>();
  const search = useSearchParams();
  const canManage = useCan('property.manage');
  const canStatus = useCan('property.status');
  const canPublish = useCan('property.publish');
  const canDelete = useCan('property.delete');
  const router = useRouter();
  const [p, setP] = useState<AdminPropertyDetail | null>(null);
  const [project, setProject] = useState<AdminProject | null>(null);
  const [boundary, setBoundary] = useState<GeoJsonGeometry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(search.get('created') ? 'Đã tạo sản phẩm ở trạng thái Nháp. Thêm ảnh rồi gửi duyệt/công bố.' : null);

  const load = useCallback(async () => {
    try {
      const d = await api<AdminPropertyDetail>(`/admin/properties/${id}`);
      setP(d);
      return d;
    } catch (e) { setError((e as Error).message); return null; }
  }, [id]);

  useEffect(() => {
    load().then((d) => {
      if (!d) return;
      api<AdminProject>(`/admin/projects/${d.projectId}`).then(setProject).catch(() => undefined);
      api<{ boundary: GeoJsonGeometry | null }>(`/admin/projects/${d.projectId}/boundary`).then((b) => setBoundary(b.boundary)).catch(() => undefined);
    });
  }, [load]);

  async function action(a: string, label: string, ask?: string) {
    if (ask && !confirm(ask)) return;
    setError(null); setNotice(null);
    try {
      await api(`/admin/properties/${id}/${a}`, { method: 'POST' });
      setNotice(`${label}.`);
      await load();
    } catch (e) { setError((e as Error).message); }
  }

  async function removeProperty() {
    if (!p) return;
    if (!confirm(`Xoá hẳn sản phẩm ${p.code}?

Ảnh, tài liệu và lịch sử thay đổi cũng bị xoá, KHÔNG khôi phục được. Nếu chỉ muốn ẩn đi, hãy dùng "Lưu trữ".`)) return;
    setError(null); setNotice(null);
    try {
      await api(`/admin/properties/${id}`, { method: 'DELETE' });
      router.push(`/admin/projects/${p.projectId}/properties`);
    } catch (e) { setError((e as Error).message); }
  }

  if (error && !p) return <><p className="alert error">{error}</p><Link href="/admin/projects">← Dự án</Link></>;
  if (!p) return <p className="muted">Đang tải…</p>;

  const published = p.status === 'published';
  const archived = p.status === 'archived';
  const perms: EditorPerms = {
    core: !archived && canManage && (!published || canPublish),
    sale: !archived && (canStatus || canPublish || (canManage && !published)),
    coreReason: archived ? 'Sản phẩm đã lưu trữ – khôi phục trước khi sửa.'
      : !canManage ? (canStatus ? 'Bạn chỉ được cập nhật trạng thái bán.' : undefined)
        : published && !canPublish ? 'Sản phẩm đang công bố – chỉ người có quyền công bố mới sửa được thông tin chính. Bạn vẫn có thể đổi trạng thái bán nếu được phép.' : undefined,
  };
  const mediaEditable = perms.core;

  return (
    <div className="props-admin">
      <div className="page-head">
        <h1>{p.code} <SaleBadge status={p.saleStatus} /> <span className={`badge s-${p.status}`}>{STATUS_LABEL[p.status]}</span>{' '}
          <span className={`badge v-${p.visibility}`}>{VISIBILITY_LABEL[p.visibility]}</span></h1>
        <Link href={`/admin/projects/${p.projectId}/properties`}>← {project?.name ?? 'Danh sách sản phẩm'}</Link>
      </div>

      <section className="card workflow">
        <b>Quy trình:</b>
        {p.status === 'draft' && canManage && <button className="btn small" onClick={() => action('submit', 'Đã gửi duyệt')}>Gửi duyệt</button>}
        {(p.status === 'draft' || p.status === 'review') && canPublish && (
          <button className="btn small primary" onClick={() => action('publish', 'Đã công bố', `Công bố ${p.code}? Sản phẩm sẽ hiện trên bản đồ công khai nếu chế độ hiển thị là Công khai và dự án đã công bố.`)}>Công bố</button>
        )}
        {published && canPublish && <button className="btn small" onClick={() => action('unpublish', 'Đã gỡ công bố (về Nháp)', `Gỡ ${p.code} khỏi trang công khai?`)}>Gỡ công bố</button>}
        {!archived && (published ? canPublish : canManage || canPublish) && (
          <button className="btn small danger" onClick={() => action('archive', 'Đã lưu trữ', `Lưu trữ ${p.code}? Sản phẩm sẽ bị ẩn (có thể khôi phục).`)}>Lưu trữ</button>
        )}
        {archived && canPublish && <button className="btn small" onClick={() => action('restore', 'Đã khôi phục về Nháp')}>Khôi phục</button>}
        {canDelete && <button className="btn small danger" onClick={removeProperty}>Xoá</button>}
        {published && p.visibility === 'public' && <a className="btn small ghost" href={`/properties/${p.id}`} target="_blank" rel="noreferrer">Xem trang công khai ↗</a>}
        {published && p.visibility !== 'public' && <span className="muted">Đã công bố nhưng không hiện công khai vì chế độ hiển thị là “{VISIBILITY_LABEL[p.visibility]}”.</span>}
      </section>
      {error && <p className="alert error" style={{ marginBottom: 12 }}>{error}</p>}
      {notice && <p className="alert ok" style={{ marginBottom: 12 }}>{notice}</p>}

      <PropertyEditor
        projectId={p.projectId} boundary={boundary} initial={p} perms={perms} submitLabel="Lưu thay đổi"
        onSubmit={async (body) => {
          setNotice(null);
          await api(`/admin/properties/${id}`, { method: 'PATCH', body });
          await load();
          setNotice('Đã lưu.');
        }}
      />

      <MediaSection property={p} editable={mediaEditable} onChanged={load} />

      <section className="card">
        <h2>Lịch sử thay đổi</h2>
        {p.history.length === 0 ? <p className="muted">Chưa có thay đổi.</p> : (
          <table className="table compact">
            <thead><tr><th>Thời gian</th><th>Người sửa</th><th>Nội dung</th><th>Trước</th><th>Sau</th><th>Nguồn</th><th>Ghi chú</th></tr></thead>
            <tbody>
              {p.history.map((h) => (
                <tr key={h.id}>
                  <td>{new Date(h.changedAt).toLocaleString('vi-VN')}</td>
                  <td>{h.changedByEmail ?? '—'}</td>
                  <td>{HISTORY_FIELD_LABEL[h.field] ?? h.field}</td>
                  <td>{historyValue(h.field, h.oldValue)}</td>
                  <td>{historyValue(h.field, h.newValue)}</td>
                  <td>{SOURCE_LABEL[h.source] ?? h.source}</td>
                  <td>{h.note ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function MediaSection({ property, editable, onChanged }: { property: AdminPropertyDetail; editable: boolean; onChanged: () => Promise<unknown> }) {
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [visibility, setVisibility] = useState('public');

  async function uploadFiles(files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    const failed: string[] = [];
    for (const f of Array.from(files)) {
      const form = new FormData();
      form.append('visibility', f.type === 'application/pdf' ? 'private' : visibility);
      form.append('file', f);
      try { await upload<PropertyMedia>(`/admin/properties/${property.id}/media`, form, setProgress); }
      catch (e) { failed.push(`${f.name}: ${(e as Error).message}`); }
    }
    setProgress(null);
    if (failed.length) setError(failed.join(' · '));
    await onChanged();
  }

  async function patch(m: PropertyMedia, body: Record<string, unknown>) {
    setError(null);
    try { await api(`/admin/media/${m.id}`, { method: 'PATCH', body }); await onChanged(); } catch (e) { setError((e as Error).message); }
  }

  async function remove(m: PropertyMedia) {
    if (!confirm(`Xoá "${m.originalName}"?`)) return;
    setError(null);
    try { await api(`/admin/media/${m.id}`, { method: 'DELETE' }); await onChanged(); } catch (e) { setError((e as Error).message); }
  }

  return (
    <section className="card">
      <h2>Ảnh và tài liệu ({property.media.length})</h2>
      {editable && (
        <div className="row wrap" style={{ marginBottom: 12 }}>
          <label className="btn file-btn">
            + Tải ảnh / PDF
            <input type="file" hidden multiple accept=".jpg,.jpeg,.png,.webp,.pdf" onChange={(e) => { uploadFiles(e.target.files); e.target.value = ''; }} />
          </label>
          <select value={visibility} onChange={(e) => setVisibility(e.target.value)} aria-label="Hiển thị ảnh mới">
            <option value="public">Ảnh mới: Công khai</option>
            <option value="internal">Ảnh mới: Nội bộ</option>
            <option value="private">Ảnh mới: Riêng tư</option>
          </select>
          <span className="muted">JPG/PNG/WebP/PDF · ảnh được xoá thông tin vị trí (EXIF) · PDF mặc định riêng tư</span>
          {progress !== null && <span className="muted">Đang tải {progress}%…</span>}
        </div>
      )}
      {error && <p className="alert error" style={{ marginBottom: 12 }}>{error}</p>}
      {property.media.length === 0 ? <p className="muted">Chưa có ảnh/tài liệu.</p> : (
        <div className="media-grid">
          {property.media.map((m) => (
            <div key={m.id} className={`media-item ${m.isCover ? 'cover' : ''}`}>
              {m.kind === 'image'
                ? <a href={m.url} target="_blank" rel="noreferrer"><img src={m.thumbUrl ?? m.url} alt={m.caption ?? m.originalName} loading="lazy" /></a>
                : <a href={m.url} target="_blank" rel="noreferrer" className="doc">📄</a>}
              <div className="meta">
                <span title={m.originalName} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {m.isCover && <b>Ảnh đại diện · </b>}{m.originalName}
                </span>
                <span className="muted" style={{ fontSize: 11 }}>{formatBytes(m.sizeBytes)}{m.width ? ` · ${m.width}×${m.height}` : ''}</span>
                {editable ? (
                  <>
                    <input defaultValue={m.caption ?? ''} placeholder="Chú thích" maxLength={255}
                      onBlur={(e) => { const c = e.target.value.trim() || null; if (c !== m.caption) patch(m, { caption: c }); }} />
                    <select value={m.visibility} onChange={(e) => patch(m, { visibility: e.target.value })} aria-label="Hiển thị">
                      {Object.entries(VISIBILITY_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                    <span className="row wrap">
                      {m.kind === 'image' && !m.isCover && <button type="button" className="btn small" onClick={() => patch(m, { isCover: true })}>Đặt đại diện</button>}
                      <a className="btn small ghost" href={`${API}/admin/media/${m.id}/original`}>Gốc</a>
                      <button type="button" className="btn small danger" onClick={() => remove(m)}>Xoá</button>
                    </span>
                  </>
                ) : <span className={`badge v-${m.visibility}`}>{VISIBILITY_LABEL[m.visibility]}</span>}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
