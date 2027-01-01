'use client';

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import maplibregl, { type GeoJSONSource, type Map as MlMap } from 'maplibre-gl';
import { LocateControl } from '@/lib/locate';
import { HighriseLayer, placementPoint, siteFeatures, type FloorPlan } from '@/lib/highrise3d';
import type { HighriseBuilding, HighriseBuildingDetail, HighriseImage, HighriseUnit } from '@/shared/types';
import { axisRings, bedroomsOf, buildingSlug, floorPlansFor, highriseHref, layoutsFor, projectSlug, SALE_STATUS_LABEL, unitSlug } from '@/shared/types';
import { baseStyle, applyBasemap, type Basemap } from '@/lib/imagery';
import { geometryBBox } from '@/lib/property';
import { axesOf, floorName, fmtM2, fmtUnitPrice, UNIT_STATUS_COLOR } from '@/lib/highrise';
import { SocialLinksBar } from '@/components/Social';
import { ConsultCard } from '@/components/ConsultCard';
import { AgentBox } from '@/components/AgentContact';
import NavDial from '@/components/NavDial';
import { useBottomSheet } from '@/components/useBottomSheet';

const Unit3DDialog = lazy(() => import('@/components/Unit3DViewer'));

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';
const EMPTY = { type: 'FeatureCollection', features: [] } as const;
type ListData = { projects: { id: string; name: string }[]; buildings: HighriseBuilding[] };

const heightOf = (b: Pick<HighriseBuilding, 'floors' | 'floorHeight'>) => b.floors * b.floorHeight;
const shortName = (b: HighriseBuilding) => b.name.replace(/^Tòa\s+/i, '');
/** Nhãn ngắn trong cụm: cụm "B2.1 HH03", tòa "HH03A" → "A". */
function chipName(b: HighriseBuilding, block: string | null) {
  const s = shortName(b);
  const t = block?.split(' ').pop();
  return t && s.startsWith(t) && s.length > t.length ? s.slice(t.length).replace(/^[-. ]/, '') : s;
}

/** floor = ALL: xem danh sách căn cả tòa (mặc định khi bấm vào tòa); chọn tầng sau mới lọc. */
const ALL = 0;

/**
 * Ảnh mặt bằng / layout trong bảng: bản nhỏ (480 px) cho màn thường, bản gốc cho màn nét (điện thoại 2–3×)
 * – trình duyệt tự chọn theo độ phân giải màn hình.
 */
function sharp(i: HighriseImage) {
  const w = i.width ?? 0;
  return {
    src: i.thumbUrl,
    srcSet: w > 480 ? `${i.thumbUrl} 480w, ${i.url} ${w}w` : undefined,
    sizes: '(max-width: 900px) 100vw, 360px',
  };
}

/** Xem cả tòa: tầng cao nhất có ảnh mặt bằng (ưu tiên ảnh đã đặt lên khối 3D) → hiện mặt bằng + cắt khối 3D ở đó như khi chọn tầng. */
function overviewFloor(d: HighriseBuildingDetail): number | null {
  for (const placed of [true, false]) {
    for (let f = d.floors; f >= 1; f--) {
      if (floorPlansFor(d.images, f).some((i) => !placed || (i.placement && i.width && i.height))) return f;
    }
  }
  return null;
}

function setUrl(path: string) {
  if (path !== window.location.pathname + window.location.search) window.history.replaceState(null, '', path);
}

/** Link đang mở → tòa / tầng / căn cần chọn: /cao-tang/<dự-án>/<tòa>[/<căn>][?tang=…]; link cũ ?toa=<id>&tang=…&can=<mã căn> vẫn đọc được. */
function readLink(buildings: HighriseBuilding[]) {
  const q = new URLSearchParams(window.location.search);
  const [proj, bslug, uslug] = window.location.pathname.replace(/^\/cao-tang\/?/, '').split('/').map((x) => decodeURIComponent(x).toLowerCase());
  let toa = q.get('toa');
  if (!toa && proj && bslug) {
    toa = buildings.find((b) => buildingSlug(b) === bslug && projectSlug({ name: b.projectName, id: b.projectId }) === proj)?.id
      ?? buildings.find((b) => buildingSlug(b) === bslug)?.id ?? null;
  }
  return { toa, tang: q.get('tang'), can: q.get('can'), unit: uslug || null };
}

