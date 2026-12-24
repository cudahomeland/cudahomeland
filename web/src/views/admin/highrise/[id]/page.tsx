'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import maplibregl, { type GeoJSONSource, type Map as MlMap } from 'maplibre-gl';
import type { GeoJsonGeometry, HighriseBuilding, HighriseBuildingDetail, HighriseImage, HighriseUnit, ImagePlacement, SaleStatus } from '@/shared/types';
import { Local, placementCorners } from '@/lib/highrise3d';
import { SALE_STATUSES, SALE_STATUS_LABEL } from '@/shared/types';
import { api, upload } from '@/lib/api';
import { baseStyle } from '@/lib/imagery';
import { geometryBBox } from '@/lib/property';
import { axesOf, floorName, fmtM2, fmtUnitPrice, readUnitFile, UNIT_STATUS_COLOR, unitTemplateCsv, type UnitImportRow } from '@/lib/highrise';
import { formatArea, ringAreaM2, ringFromBoundary, useBoundaryDraw } from '@/components/useBoundaryDraw';
import { useCan } from '../../auth-context';
import { Dialog } from '../../password-dialogs';

type ImportResult = { created: number; updated: number; removed: number; errors: { line: number; message: string }[] };

export default function AdminHighriseBuildingPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const canEdit = useCan('property.publish');
  const canDelete = useCan('property.delete');
  const [b, setB] = useState<HighriseBuildingDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [placeReq, setPlaceReq] = useState<{ id: string; n: number } | null>(null);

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
          {b.status === 'published' && <a className="btn ghost" href={`/cao-tang?toa=${b.id}`} target="_blank" rel="noreferrer">Xem trên trang Cao tầng ↗</a>}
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
      <FootprintCard b={b} canEdit={canEdit} reload={load} pick={placeReq} onSave={(g) => run(async () => { await api(`/admin/highrise/${id}`, { method: 'PATCH', body: { footprint: g } }); return g ? 'Đã lưu ranh khối nhà.' : 'Đã xoá ranh khối nhà.'; })} />
      <UnitsCard b={b} canEdit={canEdit} reload={load} run={run} />
      <ImagesCard b={b} canEdit={canEdit} run={run} onPlace={(imgId) => setPlaceReq({ id: imgId, n: Date.now() })} />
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

