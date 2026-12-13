'use client';

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import type { Map as MlMap } from 'maplibre-gl';
import type { AdminMapLayer, AdminProject, BBox, GeoJsonGeometry, LayerSource, LayerType } from '@/shared/types';
import { LAYER_TYPES, MANUAL_LAYER_TYPES, VISIBILITIES } from '@/shared/types';
import { sortForRender, validateLayerConfig } from '@/shared/map-core';
import MapView, { LayerLoadStatus, LayerUiState } from '@/components/MapView';
import LayerPanel from '@/components/LayerPanel';
import { formatArea, parseLatLng, ringAreaM2, ringFromBoundary, useBoundaryDraw } from '@/components/useBoundaryDraw';
import { api, STATUS_LABEL, VISIBILITY_LABEL } from '@/lib/api';
import type { Basemap } from '@/lib/imagery';
import { useCan } from '../../auth-context';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';
const MAX_UPLOAD = 15 * 1024 * 1024;

const TYPE_LABEL: Record<LayerType, string> = {
  geojson: 'GeoJSON (lưu trong hệ thống)',
  raster_xyz: 'Raster tile XYZ',
  wms: 'Dịch vụ WMS',
  vector_tiles: 'Vector tiles',
  image: 'Ảnh quy hoạch đã căn chỉnh',
};

async function readJsonFile(file: File): Promise<unknown> {
  if (file.size > MAX_UPLOAD) throw new Error('File quá lớn (tối đa 15 MB).');
  try {
    return JSON.parse(await file.text());
  } catch {
    throw new Error('File không phải JSON/GeoJSON hợp lệ.');
  }
}

// ---------- Form tạo / sửa lớp ----------

interface FormValues {
  title: string; description: string; layerType: LayerType; visibility: string; isVisible: boolean;
  opacity: string; sortOrder: string; color: string; fillOpacity: string;
  url: string; attribution: string; wmsLayers: string; sourceLayer: string; legendLabel: string;
  /** Lớp ảnh: giữ nguyên 4 góc do căn chỉnh tạo ra */
  coordinates?: [number, number][];
}

function toForm(l?: AdminMapLayer): FormValues {
  return {
    title: l?.title ?? '', description: l?.description ?? '', layerType: l?.layerType ?? 'geojson',
    visibility: l?.visibility ?? 'private', isVisible: l?.isVisible ?? true,
    opacity: String(l?.opacity ?? 1), sortOrder: l ? String(l.sortOrder) : '',
    color: l?.style.color ?? '#23883f', fillOpacity: String(l?.style.fillOpacity ?? 0.3),
    url: l?.source.url ?? '', attribution: l?.source.attribution ?? '', wmsLayers: l?.source.wmsLayers ?? '',
    sourceLayer: l?.source.sourceLayer ?? '', legendLabel: l?.legend[0]?.label ?? '',
    coordinates: l?.source.coordinates,
  };
}

