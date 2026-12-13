'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AdminPanorama, GeoJsonGeometry, Visibility } from '@/shared/types';
import type { PanoLink } from '@/shared/map-core';
import { api, formatBytes, upload, VISIBILITY_LABEL } from '@/lib/api';
import PropertyAdminMap from '@/components/PropertyAdminMap';
import PanoramaViewer, { compassName } from '@/components/scene/PanoramaViewer';
import { useCan } from '../../../auth-context';
import { num, PropertyPicker, StatusBadges, stripEmpty, WorkflowButtons } from './common';

type PanoDetail = AdminPanorama & { links: PanoLink[] };

interface Form {
  title: string; description: string; longitude: string; latitude: string; heading: string; captureDate: string;
  propertyId: string | null; propertyCode: string | null; visibility: Visibility;
}
const toForm = (p: AdminPanorama): Form => ({
  title: p.title, description: p.description ?? '', longitude: String(p.location[0]), latitude: String(p.location[1]),
  heading: String(Math.round(p.heading * 10) / 10), captureDate: p.captureDate ?? '', propertyId: p.propertyId, propertyCode: p.propertyCode,
  visibility: p.visibility,
});

export default function PanoramasTab({ projectId, boundary }: { projectId: string; boundary: GeoJsonGeometry | null }) {
  const canManage = useCan('scene.manage');
  const canPublish = useCan('scene.publish');
  const [items, setItems] = useState<AdminPanorama[]>([]);
  const [selected, setSelected] = useState<PanoDetail | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [uploadAt, setUploadAt] = useState<[number, number] | null>(null);
  const [uploadProp, setUploadProp] = useState<{ id: string | null; code: string | null }>({ id: null, code: null });
  const yawRef = useRef<(() => number) | null>(null);

  const load = useCallback(() => {
    api<AdminPanorama[]>(`/admin/projects/${projectId}/panoramas`).then(setItems).catch((e) => setError(e.message));
  }, [projectId]);
  useEffect(load, [load]);

  const select = useCallback(async (id: string | null) => {
    if (!id) { setSelected(null); setForm(null); return; }
    try {
      const d = await api<PanoDetail>(`/admin/panoramas/${id}`);
      setSelected(d);
      setForm(toForm(d));
    } catch (e) { setError((e as Error).message); }
  }, []);

  const readOnly = !selected || !canManage || (selected.status === 'published' && !canPublish) || selected.status === 'archived';

  async function doUpload(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = stripEmpty(new FormData(e.currentTarget));
    if (uploadAt) { fd.set('longitude', String(uploadAt[0])); fd.set('latitude', String(uploadAt[1])); }
    if (uploadProp.id) fd.set('propertyId', uploadProp.id);
    setError(null); setOk(null); setProgress(0);
    try {
      const p = await upload<AdminPanorama>(`/admin/projects/${projectId}/panoramas`, fd, setProgress);
      (e.target as HTMLFormElement).reset();
      setUploadAt(null); setUploadProp({ id: null, code: null });
      setOk(`Đã tải lên "${p.title}" (${p.width}×${p.height}). Kiểm tra vị trí và hướng rồi gửi duyệt.`);
      load();
      void select(p.id);
    } catch (err) { setError((err as Error).message); } finally { setProgress(null); }
  }

  async function save() {
    if (!selected || !form) return;
    setError(null); setOk(null);
    try {
      await api(`/admin/panoramas/${selected.id}`, {
        method: 'PATCH',
        body: {
          title: form.title, description: form.description || null, location: [num(form.longitude), num(form.latitude)],
          heading: ((num(form.heading) % 360) + 360) % 360, captureDate: form.captureDate || null,
          propertyId: form.propertyId, visibility: form.visibility,
        },
      });
      setOk('Đã lưu.');
      load();
      void select(selected.id);
    } catch (err) { setError((err as Error).message); }
  }

  /** Người dùng xoay ảnh cho tới khi nhìn đúng hướng Bắc (đối chiếu bản đồ) → tính hướng tâm ảnh. */
  function northHere() {
    const yaw = yawRef.current?.();
    if (yaw === undefined) return;
    const h = (((-yaw * 180) / Math.PI) % 360 + 360) % 360;
    setForm((f) => (f ? { ...f, heading: String(Math.round(h * 10) / 10) } : f));
  }

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((f) => (f ? { ...f, [k]: e.target.value } : f));
  const list = items.filter((p) => showArchived || p.status !== 'archived');
  // Xem trước với hướng đang chỉnh (mũi tên chuyển điểm xoay theo)
  const preview = selected && form ? {
    ...selected, heading: num(form.heading),
    links: selected.links.map((l) => ({ ...l, yaw: l.yaw - ((num(form.heading) - selected.heading) * Math.PI) / 180 })),
  } : null;

  return (
    <div className="scene-admin">
      <div>
        {error && <p className="alert error">{error}</p>}
        {ok && <p className="alert ok">{ok}</p>}
        <section className="card">
          <div className="row wrap" style={{ justifyContent: 'space-between' }}>
            <h2 style={{ margin: 0 }}>Panorama 360 ({list.length})</h2>
            <label className="inline"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Hiện mục lưu trữ</label>
          </div>
          {list.length === 0 ? <p className="muted">Chưa có ảnh 360.</p> : (
            <div className="pano-grid" style={{ marginTop: 10 }}>
              {list.map((p) => (
                <button key={p.id} className="pano-card" aria-pressed={selected?.id === p.id} onClick={() => select(p.id)}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p.thumbUrl} alt="" loading="lazy" />
                  <div><b>{p.title}</b><StatusBadges status={p.status} visibility={p.visibility} />
                    {p.propertyCode && <span className="muted">Sản phẩm {p.propertyCode}</span>}</div>
                </button>
              ))}
            </div>
          )}
        </section>

        {selected && form && (
          <section className="card">
            <div className="row wrap" style={{ justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0 }}>{selected.title}</h2>
              <button className="btn small ghost" onClick={() => select(null)}>Đóng</button>
            </div>
            <p className="row wrap"><StatusBadges status={selected.status} visibility={selected.visibility} />
              <WorkflowButtons base={`/admin/panoramas/${selected.id}`} status={selected.status} onError={setError}
                onDone={() => { load(); void select(selected.id); }} /></p>
            <p className="muted">
              {selected.width}×{selected.height} px · {formatBytes(selected.sizeBytes)} · {selected.originalName}
              {canManage && <> · <a href={`/api/v1/admin/panoramas/${selected.id}/original`}>Tải ảnh gốc</a></>}
            </p>
            <div className="form-grid">
              <label className="full">Tên<input value={form.title} onChange={set('title')} disabled={readOnly} maxLength={255} /></label>
              <label className="full">Mô tả<textarea rows={2} value={form.description} onChange={set('description')} disabled={readOnly} /></label>
              <label>Kinh độ<input value={form.longitude} onChange={set('longitude')} disabled={readOnly} /></label>
              <label>Vĩ độ<input value={form.latitude} onChange={set('latitude')} disabled={readOnly} /></label>
              {!readOnly && (
                <div className="full mini-map">
                  <PropertyAdminMap projectId={projectId} boundary={boundary} picking className="mini-map"
                    value={[num(form.longitude), num(form.latitude)]}
                    onPick={([lng, lat]) => setForm((f) => (f ? { ...f, longitude: lng.toFixed(7), latitude: lat.toFixed(7) } : f))} />
                </div>
              )}
              <label>Hướng tâm ảnh (° từ Bắc)
                <input type="number" step="0.1" min="0" max="359.9" value={form.heading} onChange={set('heading')} disabled={readOnly} />
              </label>
              <label>Ngày chụp<input type="date" value={form.captureDate} onChange={set('captureDate')} disabled={readOnly} /></label>
              {!readOnly && (
                <div className="full">
                  <button type="button" className="btn small" onClick={northHere}>Tôi đang nhìn đúng hướng Bắc</button>
                  <span className="muted"> – xoay ảnh bên phải cho tới khi nhìn về phía Bắc (đối chiếu bản đồ), rồi bấm để tính hướng
                    ({compassName(num(form.heading))}).</span>
                </div>
              )}
              <label>Hiển thị<select value={form.visibility} onChange={set('visibility')} disabled={readOnly}>
                {(['public', 'internal', 'private'] as const).map((v) => <option key={v} value={v}>{VISIBILITY_LABEL[v]}</option>)}
              </select></label>
              <label>Gắn với sản phẩm
                <PropertyPicker projectId={projectId} value={form.propertyId} code={form.propertyCode} disabled={readOnly}
                  onChange={(id, code) => setForm((f) => (f ? { ...f, propertyId: id, propertyCode: code } : f))} />
              </label>
            </div>
            {!readOnly && <p className="row wrap" style={{ marginTop: 12 }}>
              <button className="btn primary" onClick={save}>Lưu thay đổi</button>
              <button className="btn" onClick={() => setForm(toForm(selected))}>Hoàn tác</button>
            </p>}
            {selected.links.length > 0 && (
              <p className="muted">Điểm chuyển tiếp (≤ 300 m): {selected.links.map((l) => `${l.title} (${l.distance} m)`).join(', ')}</p>
            )}
          </section>
        )}

        {canManage && (
          <section className="card">
            <h2>Tải ảnh 360</h2>
            <form onSubmit={doUpload} className="form-grid">
              <label className="full">Ảnh equirectangular 2:1 (JPG/PNG/WebP, rộng ≥ 2000 px)
                <input type="file" name="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" required />
              </label>
              <label>Tên<input name="title" maxLength={255} placeholder="Mặc định: tên file" /></label>
              <label>Hướng tâm ảnh (°)<input name="heading" type="number" step="0.1" min="0" max="359.9" placeholder="Đọc từ ảnh nếu có" /></label>
              <label>Ngày chụp<input name="captureDate" type="date" /></label>
              <label>Hiển thị<select name="visibility" defaultValue="public">
                {(['public', 'internal', 'private'] as const).map((v) => <option key={v} value={v}>{VISIBILITY_LABEL[v]}</option>)}
              </select></label>
              <label className="full">Gắn với sản phẩm (tuỳ chọn)
                <PropertyPicker projectId={projectId} value={uploadProp.id} code={uploadProp.code} onChange={(id, code) => setUploadProp({ id, code })} />
              </label>
              <div className="full">
                <span className="muted">Vị trí chụp: {uploadAt ? `${uploadAt[1].toFixed(6)}, ${uploadAt[0].toFixed(6)}` : 'lấy GPS trong ảnh; nếu không có thì vị trí sản phẩm gắn kèm. Hoặc bấm lên bản đồ:'}</span>
                <div className="mini-map" style={{ marginTop: 6 }}>
                  <PropertyAdminMap projectId={projectId} boundary={boundary} picking value={uploadAt} onPick={setUploadAt} className="mini-map" />
                </div>
              </div>
              <div className="full row">
                <button className="btn primary" disabled={progress !== null}>{progress !== null ? `Đang tải ${progress}%…` : 'Tải lên'}</button>
                {uploadAt && <button type="button" className="btn small ghost" onClick={() => setUploadAt(null)}>Bỏ vị trí đã chọn</button>}
              </div>
            </form>
          </section>
        )}
      </div>

      <div className="preview">
        {preview ? (
          <PanoramaViewer pano={preview} yawRef={yawRef} onNavigate={(id) => select(id)} />
        ) : <div className="scene3d fallback"><span>Chọn một ảnh 360 để xem trước.</span></div>}
      </div>
    </div>
  );
}