function FootprintCard({ b, canEdit, onSave, reload, pick }: { b: HighriseBuildingDetail; canEdit: boolean; onSave: (g: GeoJsonGeometry | null) => void; reload: () => Promise<unknown>; pick: { id: string; n: number } | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLElement>(null);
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
  const unplaced = plans.filter((i) => !i.placement);
  // Bấm "Đặt trên bản đồ" ở mục ảnh → chọn ảnh đó làm nền và cuộn lên bản đồ
  useEffect(() => {
    if (!pick) return;
    setOvId(pick.id); setMsg(null);
    cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [pick]);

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
    if (dirty) void savePlacement(); // đang căn ảnh mà chưa lưu → lưu luôn vị trí ảnh cùng ranh
    onSave({ type: 'Polygon', coordinates: [[...draw.points, draw.points[0]]] } as GeoJsonGeometry);
    setDrawing(false);
    if (!ov) map?.easeTo({ pitch: 45, duration: 300 });
  };

  return (
    <section className="card" ref={cardRef}>
      <h2>Ranh khối nhà trên bản đồ</h2>
      <p className="muted small">Vẽ đường bao mặt bằng tòa nhà trên ảnh vệ tinh. Trang Cao tầng dựng khối 3D cao <b>{b.floors} tầng × {String(b.floorHeight).replace('.', ',')} m</b> từ ranh này. Các tòa khác của dự án hiện màu xám.</p>
      {canEdit && unplaced.length > 0 && (
        <p className="alert warn small" style={{ margin: '0 0 8px' }}>
          ⚠ {unplaced.length} ảnh mặt bằng <b>chưa đặt vị trí trên bản đồ</b> ({unplaced.map((i) => i.title || 'Mặt bằng').join(', ')}) nên <b>chưa hiện lên sàn tầng trong khối 3D</b>.
          Chọn ảnh ở ô dưới → căn cho khớp ảnh vệ tinh → bấm <b>Lưu vị trí ảnh</b>.
        </p>
      )}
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

function UnitsCard({ b, canEdit, reload, run }: { b: HighriseBuildingDetail; canEdit: boolean; reload: () => Promise<unknown>; run: (fn: () => Promise<string | void>) => void }) {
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
  const floors = useMemo(() => [...new Set(b.units.map((u) => u.floor))].sort((x, y) => y - x), [b.units]);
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
      <h2>Bảng căn hộ <span className="muted" style={{ fontWeight: 400 }}>({b.unitCount} căn · {axes.length} trục)</span></h2>
      {canEdit && (
        <div className="hr-import">
          <p className="small" style={{ margin: 0 }}>
            Nhập từ <b>Excel (.xlsx)</b> hoặc CSV. Cột bắt buộc: <b>Tầng</b>, <b>Trục</b>. Các cột khác: Mã căn, Loại căn, DT thông thủy, DT tim tường, Hướng, View, Giá, Hiện giá (Có/Không), Trạng thái, Ghi chú.
            Căn đã có (cùng tầng + trục) được cập nhật; ô trống giữ nguyên giá trị cũ. Bỏ trống mã căn → tự đặt <code>{b.code}-10-01</code>.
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
            <span className="muted">· Bấm vào ô để sửa căn</span>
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
                          {u && (
                            <button type="button" className="hr-cell" style={{ background: UNIT_STATUS_COLOR[u.saleStatus] }} onClick={() => setEditing(u)}
                              title={`${u.code} · ${u.unitType ?? ''} · ${fmtM2(u.areaNet)} · ${SALE_STATUS_LABEL[u.saleStatus]}`}>
                              <b>{u.unitType ?? u.axis}</b><small>{u.price ? fmtUnitPrice(u.price) : ''}</small>
                            </button>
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
              <button className="btn small danger" onClick={() => confirm(`Xoá toàn bộ ${b.unitCount} căn của ${b.name}? Không khôi phục được.`)
                && run(async () => { await api(`/admin/highrise/${b.id}/units/delete`, { method: 'POST', body: { all: true } }); return 'Đã xoá toàn bộ căn hộ.'; })}>Xoá toàn bộ căn</button>
            </p>
          )}
        </>
      )}
      {editing && <UnitDialog u={editing} b={b} full={canEdit} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await reload(); }} />}
    </section>
  );
}