/** Trang Cao tầng: khối chung cư 3D trên bản đồ → chọn tòa → chọn tầng → mặt bằng + danh sách căn → chi tiết căn. */
export default function HighrisePage() {
  const [data, setData] = useState<ListData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selId, setSelId] = useState<string | null>(null);
  const [detail, setDetail] = useState<HighriseBuildingDetail | null>(null);
  const [floor, setFloor] = useState<number | null>(null);
  const [unitId, setUnitId] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState('');
  const [onlyAvail, setOnlyAvail] = useState(false);
  const [matrix, setMatrix] = useState(false);
  const [zoomImg, setZoomImg] = useState<HighriseImage | null>(null);
  const [basemap, setBasemap] = useState<Basemap>('satellite');
  // Điện thoại: bảng dưới kéo lên/xuống như trang chủ (thu nhỏ → nửa → toàn màn hình)
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 900px)');
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const mainRef = useRef<HTMLDivElement>(null);
  // Máy tính: nút Thu gọn ẩn bảng bên trái (giống trang dự án)
  const [panelHidden, setPanelHidden] = useState(false);
  const [unitSnap, setUnitSnap] = useState('full');
  const hidePanel = panelHidden && !narrow;
  const panelRef = useRef<HTMLElement>(null);
  const sheet = useBottomSheet(narrow, mainRef, panelRef);
  const openSheet = sheet.setSnap;
  const initial = useRef<{ toa: string | null; tang: string | null; can: string | null; unit: string | null } | null>(null);

  // Đọc tham số link (?toa=…&tang=…&can=…) và tải danh sách tòa
  useEffect(() => {
    fetch(`${API}/highrise`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Lỗi ${r.status}`))))
      .then((d: ListData) => {
        initial.current = readLink(d.buildings);
        setData(d);
        const want = initial.current?.toa;
        if (want && d.buildings.some((b) => b.id === want)) setSelId(want);
        else initial.current = null; // /cao-tang hoặc tòa không còn → danh sách tòa
      })
      .catch(() => setError('Không tải được dữ liệu cao tầng. Vui lòng tải lại trang.'));
  }, []);

  // Tải chi tiết tòa đang chọn
  useEffect(() => {
    if (!selId) { setDetail(null); setFloor(null); setUnitId(null); return; }
    let stop = false;
    fetch(`${API}/highrise/buildings/${selId}`).then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then((d: HighriseBuildingDetail) => {
        if (stop) return;
        setDetail(d);
        const init = initial.current;
        let f = ALL;
        let uid: string | null = null;
        if (init && init.toa === d.id) {
          const u = init.unit ? d.units.find((x) => unitSlug(x) === init.unit)
            : init.can ? d.units.find((x) => x.code.toLowerCase() === init.can!.toLowerCase()) : undefined;
          if (u) { f = u.floor; uid = u.id; } else if (init.tang && Number(init.tang) >= 1 && Number(init.tang) <= d.floors) f = Number(init.tang);
          initial.current = null;
        }
        setFloor(f);
        setUnitId(uid);
      })
      .catch(() => !stop && setError('Không tải được thông tin tòa nhà.'));
    return () => { stop = true; };
  }, [selId]);

  const unit = detail?.units.find((u) => u.id === unitId) ?? null;
  useEffect(() => {
    if (!data) return;
    if (initial.current) return; // chưa đọc xong link đang mở (đợi tải tòa)
    const b = data.buildings.find((x) => x.id === selId);
    setUrl(b ? highriseHref(b, { floor, unit }) : '/cao-tang');
  }, [data, selId, floor, unit]);

  const selectBuilding = useCallback((id: string | null) => {
    setSelId(id); setUnitId(null); setMatrix(false); setTypeFilter(''); setOnlyAvail(false);
    if (id) { openSheet('half'); setPanelHidden(false); }
  }, [openSheet]);

  const buildings = data?.buildings ?? [];
  // Ảnh mặt bằng của tầng đang xem đã được đặt vị trí trong quản trị → phủ lên mặt sàn trong khối 3D
  // Tầng cắt trên khối 3D: tầng đang chọn → tầng của căn đang xem → (cả tòa) tầng có mặt bằng cao nhất
  const overview = useMemo(() => (detail && detail.id === selId ? overviewFloor(detail) : null), [detail, selId]);
  const shownFloor = floor || unit?.floor || (floor === ALL ? overview : null) || null;
  const floorPlan = useMemo<FloorPlan | null>(() => {
    const f = shownFloor;
    if (!detail || detail.id !== selId || !f) return null;
    const img = floorPlansFor(detail.images, f).find((i) => i.placement && i.width && i.height);
    return img ? { url: img.url, placement: img.placement!, aspect: img.height! / img.width! } : null;
  }, [detail, selId, shownFloor]);
  // Viền nhấp nháy trên mặt sàn 3D (ranh căn vẽ trong quản trị trên ảnh mặt bằng):
  // đang xem một căn → căn đó; đang chọn một tầng → mọi căn đang chào bán trong danh sách của tầng
  const unitMarks = useMemo<UnitMarks | null>(() => {
    if (!detail || detail.id !== selId || !shownFloor) return null;
    const f = shownFloor;
    const list = unit ? (unit.floor === f ? [unit] : [])
      : floor && floor !== ALL ? detail.units.filter((u) => u.floor === f && u.saleStatus === 'available' && (!typeFilter || u.unitType === typeFilter)) : [];
    const plans = floorPlansFor(detail.images, f).filter((i) => i.placement && i.width && i.height);
    const rings: [number, number][][] = []; const labels: string[] = [];
    for (const u of list) {
      const img = plans.find((i) => axisRings(i.axisPoints)[u.axis]);
      if (!img) continue;
      const k = img.height! / img.width!;
      rings.push(axisRings(img.axisPoints)[u.axis].map((p) => placementPoint(img.placement!, k, p)));
      labels.push(u.code);
    }
    return rings.length ? { z: f * detail.floorHeight + 0.05, rings, labels } : null;
  }, [unit, detail, selId, shownFloor, floor, typeFilter]);
  const sel = buildings.find((b) => b.id === selId) ?? null;
  // Đang chọn một tầng và/hoặc lọc loại căn: nhãn tòa trên bản đồ đếm căn còn bán theo đúng lựa chọn đó (thay vì cả tòa)
  const floorAvail = useMemo<FloorAvail | null>(() => {
    const oneFloor = !!floor && floor !== ALL;
    if (!detail || detail.id !== selId || (!oneFloor && !typeFilter)) return null;
    const us = detail.units.filter((u) => (!oneFloor || u.floor === floor) && (!typeFilter || u.unitType === typeFilter));
    const name = [oneFloor ? floorName(floor!, detail.podiumFloors) : '', typeFilter].filter(Boolean).join(' · ');
    return { id: detail.id, name, n: us.filter((u) => u.saleStatus === 'available').length, total: us.length };
  }, [detail, selId, floor, typeFilter]);

  return (
    <div className="app hr-app">
      <header className="topbar">
        <a href="/" className="logo" title="Về trang chủ"><img src="/logo.png" alt="CUDA Home Land" width={161} height={40} /></a>
        <a href="/" className="hr-top-first">Bản đồ dự án</a>
        <a href="/cao-tang" className="tb-next" aria-current="page">Cao tầng</a>
        <a href="/tin-tuc" className="tb-next">Tin tức</a>
        <a href="/tai-lieu" className="tb-next">Kho tài liệu</a>
        <a href="/lien-he" className="tb-next">Liên hệ</a>
        <SocialLinksBar className="tb-social" />
      </header>

      <div ref={mainRef} className={`hr-main${narrow ? ` has-sheet sheet-${sheet.snap}` : ''}${narrow && unit && detail ? ' unit-open' : ''}${hidePanel ? ' panel-hidden' : ''}`}>
        <HighriseMap buildings={buildings} sel={sel} hideLabels={!!(unit && detail)} marks={unitMarks} floorAvail={floorAvail} frame={`${!!(unit && detail)}|${hidePanel}|${narrow && unit ? unitSnap : ''}`} floor={shownFloor} plan={floorPlan} basemap={basemap} onSelect={selectBuilding}
          onFloor={(f) => { setFloor(f); setUnitId(null); setPanelHidden(false); if (sheet.snap === 'peek') openSheet('half'); }}
          floorTip={(f) => { const n = detail?.units.filter((u) => u.floor === f && u.saleStatus === 'available').length ?? 0; return `${detail ? floorName(f, detail.podiumFloors) : `Tầng ${f}`}${n ? ` · còn ${n} căn` : ''} – bấm để xem`; }} />

        <div className="hr-basemap" role="group" aria-label="Nền bản đồ">
          <button className={basemap === 'satellite' ? 'on' : ''} onClick={() => setBasemap('satellite')}>Vệ tinh</button>
          <button className={basemap === 'streets' ? 'on' : ''} onClick={() => setBasemap('streets')}>Bản đồ</button>
        </div>

        {!narrow && (
          <button type="button" className="hr-collapse" onClick={() => setPanelHidden((x) => !x)} aria-expanded={!panelHidden}>
            {panelHidden ? (detail && sel ? `☰ ${detail.name}${floor ? ` · Tầng ${floor}` : ''}` : '☰ Danh sách tòa') : '⟨ Thu gọn'}
          </button>
        )}
        <aside ref={panelRef} className="hr-panel" hidden={hidePanel} aria-label={detail ? `Tòa ${detail.name}` : 'Danh sách tòa'}>
          {narrow && <button type="button" className="sheet-handle" aria-label="Kéo lên để xem thêm, kéo xuống để thu nhỏ" onClick={sheet.toggle}><span /></button>}
          {narrow && sheet.snap === 'peek' && (
            <button type="button" className="hr-peek" onClick={() => openSheet('half')}>
              <b>{detail && sel ? `${detail.name}${floor ? ` · Tầng ${floor}` : ''}` : 'Danh sách tòa'}</b><small>▴ Xem căn</small>
            </button>
          )}
          {(
            <div className="hr-panel-body">
              {error && <p className="alert error">{error}</p>}
              {!data && !error && <p className="muted">Đang tải…</p>}
              {data && !sel && <BuildingList data={data} onSelect={selectBuilding} />}
              {sel && !detail && <p className="muted">Đang tải {sel.name}…</p>}
              {sel && detail && detail.id === sel.id && floor !== null && (
                <FloorPanel d={detail} floor={floor} setFloor={(f) => { setFloor(f); setUnitId(null); }} unitId={unitId} setUnit={setUnitId}
                  typeFilter={typeFilter} setTypeFilter={setTypeFilter} onlyAvail={onlyAvail} setOnlyAvail={setOnlyAvail}
                  onBack={() => selectBuilding(null)} onMatrix={() => setMatrix(true)} onZoom={setZoomImg} />
              )}
            </div>
          )}
        </aside>

        {unit && detail && <UnitPanel key={unit.id} d={detail} u={unit} sheetIn={narrow ? mainRef : null} onSnap={setUnitSnap} onClose={() => { setUnitId(null); if (narrow) openSheet('half'); }} onZoom={setZoomImg} />}
      </div>

      {matrix && detail && <MatrixDialog d={detail} onClose={() => setMatrix(false)} onPick={(u) => { setFloor(u.floor); setUnitId(u.id); setMatrix(false); }} />}
      {zoomImg && <ImageViewer img={zoomImg} onClose={() => setZoomImg(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- Bản đồ 3D

/** Các căn cần tô viền trên mặt sàn 3D (ranh căn quản trị đã vẽ), ở cao độ mặt sàn tầng cắt */
type UnitMarks = { z: number; rings: [number, number][][]; labels: string[] };
/** Số căn còn bán theo tầng / loại căn đang chọn (để nhãn tòa trên bản đồ hiện đúng lựa chọn) */
type FloorAvail = { id: string; name: string; n: number; total: number };

function HighriseMap({ buildings, sel, hideLabels, marks, floorAvail, frame, floor, plan, basemap, onSelect, onFloor, floorTip }: {
  buildings: HighriseBuilding[]; sel: HighriseBuilding | null; hideLabels: boolean; marks: UnitMarks | null; floorAvail: FloorAvail | null; frame: string; floor: number | null; plan: FloorPlan | null; basemap: Basemap; onSelect: (id: string) => void;
  onFloor: (f: number) => void; floorTip: (f: number) => string;
}) {
  const selRef = useRef<string | null>(null);
  selRef.current = sel?.id ?? null;
  const onFloorRef = useRef(onFloor);
  onFloorRef.current = onFloor;
  const floorTipRef = useRef(floorTip);
  floorTipRef.current = floorTip;
  const tipRef = useRef<HTMLDivElement>(null);
  const [bearing, setBearing] = useState(-20);
  const [mode, setMode] = useState<'2d' | '3d' | '360'>('3d');
  const ref = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MlMap | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  const layer = useRef<HighriseLayer | null>(null);

  useEffect(() => {
    if (!ref.current) return;
    const m = new maplibregl.Map({
      container: ref.current, style: baseStyle('satellite'), center: [105.78, 20.95], zoom: 14, pitch: 55, bearing: -20, maxPitch: 75,
      attributionControl: { compact: true }, canvasContextAttributes: { antialias: true },
    });
    // Giống trang chủ: phóng to/thu nhỏ, nút định vị; hướng + 2D/3D do vòng điều hướng góc phải dưới
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    m.addControl(new LocateControl(), 'top-right');
    // Điện thoại: dòng ghi nguồn bản đồ thu về nút ⓘ (giống trang chủ); người dùng tự bấm ⓘ mở thì để yên
    let attribUserOpened = false;
    const collapseAttrib = () => {
      if (attribUserOpened || !window.matchMedia('(max-width: 900px)').matches) return;
      const el = ref.current?.querySelector('.maplibregl-ctrl-attrib.maplibregl-compact-show');
      if (el) { el.classList.remove('maplibregl-compact-show'); el.removeAttribute('open'); }
    };
    ref.current.addEventListener('click', (e) => { if ((e.target as Element | null)?.closest?.('.maplibregl-ctrl-attrib-button')) attribUserOpened = true; }, true);
    // MapLibre tự mở lại dòng ghi nguồn khi nguồn ảnh nạp xong / đổi kích thước → thu lại ngay sau đó
    const collapseSoon = () => setTimeout(collapseAttrib, 0);
    for (const ev of ['styledata', 'sourcedata', 'resize', 'idle'] as const) m.on(ev, collapseSoon);
    m.on('click', () => { attribUserOpened = false; collapseAttrib(); });
    // Bản đồ đứng yên (không bay/xoay) → data-idle, dùng cho kiểm thử tự động
    m.on('movestart', () => { delete ref.current?.dataset.idle; });
    m.on('idle', () => { if (ref.current) ref.current.dataset.idle = '1'; });
    const syncBearing = () => setBearing(m.getBearing());
    m.on('rotate', syncBearing);
    m.on('pitchend', () => setMode((x) => (x === '360' ? x : m.getPitch() < 5 ? '2d' : '3d')));
    // Người dùng kéo / cuộn / chạm → dừng tự xoay
    for (const ev of ['dragstart', 'wheel', 'touchstart'] as const) m.on(ev, () => setMode((x) => (x === '360' ? '3d' : x)));
    m.on('load', () => {
      // Lô đất quanh tòa: nền đường nội bộ, thảm cỏ, vỉa hè sát chân tòa
      m.addSource('hr-site', { type: 'geojson', data: EMPTY as never });
      m.addLayer({ id: 'hr-site', type: 'fill', source: 'hr-site', paint: {
        'fill-color': ['match', ['get', 'kind'], 'pave', '#3d434b', 'lawn', '#4f8f3a', '#d9d3c7'], 'fill-opacity': 0.95,
      } });
      // Khối vô hình chỉ để bấm / rê chuột chọn tòa (hình 3D do lớp three.js vẽ)
      m.addSource('hr-all', { type: 'geojson', data: EMPTY as never, promoteId: 'id' });
      m.addLayer({ id: 'hr-all', type: 'fill-extrusion', source: 'hr-all', paint: { 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-opacity': 0 } });
      const l = new HighriseLayer();
      m.addLayer(l);
      layer.current = l;
      // Rê chuột / bấm trên khối 3D: tòa khác → sáng cả tòa, bấm để chọn; tòa đang chọn → sáng dải tầng, bấm để xem tầng đó
      const tip = tipRef.current!;
      m.on('mousemove', (e) => {
        if (e.originalEvent.buttons) return;
        const h = l.pick(e.point.x, e.point.y);
        const onSel = !!h && h.id === selRef.current;
        l.setHover(h && !onSel ? h.id : null);
        l.setHoverFloor(onSel ? h!.id : null, onSel ? h!.floor : null);
        m.getCanvas().style.cursor = h ? 'pointer' : '';
        if (onSel) { tip.textContent = floorTipRef.current(h!.floor); tip.style.transform = `translate(${e.point.x + 14}px, ${e.point.y + 10}px)`; tip.hidden = false; }
        else tip.hidden = true;
      });
      m.getCanvas().addEventListener('mouseleave', () => { l.setHover(null); l.setHoverFloor(null, null); tip.hidden = true; });
      m.on('click', (e) => {
        const h = l.pick(e.point.x, e.point.y);
        if (!h) return;
        if (h.id === selRef.current) onFloorRef.current(h.floor);
        else onSelectRef.current(h.id);
      });
      setMap(m);
    });
    return () => { layer.current = null; m.remove(); setMap(null); };
  }, []);

  useEffect(() => { if (map) applyBasemap(map, basemap); }, [map, basemap]);

  // Khối nhà 3D, lô đất, nhãn cụm tòa (nhãn đặt trên đỉnh tòa, do lớp 3D tính vị trí mỗi khung hình)
  const fitted = useRef(false);
  const marksRef = useRef<SVGSVGElement>(null);
  const marksKey = marks ? `${marks.z}|${marks.rings.map((r) => r.join(';')).join('|')}` : '';
  useEffect(() => {
    if (!map) return;
    layer.current?.setMarks(marks && marksRef.current ? { svg: marksRef.current, z: marks.z, rings: marks.rings } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, marksKey]);
  const labelsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!map) return;
    const withShape = buildings.filter((b) => b.footprint);
    (map.getSource('hr-all') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: withShape.map((b) => ({ type: 'Feature', id: b.id, properties: { id: b.id, h: heightOf(b) + 4 }, geometry: b.footprint as never })),
    } as never);
    (map.getSource('hr-site') as GeoJSONSource).setData(siteFeatures(withShape) as never);
    layer.current?.update(withShape, sel?.id ?? null, floor, plan);

    const box = labelsRef.current!;
    box.replaceChildren();
    const labels: { el: HTMLElement; lngLat: [number, number]; z: number }[] = [];
    const groups = new Map<string, HighriseBuilding[]>();
    for (const b of withShape) {
      const k = b.block || b.id;
      groups.set(k, [...(groups.get(k) ?? []), b]);
    }
    for (const [k, list] of groups) {
      const boxes = list.map((b) => geometryBBox(b.footprint)!).filter(Boolean);
      const c: [number, number] = [(Math.min(...boxes.map((x) => x[0])) + Math.max(...boxes.map((x) => x[2]))) / 2, (Math.min(...boxes.map((x) => x[1])) + Math.max(...boxes.map((x) => x[3]))) / 2];
      const el = document.createElement('div');
      el.className = 'hr-label';
      const head = document.createElement('div');
      head.className = 'hr-label-head';
      head.textContent = list.length > 1 || list[0].block ? (list[0].block ?? k) : list[0].name;
      if (list.length > 1) { const n = document.createElement('small'); n.textContent = ` ${list.length} tòa`; head.appendChild(n); }
      el.appendChild(head);
      const chips = document.createElement('div');
      chips.className = 'hr-label-chips';
      const fa = (b: HighriseBuilding) => (floorAvail && floorAvail.id === b.id ? floorAvail : null);
      // tòa lẻ chưa có căn đang bán: chỉ hiện tên tòa (bấm tên để mở), không hiện "Còn 0 căn"
      if (list.length === 1 && !list[0].availableCount && !fa(list[0])) {
        const b = list[0];
        head.classList.add('click');
        head.setAttribute('role', 'button');
        head.title = `${b.name} · ${b.unitCount} căn`;
        if (b.id === sel?.id) head.classList.add('on');
        head.onclick = (e) => { e.stopPropagation(); onSelectRef.current(b.id); };
      }
      for (const b of list.length === 1 && !list[0].availableCount && !fa(list[0]) ? [] : list) {
        const btn = document.createElement('button');
        btn.type = 'button';
        const t = fa(b);
        // đang chọn một tầng của tòa này → đếm theo tầng
        const count = t ? `${t.name} · ${t.n ? `còn ${t.n} căn` : 'hết căn'}` : `Còn ${b.availableCount} căn`;
        btn.textContent = list.length > 1 ? (t ? `${chipName(b, list[0].block)} · ${t.name}: còn ${t.n}` : chipName(b, list[0].block)) : count;
        btn.title = t ? `${b.name} · ${t.name}: còn ${t.n}/${t.total} căn` : `${b.name} · còn ${b.availableCount}/${b.unitCount} căn`;
        if (b.id === sel?.id) btn.className = 'on';
        btn.onclick = (e) => { e.stopPropagation(); onSelectRef.current(b.id); };
        chips.appendChild(btn);
      }
      el.appendChild(chips);
      box.appendChild(el);
      labels.push({ el, lngLat: c, z: Math.max(...list.map(heightOf)) + 8 });
    }
    layer.current?.setLabels(labels);

    if (!fitted.current && withShape.length && !sel) {
      const boxes = withShape.map((b) => geometryBBox(b.footprint)!);
      map.fitBounds([[Math.min(...boxes.map((x) => x[0])), Math.min(...boxes.map((x) => x[1]))], [Math.max(...boxes.map((x) => x[2])), Math.max(...boxes.map((x) => x[3]))]],
        { padding: { top: 140, bottom: 80, left: window.innerWidth > 900 && !document.querySelector('.hr-main.panel-hidden') ? 420 : 40, right: 60 }, maxZoom: 17.5, pitch: 55, bearing: -20, duration: 0 });
      fitted.current = true;
    }
  }, [map, buildings, sel, floor, plan, floorAvail]);

  // Bay tới tòa khi chọn; máy tính: đặt tòa vào giữa khoảng trống giữa bảng trái và khung căn bên phải
  const lastSel = useRef<string | null>(null);
  useEffect(() => {
    if (!map || !sel?.footprint) return;
    const b = geometryBBox(sel.footprint)!;
    const wide = window.innerWidth > 900;
    const first = lastSel.current !== sel.id;
    if (!wide && !first) {
      // điện thoại: kéo khung căn / đóng căn → bản đồ đổi cao, canh lại tòa sau khi co giãn xong
      const t = setTimeout(() => {
        const h = map.getContainer().clientHeight;
        const pad = h < 260 ? 16 : 50;
        map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: { top: pad + 20, bottom: pad, left: 40, right: 40 }, maxZoom: 18, bearing: map.getBearing(), pitch: map.getPitch(), duration: 600 });
      }, 320);
      return () => clearTimeout(t);
    }
    let padding = { top: 70, bottom: 40, left: 40, right: 40 };
    if (wide) {
      const m = map.getContainer().getBoundingClientRect();
      const left = document.querySelector('.hr-panel:not([hidden])')?.getBoundingClientRect();
      const right = document.querySelector('.hr-unit-panel')?.getBoundingClientRect();
      padding = {
        top: 160, bottom: 140,
        left: (left && left.width ? Math.max(0, left.right - m.left) : 0) + 110,
        right: (right ? Math.max(0, m.right - right.left) : 60) + 110,
      };
      // khoảng giữa quá hẹp → bớt lề cho vừa
      const spare = m.width - padding.left - padding.right;
      if (spare < 160) { padding.left -= (160 - spare) / 2; padding.right -= (160 - spare) / 2; }
    }
    lastSel.current = sel.id;
    map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding, maxZoom: 18, pitch: first ? 60 : map.getPitch(), bearing: map.getBearing(), duration: first ? 1200 : 700 });
    // vị trí tòa trên màn hình sau khi bay xong (kiểm thử tự động đọc)
    map.once('moveend', () => {
      const p = map.project([(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]);
      map.getContainer().dataset.selX = String(Math.round(p.x + map.getContainer().getBoundingClientRect().left));
    });
  }, [map, sel?.id, frame]); // eslint-disable-line react-hooks/exhaustive-deps

  // 360°: tự xoay quanh tòa đang xem (hoặc tâm bản đồ)
  useEffect(() => {
    if (!map || mode !== '360') return;
    if (map.getPitch() < 30) map.easeTo({ pitch: 60, duration: 500 });
    let raf = 0; let last = performance.now();
    const tick = (t: number) => {
      const dt = Math.min(64, t - last); last = t;
      if (!map.isEasing()) map.setBearing(map.getBearing() + dt * 0.012);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [map, mode]);

  const faceDirection = (deg: number) => {
    if (!map) return;
    setMode((x) => (x === '360' ? '3d' : x));
    const cur = map.getBearing();
    map.easeTo({ bearing: cur + ((((deg - cur) % 360) + 540) % 360) - 180, duration: 700 });
  };
  const switchMode = (m: '2d' | '3d' | '360') => {
    setMode(m);
    if (!map) return;
    if (m === '2d') map.easeTo({ pitch: 0, duration: 600 });
    else if (m === '3d') map.easeTo({ pitch: 60, duration: 600 });
  };

  return (
    <>
      <div ref={ref} className="hr-map" />
      <NavDial bearing={bearing} mode={mode} onFace={faceDirection} onMode={switchMode}
        modeTitle="Đang xem 2D – bấm để xem khối nhà 3D" panoTitle={mode === '360' ? 'Dừng tự xoay' : 'Tự xoay 360° quanh tòa'} />
      {/* đang xem một căn: ẩn nhãn tòa (tên + "Còn N căn") cho khỏi che mô hình */}
      <div ref={labelsRef} className="hr-labels" hidden={hideLabels} />
      <div className="hr-labels hr-pin-box">
        <svg ref={marksRef} className="hr-pin-ring" style={marks ? undefined : { display: 'none' }} role="img" aria-label={marks ? `Vị trí căn ${marks.labels.join(', ')}` : undefined}>
          {marks?.rings.map((_, i) => <g key={`${marksKey}-${i}`}><polygon className="case" /><polygon /></g>)}
        </svg>
      </div>
      <div ref={tipRef} className="hr-floor-tip" hidden />
    </>
  );
}

// ---------------------------------------------------------------- Danh sách tòa

function BuildingList({ data, onSelect }: { data: ListData; onSelect: (id: string) => void }) {
  if (!data.buildings.length) {
    return (
      <div className="hr-empty">
        <h1>Căn hộ cao tầng</h1>
        <p>Các tòa chung cư đang được cập nhật. Vui lòng quay lại sau hoặc liên hệ để nhận bảng hàng mới nhất.</p>
        <a className="btn primary" href="/lien-he">Liên hệ tư vấn</a>
      </div>
    );
  }
  return (
    <div className="hr-list">
      <h1>Căn hộ cao tầng</h1>
      <p className="muted small">Bấm vào tòa trên bản đồ hoặc trong danh sách → chọn tầng → chọn căn để xem mặt bằng, diện tích, giá.</p>
      {data.projects.map((p) => (
        <section key={p.id}>
          <h2>{p.name}</h2>
          {data.buildings.filter((b) => b.projectId === p.id).map((b) => (
            <button key={b.id} type="button" className="hr-bcard" onClick={() => onSelect(b.id)}>
              <span className="hr-bcard-ico" aria-hidden>🏢</span>
              <span className="hr-bcard-text">
                <b>{b.name}</b>
                <small>{b.floors} tầng{b.block ? ` · ${b.block}` : ''}</small>
              </span>
              <span className="hr-bcard-stat">
                <b>Còn {b.availableCount}</b><small>/{b.unitCount} căn</small>
                {b.priceFrom ? <em>từ {fmtUnitPrice(b.priceFrom)}</em> : null}
              </span>
            </button>
          ))}
        </section>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Tầng: mặt bằng + danh sách căn

function FloorPanel({ d, floor, setFloor, unitId, setUnit, typeFilter, setTypeFilter, onlyAvail, setOnlyAvail, onBack, onMatrix, onZoom }: {
  d: HighriseBuildingDetail; floor: number; setFloor: (f: number) => void; unitId: string | null; setUnit: (id: string) => void;
  typeFilter: string; setTypeFilter: (t: string) => void; onlyAvail: boolean; setOnlyAvail: (b: boolean) => void;
  onBack: () => void; onMatrix: () => void; onZoom: (i: HighriseImage) => void;
}) {
  const floors = useMemo(() => Array.from({ length: d.floors }, (_, i) => d.floors - i), [d.floors]);
  const all = floor === ALL;
  const onFloor = d.units.filter((u) => all || u.floor === floor).sort((a, b) => b.floor - a.floor || a.axis.localeCompare(b.axis, 'vi', { numeric: true }));
  const types = [...new Set(onFloor.map((u) => u.unitType).filter(Boolean) as string[])].sort((a, b) => (bedroomsOf(a) ?? 9) - (bedroomsOf(b) ?? 9) || a.localeCompare(b));
  const shown = onFloor.filter((u) => (!typeFilter || u.unitType === typeFilter) && (!onlyAvail || u.saleStatus === 'available'));
  const avail = onFloor.filter((u) => u.saleStatus === 'available').length;
  const typed = typeFilter ? onFloor.filter((u) => u.unitType === typeFilter) : onFloor;
  const ov = all ? overviewFloor(d) : null;
  // Đang xem một căn: mặt bằng tầng của căn đó, ưu tiên ảnh đã chấm vị trí trục căn → đánh dấu căn trên ảnh
  const cur = unitId ? d.units.find((u) => u.id === unitId) ?? null : null;
  const curPlans = cur ? floorPlansFor(d.images, cur.floor) : [];
  const plan = (cur && (curPlans.find((i) => axisRings(i.axisPoints)[cur.axis]) ?? curPlans[0])) || floorPlansFor(d.images, all ? ov ?? 0 : floor)[0];
  // ranh cần tô trên ảnh: căn đang xem, hoặc (đang chọn một tầng) mọi căn đang chào bán trong danh sách
  const planRings = plan ? axisRings(plan.axisPoints) : {};
  const marked = cur ? [cur] : all ? [] : shown.filter((u) => u.saleStatus === 'available');
  const marks = marked.filter((u) => planRings[u.axis]).map((u) => ({ code: u.code, pts: planRings[u.axis].map((p) => p.join(',')).join(' ') }));
  const allAvail = d.units.filter((u) => u.saleStatus === 'available').length;
  // Cả tòa: ▼ xuống tầng trên cùng, ▲ lên tầng 1 (bắt đầu lọc theo tầng)
  const step = (k: number) => { const f = all ? (k > 0 ? 1 : d.floors) : floor + k; if (f >= 1 && f <= d.floors) setFloor(f); };

  return (
    <div className="hr-floor">
      <div className="hr-crumb">
        <button type="button" className="link" onClick={onBack}>← Các tòa</button>
        <span className="muted">{d.projectName}</span>
      </div>
      <h1 className="hr-bname">{d.name} <small>{d.floors} tầng · {d.unitCount} căn</small></h1>

      <div className="hr-floor-nav">
        <button type="button" onClick={() => step(-1)} disabled={!all && floor <= 1} aria-label="Xuống tầng dưới">▼</button>
        <select value={floor} onChange={(e) => setFloor(Number(e.target.value))} aria-label="Chọn tầng">
          <option value={ALL}>Cả tòa{allAvail ? ` · còn ${allAvail}` : ''}</option>
          {floors.map((f) => {
            const n = d.units.filter((u) => u.floor === f && u.saleStatus === 'available').length;
            return <option key={f} value={f}>{floorName(f, d.podiumFloors)}{n ? ` · còn ${n}` : ''}</option>;
          })}
        </select>
        <button type="button" onClick={() => step(1)} disabled={!all && floor >= d.floors} aria-label="Lên tầng trên">▲</button>
        <button type="button" className="hr-matrix-btn" onClick={onMatrix} title="Bảng hàng cả tòa">▦ Bảng hàng</button>
      </div>

      {plan && (
        <button type="button" className="hr-plan" onClick={() => onZoom(plan)} title="Bấm để xem lớn">
          <span className="hr-plan-fig" style={plan.width && plan.height ? { aspectRatio: `${plan.width} / ${plan.height}`, width: `min(100%, ${Math.round((260 * plan.width) / plan.height)}px)` } : undefined}>
            <img {...sharp(plan)} alt={plan.title ?? `Mặt bằng tầng ${floor}`} loading="lazy" />
            {marks.length > 0 && (
              <svg className="hr-plan-ring" viewBox="0 0 1 1" preserveAspectRatio="none" role="img" aria-label={`Vị trí căn ${marks.map((m) => m.code).join(', ')}`}>
                {marks.map((m) => <g key={m.code}><polygon className="case" points={m.pts} /><polygon points={m.pts} /></g>)}
              </svg>
            )}
          </span>
          <span>🔍 {plan.title || 'Mặt bằng tầng'}</span>
        </button>
      )}

      {onFloor.length === 0 ? (
        <p className="muted small">{all ? 'Tòa này chưa có thông tin căn hộ.' : floor <= d.podiumFloors ? 'Tầng đế thương mại – dịch vụ.' : 'Tầng này chưa có thông tin căn hộ.'}</p>
      ) : (
        <>
          <div className="hr-floor-sum"><b>Còn {typeFilter ? `${typed.filter((u) => u.saleStatus === 'available').length} căn ${typeFilter}` : `${avail} căn`}</b> <span className="muted">/ {typed.length} căn{typeFilter ? ` ${typeFilter}` : ''} {all ? 'cả tòa' : `tầng ${floor}`}</span></div>
          <div className="hr-chips" role="group" aria-label="Lọc loại căn">
            <button type="button" className={!typeFilter ? 'on' : ''} onClick={() => setTypeFilter('')}>Tất cả</button>
            {types.map((t) => <button key={t} type="button" className={typeFilter === t ? 'on' : ''} onClick={() => setTypeFilter(t)}>{t}</button>)}
            <label className="hr-only"><input type="checkbox" checked={onlyAvail} onChange={(e) => setOnlyAvail(e.target.checked)} /> Đang mở bán</label>
          </div>
          <ul className="hr-units">
            {shown.map((u, i) => (
              <li key={u.id}>
                {all && shown[i - 1]?.floor !== u.floor && (
                  <button type="button" className="hr-units-floor" onClick={() => setFloor(u.floor)} title="Chỉ xem tầng này">{floorName(u.floor, d.podiumFloors)} ›</button>
                )}
                <button type="button" className={`hr-unit${u.id === unitId ? ' on' : ''}${u.saleStatus !== 'available' ? ' off' : ''}`} onClick={() => setUnit(u.id)}>
                  <span className="hr-unit-axis">{u.axis}</span>
                  <span className="hr-unit-main">
                    <b>{u.code} <i style={{ background: UNIT_STATUS_COLOR[u.saleStatus] }} title={SALE_STATUS_LABEL[u.saleStatus]} /></b>
                    <small>{[u.unitType, fmtM2(u.areaGross), u.direction].filter((x) => x && x !== '—').join(' · ')}</small>
                  </span>
                  <span className="hr-unit-price">{u.saleStatus === 'sold' ? 'Đã bán' : fmtUnitPrice(u.price)}</span>
                </button>
              </li>
            ))}
            {shown.length === 0 && <li className="muted small">Không có căn phù hợp bộ lọc.</li>}
          </ul>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Chi tiết căn

function UnitPanel({ d, u, sheetIn, onSnap, onClose, onZoom }: {
  onSnap: (s: string) => void;
  d: HighriseBuildingDetail; u: HighriseUnit; onClose: () => void; onZoom: (i: HighriseImage) => void;
  /** điện thoại: khung căn là tấm kéo lên/xuống trong phần chứa này (đặt --unit-h) */
  sheetIn: React.RefObject<HTMLDivElement | null> | null;
}) {
  const ref = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const noRef = useRef<HTMLDivElement>(null);
  // nấc thu nhỏ = thanh kéo + tiêu đề căn (đo thật, vì mã căn dài có thể xuống dòng)
  const [peek, setPeek] = useState(108);
  useEffect(() => {
    const el = ref.current;
    if (!sheetIn || !el) return;
    const h = (el.querySelector('.sheet-handle') as HTMLElement | null)?.offsetHeight ?? 0;
    setPeek(h + (el.querySelector('header') as HTMLElement).offsetHeight);
  }, [sheetIn, u.id]);
  const us = useBottomSheet(!!sheetIn, sheetIn ?? noRef, ref, { varName: '--unit-h', peek, half: 0.42, full: 0.8, initial: 'full', scroller: bodyRef });
  useEffect(() => { onSnap(us.snap); }, [us.snap]); // eslint-disable-line react-hooks/exhaustive-deps
  const layouts = layoutsFor(d.images, u);
  const model = layouts.find((i) => i.model3d);
  const [show3d, setShow3d] = useState(false);
  // đơn giá = tổng giá ÷ DT tim tường
  const perM2 = u.price && u.areaGross ? u.price / u.areaGross : null;
  const [copied, setCopied] = useState(false);
  const [agentNote, setAgentNote] = useState<string | null>(null);
  const share = async () => {
    const url = window.location.href;
    try {
      if (navigator.share) await navigator.share({ title: `Căn ${u.code} – ${d.name}`, url });
      else { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    } catch { /* người dùng huỷ */ }
  };
  return (
    <section ref={ref} className={`hr-unit-panel${sheetIn ? ` sheet-${us.snap}` : ''}`} aria-label={`Căn ${u.code}`}>
      {sheetIn && <button type="button" className="sheet-handle" aria-label="Kéo xuống để xem tòa nhà, kéo lên để xem chi tiết căn" onClick={us.toggle}><span /></button>}
      <header>
        <div>
          <h2>{u.code} {u.unitType && <small>{u.unitType}</small>}</h2>
          <p className="muted small">{floorName(u.floor, d.podiumFloors)} · Trục {u.axis} · {d.name}</p>
        </div>
        <button type="button" className="hr-x" onClick={onClose} aria-label="Đóng">✕</button>
      </header>
      <div ref={bodyRef} className="hr-unit-body">
        <div className="hr-price-row">
          <span className="hr-price">{u.saleStatus === 'sold' ? 'Đã bán' : fmtUnitPrice(u.price)}</span>
          <span className="hr-status" style={{ background: UNIT_STATUS_COLOR[u.saleStatus] }}>{SALE_STATUS_LABEL[u.saleStatus]}</span>
        </div>
        <dl className="hr-facts">
          <div><dt>Loại căn</dt><dd>{u.unitType ?? '—'}</dd></div>
          <div><dt>DT thông thủy</dt><dd>{fmtM2(u.areaNet)}</dd></div>
          <div><dt>DT tim tường</dt><dd>{fmtM2(u.areaGross)}</dd></div>
          <div><dt>Hướng</dt><dd>{u.direction ?? '—'}</dd></div>
          {u.view && <div className="wide"><dt>View</dt><dd>{u.view}</dd></div>}
          {perM2 && <div><dt>Đơn giá</dt><dd>{(perM2 / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} tr/m²</dd></div>}
        </dl>
        {u.agent && <AgentBox agent={u.agent} onNote={setAgentNote} />}
        {agentNote && <p className="muted small" role="status">{agentNote}</p>}
        <div className="hr-share-row">
          <div className="hr-share-btns">
            <button type="button" className="btn small ghost hr-share" onClick={share}>{copied ? '✓ Đã sao chép link' : '🔗 Chia sẻ căn này'}</button>
            {model && <button type="button" className="btn small hr-3d-btn" onClick={() => setShow3d(true)}>🧊 Thiết kế 3D</button>}
          </div>
          <p className="hr-warn" role="note"><b>Lưu ý:</b> Thông tin căn hộ có thể chưa chính xác về vị trí thực tế cần được xác nhận lại trước khi giao dịch.</p>
        </div>
        {layouts.length > 0 && (
          <div className="hr-design-view">
            <h3>Thiết kế chi tiết căn hộ</h3>
            {layouts.map((i) => (
              <button key={i.id} type="button" className="hr-plan big" onClick={() => onZoom(i)}>
                <img {...sharp(i)} alt={i.title ?? `Thiết kế căn ${u.code}`} loading="lazy" />
                <span>🔍 Phóng to</span>
              </button>
            ))}
          </div>
        )}
        {show3d && model?.model3d && (
          <Suspense fallback={null}>
            <Unit3DDialog title={`Thiết kế 3D – căn ${u.code}`} model={model.model3d} imageUrl={model.url} imageSize={model.width && model.height ? [model.width, model.height] : null} doorNo={u.code.trim().split(/\s+/).pop()}
              note="Mô hình minh hoạ dựng từ bản vẽ thiết kế, kích thước gần đúng; nội thất theo bản vẽ trên sàn." onClose={() => setShow3d(false)} />
          </Suspense>
        )}
        <ConsultCard key={u.id} projects={[{ id: d.projectId, name: d.projectName }]} articleTitle={u.code}
          title="Nhận tư vấn căn này" lead={`Để lại SĐT nhận báo giá căn ${u.code}`}
          message={`Quan tâm căn ${u.code} (${d.name}, tầng ${u.floor}, ${u.unitType ?? ''} ${u.areaGross ? `${u.areaGross} m²` : ''}) – từ trang Cao tầng`} />
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- Bảng hàng cả tòa

function MatrixDialog({ d, onClose, onPick }: { d: HighriseBuildingDetail; onClose: () => void; onPick: (u: HighriseUnit) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  const axes = axesOf(d.units);
  const byKey = new Map(d.units.map((u) => [`${u.floor}|${u.axis}`, u]));
  const floors = [...new Set(d.units.map((u) => u.floor))].sort((a, b) => b - a);
  const counts: Record<string, number> = {};
  for (const u of d.units) counts[u.saleStatus] = (counts[u.saleStatus] ?? 0) + 1;
  return (
    <dialog ref={ref} className="hr-matrix-dialog" aria-label={`Bảng hàng ${d.name}`} onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => e.target === ref.current && onClose()}>
      <header>
        <h2>Bảng hàng {d.name}</h2>
        <button type="button" className="hr-x" onClick={onClose} aria-label="Đóng">✕</button>
      </header>
      <div className="hr-legend">
        {Object.entries(counts).map(([s, n]) => <span key={s}><i style={{ background: UNIT_STATUS_COLOR[s] }} />{SALE_STATUS_LABEL[s as HighriseUnit['saleStatus']]} ({n})</span>)}
      </div>
      <div className="hr-matrix-wrap">
        <table className="hr-matrix">
          <thead><tr><th>Tầng</th>{axes.map((a) => <th key={a}>{a}</th>)}</tr></thead>
          <tbody>
            {floors.map((f) => (
              <tr key={f}>
                <th>{f}</th>
                {axes.map((a) => {
                  const u = byKey.get(`${f}|${a}`);
                  return (
                    <td key={a}>
                      {u && (
                        <button type="button" className="hr-cell" style={{ background: UNIT_STATUS_COLOR[u.saleStatus] }} onClick={() => onPick(u)}
                          title={`${u.code} · ${u.unitType ?? ''} · ${fmtM2(u.areaGross)} · ${SALE_STATUS_LABEL[u.saleStatus]}`}>
                          <b>{u.unitType ?? u.axis}</b><small>{u.saleStatus === 'sold' ? 'Đã bán' : u.price ? fmtUnitPrice(u.price) : fmtM2(u.areaGross)}</small>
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
    </dialog>
  );
}

function ImageViewer({ img, onClose }: { img: HighriseImage; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="hr-viewer" aria-label={img.title ?? 'Ảnh'} onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={onClose}>
      <img src={img.url} alt={img.title ?? ''} />
      <p>{img.title} <span className="muted">· Bấm để đóng</span></p>
    </dialog>
  );
}
