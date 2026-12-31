'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import maplibregl, { type GeoJSONSource, type Map as MlMap } from 'maplibre-gl';
import { axisRings, axisShape, type AxisMark } from '@/shared/types';
import type { GeoJsonGeometry, HighriseBuilding, HighriseBuildingDetail, HighriseImage, HighriseUnit, ImagePlacement, SaleStatus } from '@/shared/types';
import { Local, placementCorners } from '@/lib/highrise3d';
import { highriseHref, layoutsFor, SALE_STATUSES, SALE_STATUS_LABEL, UNIT_WORKFLOW_LABEL, type UnitWorkflow } from '@/shared/types';
import { api, upload } from '@/lib/api';
import { baseStyle } from '@/lib/imagery';
import { geometryBBox } from '@/lib/property';
import { axesOf, floorName, fmtM2, fmtUnitPrice, normAxis, readUnitFile, UNIT_STATUS_COLOR, UNIT_TYPES, unitCode, unitTemplateCsv, type UnitImportRow } from '@/lib/highrise';
import { formatArea, ringAreaM2, ringFromBoundary, useBoundaryDraw } from '@/components/useBoundaryDraw';
import { useAuth, useCan } from '../../auth-context';
import { Dialog } from '../../password-dialogs';
import { Model3DDialog } from '../Model3DDialog';

type ImportResult = { created: number; updated: number; removed: number; errors: { line: number; message: string }[] };

export default function AdminHighriseBuildingPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const canEdit = useCan('property.publish');
  const canDelete = useCan('property.delete');
  const canAdd = useCan('property.manage');
  const meId = useAuth().id;
  const [b, setB] = useState<HighriseBuildingDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { const d = await api<HighriseBuildingDetail>(`/admin/highrise/${id}`); setB(d); return d; } catch (e) { setError((e as Error).message); return null; }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  async function run(fn: () => Promise<string | void>) {
    setError(null); setNotice(null);
    try { const msg = await fn(); if (msg) setNotice(msg); await load(); } catch (e) { setError((e as Error).message); }
  }

  if (!b) return error ? <p className="alert error">{error}</p> : <p className="muted">Đang tải…</p>;
  const publishBlock = !b.footprint ? 'Vẽ ranh khối nhà trên bản đồ trước khi đăng' : !b.unitCount ? 'Nhập bảng căn hộ trước khi đăng' : null;

  return (
    <div className="props-admin hr-admin">
      <div className="page-head">
        <h1>{b.name} <span className="muted" style={{ fontWeight: 400, fontSize: 16 }}>{b.projectName}</span></h1>
        <div className="row">
          <Link href="/admin/highrise">← Danh sách tòa</Link>
          {b.status === 'published' && <a className="btn ghost" href={highriseHref({ code: b.code, projectId: b.projectId, projectName: b.projectName })} target="_blank" rel="noreferrer">Xem trên trang Cao tầng ↗</a>}
        </div>
      </div>

      <section className="card workflow">
        <b>Trạng thái:</b>
        {b.status === 'published' ? <span className="badge s-published">Đã đăng</span> : <span className="badge s-draft">Nháp – chưa hiện ngoài trang</span>}
        {canEdit && b.status === 'draft' && (
          <button className="btn small primary" disabled={!!publishBlock} title={publishBlock ?? ''}
            onClick={() => run(async () => { await api(`/admin/highrise/${id}`, { method: 'PATCH', body: { status: 'published' } }); return 'Đã đăng tòa lên trang Cao tầng.'; })}>Đăng lên trang Cao tầng</button>
        )}
        {canEdit && b.status === 'published' && (
          <button className="btn small" onClick={() => run(async () => { await api(`/admin/highrise/${id}`, { method: 'PATCH', body: { status: 'draft' } }); return 'Đã gỡ tòa khỏi trang Cao tầng.'; })}>Gỡ xuống (về Nháp)</button>
        )}
        {publishBlock && b.status === 'draft' && <span className="muted">{publishBlock}.</span>}
        {canEdit && !!b.reviewCount && <a className="badge s-review" href="#can-cho-duyet">{b.reviewCount} căn chờ duyệt</a>}
        {canDelete && (
          <button className="btn small danger" onClick={() => {
            if (!confirm(`Xoá hẳn ${b.name}?\n\nToàn bộ ${b.unitCount} căn hộ và ảnh mặt bằng của tòa cũng bị xoá, KHÔNG khôi phục được.`)) return;
            run(async () => { await api(`/admin/highrise/${id}`, { method: 'DELETE' }); router.replace('/admin/highrise'); });
          }}>Xoá tòa</button>
        )}
      </section>
      {error && <p className="alert error">{error}</p>}
      {notice && <p className="alert ok">{notice}</p>}

      <InfoCard b={b} canEdit={canEdit} onSaved={(msg) => run(async () => msg)} onError={setError} />
      <FootprintCard b={b} canEdit={canEdit} reload={load} onSave={(g) => run(async () => { await api(`/admin/highrise/${id}`, { method: 'PATCH', body: { footprint: g } }); return g ? 'Đã lưu ranh khối nhà.' : 'Đã xoá ranh khối nhà.'; })} />
      <UnitsCard b={b} canEdit={canEdit} canAdd={canAdd} meId={meId} reload={load} run={run} />
      <ImagesCard b={b} canEdit={canEdit} run={run} />
    </div>
  );
}

// ---------------------------------------------------------------- Thông tin tòa