function UnitDialog({ u, b, full, onClose, onSaved }: { u: HighriseUnit; b: HighriseBuilding; full: boolean; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState({
    code: u.code, unitType: u.unitType ?? '', areaNet: u.areaNet?.toString().replace('.', ',') ?? '', areaGross: u.areaGross?.toString().replace('.', ',') ?? '',
    direction: u.direction ?? '', view: u.view ?? '', price: u.price ? String(u.price) : '', pricePublic: u.pricePublic, saleStatus: u.saleStatus, note: u.note ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV((x) => ({ ...x, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const body = full ? { ...v } : { saleStatus: v.saleStatus };
      await api(`/admin/highrise-units/${u.id}`, { method: 'PATCH', body });
      onSaved();
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }

  return (
    <Dialog title={`Căn ${u.code} – ${floorName(u.floor, b.podiumFloors)}, trục ${u.axis}`} onClose={onClose}>
      <form onSubmit={submit}>
        <label>Trạng thái
          <select value={v.saleStatus} onChange={(e) => setV((x) => ({ ...x, saleStatus: e.target.value as SaleStatus }))}>
            {SALE_STATUSES.map((s) => <option key={s} value={s}>{SALE_STATUS_LABEL[s]}</option>)}
          </select>
        </label>
        <fieldset disabled={!full}>
          <div className="row" style={{ gap: 10 }}>
            <label style={{ flex: 1 }}>Mã căn<input maxLength={40} value={v.code} onChange={set('code')} /></label>
            <label style={{ flex: 1 }}>Loại căn<input maxLength={30} value={v.unitType} onChange={set('unitType')} placeholder="2N2VS" /></label>
          </div>
          <div className="row" style={{ gap: 10 }}>
            <label style={{ flex: 1 }}>DT thông thủy (m²)<input inputMode="decimal" value={v.areaNet} onChange={set('areaNet')} /></label>
            <label style={{ flex: 1 }}>DT tim tường (m²)<input inputMode="decimal" value={v.areaGross} onChange={set('areaGross')} /></label>
          </div>
          <div className="row" style={{ gap: 10 }}>
            <label style={{ flex: 1 }}>Hướng<input maxLength={60} value={v.direction} onChange={set('direction')} /></label>
            <label style={{ flex: 1 }}>View<input maxLength={120} value={v.view} onChange={set('view')} /></label>
          </div>
          <label>Giá (VNĐ) <span className="muted">– VD 3,47 tỷ hoặc 3470000000</span><input value={v.price} onChange={set('price')} /></label>
          <label className="inline"><input type="checkbox" checked={v.pricePublic} onChange={(e) => setV((x) => ({ ...x, pricePublic: e.target.checked }))} /> Hiện giá cho khách (không chọn → “Liên hệ”)</label>
          <label>Ghi chú nội bộ<textarea rows={2} maxLength={500} value={v.note} onChange={set('note')} /></label>
        </fieldset>
        {!full && <p className="muted small">Bạn chỉ được đổi trạng thái bán của căn hộ.</p>}
        {error && <p className="alert error">{error}</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>Đóng</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu'}</button>
        </div>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Ảnh mặt bằng tầng / layout căn

function ImagesCard({ b, canEdit, run, onPlace }: { b: HighriseBuildingDetail; canEdit: boolean; run: (fn: () => Promise<string | void>) => void; onPlace: (id: string) => void }) {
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
            {(list as HighriseImage[]).map((i) => <ImageTile key={i.id} i={i} b={b} canEdit={canEdit} run={run} onPlace={onPlace} />)}
          </div>
        </div>
      ))}
    </section>
  );
}

function ImageTile({ i, b, canEdit, run, onPlace }: { i: HighriseImage; b: HighriseBuilding; canEdit: boolean; run: (fn: () => Promise<string | void>) => void; onPlace: (id: string) => void }) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState({ title: i.title ?? '', floorFrom: i.floorFrom ? String(i.floorFrom) : '', floorTo: i.floorTo ? String(i.floorTo) : '', axes: i.axes.join(', ') });
  const range = i.floorFrom ? (i.floorFrom === i.floorTo ? `Tầng ${i.floorFrom}` : `Tầng ${i.floorFrom}–${i.floorTo}`) : 'Mọi tầng';
  return (
    <figure className="hr-img">
      <a href={i.url} target="_blank" rel="noreferrer"><img src={i.thumbUrl} alt={i.title ?? ''} loading="lazy" /></a>
      {!edit ? (
        <figcaption>
          <b>{i.title || (i.kind === 'floor' ? 'Mặt bằng' : 'Layout')}</b>
          <small>{range}{i.kind === 'layout' ? ` · trục ${i.axes.join(', ')}` : ''}</small>
          {i.kind === 'floor' && (i.placement
            ? <small className="hr-img-ok">📍 Đã đặt trên bản đồ · hiện trên sàn 3D</small>
            : <small className="hr-img-warn">⚠ Chưa đặt trên bản đồ · chưa hiện trên sàn 3D</small>)}
          {canEdit && i.kind === 'floor' && <button className="btn small" onClick={() => onPlace(i.id)}>{i.placement ? '📍 Chỉnh vị trí trên bản đồ' : '📍 Đặt trên bản đồ'}</button>}
          {canEdit && (
            <span className="row" style={{ gap: 6 }}>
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
    </figure>
  );
}