function toPayload(v: FormValues) {
  const source: LayerSource = {};
  // Lớp ảnh quy hoạch: API trả URL kèm "?v=…" (để trình duyệt tải ảnh mới) – bỏ đi trước khi kiểm tra và lưu
  if (v.layerType !== 'geojson') source.url = v.url.trim().replace(/(\/api\/v1\/layers\/[0-9a-f-]{36}\/image)\?v=[^&#]*$/i, '$1');
  if (v.attribution.trim()) source.attribution = v.attribution.trim();
  if (v.layerType === 'wms') source.wmsLayers = v.wmsLayers.trim();
  if (v.layerType === 'vector_tiles') source.sourceLayer = v.sourceLayer.trim();
  if (v.layerType === 'image') source.coordinates = v.coordinates;
  const style = { color: v.color, fillOpacity: Number(v.fillOpacity) };
  const legend = v.legendLabel.trim() ? [{ label: v.legendLabel.trim(), color: v.color }] : [];
  return {
    title: v.title.trim(), description: v.description.trim() || undefined, source, style, legend,
    visibility: v.visibility, isVisible: v.isVisible, opacity: Number(v.opacity),
    ...(v.sortOrder.trim() ? { sortOrder: Number(v.sortOrder) } : {}),
  };
}

function LayerForm({ initial, isNew, onCancel, onSave }: {
  initial: FormValues; isNew: boolean; onCancel: () => void; onSave: (v: FormValues) => Promise<void>;
}) {
  const [v, setV] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof FormValues>(k: K, val: FormValues[K]) => setV((x) => ({ ...x, [k]: val }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    const p = toPayload(v);
    // Kiểm tra sớm bằng cùng hàm backend dùng (@vreg/map-core)
    const { errors } = validateLayerConfig(v.layerType, p.source, p.style, p.legend);
    if (errors.length) { setError(errors.join('; ')); return; }
    setBusy(true); setError(null);
    try { await onSave(v); } catch (err) { setError((err as Error).message); setBusy(false); }
  }

  return (
    <form className="card form-grid" onSubmit={submit}>
      <label>Tên lớp *<input required minLength={2} value={v.title} onChange={(e) => set('title', e.target.value)} /></label>
      <label>Loại lớp
        <select value={v.layerType} disabled={!isNew} onChange={(e) => set('layerType', e.target.value as LayerType)}>
          {(isNew ? MANUAL_LAYER_TYPES : LAYER_TYPES).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
        </select>
      </label>
      {v.layerType !== 'geojson' && v.layerType !== 'image' && (
        <label className="full">URL nguồn * {v.layerType === 'wms' ? '(URL dịch vụ WMS)' : '(có {z}/{x}/{y}, bắt buộc https)'}
          <input required value={v.url} onChange={(e) => set('url', e.target.value)}
            placeholder={v.layerType === 'wms' ? 'https://gis.example.vn/geoserver/wms' : 'https://tiles.example.vn/{z}/{x}/{y}.png'} />
        </label>
      )}
      {v.layerType === 'wms' && <label>Tên lớp WMS (LAYERS) *<input required value={v.wmsLayers} onChange={(e) => set('wmsLayers', e.target.value)} /></label>}
      {v.layerType === 'vector_tiles' && <label>Source-layer *<input required value={v.sourceLayer} onChange={(e) => set('sourceLayer', e.target.value)} /></label>}
      <label>Nguồn dữ liệu / attribution<input value={v.attribution} onChange={(e) => set('attribution', e.target.value)} placeholder="VD: Sở Quy hoạch – Kiến trúc" /></label>
      <label>Hiển thị
        <select value={v.visibility} onChange={(e) => set('visibility', e.target.value)}>
          {VISIBILITIES.map((x) => <option key={x} value={x}>{VISIBILITY_LABEL[x]}</option>)}
        </select>
      </label>
      <label>Màu<input type="color" value={v.color} onChange={(e) => set('color', e.target.value)} /></label>
      <label>Nhãn chú giải<input value={v.legendLabel} onChange={(e) => set('legendLabel', e.target.value)} placeholder="VD: Đất ở" /></label>
      <label>Độ đậm vùng tô (0–1)<input inputMode="decimal" value={v.fillOpacity} onChange={(e) => set('fillOpacity', e.target.value)} /></label>
      <label>Độ trong suốt lớp (0–1)<input inputMode="decimal" value={v.opacity} onChange={(e) => set('opacity', e.target.value)} /></label>
      <label>Thứ tự (số lớn nằm trên)<input inputMode="numeric" value={v.sortOrder} onChange={(e) => set('sortOrder', e.target.value)} placeholder="tự động" /></label>
      <label className="inline"><input type="checkbox" checked={v.isVisible} onChange={(e) => set('isVisible', e.target.checked)} /> Bật mặc định khi mở bản đồ</label>
      <label className="full">Mô tả<textarea rows={2} value={v.description} onChange={(e) => set('description', e.target.value)} /></label>
      {error && <p className="alert error full">{error}</p>}
      <div className="full row">
        <button className="btn primary" disabled={busy}>{busy ? 'Đang lưu…' : isNew ? 'Tạo lớp' : 'Lưu'}</button>
        <button type="button" className="btn ghost" onClick={onCancel}>Hủy</button>
      </div>
    </form>
  );
}

// ---------- Khu vực chính ----------

/** planning: danh mục Quy hoạch – không có ranh giới dự án */
export default function LayersSection({ projectId, planning = false }: { projectId: string; planning?: boolean }) {
  const canManage = useCan('layer.manage');
  const canPublish = useCan('layer.publish');
  const canEditProject = useCan('project.update') && !planning;

  const [layers, setLayers] = useState<AdminMapLayer[] | null>(null);
  const [boundary, setBoundary] = useState<GeoJsonGeometry | null>(null);
  // Chỉ hiện lớp trong ranh giới + viền (mét); null = hiện toàn bộ lớp
  const [clip, setClip] = useState<{ on: boolean; m: string; saved: number | null }>({ on: true, m: '50', saved: 50 });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  // Trạng thái bản đồ xem trước
  const [basemap, setBasemap] = useState<Basemap>('satellite');
  const [layerState, setLayerState] = useState<Record<string, LayerUiState>>({});
  const [order, setOrder] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<Record<string, LayerLoadStatus>>({});
  const [fitTo, setFitTo] = useState<{ bbox: BBox; key: number } | null>(null);

  // Vẽ ranh giới trực tiếp trên bản đồ
  const [mapObj, setMapObj] = useState<MlMap | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [goto, setGoto] = useState('');
  const [saving, setSaving] = useState(false);
  const draw = useBoundaryDraw(mapObj, drawing);

  const load = useCallback(async (fit = false) => {
    try {
      const [ls, b] = await Promise.all([
        api<AdminMapLayer[]>(`/admin/projects/${projectId}/layers`),
        api<{ boundary: GeoJsonGeometry | null; clipMarginM: number | null }>(`/admin/projects/${projectId}/boundary`),
      ]);
      setLayers(ls);
      setBoundary(b.boundary);
      setClip({ on: b.clipMarginM !== null, m: String(b.clipMarginM ?? 50), saved: b.clipMarginM });
      const active = ls.filter((l) => l.status !== 'archived');
      setLayerState((prev) => Object.fromEntries(active.map((l) => [l.id, prev[l.id] ?? { visible: l.isVisible, opacity: l.opacity }])));
      setOrder(sortForRender(active).map((l) => l.id));
      if (fit) {
        const boxes = [...active.map((l) => l.bbox), boundaryBBox(b.boundary)].filter(Boolean) as BBox[];
        if (boxes.length) setFitTo({ bbox: unionBBox(boxes), key: Date.now() });
      }
    } catch (e) { setError((e as Error).message); }
  }, [projectId]);
  useEffect(() => { load(true); }, [load]);

  async function run(fn: () => Promise<unknown>, ok: string) {
    setError(null); setNotice(null);
    try { await fn(); setNotice(ok); await load(); } catch (e) { setError((e as Error).message); }
  }

  const uploadFeatures = (l: AdminMapLayer, file: File) => run(async () => {
    const body = await readJsonFile(file);
    await api(`/admin/layers/${l.id}/features`, { method: 'PUT', body });
  }, `Đã tải dữ liệu cho lớp "${l.title}".`);

  const uploadBoundary = (file: File) => run(async () => {
    const geojson = await readJsonFile(file);
    await api(`/admin/projects/${projectId}/boundary`, { method: 'PUT', body: { geojson } });
  }, 'Đã cập nhật ranh giới dự án.');

  const clipValue = clip.on ? Number(clip.m) : null;
  const clipValid = clipValue === null || (Number.isInteger(clipValue) && clipValue >= 0 && clipValue <= 5000);
  const saveClip = (e: FormEvent) => {
    e.preventDefault();
    if (!clipValid) { setError('Viền phải là số nguyên từ 0 đến 5000 mét.'); return; }
    run(() => api(`/admin/projects/${projectId}/layer-clip`, { method: 'PUT', body: { marginM: clipValue } }),
      clipValue === null ? 'Đã đặt: hiện toàn bộ lớp bản đồ.' : `Đã đặt: chỉ hiện lớp bản đồ trong ranh giới + viền ${clipValue} m.`);
  };

  async function startDrawing() {
    setError(null); setNotice(null);
    const ring = ringFromBoundary(boundary);
    draw.reset(ring ?? []);
    setDrawing(true);
    if (boundary && !ring) setNotice('Ranh giới hiện có gồm nhiều vùng – ranh giới bạn vẽ sẽ thay thế toàn bộ.');
    if (!boundary) {
      // Chưa có ranh giới: bay tới vị trí dự án (nếu đã nhập)
      const p = await api<AdminProject>(`/admin/projects/${projectId}`).catch(() => null);
      if (p?.location) mapObj?.jumpTo({ center: p.location, zoom: 16 });
    }
  }

  function flyToInput(e: FormEvent) {
    e.preventDefault();
    const p = parseLatLng(goto);
    if (!p) { setError('Toạ độ chưa đúng dạng. Ví dụ: 21.0278, 105.8342 (sao chép từ Google Maps).'); return; }
    setError(null);
    mapObj?.jumpTo({ center: p, zoom: 17 });
  }

  async function saveDrawing() {
    if (draw.points.length < 3) return;
    setSaving(true); setError(null); setNotice(null);
    try {
      await api(`/admin/projects/${projectId}/boundary`, { method: 'PUT',
        body: { geojson: { type: 'Polygon', coordinates: [[...draw.points, draw.points[0]]] } } });
      setDrawing(false);
      setNotice('Đã lưu ranh giới dự án. Nếu dự án chưa có vị trí, hệ thống đã tự đặt vị trí ở giữa ranh giới.');
      await load();
    } catch (e) { setError((e as Error).message); }
    finally { setSaving(false); }
  }

  const active = useMemo(() => (layers ?? []).filter((l) => l.status !== 'archived'), [layers]);
  const shown = showArchived ? layers ?? [] : active;
  const badges = Object.fromEntries(active.map((l) => [l.id, l.status]));
  const featuresUrl = useCallback((id: string) => `${API}/admin/layers/${id}/features`, []);
  const onLayerStatus = useCallback((id: string, s: LayerLoadStatus) => setStatuses((x) => (x[id] === s ? x : { ...x, [id]: s })), []);

  return (
    <section className="card">
      <div className="page-head">
        <h2>Bản đồ & lớp dữ liệu</h2>
        <div className="row">
          {canEditProject && !drawing && (
            <button className="btn small" onClick={startDrawing} disabled={!mapObj}>Vẽ ranh giới</button>
          )}
          {canEditProject && !drawing && (
            <label className="btn small file-btn">Tải ranh giới (GeoJSON)
              <input type="file" accept=".geojson,.json,application/geo+json,application/json" hidden
                onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) uploadBoundary(f); }} />
            </label>
          )}
          {canManage && <button className="btn small primary" onClick={() => setEditing('new')}>+ Thêm lớp</button>}
        </div>
      </div>
      <p className="muted small">
        Dữ liệu GeoJSON phải ở hệ toạ độ WGS84 (EPSG:4326). Lớp chỉ hiện trên bản đồ công khai khi đã <b>Công bố</b> và chế độ hiển thị là <b>Công khai</b>.
        {!canPublish && ' Bạn có thể soạn lớp và gửi duyệt; Quản trị viên sẽ công bố.'}
      </p>
      {canEditProject && boundary && !drawing && (
        <form className="row clip-row" onSubmit={saveClip}>
          <label className="inline">
            <input type="checkbox" checked={clip.on} onChange={(e) => setClip({ ...clip, on: e.target.checked })} />
            Chỉ hiện lớp bản đồ trong ranh giới dự án, cộng thêm viền
          </label>
          <input type="number" min={0} max={5000} step={10} value={clip.m} disabled={!clip.on} aria-label="Viền quanh ranh giới (mét)"
            onChange={(e) => setClip({ ...clip, m: e.target.value })} style={{ width: 90 }} />
          <span className="small">mét</span>
          <button className="btn small primary" disabled={!clipValid || clipValue === clip.saved}>Lưu</button>
          <span className="muted small">Phần ảnh/bản vẽ nằm ngoài sẽ ẩn trên bản đồ (dữ liệu gốc vẫn giữ nguyên).</span>
        </form>
      )}
      {error && <p className="alert error">{error}</p>}
      {notice && <p className="alert ok">{notice}</p>}

      {editing === 'new' && (
        <LayerForm initial={toForm()} isNew onCancel={() => setEditing(null)} onSave={async (v) => {
          await api(`/admin/projects/${projectId}/layers`, { method: 'POST', body: { ...toPayload(v), layerType: v.layerType } });
          setEditing(null); setNotice('Đã tạo lớp (trạng thái Nháp).'); await load();
        }} />
      )}

      {drawing && (
        <div className="draw-panel">
          <p className="small">
            <b>Vẽ ranh giới:</b> bấm lần lượt các góc khu đất trên bản đồ (điểm cam là góc đầu tiên, không cần bấm lại để khép kín).
            Kéo một góc để sửa vị trí · bấm chấm nhỏ giữa cạnh để thêm góc · bấm chuột phải vào góc (điện thoại: giữ lâu) để xoá góc.
          </p>
          <form className="row" onSubmit={flyToInput}>
            <input value={goto} onChange={(e) => setGoto(e.target.value)} placeholder="Đi tới toạ độ, vd 21.0278, 105.8342"
              aria-label="Đi tới toạ độ" style={{ minWidth: 260 }} />
            <button className="btn small" type="submit">Đi tới</button>
          </form>
          <div className="row">
            <span className="small">
              {draw.points.length} góc{draw.points.length >= 3 && <> · diện tích ≈ <b>{formatArea(ringAreaM2(draw.points))}</b></>}
            </span>
            <button className="btn small" onClick={draw.undo} disabled={!draw.canUndo}>Hoàn tác</button>
            <button className="btn small" onClick={draw.clear} disabled={!draw.points.length}>Xoá hết</button>
            <button className="btn small" onClick={() => { setDrawing(false); setNotice(null); }}>Huỷ</button>
            <button className="btn small primary" onClick={saveDrawing} disabled={draw.points.length < 3 || saving}>
              {saving ? 'Đang lưu…' : 'Lưu ranh giới'}
            </button>
          </div>
        </div>
      )}

      <div className="layers-admin">
        <div className="preview">
          <div className="preview-map">
            <MapView
              basemap={basemap}
              showProjects={false}
              focusBoundary={boundary}
              layers={active}
              layerState={layerState}
              layerOrder={order}
              featuresUrl={featuresUrl}
              onLayerStatus={onLayerStatus}
              fitTo={fitTo}
              onMap={setMapObj}
              drawing={drawing}
            />
            <div className="basemaps" role="group" aria-label="Bản đồ nền">
              <button aria-pressed={basemap === 'satellite'} onClick={() => setBasemap('satellite')}>Vệ tinh</button>
              <button aria-pressed={basemap === 'streets'} onClick={() => setBasemap('streets')}>Bản đồ</button>
            </div>
          </div>
          <p className="muted small">Xem trước gồm cả lớp nháp.{!planning && ' Viền vàng nét đứt là ranh giới dự án.'}</p>
        </div>
        <div className="preview-panel">
          <LayerPanel
            layers={active} order={order} state={layerState} statuses={statuses} badges={badges}
            onChange={(id, s) => setLayerState((x) => ({ ...x, [id]: s }))}
            onReorder={setOrder}
            onZoomTo={(l) => l.bbox && setFitTo({ bbox: l.bbox, key: Date.now() })}
          />
        </div>
      </div>

      {layers && layers.length > 0 && (
        <>
          <div className="row" style={{ justifyContent: 'space-between', marginTop: 16 }}>
            <h3 style={{ margin: 0 }}>Danh sách lớp</h3>
            <label className="inline"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Hiện lớp đã lưu trữ</label>
          </div>
          <table className="table compact">
            <thead><tr><th>Thứ tự</th><th>Tên lớp</th><th>Loại</th><th>Trạng thái</th><th>Hiển thị</th><th>Đối tượng</th><th>Thao tác</th></tr></thead>
            <tbody>
              {sortForRender(shown).reverse().map((l) => {
                const locked = l.status === 'published' && !canPublish;
                return editing === l.id ? (
                  <tr key={l.id}><td colSpan={7}>
                    <LayerForm initial={toForm(l)} isNew={false} onCancel={() => setEditing(null)} onSave={async (v) => {
                      await api(`/admin/layers/${l.id}`, { method: 'PATCH', body: toPayload(v) });
                      setEditing(null); setNotice('Đã lưu lớp.'); await load();
                    }} />
                  </td></tr>
                ) : (
                  <tr key={l.id}>
                    <td>{l.sortOrder}</td>
                    <td><b>{l.title}</b>{l.description && <div className="muted small">{l.description}</div>}</td>
                    <td>{TYPE_LABEL[l.layerType]}</td>
                    <td><span className={`badge s-${l.status}`}>{STATUS_LABEL[l.status]}</span></td>
                    <td><span className={`badge v-${l.visibility}`}>{VISIBILITY_LABEL[l.visibility]}</span></td>
                    <td>{l.layerType === 'geojson' ? l.featureCount : '—'}</td>
                    <td className="actions">
                      {canManage && !locked && l.status !== 'archived' && (
                        <button className="btn small" onClick={() => setEditing(l.id)}>Sửa</button>
                      )}
                      {canManage && l.layerType === 'geojson' && (l.status === 'draft' || l.status === 'review') && (
                        <label className="btn small file-btn">Tải GeoJSON
                          <input type="file" accept=".geojson,.json,application/geo+json,application/json" hidden
                            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) uploadFeatures(l, f); }} />
                        </label>
                      )}
                      {canManage && l.status === 'draft' && (
                        <button className="btn small" onClick={() => run(() => api(`/admin/layers/${l.id}`, { method: 'PATCH', body: { status: 'review' } }), 'Đã gửi duyệt.')}>Gửi duyệt</button>
                      )}
                      {canPublish && (l.status === 'draft' || l.status === 'review') && (
                        <button className="btn small primary" onClick={() => run(() => api(`/admin/layers/${l.id}/publish`, { method: 'POST' }), `Đã công bố lớp "${l.title}".`)}>Công bố</button>
                      )}
                      {canPublish && l.status === 'published' && (
                        <button className="btn small" onClick={() => run(() => api(`/admin/layers/${l.id}`, { method: 'PATCH', body: { status: 'draft' } }), 'Đã gỡ công bố (về Nháp).')}>Gỡ công bố</button>
                      )}
                      {canPublish && l.status !== 'archived' && (
                        <button className="btn small danger" onClick={() => confirm(`Lưu trữ lớp "${l.title}"?`) && run(() => api(`/admin/layers/${l.id}`, { method: 'DELETE' }), 'Đã lưu trữ lớp.')}>Lưu trữ</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

function boundaryBBox(g: GeoJsonGeometry | null): BBox | null {
  if (!g) return null;
  let b: BBox | null = null;
  const walk = (c: unknown): void => {
    if (Array.isArray(c) && typeof c[0] === 'number') {
      const [x, y] = c as number[];
      b = b ? [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)] : [x, y, x, y];
    } else if (Array.isArray(c)) c.forEach(walk);
  };
  walk(g.coordinates);
  return b;
}

function unionBBox(boxes: BBox[]): BBox {
  return boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
}
