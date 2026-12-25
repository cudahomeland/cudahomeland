'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import type { AdminProject, HighriseBuilding } from '@/shared/types';
import { api } from '@/lib/api';
import { qs } from '@/lib/property';
import { fmtUnitPrice } from '@/lib/highrise';
import { useCan } from '../auth-context';
import { Dialog } from '../password-dialogs';

/** Cao tầng: danh sách tòa chung cư theo dự án, tạo tòa mới. */
export default function AdminHighrisePage() {
  const router = useRouter();
  const canEdit = useCan('property.publish');
  const [projects, setProjects] = useState<AdminProject[]>([]);
  const [projectId, setProjectId] = useState('');
  const [items, setItems] = useState<HighriseBuilding[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    api<AdminProject[]>('/admin/projects')
      .then((ps) => setProjects(ps.filter((p) => p.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name, 'vi'))))
      .catch(() => undefined);
  }, []);
  const load = useCallback(async () => {
    try { setItems(await api<HighriseBuilding[]>(`/admin/highrise${qs({ projectId })}`)); setError(null); } catch (e) { setError((e as Error).message); }
  }, [projectId]);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="props-admin">
      <div className="page-head">
        <h1>Cao tầng {items && <span className="muted" style={{ fontWeight: 400 }}>({items.length} tòa)</span>}</h1>
        <div className="row">
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Dự án">
            <option value="">Mọi dự án</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <Link className="btn ghost" href="/cao-tang" target="_blank">Xem trang Cao tầng ↗</Link>
          {canEdit && <button className="btn primary" onClick={() => setAdding(true)}>+ Thêm tòa</button>}
        </div>
      </div>

      <section className="card">
        {error && <p className="alert error">{error}</p>}
        {!items ? <p className="muted">Đang tải…</p> : items.length === 0 ? (
          <p className="muted">Chưa có tòa chung cư nào.{canEdit && <> Bấm <b>+ Thêm tòa</b> để bắt đầu: tạo tòa → vẽ ranh khối nhà trên bản đồ → nhập bảng căn từ Excel → tải ảnh mặt bằng tầng → Đăng.</>}</p>
        ) : (
          <table className="table compact listing">
            <thead>
              <tr><th>Tòa</th><th>Dự án</th><th>Số tầng</th><th>Căn hộ</th><th>Giá từ</th><th>Ranh 3D</th><th>Trạng thái</th></tr>
            </thead>
            <tbody>
              {items.map((b) => (
                <tr key={b.id} className="clickable" onClick={() => router.push(`/admin/highrise/${b.id}`)}>
                  <td><Link href={`/admin/highrise/${b.id}`}><b>{b.name}</b></Link><br /><small className="muted">{b.code}{b.block ? ` · ${b.block}` : ''}</small></td>
                  <td>{b.projectName}</td>
                  <td>{b.floors}{b.podiumFloors ? <small className="muted"> ({b.podiumFloors} đế)</small> : null}</td>
                  <td>{b.unitCount} <small className="muted">· còn {b.availableCount}</small>{!!b.reviewCount && <> <span className="badge s-review">{b.reviewCount} chờ duyệt</span></>}</td>
                  <td>{b.priceFrom ? fmtUnitPrice(b.priceFrom) : '—'}</td>
                  <td>{b.footprint ? '✓' : <span className="muted">Chưa vẽ</span>}</td>
                  <td>{b.status === 'published' ? <span className="badge s-published">Đã đăng</span> : <span className="badge s-draft">Nháp</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {adding && <NewBuildingDialog projects={projects} projectId={projectId} onClose={() => setAdding(false)} onCreated={(id) => router.push(`/admin/highrise/${id}`)} />}
    </div>
  );
}

function NewBuildingDialog({ projects, projectId, onClose, onCreated }: { projects: AdminProject[]; projectId: string; onClose: () => void; onCreated: (id: string) => void }) {
  const [v, setV] = useState({ projectId: projectId || projects[0]?.id || '', code: '', name: '', block: '', floors: '25', podiumFloors: '0' });
  // Danh sách dự án tải xong sau khi mở hộp → chọn sẵn dự án đầu tiên
  useEffect(() => { if (!v.projectId && projects[0]) setV((x) => ({ ...x, projectId: projects[0].id })); }, [projects, v.projectId]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV((x) => ({ ...x, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const b = await api<HighriseBuilding>('/admin/highrise', {
        method: 'POST',
        body: { projectId: v.projectId, code: v.code, name: v.name || `Tòa ${v.code}`, block: v.block || null, floors: Number(v.floors), podiumFloors: Number(v.podiumFloors || 0) },
      });
      onCreated(b.id);
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }

  return (
    <Dialog title="Thêm tòa chung cư" onClose={onClose}>
      <form onSubmit={submit}>
        <label>Dự án *
          <select required value={v.projectId} onChange={set('projectId')}>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label>Mã tòa * <span className="muted">(dùng làm đầu mã căn, VD HH03A)</span><input required maxLength={40} value={v.code} onChange={set('code')} placeholder="HH03A" /></label>
        <label>Tên hiển thị<input maxLength={120} value={v.name} onChange={set('name')} placeholder={`Tòa ${v.code || 'HH03A'}`} /></label>
        <label>Cụm tòa <span className="muted">(gom các tòa chung nhãn trên bản đồ)</span><input maxLength={60} value={v.block} onChange={set('block')} placeholder="B2.1 HH03" /></label>
        <div className="row" style={{ gap: 12 }}>
          <label style={{ flex: 1 }}>Số tầng *<input required type="number" min={1} max={120} value={v.floors} onChange={set('floors')} /></label>
          <label style={{ flex: 1 }}>Số tầng đế<input type="number" min={0} max={20} value={v.podiumFloors} onChange={set('podiumFloors')} /></label>
        </div>
        {error && <p className="alert error">{error}</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>Huỷ</button>
          <button className="btn primary" disabled={busy || !v.projectId}>{busy ? 'Đang tạo…' : 'Tạo tòa'}</button>
        </div>
      </form>
    </Dialog>
  );
}
