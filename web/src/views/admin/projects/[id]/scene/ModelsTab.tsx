'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AdminModel3D, GeoJsonGeometry, Visibility } from '@/shared/types';
import { api, formatBytes, upload, VISIBILITY_LABEL } from '@/lib/api';
import PropertyAdminMap from '@/components/PropertyAdminMap';
import Scene3D, { ScenePick } from '@/components/scene/Scene3D';
import { useCan } from '../../../auth-context';
import { num, stripEmpty, PropertyPicker, StatusBadges, WorkflowButtons } from './common';

type ModelDetail = AdminModel3D & {
  files: { version: number; originalName: string; sizeBytes: number; uploadedAt: string; uploadedBy: string | null }[];
};

interface Form {
  title: string; description: string; url: string;
  longitude: string; latitude: string; height: string; heading: string; pitch: string; roll: string; scale: string;
  propertyId: string | null; propertyCode: string | null; visibility: Visibility; isVisible: boolean;
}

function toForm(m: AdminModel3D): Form {
  return {
    title: m.title, description: m.description ?? '', url: m.modelType === 'tiles3d' ? m.url : '',
    longitude: m.longitude?.toString() ?? '', latitude: m.latitude?.toString() ?? '',
    height: String(m.height), heading: String(m.heading), pitch: String(m.pitch), roll: String(m.roll), scale: String(m.scale),
    propertyId: m.propertyId, propertyCode: m.propertyCode, visibility: m.visibility, isVisible: m.isVisible,
  };
}

