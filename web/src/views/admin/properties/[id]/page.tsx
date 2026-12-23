'use client';

import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AdminProject, AdminPropertyDetail, GeoJsonGeometry, PropertyMedia } from '@/shared/types';
import { api, formatBytes, STATUS_LABEL, upload, VISIBILITY_LABEL } from '@/lib/api';
import { HISTORY_FIELD_LABEL, historyValue, SaleBadge } from '@/lib/property';
import { useAuth, useCan } from '../../auth-context';
import PropertyEditor, { EditorPerms } from '../PropertyEditor';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';
const SOURCE_LABEL: Record<string, string> = { manual: 'Sửa tay', import: 'Nhập file', bulk: 'Hàng loạt' };

export default function PropertyPage() {
  const { id } = useParams<{ id: string }>();
  const search = useSearchParams();
  const canManage = useCan('property.manage');
  const canStatus = useCan('property.status');
  const canPublish = useCan('property.publish');
  const me = useAuth();
  const canDeleteAll = useCan('property.delete');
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

  // Kinh doanh sửa tin đang công bố → máy chủ đưa tin về "Chờ duyệt": báo rõ cho người sửa
  const lastStatus = useRef<string | null>(null);
  useEffect(() => {
    if (!p) return;
    if (lastStatus.current === 'published' && p.status === 'review' && !canPublish) {
      setNotice('Đã lưu. Tin đã chuyển về "Chờ duyệt" và tạm ẩn khỏi website cho tới khi Super Admin duyệt và công bố lại.');
    }
    lastStatus.current = p.status;
  }, [p, canPublish]);

  if (error && !p) return <><p className="alert error">{error}</p><Link href="/admin/projects">← Dự án</Link></>;
  if (!p) return <p className="muted">Đang tải…</p>;

  const published = p.status === 'published';
  const archived = p.status === 'archived';
  const perms: EditorPerms = {
    core: !archived && canManage,
    sale: !archived && (canStatus || canPublish || (canManage && !published)),
    coreReason: archived ? 'Sản phẩm đã lưu trữ – khôi phục trước khi sửa.'
      : !canManage ? (canStatus ? 'Bạn chỉ được cập nhật trạng thái bán.' : undefined)
        : published && !canPublish ? 'Tin đang công bố. Nếu bạn sửa thông tin hoặc ảnh/tài liệu, tin sẽ tạm ẩn khỏi website và chuyển về "Chờ duyệt" cho tới khi Super Admin duyệt lại. Chỉ đổi trạng thái bán thì tin vẫn hiện bình thường.'
          : p.status === 'review' && !canPublish ? 'Tin đang chờ Super Admin duyệt – bạn vẫn sửa được, tin sẽ hiện trên website sau khi được công bố.' : undefined,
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
        {(canDeleteAll || (canManage && p.createdBy === me.id)) && <button className="btn small danger" onClick={removeProperty}>Xoá</button>}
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
          setNotice('Đã lưu.'); // tin vừa về "Chờ duyệt" thì thông báo được thay khi tải lại (xem lastStatus)
          await load();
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

/** Một file trong lượt tải: trạng thái + số byte đã gửi của yêu cầu (ảnh gốc + bản hiển thị + ảnh nhỏ). */
interface UploadJob {
  name: string;
  size: number;
  status: 'waiting' | 'preparing' | 'uploading' | 'done' | 'error';
  loaded: number;
  total: number;
  error?: string;
}

/** Số file gửi cùng lúc khi tải nhiều ảnh (nhanh hơn gửi lần lượt, không quá tải máy yếu khi thu nhỏ ảnh) */
const UPLOAD_PARALLEL = 3;

const fmtDuration = (s: number) => (s < 60 ? `${Math.max(1, Math.round(s))} giây` : `${Math.floor(s / 60)} phút ${Math.round(s % 60)} giây`);

function MediaSection({ property, editable, onChanged }: { property: AdminPropertyDetail; editable: boolean; onChanged: () => Promise<unknown> }) {
  const [jobs, setJobs] = useState<UploadJob[]>([]);
  const [speed, setSpeed] = useState(0); // byte/giây (trung bình vài giây gần nhất)
  const [error, setError] = useState<string | null>(null);
  const [visibility, setVisibility] = useState('public');
  const busy = jobs.some((j) => j.status === 'waiting' || j.status === 'preparing' || j.status === 'uploading');

  // Đang tải mà đóng/tải lại tab → trình duyệt hỏi lại
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  async function uploadFiles(files: FileList | null) {
    if (!files?.length || busy) return;
    setError(null);
    const list = Array.from(files);
    let state: UploadJob[] = list.map((f) => ({ name: f.name, size: f.size, status: 'waiting', loaded: 0, total: 0 }));
    const update = (i: number, ch: Partial<UploadJob>) => { state = state.map((j, k) => (k === i ? { ...j, ...ch } : j)); setJobs(state); };
    setJobs(state);
    setSpeed(0);
    // Byte đã gửi của từng file (gửi song song nhiều file → tốc độ tính theo tổng)
    const sent = list.map(() => 0);
    const samples: [number, number][] = [];
    const sample = () => {
      const bytes = sent.reduce((n, x) => n + x, 0);
      const now = performance.now();
      samples.push([now, bytes]);
      while (samples.length > 2 && now - samples[0][0] > 4000) samples.shift();
      const [t0, b0] = samples[0];
      if (now - t0 > 400) setSpeed(((bytes - b0) * 1000) / (now - t0));
    };
    // Tải lại danh sách ảnh tối đa 1 lần mỗi 1,5 giây (không tải lại cả trang sau từng ảnh)
    let refreshing: Promise<unknown> | null = null;
    let refreshAgain = false;
    const refresh = () => {
      if (refreshing) { refreshAgain = true; return; }
      refreshing = Promise.all([onChanged().catch(() => undefined), new Promise((r) => setTimeout(r, 1500))]).finally(() => {
        refreshing = null;
        if (refreshAgain) { refreshAgain = false; refresh(); }
      });
    };
    const send = async (i: number) => {
      const f = list[i];
      const form = new FormData();
      form.append('visibility', f.type === 'application/pdf' ? 'private' : visibility);
      form.append('file', f);
      update(i, { status: 'preparing' });
      try {
        await upload<PropertyMedia>(`/admin/properties/${property.id}/media`, form, (_pct, loaded, total) => {
          if (loaded == null || total == null) return;
          update(i, { status: 'uploading', loaded, total });
          sent[i] = loaded;
          sample();
        });
        update(i, { status: 'done', loaded: state[i].total, total: state[i].total });
        refresh(); // ảnh vừa tải hiện dần
      } catch (e) {
        update(i, { status: 'error', error: (e as Error).message });
      }
    };
    // Gửi song song UPLOAD_PARALLEL file một lúc (mỗi file: thu nhỏ trên máy rồi gửi)
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(UPLOAD_PARALLEL, list.length) }, async () => {
      while (next < list.length) await send(next++);
    }));
    while (refreshing) await refreshing;
    await onChanged().catch(() => undefined);
    setSpeed(0);
  }

  const done = jobs.filter((j) => j.status === 'done').length;
  const failed = jobs.filter((j) => j.status === 'error').length;
  const preparing = jobs.some((j) => j.status === 'preparing');
  // Tổng byte: file đã/đang gửi lấy đúng kích thước yêu cầu; file chờ ước theo tỉ lệ yêu cầu/file gốc của các file đã gửi
  const known = jobs.filter((j) => j.total > 0);
  const ratio = known.length ? known.reduce((n, j) => n + j.total, 0) / known.reduce((n, j) => n + j.size, 0) : 1.1;
  const totalBytes = jobs.reduce((n, j) => n + (j.total || (j.status === 'error' ? 0 : j.size * ratio)), 0);
  const sentBytes = jobs.reduce((n, j) => n + (j.status === 'done' ? j.total : j.loaded), 0);
  const pct = totalBytes ? Math.min(100, Math.round((sentBytes / totalBytes) * 100)) : 0;
  const eta = busy && speed > 0 ? (totalBytes - sentBytes) / speed : null;

  const STATUS: Record<UploadJob['status'], string> = { waiting: 'Chờ', preparing: 'Đang chuẩn bị ảnh…', uploading: '', done: '✓ Xong', error: 'Lỗi' };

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
        </div>
      )}
      {jobs.length > 0 && (
        <div className={`upload-panel${busy ? ' busy' : ''}`} role="status" aria-live="polite">
          <div className="upload-head">
            <b>{busy ? `Đang tải ${Math.min(done + failed + 1, jobs.length)}/${jobs.length} file` : `Đã tải xong ${done}/${jobs.length} file`}</b>
            {failed > 0 && <span className="upload-failed">{failed} lỗi</span>}
            <span className="muted">
              {formatBytes(Math.round(sentBytes))} / {busy ? '~' : ''}{formatBytes(Math.round(totalBytes))}
              {busy && speed > 0 && <> · {formatBytes(Math.round(speed))}/s</>}
              {eta != null && <> · còn khoảng {fmtDuration(eta)}</>}
              {busy && preparing && <> · đang thu nhỏ ảnh trên máy</>}
            </span>
            {!busy && <button type="button" className="btn small" onClick={() => setJobs([])}>Đóng</button>}
          </div>
          <div className="upload-bar" aria-label={`Tiến độ ${pct}%`}><i style={{ width: `${pct}%` }} /></div>
          {busy && <p className="muted upload-note">Giữ tab này mở cho tới khi tải xong.</p>}
          <ol className="upload-list">
            {jobs.map((j, i) => (
              <li key={i} className={`upload-item ${j.status}`}>
                <span className="upload-name" title={j.name}>{j.name}</span>
                <span className="muted">{formatBytes(j.size)}</span>
                <span className="upload-status">
                  {j.status === 'uploading' ? `${j.total ? Math.round((j.loaded / j.total) * 100) : 0}%` : STATUS[j.status]}
                  {j.status === 'error' && j.error ? `: ${j.error}` : ''}
                </span>
              </li>
            ))}
          </ol>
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