function InfoCard({ b, canEdit, onSaved, onError }: { b: HighriseBuilding; canEdit: boolean; onSaved: (msg: string) => void; onError: (m: string) => void }) {
  const init = () => ({ code: b.code, name: b.name, block: b.block ?? '', floors: String(b.floors), podiumFloors: String(b.podiumFloors),
    floorHeight: String(b.floorHeight).replace('.', ','), sortOrder: b.sortOrder ? String(b.sortOrder) : '', description: b.description ?? '' });
  const [v, setV] = useState(init);
  const [busy, setBusy] = useState(false);
  useEffect(() => setV(init()), [b.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV((x) => ({ ...x, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/admin/highrise/${b.id}`, { method: 'PATCH', body: {
        code: v.code, name: v.name, block: v.block || null, floors: Number(v.floors), podiumFloors: Number(v.podiumFloors || 0),
        floorHeight: Number(v.floorHeight.replace(',', '.')), sortOrder: v.sortOrder ? Number(v.sortOrder) : null, description: v.description || null,
      } });
      onSaved('Đã lưu thông tin tòa.');
    } catch (err) { onError((err as Error).message); } finally { setBusy(false); }
  }

  return (
    <form className="card form-grid" onSubmit={submit}>
      <h2 className="full">Thông tin tòa</h2>
      <fieldset disabled={!canEdit}>
        <label>Mã tòa *<input required maxLength={40} value={v.code} onChange={set('code')} /></label>
        <label>Tên hiển thị *<input required maxLength={120} value={v.name} onChange={set('name')} /></label>
        <label>Cụm tòa <span className="muted">(VD B2.1 HH03 – gom nhãn trên bản đồ)</span><input maxLength={60} value={v.block} onChange={set('block')} /></label>
        <label>Thứ tự<input type="number" min={1} max={9999} value={v.sortOrder} onChange={set('sortOrder')} placeholder="Tự động" /></label>
        <label>Số tầng *<input required type="number" min={1} max={120} value={v.floors} onChange={set('floors')} /></label>
        <label>Số tầng đế (thương mại)<input type="number" min={0} max={20} value={v.podiumFloors} onChange={set('podiumFloors')} /></label>
        <label>Chiều cao mỗi tầng (m) <span className="muted">– để dựng khối 3D</span><input inputMode="decimal" value={v.floorHeight} onChange={set('floorHeight')} /></label>
        <label className="full">Mô tả (bàn giao, tiện ích, chính sách…)<textarea rows={3} maxLength={5000} value={v.description} onChange={set('description')} /></label>
        {canEdit && <div className="full"><button className="btn primary" disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu thông tin'}</button></div>}
      </fieldset>
    </form>
  );
}

// ---------------------------------------------------------------- Ranh khối nhà (vẽ trên bản đồ)

function FootprintCard({ b, canEdit, onSave, reload }: { b: HighriseBuildingDetail; canEdit: boolean; onSave: (g: GeoJsonGeometry | null) => void; reload: () => Promise<unknown> }) {
  const ref = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MlMap | null>(null);
  const [drawing, setDrawing] = useState(false);
  const draw = useBoundaryDraw(map, drawing);
  const [others, setOthers] = useState<HighriseBuilding[]>([]);
  // Ảnh mặt bằng làm nền để vẽ ranh theo
  const plans = b.images.filter((i) => i.kind === 'floor');
  const [ovId, setOvId] = useState<string>(() => plans.find((i) => i.placement)?.id ?? '');
  const ov = plans.find((i) => i.id === ovId) ?? null;
  const [pl, setPl] = useState<ImagePlacement | null>(null);
  const [opacity, setOpacity] = useState(0.7);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const aspect = ov?.width && ov?.height ? ov.height / ov.width : 0.6;
  const dirty = !!ov && !!pl && JSON.stringify(pl) !== JSON.stringify(ov.placement ?? null);

  useEffect(() => {
    api<HighriseBuilding[]>(`/admin/highrise?projectId=${b.projectId}`).then((xs) => setOthers(xs.filter((x) => x.id !== b.id && x.footprint))).catch(() => undefined);
  }, [b.projectId, b.id]);

  useEffect(() => {
    if (!ref.current) return;
    const m = new maplibregl.Map({ container: ref.current, style: baseStyle('satellite'), center: [105.78, 20.95], zoom: 15, pitch: 45, maxPitch: 70, maxZoom: 22, attributionControl: { compact: true } });
    m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    m.on('load', () => {
      m.addSource('hr-self', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      m.addSource('hr-others', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      m.addLayer({ id: 'hr-others', type: 'fill-extrusion', source: 'hr-others', paint: { 'fill-extrusion-color': '#cbd5e1', 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-opacity': 0.6 } });
      m.addLayer({ id: 'hr-self', type: 'fill-extrusion', source: 'hr-self', filter: ['==', ['get', 'k'], '3d'], paint: { 'fill-extrusion-color': '#22c55e', 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-opacity': 0.8 } });
      m.addLayer({ id: 'hr-self-line', type: 'line', source: 'hr-self', filter: ['==', ['get', 'k'], '2d'], paint: { 'line-color': '#22c55e', 'line-width': 3 } });
      setMap(m);
    });
    return () => { m.remove(); setMap(null); };
  }, []);

  // Dữ liệu khối 3D + bay tới tòa (hoặc các tòa khác / vị trí dự án)
  const fitted = useRef(false);
  useEffect(() => {
    if (!map) return;
    const h = (x: HighriseBuilding) => x.floors * x.floorHeight;
    const flat = !!ov; // đang dùng ảnh nền: ranh hiện dạng đường viền để không che ảnh
    (map.getSource('hr-self') as GeoJSONSource).setData({ type: 'FeatureCollection', features: b.footprint && !drawing ? [{ type: 'Feature', properties: { h: h(b), k: flat ? '2d' : '3d' }, geometry: b.footprint as never }] : [] });
    (map.getSource('hr-others') as GeoJSONSource).setData({ type: 'FeatureCollection', features: others.map((x) => ({ type: 'Feature', properties: { h: h(x) }, geometry: x.footprint as never })) });
    if (fitted.current) return;
    const box = geometryBBox(b.footprint) ?? others.map((x) => geometryBBox(x.footprint)).find(Boolean);
    if (box) { map.fitBounds([[box[0], box[1]], [box[2], box[3]]], { padding: 120, maxZoom: 18, duration: 0 }); fitted.current = true; return; }
    api<{ location: [number, number] | null }>(`/admin/projects/${b.projectId}`).then((p) => {
      if (p.location && !fitted.current) { map.jumpTo({ center: p.location, zoom: 16 }); fitted.current = true; }
    }).catch(() => undefined);
  }, [map, b, others, drawing, ov]);

  // Chọn ảnh → lấy vị trí đã lưu; chưa có thì đặt giữa ranh hiện có (hoặc giữa bản đồ), rộng gần bằng tòa
  useEffect(() => {
    if (!ov) { setPl(null); return; }
    if (ov.placement) { setPl(ov.placement); return; }
    const from = plans.find((i) => i.placement && i.width && i.height && ov.width && ov.height && Math.abs(i.height / i.width - ov.height / ov.width) < 0.02)?.placement;
    if (from) { setPl(from); return; }
    const box = geometryBBox(b.footprint);
    const c = box ? [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2] : map ? [map.getCenter().lng, map.getCenter().lat] : [105.78, 20.95];
    const wM = box ? Math.max(30, (box[2] - box[0]) * 111195 * Math.cos((c[1] * Math.PI) / 180) * 1.6) : 120;
    setPl({ lng: c[0], lat: c[1], width: Math.round(wM), rotation: 0 });
    map?.easeTo({ center: c as [number, number], pitch: 0, duration: 400 });
  }, [ovId, map]); // eslint-disable-line react-hooks/exhaustive-deps

  // Lớp ảnh nền
  useEffect(() => {
    if (!map) return;
    const src = map.getSource('hr-ov') as maplibregl.ImageSource | undefined;
    if (!ov || !pl) {
      if (map.getLayer('hr-ov')) map.removeLayer('hr-ov');
      if (src) map.removeSource('hr-ov');
      return;
    }
    const coords = placementCorners(pl, aspect) as [[number, number], [number, number], [number, number], [number, number]];
    if (src && (src as unknown as { url?: string }).url === ov.url) src.setCoordinates(coords);
    else {
      if (map.getLayer('hr-ov')) map.removeLayer('hr-ov');
      if (src) map.removeSource('hr-ov');
      map.addSource('hr-ov', { type: 'image', url: ov.url, coordinates: coords });
      map.addLayer({ id: 'hr-ov', type: 'raster', source: 'hr-ov', paint: { 'raster-opacity': opacity, 'raster-fade-duration': 0 } }, 'hr-others');
    }
    map.setPaintProperty('hr-ov', 'raster-opacity', opacity);
  }, [map, ov, pl, aspect, opacity]);

  // Tay nắm: ✥ kéo để dời ảnh, ↻ ở góc phải-trên kéo để xoay + phóng to/thu nhỏ
  const plRef = useRef(pl);
  plRef.current = pl;
  const handles = useRef<{ move: maplibregl.Marker; corner: maplibregl.Marker; dragging: boolean } | null>(null);
  // Gõ số xoay / bề rộng → đưa tay nắm về đúng góc ảnh
  useEffect(() => {
    const h = handles.current;
    if (!h || h.dragging || !pl) return;
    h.move.setLngLat([pl.lng, pl.lat]);
    h.corner.setLngLat(placementCorners(pl, aspect)[1]);
  }, [pl, aspect]);
  useEffect(() => {
    if (!map || !ov || !pl || drawing || !canEdit) return;
    const mk = (cls: string, text: string, title: string) => { const el = document.createElement('div'); el.className = `hr-ov-handle ${cls}`; el.textContent = text; el.title = title; return el; };
    const move = new maplibregl.Marker({ element: mk('move', '✥', 'Kéo để dời ảnh'), draggable: true }).setLngLat([pl.lng, pl.lat]).addTo(map);
    const corner = new maplibregl.Marker({ element: mk('rot', '↻', 'Kéo để xoay và phóng to / thu nhỏ ảnh'), draggable: true }).setLngLat(placementCorners(pl, aspect)[1]).addTo(map);
    const hs = { move, corner, dragging: false };
    handles.current = hs;
    for (const k of [move, corner]) { k.on('dragstart', () => { hs.dragging = true; }); k.on('dragend', () => { hs.dragging = false; }); }
    move.on('drag', () => {
      const p = plRef.current!; const ll = move.getLngLat();
      const next = { ...p, lng: +ll.lng.toFixed(7), lat: +ll.lat.toFixed(7) };
      setPl(next); corner.setLngLat(placementCorners(next, aspect)[1]);
    });
    corner.on('drag', () => {
      const p = plRef.current!; const ll = corner.getLngLat();
      const L = new Local([p.lng, p.lat]);
      const [dx, dy] = L.toM([ll.lng, ll.lat]);
      const width = Math.max(1, (2 * Math.hypot(dx, dy)) / Math.sqrt(1 + aspect * aspect));
      const rot = -((Math.atan2(dy, dx) - Math.atan(aspect)) * 180) / Math.PI;
      setPl({ ...p, width: Math.round(width * 100) / 100, rotation: Math.round((((rot % 360) + 360) % 360) * 100) / 100 });
    });
    corner.on('dragend', () => { const p = plRef.current!; corner.setLngLat(placementCorners(p, aspect)[1]); });
    return () => { move.remove(); corner.remove(); handles.current = null; };
  }, [map, ov?.id, drawing, canEdit, aspect, pl === null]); // eslint-disable-line react-hooks/exhaustive-deps

  const savePlacement = async () => {
    if (!ov || !pl) return;
    setSaving(true); setMsg(null);
    try { await api(`/admin/highrise-images/${ov.id}`, { method: 'PATCH', body: { placement: pl } }); await reload(); setMsg('Đã lưu vị trí ảnh.'); }
    catch (e) { setMsg((e as Error).message); }
    finally { setSaving(false); }
  };
  const setNum = (k: 'width' | 'rotation') => (e: React.ChangeEvent<HTMLInputElement>) => {
    const n = Number(e.target.value.replace(',', '.'));
    if (Number.isFinite(n) && pl) setPl({ ...pl, [k]: k === 'width' ? Math.max(1, n) : n });
  };

  const start = () => {
    draw.reset(ringFromBoundary(b.footprint) ?? []);
    map?.easeTo({ pitch: 0, duration: 300 });
    setDrawing(true);
  };
  const save = () => {
    if (draw.points.length < 3) return;
    onSave({ type: 'Polygon', coordinates: [[...draw.points, draw.points[0]]] } as GeoJsonGeometry);
    setDrawing(false);
    if (!ov) map?.easeTo({ pitch: 45, duration: 300 });
  };

  return (
    <section className="card">
      <h2>Ranh khối nhà trên bản đồ</h2>
      <p className="muted small">Vẽ đường bao mặt bằng tòa nhà trên ảnh vệ tinh. Trang Cao tầng dựng khối 3D cao <b>{b.floors} tầng × {String(b.floorHeight).replace('.', ',')} m</b> từ ranh này. Các tòa khác của dự án hiện màu xám.</p>
      {canEdit && (
        <div className="hr-ov-bar">
          <label className="inline">Ảnh mặt bằng làm nền
            <select value={ovId} onChange={(e) => { setOvId(e.target.value); setMsg(null); }} aria-label="Ảnh mặt bằng làm nền">
              <option value="">— Không dùng ảnh —</option>
              {plans.map((i) => <option key={i.id} value={i.id}>{i.title || 'Mặt bằng'}{i.floorFrom ? ` (tầng ${i.floorFrom}${i.floorTo && i.floorTo !== i.floorFrom ? `–${i.floorTo}` : ''})` : ''}{i.placement ? ' ✓' : ''}</option>)}
            </select>
          </label>
          {!plans.length && <span className="muted small">Tải ảnh mặt bằng tầng ở mục <b>Ảnh mặt bằng tầng & layout căn</b> bên dưới rồi chọn ở đây.</span>}
          {ov && pl && (
            <>
              <label className="inline">Xoay (°)<input type="number" step="0.5" value={pl.rotation} onChange={setNum('rotation')} aria-label="Góc xoay ảnh" /></label>
              <label className="inline">Rộng (m)<input type="number" step="0.5" min="1" value={pl.width} onChange={setNum('width')} aria-label="Bề rộng ảnh" /></label>
              <label className="inline">Độ đậm<input type="range" min="0.2" max="1" step="0.05" value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} aria-label="Độ đậm ảnh" /></label>
              <button className="btn small primary" onClick={savePlacement} disabled={!dirty || saving}>{saving ? 'Đang lưu…' : dirty ? 'Lưu vị trí ảnh' : '✓ Đã lưu vị trí'}</button>
            </>
          )}
          {msg && <span className="small">{msg}</span>}
        </div>
      )}
      {canEdit && ov && !drawing && (
        <p className="muted small" style={{ margin: '0 0 8px' }}>
          Kéo <b>✥</b> để dời ảnh, kéo <b>↻</b> (góc phải-trên) để xoay và phóng to cho khớp ảnh vệ tinh; gõ số để chỉnh nhỏ. Khớp xong bấm <b>Lưu vị trí ảnh</b>, rồi <b>Vẽ ranh</b> theo mép tường trên ảnh.
          Ảnh đã đặt vị trí sẽ được phủ lên mặt sàn tầng đang xem trong khối 3D ở trang Cao tầng.
        </p>
      )}
      {canEdit && (
        <div className="row" style={{ marginBottom: 8 }}>
          {!drawing ? (
            <>
              <button className="btn small primary" onClick={start}>{b.footprint ? '✎ Sửa ranh' : '✎ Vẽ ranh khối nhà'}</button>
              {b.footprint && <button className="btn small danger" onClick={() => confirm('Xoá ranh khối nhà?') && onSave(null)}>Xoá ranh</button>}
            </>
          ) : (
            <>
              <span className="muted small">Bấm lên bản đồ để thêm góc · kéo góc để sửa · bấm chuột phải vào góc để xoá. {draw.points.length} góc{draw.points.length >= 3 && <> · ≈ <b>{formatArea(ringAreaM2(draw.points))}</b></>}</span>
              <button className="btn small" onClick={draw.undo} disabled={!draw.canUndo}>Hoàn tác</button>
              <button className="btn small" onClick={() => { setDrawing(false); if (!ov) map?.easeTo({ pitch: 45, duration: 300 }); }}>Huỷ</button>
              <button className="btn small primary" onClick={save} disabled={draw.points.length < 3}>Lưu ranh</button>
            </>
          )}
        </div>
      )}
      <div ref={ref} className="hr-admin-map" />
    </section>
  );
}

// ---------------------------------------------------------------- Bảng căn hộ

function UnitsCard({ b, canEdit, canAdd, meId, reload, run }: {
  b: HighriseBuildingDetail; canEdit: boolean; canAdd: boolean; meId: string; reload: () => Promise<unknown>; run: (fn: () => Promise<string | void>) => void;
}) {
  const [adding, setAdding] = useState<{ floor?: number; axis?: string } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<{ rows: UnitImportRow[]; unknown: string[] } | null>(null);
  const [replace, setReplace] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [readErr, setReadErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<HighriseUnit | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const axes = useMemo(() => axesOf(b.units), [b.units]);
  const byKey = useMemo(() => new Map(b.units.map((u) => [`${u.floor}|${u.axis}`, u])), [b.units]);
  // Ai đăng được căn thì thấy đủ mọi tầng để bấm ô trống đăng căn
  const floors = useMemo(() => (canAdd ? Array.from({ length: b.floors }, (_, i) => b.floors - i) : [...new Set(b.units.map((u) => u.floor))].sort((x, y) => y - x)), [b.units, b.floors, canAdd]);
  const wfCounts = useMemo(() => {
    const c: Partial<Record<UnitWorkflow, number>> = {};
    for (const u of b.units) if (u.status && u.status !== 'published') c[u.status] = (c[u.status] ?? 0) + 1;
    return c;
  }, [b.units]);
  // Quản trị: căn chờ duyệt; Kinh doanh: căn mình đăng
  const pending = useMemo(() => b.units.filter((u) => (canEdit ? u.status === 'review' : u.createdBy === meId))
    .sort((x, y) => x.floor - y.floor || x.axis.localeCompare(y.axis)), [b.units, canEdit, meId]);
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const u of b.units) c[u.saleStatus] = (c[u.saleStatus] ?? 0) + 1;
    return c;
  }, [b.units]);

  async function pick(f: File | null) {
    setFile(f); setPreview(null); setResult(null); setReadErr(null);
    if (!f) return;
    try {
      const r = await readUnitFile(f);
      if (r.missing.length) throw new Error('Không tìm thấy dòng tiêu đề có cột "Tầng" và "Trục" trong 10 dòng đầu của file. Tải file mẫu để xem cách đặt tên cột.');
      if (!r.rows.length) throw new Error('File không có dòng căn hộ nào.');
      setPreview({ rows: r.rows, unknown: r.unknown });
    } catch (e) { setReadErr((e as Error).message); }
  }

  async function doImport() {
    if (!preview) return;
    if (replace && !confirm(`Thay toàn bộ bảng căn: căn nào không có trong file sẽ bị XOÁ. Tiếp tục?`)) return;
    setBusy(true); setResult(null);
    try {
      const r = await api<ImportResult>(`/admin/highrise/${b.id}/units/import`, { method: 'POST', body: { rows: preview.rows, replace } });
      setResult(r);
      setFile(null); setPreview(null);
      if (inputRef.current) inputRef.current.value = '';
      await reload();
    } catch (e) {
      const d = (e as { data?: ImportResult }).data;
      if (d?.errors?.length) setResult(d); else setReadErr((e as Error).message);
    } finally { setBusy(false); }
  }

  const download = (sample: boolean) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(unitTemplateCsv(b.code, sample ? b.units.slice().sort((x, y) => x.floor - y.floor || x.axis.localeCompare(y.axis)) : []));
    a.download = sample ? `bang-can-${b.code}.csv` : `mau-bang-can-${b.code}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  return (
    <section className="card">
      <h2>Bảng căn hộ <span className="muted" style={{ fontWeight: 400 }}>({b.units.length} căn · {axes.length} trục)</span></h2>
      {canAdd && (
        <div className="row" style={{ marginBottom: 10 }}>
          <button type="button" className="btn primary" onClick={() => setAdding({})}>＋ Đăng căn hộ</button>
          <span className="muted small">{canEdit ? 'Căn quản trị đăng hiện ngay trên trang Cao tầng.' : 'Căn bạn đăng sẽ hiện trên trang Cao tầng sau khi quản trị duyệt. Bấm ô trống “+” trong bảng để đăng nhanh đúng tầng/trục.'}</span>
        </div>
      )}
      {canEdit && (
        <div className="hr-import">
          <p className="small" style={{ margin: 0 }}>
            Nhập từ <b>Excel (.xlsx)</b> hoặc CSV. Cột bắt buộc: <b>Tầng</b>, <b>Trục</b>. Các cột khác: Mã căn, Loại căn, DT thông thủy, DT tim tường, Hướng, View, Giá, Hiện giá (Có/Không), Trạng thái, Ghi chú.
            Căn đã có (cùng tầng + trục) được cập nhật; ô trống giữ nguyên giá trị cũ. Bỏ trống mã căn → tự đặt <code>{unitCode(b.code, 10, '01')}</code>.
          </p>
          <div className="row">
            <button type="button" className="btn small ghost" onClick={() => download(false)}>⬇ Tải file mẫu</button>
            {b.units.length > 0 && <button type="button" className="btn small ghost" onClick={() => download(true)}>⬇ Tải bảng căn hiện tại</button>}
            <input ref={inputRef} type="file" accept=".xlsx,.csv,.txt" aria-label="File bảng căn" onChange={(e) => pick(e.target.files?.[0] ?? null)} />
          </div>
          {readErr && <p className="alert error">{readErr}</p>}
          {preview && file && (
            <div className="hr-import-preview">
              <p className="small" style={{ margin: 0 }}>Đọc được <b>{preview.rows.length}</b> dòng từ <b>{file.name}</b>.
                {preview.unknown.length > 0 && <> Bỏ qua cột không nhận ra: {preview.unknown.join(', ')}.</>}</p>
              <label className="inline"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> Thay toàn bộ (xoá căn không có trong file)</label>
              <button className="btn small primary" disabled={busy} onClick={doImport}>{busy ? 'Đang nhập…' : `Nhập ${preview.rows.length} căn`}</button>
            </div>
          )}
          {result && (result.errors.length ? (
            <div className="alert error">
              <b>Chưa nhập – file có {result.errors.length} lỗi:</b>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{result.errors.slice(0, 30).map((e, i) => <li key={i}>Dòng {e.line}: {e.message}</li>)}</ul>
            </div>
          ) : (
            <p className="alert ok">Đã nhập: thêm {result.created} căn, cập nhật {result.updated} căn{result.removed ? `, xoá ${result.removed} căn` : ''}.</p>
          ))}
        </div>
      )}

      {b.units.length > 0 && (
        <>
          <div className="hr-legend">
            {SALE_STATUSES.filter((s) => counts[s]).map((s) => (
              <span key={s}><i style={{ background: UNIT_STATUS_COLOR[s] }} />{SALE_STATUS_LABEL[s]} ({counts[s]})</span>
            ))}
            {(Object.keys(wfCounts) as UnitWorkflow[]).map((w) => <span key={w} className={`hr-wf-legend wf-${w}`}>{UNIT_WORKFLOW_LABEL[w]} ({wfCounts[w]})</span>)}
            <span className="muted">· Bấm vào ô để {canAdd ? 'xem / sửa căn, ô “+” để đăng căn' : 'sửa căn'}</span>
          </div>
          <div className="hr-matrix-wrap">
            <table className="hr-matrix">
              <thead><tr><th>Tầng</th>{axes.map((a) => <th key={a}>{a}</th>)}</tr></thead>
              <tbody>
                {floors.map((f) => (
                  <tr key={f}>
                    <th title={floorName(f, b.podiumFloors)}>{f}</th>
                    {axes.map((a) => {
                      const u = byKey.get(`${f}|${a}`);
                      return (
                        <td key={a}>
                          {u ? (
                            <button type="button" className={`hr-cell${u.status && u.status !== 'published' ? ` wf-${u.status}` : ''}`} style={{ background: UNIT_STATUS_COLOR[u.saleStatus] }} onClick={() => setEditing(u)}
                              title={`${u.code} · ${u.unitType ?? ''} · ${fmtM2(u.areaNet)} · ${SALE_STATUS_LABEL[u.saleStatus]}${u.status && u.status !== 'published' ? ` · ${UNIT_WORKFLOW_LABEL[u.status]}` : ''}`}>
                              <b>{u.unitType ?? u.axis}</b><small>{u.status && u.status !== 'published' ? UNIT_WORKFLOW_LABEL[u.status] : u.price ? fmtUnitPrice(u.price) : ''}</small>
                            </button>
                          ) : canAdd && (
                            <button type="button" className="hr-cell add" aria-label={`Đăng căn tầng ${f} trục ${a}`} onClick={() => setAdding({ floor: f, axis: a })}>+</button>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {canEdit && (
            <p style={{ marginBottom: 0 }}>
              <button className="btn small danger" onClick={() => confirm(`Xoá toàn bộ ${b.units.length} căn của ${b.name}? Không khôi phục được.`)
                && run(async () => { await api(`/admin/highrise/${b.id}/units/delete`, { method: 'POST', body: { all: true } }); return 'Đã xoá toàn bộ căn hộ.'; })}>Xoá toàn bộ căn</button>
            </p>
          )}
        </>
      )}
      {pending.length > 0 && (
        <div id="can-cho-duyet" className="hr-pending">
          <h3>{canEdit ? `Căn chờ duyệt (${pending.length})` : `Căn bạn đã đăng (${pending.length})`}</h3>
          <table className="table compact">
            <thead><tr><th>Mã căn</th><th>Tầng / trục</th><th>Loại · DT</th><th>Giá</th>{canEdit && <th>Người đăng</th>}<th>Duyệt</th><th></th></tr></thead>
            <tbody>
              {pending.map((u) => (
                <tr key={u.id}>
                  <td><button type="button" className="linklike" onClick={() => setEditing(u)}>{u.code}</button></td>
                  <td>{u.floor} / {u.axis}</td>
                  <td>{u.unitType ?? '—'} · {fmtM2(u.areaNet)}</td>
                  <td>{u.price ? fmtUnitPrice(u.price) : '—'}{u.price && !u.pricePublic ? ' (ẩn)' : ''}</td>
                  {canEdit && <td>{u.agent?.name ?? '—'}</td>}
                  <td><span className={`badge wf-${u.status}`}>{UNIT_WORKFLOW_LABEL[u.status ?? 'published']}</span>{u.status === 'rejected' && u.reviewNote && <small className="muted"> – {u.reviewNote}</small>}</td>
                  <td className="row" style={{ gap: 6 }}>
                    {canEdit && u.status === 'review' && <>
                      <button className="btn small primary" onClick={() => run(async () => { await api(`/admin/highrise-units/${u.id}/workflow`, { method: 'POST', body: { action: 'approve' } }); return `Đã duyệt căn ${u.code}.`; })}>Duyệt</button>
                      <button className="btn small" onClick={() => { const note = prompt(`Lý do trả lại căn ${u.code}:`); if (note === null) return; run(async () => { await api(`/admin/highrise-units/${u.id}/workflow`, { method: 'POST', body: { action: 'reject', note } }); return `Đã trả lại căn ${u.code}.`; }); }}>Trả lại</button>
                    </>}
                    {!canEdit && (u.status === 'draft' || u.status === 'rejected') && (
                      <button className="btn small primary" onClick={() => run(async () => { await api(`/admin/highrise-units/${u.id}/workflow`, { method: 'POST', body: { action: 'submit' } }); return `Đã gửi duyệt căn ${u.code}.`; })}>Gửi duyệt</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <UnitDialog u={editing} b={b} canEdit={canEdit} canAdd={canAdd} meId={meId} onClose={() => setEditing(null)} onSaved={(msg) => { setEditing(null); run(async () => msg); }} />}
      {adding && <UnitDialog u={null} init={adding} b={b} canEdit={canEdit} canAdd={canAdd} meId={meId} onClose={() => setAdding(null)} onSaved={(msg) => { setAdding(null); run(async () => msg); }} />}
    </section>
  );
}

/**
 * Đăng căn mới (u = null) hoặc xem / sửa căn.
 * Quản trị sửa mọi căn và duyệt; Kinh doanh sửa căn mình đăng (gửi duyệt), căn người khác chỉ đổi trạng thái bán.
 */
function UnitDialog({ u, init, b, canEdit, canAdd, meId, onClose, onSaved }: {
  u: HighriseUnit | null; init?: { floor?: number; axis?: string }; b: HighriseBuildingDetail; canEdit: boolean; canAdd: boolean; meId: string;
  onClose: () => void; onSaved: (msg: string) => void;
}) {
  const creating = !u;
  const own = !!u && canAdd && u.createdBy === meId;
  const full = canEdit || creating || own;
  const wf = u?.status ?? 'published';
  const [v, setV] = useState({
    floor: String(u?.floor ?? init?.floor ?? ''), axis: u?.axis ?? init?.axis ?? '',
    code: u?.code ?? '', unitType: u?.unitType ?? '', areaNet: u?.areaNet?.toString().replace('.', ',') ?? '', areaGross: u?.areaGross?.toString().replace('.', ',') ?? '',
    direction: u?.direction ?? '', view: u?.view ?? '', price: u?.price ? String(u.price) : '', pricePublic: u?.pricePublic ?? true,
    saleStatus: (u?.saleStatus ?? 'available') as SaleStatus, note: u?.note ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV((x) => ({ ...x, [k]: e.target.value }));

  // Đăng căn mới: chọn trục → lấy thông tin căn cùng trục ở tầng gần nhất (đỡ nhập lại); Kinh doanh chỉ nhập giá
  const axisN = normAxis(v.axis);
  const floorN = Number(v.floor) || 0;
  const tpl = useMemo(() => {
    if (!creating || !axisN) return null;
    const same = b.units.filter((x) => x.axis === axisN && x.floor !== floorN);
    same.sort((x, y) => Number(x.status !== 'published') - Number(y.status !== 'published') || Math.abs(x.floor - floorN) - Math.abs(y.floor - floorN));
    return same[0] ?? null;
  }, [creating, axisN, floorN, b.units]);
  useEffect(() => {
    if (!tpl) return;
    setV((x) => ({ ...x, unitType: tpl.unitType ?? '', areaNet: tpl.areaNet?.toString().replace('.', ',') ?? '', areaGross: tpl.areaGross?.toString().replace('.', ',') ?? '',
      direction: tpl.direction ?? '', view: tpl.view ?? '' }));
  }, [tpl]);
  const axisLocked = creating && !canEdit && !!tpl; // Kinh doanh: thông tin căn theo trục, không sửa
  const autoCode = floorN && axisN ? unitCode(b.code, floorN, axisN) : '';
  const typeOptions = v.unitType && !UNIT_TYPES.includes(v.unitType) ? [v.unitType, ...UNIT_TYPES] : UNIT_TYPES;

  async function act(fn: () => Promise<string>) {
    setBusy(true); setError(null);
    try { onSaved(await fn()); } catch (err) { setError((err as Error).message); setBusy(false); }
  }
  const fields = () => { const { floor: _f, axis: _a, ...rest } = v; return rest; };
  const save = (submit: boolean) => act(async () => {
    if (creating) {
      const r = await api<HighriseUnit>(`/admin/highrise/${b.id}/units`, { method: 'POST', body: { ...v, code: '', submit } });
      return r.status === 'published' ? `Đã đăng căn ${r.code}.` : submit ? `Đã gửi duyệt căn ${r.code}. Căn hiện trên trang Cao tầng sau khi quản trị duyệt.` : `Đã lưu nháp căn ${r.code}.`;
    }
    const body = full ? fields() : { saleStatus: v.saleStatus };
    const r = await api<HighriseUnit>(`/admin/highrise-units/${u!.id}`, { method: 'PATCH', body });
    if (submit && (r.status === 'draft' || r.status === 'rejected')) {
      await api(`/admin/highrise-units/${u!.id}/workflow`, { method: 'POST', body: { action: 'submit' } });
      return `Đã gửi duyệt căn ${r.code}.`;
    }
    return r.status === 'review' && wf === 'published' ? `Đã lưu căn ${r.code} – căn chờ quản trị duyệt lại.` : `Đã lưu căn ${r.code}.`;
  });
  const workflow = (action: 'approve' | 'reject', note?: string) => act(async () => {
    await api(`/admin/highrise-units/${u!.id}/workflow`, { method: 'POST', body: { action, note } });
    return action === 'approve' ? `Đã duyệt căn ${u!.code}.` : `Đã trả lại căn ${u!.code}.`;
  });
  const remove = () => confirm(`Xoá căn ${u!.code}? Không khôi phục được.`) && act(async () => {
    await api(`/admin/highrise-units/${u!.id}`, { method: 'DELETE' });
    return `Đã xoá căn ${u!.code}.`;
  });

  const title = creating ? `Đăng căn hộ – ${b.name}` : `Căn ${u!.code} – ${floorName(u!.floor, b.podiumFloors)}, trục ${u!.axis}`;
  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save(false); }}>
        {!creating && wf !== 'published' && (
          <p className={`alert ${wf === 'rejected' ? 'error' : 'info'}`}>
            <b>{UNIT_WORKFLOW_LABEL[wf]}</b>{wf === 'rejected' && u!.reviewNote ? `: ${u!.reviewNote}` : wf === 'review' ? ' – chưa hiện trên trang Cao tầng.' : ' – chưa gửi duyệt, chưa hiện trên trang Cao tầng.'}
          </p>
        )}
        {!creating && u!.agent && <p className="muted small" style={{ marginTop: 0 }}>Người đăng: <b>{u!.agent.name}</b>{u!.agent.phone ? ` · ${u!.agent.phone}` : ''}</p>}
        {creating && (
          <div className="row" style={{ gap: 10 }}>
            <label style={{ flex: 1 }}>Tầng *
              <select required value={v.floor} onChange={set('floor')}>
                <option value="">– Chọn tầng –</option>
                {Array.from({ length: b.floors }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{floorName(n, b.podiumFloors)}</option>)}
              </select>
            </label>
            <label style={{ flex: 1 }}>Trục căn *<input required maxLength={6} list="hr-axes" value={v.axis} onChange={set('axis')} placeholder="01, 05A…" /></label>
            <datalist id="hr-axes">{axesOf(b.units).map((a) => <option key={a} value={a} />)}</datalist>
          </div>
        )}
        {creating && (
          <p className="muted small" style={{ marginTop: 0 }}>
            Mã căn tự sinh: <b>{autoCode || `${b.code} + tầng + trục`}</b>
            {tpl ? <> · Thông tin căn lấy theo căn <b>{tpl.code}</b> cùng trục{axisLocked ? ' – bạn chỉ cần nhập giá' : ''}.</> : axisN ? ' · Trục này chưa có căn nào: nhập thông tin căn bên dưới.' : ''}
          </p>
        )}
        <label>Trạng thái bán
          <select value={v.saleStatus} onChange={(e) => setV((x) => ({ ...x, saleStatus: e.target.value as SaleStatus }))}>
            {SALE_STATUSES.map((st) => <option key={st} value={st}>{SALE_STATUS_LABEL[st]}</option>)}
          </select>
        </label>
        <fieldset disabled={!full}>
          <fieldset disabled={axisLocked} className="hr-axis-fields">
          <div className="row" style={{ gap: 10 }}>
            {!creating && <label style={{ flex: 1 }}>Mã căn<input maxLength={40} value={v.code} onChange={set('code')} /></label>}
            <label style={{ flex: 1 }}>Loại căn
              <select value={v.unitType} onChange={set('unitType')}>
                <option value="">– Chọn loại căn –</option>
                {typeOptions.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
          </div>
          <div className="row" style={{ gap: 10 }}>
            <label style={{ flex: 1 }}>DT thông thủy (m²)<input inputMode="decimal" value={v.areaNet} onChange={set('areaNet')} /></label>
            <label style={{ flex: 1 }}>DT tim tường (m²)<input inputMode="decimal" value={v.areaGross} onChange={set('areaGross')} /></label>
          </div>
          <div className="row" style={{ gap: 10 }}>
            <label style={{ flex: 1 }}>Hướng<input maxLength={60} value={v.direction} onChange={set('direction')} placeholder="Đông Nam" /></label>
            <label style={{ flex: 1 }}>View<input maxLength={120} value={v.view} onChange={set('view')} placeholder="Hồ, công viên…" /></label>
          </div>
          </fieldset>
          <label>Giá (VNĐ) <span className="muted">– VD 3,47 tỷ hoặc 3470000000</span><input value={v.price} onChange={set('price')} /></label>
          <label className="inline"><input type="checkbox" checked={v.pricePublic} onChange={(e) => setV((x) => ({ ...x, pricePublic: e.target.checked }))} /> Hiện giá cho khách (không chọn → “Liên hệ”)</label>
          <label>Ghi chú nội bộ<textarea rows={2} maxLength={500} value={v.note} onChange={set('note')} /></label>
        </fieldset>
        {!creating && canEdit && <UnitDesign u={u!} b={b} busy={busy} act={act} />}
        {!full && <p className="muted small">Căn do người khác đăng: bạn chỉ được đổi trạng thái bán.</p>}
        {own && !canEdit && wf === 'published' && <p className="muted small">Đổi thông tin căn (ngoài trạng thái bán) thì căn phải chờ quản trị duyệt lại.</p>}
        {error && <p className="alert error">{error}</p>}
        <div className="row" style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          {!creating && (canEdit || own) && <button type="button" className="btn danger" disabled={busy} onClick={remove} style={{ marginRight: 'auto' }}>Xoá căn</button>}
          <button type="button" className="btn" onClick={onClose}>Đóng</button>
          {canEdit && !creating && wf === 'review' && <button type="button" className="btn" disabled={busy} onClick={() => { const n = prompt(`Lý do trả lại căn ${u!.code}:`); if (n !== null) workflow('reject', n); }}>Trả lại</button>}
          {canEdit && !creating && wf !== 'published' && <button type="button" className="btn primary" disabled={busy} onClick={() => workflow('approve')}>Duyệt</button>}
          {creating && !canEdit ? <>
            <button className="btn" disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu nháp'}</button>
            <button type="button" className="btn primary" disabled={busy} onClick={(e) => { const fm = (e.currentTarget as HTMLButtonElement).form; if (fm && !fm.reportValidity()) return; save(true); }}>Gửi duyệt</button>
          </> : <>
            {own && !canEdit && (wf === 'draft' || wf === 'rejected') && <button type="button" className="btn primary" disabled={busy} onClick={() => save(true)}>Lưu & gửi duyệt</button>}
            <button className={`btn${own && !canEdit && (wf === 'draft' || wf === 'rejected') ? '' : ' primary'}`} disabled={busy}>{busy ? 'Đang lưu…' : creating ? 'Đăng căn' : 'Lưu'}</button>
          </>}
        </div>
      </form>
    </Dialog>
  );
}

/** Ảnh thiết kế chi tiết căn hộ (ảnh layout theo trục) – hiện ở khung chi tiết căn trên trang Cao tầng. */
function UnitDesign({ u, b, busy, act }: { u: HighriseUnit; b: HighriseBuildingDetail; busy: boolean; act: (fn: () => Promise<string>) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [allFloors, setAllFloors] = useState(true);
  const cur = layoutsFor(b.images, u);
  const [model, setModel] = useState<HighriseImage | null>(null);
  const send = () => act(async () => {
    if (!file) throw new Error('Chưa chọn ảnh.');
    const fd = new FormData();
    fd.append('kind', 'layout');
    fd.append('title', `Thiết kế căn trục ${u.axis}`);
    fd.append('axes', u.axis);
    fd.append('file', file);
    if (!allFloors) { fd.append('floorFrom', String(u.floor)); fd.append('floorTo', String(u.floor)); }
    await upload(`/admin/highrise/${b.id}/images`, fd);
    return allFloors ? `Đã tải ảnh thiết kế cho mọi căn trục ${u.axis}.` : `Đã tải ảnh thiết kế căn ${u.code}.`;
  });
  const remove = (i: HighriseImage) => {
    if (!confirm(`Xoá ảnh “${i.title ?? 'thiết kế căn'}”? Ảnh áp dụng cho ${i.floorFrom == null ? `mọi tầng trục ${i.axes.join(', ')}` : 'các căn trong khoảng tầng của ảnh'}.`)) return;
    act(async () => { await api(`/admin/highrise-images/${i.id}`, { method: 'DELETE' }); return 'Đã xoá ảnh thiết kế căn.'; });
  };
  return (
    <fieldset className="hr-design">
      <legend>Ảnh thiết kế chi tiết căn hộ</legend>
      {cur.map((i) => (
        <div key={i.id} className="hr-design-item">
          <a href={i.url} target="_blank" rel="noreferrer"><img src={i.thumbUrl} alt={i.title ?? ''} /></a>
          <span className="small">{i.title || 'Thiết kế căn'}<br /><span className="muted">{i.floorFrom == null ? `Mọi tầng · trục ${i.axes.join(', ')}` : floorRange(i)}</span></span>
          <button type="button" className="btn small" disabled={busy} onClick={() => setModel(i)}>🧊 {i.model3d ? 'Sửa 3D' : 'Dựng 3D'}</button>
          <button type="button" className="btn small danger" disabled={busy} onClick={() => remove(i)}>Xoá</button>
        </div>
      ))}
      {model && <Model3DDialog i={model} defaultArea={layoutArea(model, b)} label={model.title || `trục ${u.axis}`} onClose={() => setModel(null)} run={(fn) => act(async () => (await fn()) || 'Đã lưu.')} />}
      <label>{cur.length ? 'Thêm ảnh khác' : 'Chọn ảnh (JPG, PNG, WebP)'}<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
      <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={allFloors} onChange={(e) => setAllFloors(e.target.checked)} /> Dùng cho mọi tầng trục {u.axis} (căn cùng thiết kế)</label>
      <button type="button" className="btn small primary" disabled={!file || busy} onClick={send}>{busy ? 'Đang tải…' : 'Tải ảnh thiết kế'}</button>
    </fieldset>
  );
}
const floorRange = (i: HighriseImage) => i.floorTo != null && i.floorTo !== i.floorFrom ? `Tầng ${i.floorFrom}–${i.floorTo}` : `Tầng ${i.floorFrom}`;

// ---------------------------------------------------------------- Ảnh mặt bằng tầng / layout căn

function ImagesCard({ b, canEdit, run }: { b: HighriseBuildingDetail; canEdit: boolean; run: (fn: () => Promise<string | void>) => void }) {
  const [v, setV] = useState({ kind: 'floor' as 'floor' | 'layout', title: '', floorFrom: '', floorTo: '', axes: '' });
  const [files, setFiles] = useState<File[]>([]);
  const [progress, setProgress] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV((x) => ({ ...x, [k]: e.target.value }));
  const floorsImgs = b.images.filter((i) => i.kind === 'floor');
  const layoutImgs = b.images.filter((i) => i.kind === 'layout');

  const send = () => run(async () => {
    if (!files.length) throw new Error('Chưa chọn ảnh.');
    for (let i = 0; i < files.length; i++) {
      setProgress(`Đang tải ảnh ${i + 1}/${files.length}…`);
      const fd = new FormData();
      fd.append('kind', v.kind);
      fd.append('title', v.title);
      fd.append('floorFrom', v.floorFrom);
      fd.append('floorTo', v.floorTo);
      fd.append('axes', v.axes);
      fd.append('file', files[i]);
      try { await upload(`/admin/highrise/${b.id}/images`, fd); } finally { setProgress(null); }
    }
    setFiles([]);
    if (inputRef.current) inputRef.current.value = '';
    setV((x) => ({ ...x, title: '', axes: '' }));
    return `Đã tải ${files.length} ảnh.`;
  });

  return (
    <section className="card">
      <h2>Ảnh mặt bằng tầng & layout căn</h2>
      {canEdit && (
        <div className="hr-upload">
          <label>Loại ảnh
            <select value={v.kind} onChange={set('kind')}>
              <option value="floor">Mặt bằng tầng</option>
              <option value="layout">Layout căn hộ (theo trục)</option>
            </select>
          </label>
          <label>Tiêu đề<input maxLength={120} value={v.title} onChange={set('title')} placeholder={v.kind === 'floor' ? 'Mặt bằng tầng 3–18' : 'Căn 3N2VS – trục 01'} /></label>
          <label>Từ tầng{v.kind === 'floor' ? ' *' : ''}<input type="number" min={1} max={b.floors} value={v.floorFrom} onChange={set('floorFrom')} /></label>
          <label>Đến tầng<input type="number" min={1} max={b.floors} value={v.floorTo} onChange={set('floorTo')} /></label>
          {v.kind === 'layout' && <label>Trục áp dụng *<input value={v.axes} onChange={set('axes')} placeholder="01, 05A, 10" /></label>}
          <label>Ảnh (JPG, PNG, WebP)<input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={(e) => setFiles([...(e.target.files ?? [])])} /></label>
          <button className="btn primary" disabled={!files.length || !!progress} onClick={send}>{progress ?? `Tải lên${files.length > 1 ? ` ${files.length} ảnh` : ''}`}</button>
        </div>
      )}
      <p className="muted small">Mặt bằng tầng: một ảnh dùng cho nhiều tầng giống nhau (VD tầng 3 đến 18). Layout căn: ảnh của các căn cùng trục; để trống tầng = dùng cho mọi tầng.</p>
      {[['Mặt bằng tầng', floorsImgs], ['Layout căn hộ', layoutImgs]].map(([title, list]) => (list as HighriseImage[]).length > 0 && (
        <div key={title as string}>
          <h3 className="hr-img-h">{title as string}</h3>
          <div className="hr-img-grid">
            {(list as HighriseImage[]).map((i) => <ImageTile key={i.id} i={i} b={b} canEdit={canEdit} run={run} />)}
          </div>
        </div>
      ))}
    </section>
  );
}

function ImageTile({ i, b, canEdit, run }: { i: HighriseImage; b: HighriseBuildingDetail; canEdit: boolean; run: (fn: () => Promise<string | void>) => void }) {
  const [edit, setEdit] = useState(false);
  const [pointing, setPointing] = useState(false);
  const [modeling, setModeling] = useState(false);
  const axes = i.kind === 'floor' ? planAxes(i, b) : [];
  const rings = axisRings(i.axisPoints);
  const placed = axes.filter((a) => rings[a]).length;
  const [v, setV] = useState({ title: i.title ?? '', floorFrom: i.floorFrom ? String(i.floorFrom) : '', floorTo: i.floorTo ? String(i.floorTo) : '', axes: i.axes.join(', ') });
  const range = i.floorFrom ? (i.floorFrom === i.floorTo ? `Tầng ${i.floorFrom}` : `Tầng ${i.floorFrom}–${i.floorTo}`) : 'Mọi tầng';
  return (
    <figure className="hr-img">
      <a href={i.url} target="_blank" rel="noreferrer"><img src={i.thumbUrl} alt={i.title ?? ''} loading="lazy" /></a>
      {!edit ? (
        <figcaption>
          <b>{i.title || (i.kind === 'floor' ? 'Mặt bằng' : 'Layout')}</b>
          <small>{range}{i.kind === 'layout' ? ` · trục ${i.axes.join(', ')}` : ''}</small>
          {i.kind === 'layout' && <small className={i.model3d ? 'hr-axpt-done' : 'muted'}>{i.model3d ? `3D: ${i.model3d.walls.length} nét tường${i.model3d.solids?.length ? ` · ${i.model3d.solids.length} khối` : ''}` : 'Chưa dựng 3D'}</small>}
          {i.kind === 'floor' && axes.length > 0 && <small className={placed < axes.length ? 'hr-axpt-todo' : 'hr-axpt-done'}>Ranh căn: {placed}/{axes.length} trục</small>}
          {canEdit && (
            <span className="row" style={{ gap: 6 }}>
              {i.kind === 'floor' && <button className="link" onClick={() => setPointing(true)}>Vẽ ranh căn</button>}
              {i.kind === 'layout' && <button className="link" onClick={() => setModeling(true)}>{i.model3d ? 'Sửa 3D' : 'Dựng 3D'}</button>}
              <button className="link" onClick={() => setEdit(true)}>Sửa</button>
              <button className="link danger" onClick={() => confirm('Xoá ảnh này?') && run(async () => { await api(`/admin/highrise-images/${i.id}`, { method: 'DELETE' }); return 'Đã xoá ảnh.'; })}>Xoá</button>
            </span>
          )}
        </figcaption>
      ) : (
        <form className="hr-img-edit" onSubmit={(e) => { e.preventDefault(); run(async () => { await api(`/admin/highrise-images/${i.id}`, { method: 'PATCH', body: { title: v.title, floorFrom: v.floorFrom, floorTo: v.floorTo, ...(i.kind === 'layout' ? { axes: v.axes } : {}) } }); setEdit(false); return 'Đã lưu ảnh.'; }); }}>
          <input aria-label="Tiêu đề" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} placeholder="Tiêu đề" />
          <span className="row" style={{ gap: 4 }}>
            <input aria-label="Từ tầng" type="number" min={1} max={b.floors} value={v.floorFrom} onChange={(e) => setV({ ...v, floorFrom: e.target.value })} placeholder="Từ" />
            <input aria-label="Đến tầng" type="number" min={1} max={b.floors} value={v.floorTo} onChange={(e) => setV({ ...v, floorTo: e.target.value })} placeholder="Đến" />
          </span>
          {i.kind === 'layout' && <input aria-label="Trục" value={v.axes} onChange={(e) => setV({ ...v, axes: e.target.value })} placeholder="Trục" />}
          <span className="row" style={{ gap: 6 }}><button className="btn small primary">Lưu</button><button type="button" className="btn small" onClick={() => setEdit(false)}>Huỷ</button></span>
        </form>
      )}
      {modeling && <Model3DDialog i={i} defaultArea={layoutArea(i, b)} label={i.title || `trục ${i.axes.join(', ')}`} onClose={() => setModeling(false)} run={run} />}
      {pointing && <AxisPointsDialog i={i} axes={axes} onClose={() => setPointing(false)} run={run} />}
    </figure>
  );
}

/** Diện tích gợi ý cho mô hình 3D: DT tim tường (hoặc thông thủy) của căn đầu tiên thuộc trục của ảnh layout. */
function layoutArea(i: HighriseImage, b: HighriseBuildingDetail): number | null {
  const u = b.units.find((x) => i.axes.includes(x.axis) && (x.areaGross ?? x.areaNet) && (i.floorFrom == null || x.floor >= i.floorFrom) && (i.floorTo == null || x.floor <= i.floorTo));
  return u ? u.areaGross ?? u.areaNet : null;
}

/** Trục căn của các tầng mà ảnh mặt bằng áp dụng (theo căn đã nhập), cộng các trục đã chấm sẵn. */
function planAxes(i: HighriseImage, b: HighriseBuildingDetail): string[] {
  const from = i.floorFrom ?? 1, to = i.floorTo ?? i.floorFrom ?? b.floors;
  return axesOf([...b.units.filter((u) => u.floor >= from && u.floor <= to), ...Object.keys(axisRings(i.axisPoints)).map((axis) => ({ axis }))]);
}

/**
 * Vẽ ranh từng căn (theo trục) lên ảnh mặt bằng tầng: chọn trục → kéo chuột thành hình chữ nhật quanh căn,
 * hoặc bấm từng góc rồi bấm lại góc đầu (hay nút "Xong ranh") cho căn không vuông. Xong một trục, tự chuyển trục kế tiếp.
 * Trang Cao tầng tô ranh căn khách đang xem trên mô hình 3D và trên ảnh mặt bằng.
 */
function AxisPointsDialog({ i, axes: initAxes, onClose, run }: { i: HighriseImage; axes: string[]; onClose: () => void; run: (fn: () => Promise<string | void>) => void }) {
  type XY = [number, number];
  // chỉ giữ ranh căn; điểm kiểu cũ bị bỏ (lưu lại là xoá khỏi máy chủ)
  const [pts, setPts] = useState<Record<string, AxisMark>>(() => axisRings(i.axisPoints));
  const [axes, setAxes] = useState(initAxes);
  const [cur, setCurRaw] = useState<string | null>(() => initAxes.find((a) => !pts[a]) ?? initAxes[0] ?? null);
  const [draft, setDraft] = useState<XY[]>([]);
  const [drag, setDrag] = useState<{ a: XY; b: XY; px: XY; moved: boolean } | null>(null);
  const [extra, setExtra] = useState('');
  const [saving, setSaving] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Phóng to / thu nhỏ ảnh để vẽ chính xác: lăn chuột (giữ điểm dưới con trỏ), nút +/−; kéo chuột phải / giữa để di chuyển ảnh
  const [zoom, setZoomRaw] = useState(1);
  const anchor = useRef<{ fx: number; fy: number; cx: number; cy: number } | null>(null);
  const pan = useRef<{ x: number; y: number; sl: number; st: number } | null>(null);
  const setZoom = (z: number, at?: { clientX: number; clientY: number }) => {
    const sc = scrollRef.current, box = boxRef.current;
    const nz = Math.min(8, Math.max(1, Math.round(z * 100) / 100));
    if (sc && box) {
      const r = sc.getBoundingClientRect();
      const cx = at ? at.clientX - r.left : sc.clientWidth / 2, cy = at ? at.clientY - r.top : sc.clientHeight / 2;
      anchor.current = { fx: (sc.scrollLeft + cx) / box.offsetWidth, fy: (sc.scrollTop + cy) / box.offsetHeight, cx, cy };
    }
    setZoomRaw(nz);
  };
  useLayoutEffect(() => {
    const sc = scrollRef.current, box = boxRef.current, a = anchor.current;
    if (!sc || !box || !a) return;
    sc.scrollLeft = a.fx * box.offsetWidth - a.cx;
    sc.scrollTop = a.fy * box.offsetHeight - a.cy;
    anchor.current = null;
  }, [zoom]);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  useEffect(() => {
    const sc = scrollRef.current;
    if (!sc) return;
    const wheel = (e: WheelEvent) => { e.preventDefault(); setZoom(zoomRef.current * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e); };
    sc.addEventListener('wheel', wheel, { passive: false });
    return () => sc.removeEventListener('wheel', wheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const orig = axisRings(i.axisPoints);
  const dirty = JSON.stringify(pts) !== JSON.stringify(orig);
  // còn điểm kiểu cũ trên máy chủ → cho bấm Lưu để xoá
  const hasOld = Object.keys(i.axisPoints ?? {}).length > Object.keys(orig).length;
  const setCur = (a: string | null) => { setCurRaw(a); setDraft([]); };
  const close = () => { if (!dirty || confirm('Bỏ các ranh căn chưa lưu?')) onClose(); };
  const frac = (e: { clientX: number; clientY: number }): XY => {
    const r = boxRef.current!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  };
  const r4 = (p: XY): XY => [Math.round(p[0] * 1e4) / 1e4, Math.round(p[1] * 1e4) / 1e4];
  const finish = (ring: XY[]) => {
    if (!cur || ring.length < 3) return;
    const next = { ...pts, [cur]: ring.map(r4) };
    setPts(next);
    const k = axes.indexOf(cur);
    setCur([...axes.slice(k + 1), ...axes.slice(0, k)].find((a) => !next[a]) ?? cur);
  };
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button === 1 || e.button === 2) {
      const sc = scrollRef.current!;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      pan.current = { x: e.clientX, y: e.clientY, sl: sc.scrollLeft, st: sc.scrollTop };
      return;
    }
    if (!cur || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = frac(e);
    setDrag({ a: p, b: p, px: [e.clientX, e.clientY], moved: false });
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pan.current) {
      const sc = scrollRef.current!, p = pan.current;
      sc.scrollLeft = p.sl - (e.clientX - p.x); sc.scrollTop = p.st - (e.clientY - p.y);
      return;
    }
    if (!drag) return;
    const moved = drag.moved || Math.hypot(e.clientX - drag.px[0], e.clientY - drag.px[1]) > 6;
    setDrag({ ...drag, b: frac(e), moved });
  };
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pan.current) { pan.current = null; return; }
    if (!drag) return;
    const d = drag; setDrag(null);
    if (d.moved && !draft.length) {
      const [x0, y0] = d.a, [x1, y1] = frac(e);
      if (Math.abs(x1 - x0) > 0.003 && Math.abs(y1 - y0) > 0.003) finish([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
      return;
    }
    // bấm từng góc; bấm lại gần góc đầu = khép ranh
    const r = boxRef.current!.getBoundingClientRect();
    const p = frac(e);
    if (draft.length >= 3 && Math.hypot((p[0] - draft[0][0]) * r.width, (p[1] - draft[0][1]) * r.height) < 12) { finish(draft); setDraft([]); return; }
    setDraft([...draft, p]);
  };
  const addAxis = () => {
    const a = normAxis(extra);
    if (!a) return;
    if (!axes.includes(a)) setAxes(axesOf([...axes, a].map((axis) => ({ axis }))));
    setCur(a); setExtra('');
  };
  const save = () => {
    setSaving(true);
    run(async () => {
      try { await api(`/admin/highrise-images/${i.id}`, { method: 'PATCH', body: { axisPoints: pts } }); } finally { setSaving(false); }
      onClose();
      return `Đã lưu ranh ${Object.keys(pts).length} căn.`;
    });
  };
  const poly = (r: XY[]) => r.map(([x, y]) => `${x},${y}`).join(' ');
  const rect = drag?.moved && !draft.length ? [drag.a, [drag.b[0], drag.a[1]], drag.b, [drag.a[0], drag.b[1]]] as XY[] : null;
  return (
    <Dialog title={`Vẽ ranh căn – ${i.title || 'Mặt bằng'}`} onClose={close}>
      <div className="hr-axpt" onKeyDown={(e) => { if (e.key === 'Enter' && draft.length >= 3) { e.preventDefault(); finish(draft); setDraft([]); } }}>
        <p className="muted small">Chọn trục bên dưới rồi <b>kéo chuột</b> thành hình chữ nhật bao căn đó trên ảnh. Căn không vuông: <b>bấm từng góc</b>, xong bấm lại góc đầu (hoặc nút “Xong ranh”). Xong một căn, web tự chuyển sang trục chưa vẽ kế tiếp; vẽ lại để sửa trục đang chọn.</p>
        <div className="hr-axpt-axes" role="group" aria-label="Trục căn">
          {axes.map((a) => (
            <button key={a} type="button" className={`${a === cur ? 'on' : ''} ${pts[a] ? 'done' : ''}`} aria-pressed={a === cur} onClick={() => setCur(a)}>
              {a}{pts[a] ? ' ✓' : ''}
            </button>
          ))}
          <span className="hr-axpt-add">
            <input value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="Trục khác" aria-label="Thêm trục" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addAxis(); } }} />
            <button type="button" className="btn small" onClick={addAxis} disabled={!extra.trim()}>Thêm</button>
          </span>
        </div>
        <div className="hr-axpt-zoom" role="group" aria-label="Phóng to thu nhỏ">
          <button type="button" className="btn small" onClick={() => setZoom(zoom / 1.5)} disabled={zoom <= 1} aria-label="Thu nhỏ">−</button>
          <span className="mono" aria-live="polite">{Math.round(zoom * 100)}%</span>
          <button type="button" className="btn small" onClick={() => setZoom(zoom * 1.5)} disabled={zoom >= 8} aria-label="Phóng to">+</button>
          <button type="button" className="btn small" onClick={() => setZoom(1)} disabled={zoom === 1}>Vừa khung</button>
          <span className="muted small">Lăn chuột để phóng to / thu nhỏ tại chỗ con trỏ · giữ chuột phải (hoặc nút giữa) và kéo để di chuyển ảnh</span>
        </div>
        <div ref={scrollRef} className="hr-axpt-scroll" onContextMenu={(e) => e.preventDefault()}>
          <div ref={boxRef} className={`hr-axpt-img${cur ? ' picking' : ''}`} style={{ width: `${zoom * 100}%` }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} data-testid="axis-plan">
            <img src={i.url} alt={i.title ?? 'Mặt bằng'} draggable={false} />
            <svg className="hr-axpt-svg" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
              {Object.entries(pts).map(([a, m]) => { const s = axisShape(m); return s.ring && <polygon key={a} className={a === cur ? 'on' : ''} points={poly(s.ring)} />; })}
              {rect && <polygon className="draft" points={poly(rect)} />}
              {draft.length > 0 && <polyline className="draft" points={poly(drag?.moved ? draft : [...draft, ...(drag ? [drag.b] : [])])} />}
            </svg>
            {draft.map(([x, y], k) => <span key={k} className={`hr-axpt-vx${k === 0 && draft.length >= 3 ? ' first' : ''}`} style={{ left: `${x * 100}%`, top: `${y * 100}%` }} />)}
          </div>
        </div>
        <div className="row hr-axpt-foot">
          <span className="muted small">Đã vẽ {axes.filter((a) => pts[a]).length}/{axes.length} căn{cur ? ` · đang chọn trục ${cur}` : ''}{draft.length ? ` · ${draft.length} góc` : ''}</span>
          {draft.length >= 3 && <button type="button" className="btn small primary" onClick={() => { finish(draft); setDraft([]); }}>Xong ranh</button>}
          {draft.length > 0 && <button type="button" className="btn small" onClick={() => setDraft([])}>Huỷ nét đang vẽ</button>}
          {cur && pts[cur] && !draft.length && <button type="button" className="btn small" onClick={() => { const { [cur]: _, ...rest } = pts; setPts(rest); }}>Xoá ranh trục {cur}</button>}
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={close}>Đóng</button>
          <button type="button" className="btn primary" disabled={(!dirty && !hasOld) || saving} onClick={save}>{saving ? 'Đang lưu…' : 'Lưu ranh căn'}</button>
        </div>
      </div>
    </Dialog>
  );
}