export default function ModelsTab({ projectId, boundary }: { projectId: string; boundary: GeoJsonGeometry | null }) {
  const canManage = useCan('scene.manage');
  const canPublish = useCan('scene.publish');
  const [models, setModels] = useState<AdminModel3D[]>([]);
  const [selected, setSelected] = useState<ModelDetail | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  const [showBuildings, setShowBuildings] = useState(true);
  const [picked, setPicked] = useState<ScenePick | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);

  const load = useCallback(() => {
    api<AdminModel3D[]>(`/admin/projects/${projectId}/models-3d`).then(setModels).catch((e) => setError(e.message));
  }, [projectId]);
  useEffect(load, [load]);

  const select = useCallback(async (id: string | null) => {
    setPicking(false);
    if (!id) { setSelected(null); setForm(null); return; }
    try {
      const d = await api<ModelDetail>(`/admin/models-3d/${id}`);
      setSelected(d);
      setForm(toForm(d));
      setFocus(`${id}#${Date.now()}`);
    } catch (e) { setError((e as Error).message); }
  }, []);

  const readOnly = !selected || !canManage || (selected.status === 'published' && !canPublish) || selected.status === 'archived';

  // Xem trước: áp ngay giá trị đang chỉnh của mô hình được chọn
  const previewModels = useMemo(() => models
    .filter((m) => m.status !== 'archived')
    .map((m) => {
      if (!selected || !form || m.id !== selected.id) return m;
      return {
        ...m, longitude: form.longitude === '' ? null : num(form.longitude), latitude: form.latitude === '' ? null : num(form.latitude),
        height: num(form.height), heading: num(form.heading), pitch: num(form.pitch), roll: num(form.roll),
        scale: num(form.scale, 1) || 1, isVisible: form.isVisible,
      };
    }), [models, selected, form]);

  async function uploadGlb(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = stripEmpty(new FormData(e.currentTarget));
    const f = fd.get('file') as File | null;
    if (!f || !f.name) return setError('Chọn file .glb');
    setError(null); setOk(null); setProgress(0);
    try {
      const m = await upload<AdminModel3D>(`/admin/projects/${projectId}/models-3d`, fd, setProgress);
      (e.target as HTMLFormElement).reset();
      setOk(`Đã tải lên "${m.title}". Mô hình được đặt tạm ở giữa dự án – hãy chỉnh vị trí/hướng rồi gửi duyệt.`);
      load();
      void select(m.id);
    } catch (err) { setError((err as Error).message); } finally { setProgress(null); }
  }

  async function addTileset(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setError(null); setOk(null);
    try {
      const m = await api<AdminModel3D>(`/admin/projects/${projectId}/models-3d/tileset`, {
        method: 'POST', body: { title: String(fd.get('title') ?? ''), url: String(fd.get('url') ?? '') },
      });
      (e.target as HTMLFormElement).reset();
      setOk(`Đã thêm 3D Tiles "${m.title}".`);
      load();
      void select(m.id);
    } catch (err) { setError((err as Error).message); }
  }

  async function save() {
    if (!selected || !form) return;
    setError(null); setOk(null);
    const body: Record<string, unknown> = {
      title: form.title, description: form.description || null,
      height: num(form.height), heading: num(form.heading), pitch: num(form.pitch), roll: num(form.roll), scale: num(form.scale, 1),
      propertyId: form.propertyId, visibility: form.visibility, isVisible: form.isVisible,
    };
    if (selected.modelType === 'glb') { body.longitude = num(form.longitude); body.latitude = num(form.latitude); }
    else body.url = form.url;
    try {
      await api(`/admin/models-3d/${selected.id}`, { method: 'PATCH', body });
      setOk('Đã lưu.');
      load();
      void select(selected.id);
    } catch (err) { setError((err as Error).message); }
  }

  async function replaceFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f || !selected) return;
    const fd = new FormData();
    fd.append('file', f);
    setError(null); setOk(null); setProgress(0);
    try {
      await upload(`/admin/models-3d/${selected.id}/file`, fd, setProgress);
      setOk('Đã thay file – tạo phiên bản mới, file cũ vẫn được giữ.');
      load();
      void select(selected.id);
    } catch (err) { setError((err as Error).message); } finally { setProgress(null); }
  }

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((f) => (f ? { ...f, [k]: e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value } : f));

  const list = models.filter((m) => showArchived || m.status !== 'archived');

  return (
    <div className="scene-admin">
      <div>
        {error && <p className="alert error">{error}</p>}
        {ok && <p className="alert ok">{ok}</p>}
        <section className="card">
          <div className="row wrap" style={{ justifyContent: 'space-between' }}>
            <h2 style={{ margin: 0 }}>Mô hình 3D ({list.length})</h2>
            <label className="inline"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Hiện mục lưu trữ</label>
          </div>
          {list.length === 0 ? <p className="muted">Chưa có mô hình. Tải file GLB hoặc khai báo 3D Tiles bên dưới.</p> : (
            <table className="table compact" style={{ marginTop: 10 }}>
              <tbody>
                {list.map((m) => (
                  <tr key={m.id} className={`clickable ${selected?.id === m.id ? 'editing' : ''}`} onClick={() => select(m.id)}>
                    <td><b>{m.title}</b><br /><span className="muted">{m.modelType === 'glb' ? `GLB · v${m.version}${m.sizeBytes ? ` · ${formatBytes(m.sizeBytes)}` : ''}` : '3D Tiles'}
                      {m.propertyCode ? ` · ${m.propertyCode}` : ''}{m.isVisible ? '' : ' · đang ẩn'}</span></td>
                    <td><StatusBadges status={m.status} visibility={m.visibility} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        {selected && form && (
          <section className="card">
            <div className="row wrap" style={{ justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0 }}>{selected.title}</h2>
              <button className="btn small ghost" onClick={() => select(null)}>Đóng</button>
            </div>
            <p className="row wrap"><StatusBadges status={selected.status} visibility={selected.visibility} />
              <WorkflowButtons base={`/admin/models-3d/${selected.id}`} status={selected.status} onError={setError}
                onDone={() => { load(); void select(selected.id); }} /></p>
            {selected.status === 'published' && !canPublish && <p className="muted">Mô hình đã công bố – chỉ Quản trị được sửa.</p>}
            <div className="form-grid">
              <label className="full">Tên<input value={form.title} onChange={set('title')} disabled={readOnly} maxLength={200} /></label>
              <label className="full">Mô tả<textarea rows={2} value={form.description} onChange={set('description')} disabled={readOnly} /></label>
              {selected.modelType === 'tiles3d' ? (
                <label className="full">URL tileset.json (https)<input value={form.url} onChange={set('url')} disabled={readOnly} /></label>
              ) : (
                <>
                  <label>Kinh độ<input value={form.longitude} onChange={set('longitude')} disabled={readOnly} inputMode="decimal" /></label>
                  <label>Vĩ độ<input value={form.latitude} onChange={set('latitude')} disabled={readOnly} inputMode="decimal" /></label>
                  {!readOnly && (
                    <div className="full">
                      <button type="button" className="btn small" aria-pressed={picking} onClick={() => setPicking((x) => !x)}>
                        {picking ? 'Đang chọn – bấm lên bản đồ nhỏ' : 'Chọn vị trí trên bản đồ'}
                      </button>
                      {picking && (
                        <div className="mini-map" style={{ marginTop: 8 }}>
                          <PropertyAdminMap projectId={projectId} boundary={boundary} picking
                            value={form.longitude && form.latitude ? [num(form.longitude), num(form.latitude)] : null}
                            onPick={([lng, lat]) => setForm((f) => (f ? { ...f, longitude: lng.toFixed(7), latitude: lat.toFixed(7) } : f))}
                            className="mini-map" />
                        </div>
                      )}
                    </div>
                  )}
                  <label>Xoay ngang – heading (°)<input type="number" step="1" value={form.heading} onChange={set('heading')} disabled={readOnly} /></label>
                  <label>Tỉ lệ<input type="number" step="0.1" min="0.01" value={form.scale} onChange={set('scale')} disabled={readOnly} /></label>
                  <label>Nghiêng – pitch (°)<input type="number" step="1" value={form.pitch} onChange={set('pitch')} disabled={readOnly} /></label>
                  <label>Lăn – roll (°)<input type="number" step="1" value={form.roll} onChange={set('roll')} disabled={readOnly} /></label>
                </>
              )}
              <label>Độ cao so với mặt đất (m)<input type="number" step="0.5" value={form.height} onChange={set('height')} disabled={readOnly} /></label>
              <label>Hiển thị<select value={form.visibility} onChange={set('visibility')} disabled={readOnly}>
                {(['public', 'internal', 'private'] as const).map((v) => <option key={v} value={v}>{VISIBILITY_LABEL[v]}</option>)}
              </select></label>
              <label className="full">Gắn với sản phẩm
                <PropertyPicker projectId={projectId} value={form.propertyId} code={form.propertyCode} disabled={readOnly}
                  onChange={(id, code) => setForm((f) => (f ? { ...f, propertyId: id, propertyCode: code } : f))} />
              </label>
              <label className="inline full"><input type="checkbox" checked={form.isVisible} onChange={set('isVisible')} disabled={readOnly} /> Bật hiển thị trong cảnh 3D</label>
            </div>
            {!readOnly && <p className="row wrap" style={{ marginTop: 12 }}>
              <button className="btn primary" onClick={save}>Lưu thay đổi</button>
              <button className="btn" onClick={() => setForm(toForm(selected))}>Hoàn tác</button>
            </p>}
            {selected.modelType === 'glb' && (
              <>
                <h3>Phiên bản file</h3>
                <table className="table compact">
                  <tbody>
                    {selected.files.map((f) => (
                      <tr key={f.version}>
                        <td>v{f.version}{f.version === selected.version ? ' (đang dùng)' : ''}</td>
                        <td>{f.originalName}</td>
                        <td className="num">{formatBytes(f.sizeBytes)}</td>
                        <td>{new Date(f.uploadedAt).toLocaleString('vi-VN')}{f.uploadedBy ? ` · ${f.uploadedBy}` : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {canManage && selected.status !== 'archived' && (selected.status === 'published'
                  ? <p className="muted">Muốn thay file: gỡ công bố trước, thay file, rồi duyệt lại.</p>
                  : <label className="btn small" style={{ marginTop: 8 }}>Thay file GLB (tạo phiên bản mới)
                    <input type="file" accept=".glb,model/gltf-binary" hidden onChange={replaceFile} /></label>)}
                {selected.info && Object.keys(selected.info).length > 0 && (
                  <p className="muted">
                    {['triangles', 'meshes', 'materials', 'textures'].map((k) => `${k}: ${String((selected.info as Record<string, unknown>)[k] ?? '—')}`).join(' · ')}
                    {(selected.info as { generator?: string }).generator ? ` · tạo bởi ${(selected.info as { generator?: string }).generator}` : ''}
                  </p>
                )}
              </>
            )}
          </section>
        )}

        {canManage && (
          <section className="card">
            <h2>Thêm mô hình</h2>
            <form onSubmit={uploadGlb} className="form-grid">
              <label className="full">File GLB (glTF 2.0 nhị phân, texture nhúng trong file)
                <input type="file" name="file" accept=".glb,model/gltf-binary" required />
              </label>
              <label>Tên<input name="title" maxLength={200} placeholder="Mặc định: tên file" /></label>
              <label>Hiển thị<select name="visibility" defaultValue="public">
                {(['public', 'internal', 'private'] as const).map((v) => <option key={v} value={v}>{VISIBILITY_LABEL[v]}</option>)}
              </select></label>
              <div className="full row">
                <button className="btn primary" disabled={progress !== null}>{progress !== null ? `Đang tải ${progress}%…` : 'Tải lên GLB'}</button>
              </div>
            </form>
            <hr />
            <form onSubmit={addTileset} className="form-grid">
              <label>Tên 3D Tiles<input name="title" required maxLength={200} /></label>
              <label>URL tileset.json (https)<input name="url" required placeholder="https://cdn…/tileset.json" /></label>
              <p className="muted full" style={{ margin: 0 }}>3D Tiles (ảnh chụp flycam, mô hình lớn) phải được lưu trữ ở máy chủ/CDN riêng có HTTPS và cho phép CORS; chỉ khai báo khi đã có license sử dụng.</p>
              <div className="full"><button className="btn">Thêm 3D Tiles</button></div>
            </form>
          </section>
        )}
      </div>

      <div className="preview">
        <Scene3D projectId={projectId} boundary={boundary} models={previewModels} showBuildings={showBuildings}
          focusModelId={focus?.split('#')[0] ?? null} onPick={(x) => { setPicked(x); if (x?.modelId) void select(x.modelId); }} />
        <p className="row wrap" style={{ marginTop: 8 }}>
          <label className="inline"><input type="checkbox" checked={showBuildings} onChange={(e) => setShowBuildings(e.target.checked)} /> Dựng khối từ lô sản phẩm đã công bố</label>
          {picked && <span className="muted">Đã chọn: <b>{picked.title}</b>{picked.propertyCode ? ` (sản phẩm ${picked.propertyCode})` : ''}{picked.height !== undefined ? ` · cao ${picked.height} m` : ''}</span>}
        </p>
      </div>
    </div>
  );
}
