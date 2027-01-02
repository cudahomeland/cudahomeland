'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import type {
  BBox, MapLayerConfig, Model3D, Panorama, PanoramaProject, PlanningCategory, ProjectMapConfig, PropertySummary, PublicProject,
} from '@/shared/types';
import { projectHref, propertyHref } from '@/shared/types';
import { useParams } from 'next/navigation';
import { imageTileUrl, sortForRender } from '@/shared/map-core';
import { SocialLinksBar } from '@/components/Social';
import MapView, { LayerLoadStatus, LayerUiState } from '@/components/MapView';
import LayerPanel from '@/components/LayerPanel';
import PropertyPanel from '@/components/PropertyPanel';
import AnalysisPanel from '@/components/AnalysisPanel';
import PlanningMenu from '@/components/PlanningMenu';
import PropertyCard from '@/components/PropertyCard';
import NavDial from '@/components/NavDial';
import { ProjectNews } from '@/components/News';
import { ProjectDocumentsLink } from '@/components/Documents';
import type { Map as MlMap } from 'maplibre-gl';
import type { Basemap } from '@/lib/imagery';
import type { SceneOverlay, ScenePick } from '@/components/scene/Scene3D';
import type { PanoramaDetail } from '@/components/scene/PanoramaViewer';
import { useBottomSheet } from '@/components/useBottomSheet';

// 3D/360 chỉ tải khi người dùng bật chế độ (CesiumJS/Marzipano khá nặng)
const Scene3D = dynamic(() => import('@/components/scene/Scene3D'), { ssr: false });
const PanoramaViewer = dynamic(() => import('@/components/scene/PanoramaViewer'), { ssr: false });
type Mode = '2d' | '3d' | '360';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';

/** bbox nhỏ quanh một điểm (khi dự án chưa có ranh giới) */
function pointBBox([x, y]: [number, number], d = 0.005): BBox {
  return [x - d, y - d, x + d, y + d];
}

export default function HomePage() {
  const [basemap, setBasemap] = useState<Basemap>('satellite');
  // Trang chủ mở với bản đồ toàn màn hình; danh sách tự hiện khi khách chọn một dự án (để xem lớp bản đồ, sản phẩm)
  const [collapsed, setCollapsed] = useState(true);
  const [inView, setInView] = useState<PublicProject[] | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PublicProject[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [config, setConfig] = useState<ProjectMapConfig | null>(null);
  const [layerState, setLayerState] = useState<Record<string, LayerUiState>>({});
  const [order, setOrder] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<Record<string, LayerLoadStatus>>({});
  /**
   * Lớp bản đồ của mọi dự án đã mở trong phiên (theo id dự án): mở Thanh Hà rồi sang Mỹ Hưng thì ảnh quy hoạch
   * Thanh Hà vẫn hiện cùng Mỹ Hưng. Bảng "Lớp bản đồ" chỉ chỉnh lớp của dự án đang chọn. Về trang chủ (logo) = xoá hết.
   */
  const [openedLayers, setOpenedLayers] = useState<Record<string, MapLayerConfig[]>>({});
  // Lớp Quy hoạch (giao thông, vùng…): không thuộc dự án, khách tự bật/tắt ở nút "Quy hoạch", nằm dưới lớp của dự án
  const [planning, setPlanning] = useState<PlanningCategory[]>([]);
  const planLayers = useMemo(() => planning.flatMap((c) => c.layers), [planning]);
  const allLayers = useMemo(() => [...planLayers, ...Object.values(openedLayers).flat()], [openedLayers, planLayers]);
  const mapOrder = useMemo(() => [...sortForRender(planLayers).map((l) => l.id), ...order], [planLayers, order]);
  /** Khung bản đồ đang xem → danh sách sản phẩm bên trái lấy theo vùng này, không theo dự án */
  const [viewBBox, setViewBBox] = useState<BBox | null>(null);
  const [fitTo, setFitTo] = useState<{ bbox: BBox; key: number } | null>(null);

  // Sản phẩm: bộ lọc dùng chung giữa danh sách và bản đồ; '' = mọi sản phẩm công khai (khi chưa chọn dự án)
  const [propertyQuery, setPropertyQuery] = useState('');
  const [selectedProperty, setSelectedProperty] = useState<{ id: string; location: [number, number]; key: number } | null>(null);
  const [propsTruncated, setPropsTruncated] = useState(false);
  /** Liên kết /?project=…&property=… (từ trang chi tiết): mở dự án rồi bay tới sản phẩm */
  const pendingProperty = useRef<string | null>(null);

  // 3D & 360
  const [mode, setMode] = useState<Mode>('2d');
  const [models, setModels] = useState<Model3D[]>([]);
  const [hiddenModels, setHiddenModels] = useState<Set<string>>(new Set());
  const [showBuildings, setShowBuildings] = useState(true);
  const [picked, setPicked] = useState<ScenePick | null>(null);
  const [panos, setPanos] = useState<Panorama[]>([]);
  const [pano, setPano] = useState<PanoramaDetail | null>(null);
  /** Liên kết /?project=…&pano=… : mở thẳng ảnh 360 */
  const pendingPano = useRef<string | null>(null);

  // Công cụ phân tích (vùng bán kính, so sánh dự án)
  const [analysis, setAnalysis] = useState(false);
  const [mapInst, setMapInst] = useState<MlMap | null>(null);
  // Vòng điều hướng: hướng nhìn của bản đồ 2D / camera 3D
  const [bearing2d, setBearing2d] = useState(0);
  const [heading3d, setHeading3d] = useState(0);
  const [headingRequest, setHeadingRequest] = useState<{ deg: number; key: number } | null>(null);
  useEffect(() => {
    if (!mapInst) return;
    const on = () => setBearing2d(((mapInst.getBearing() % 360) + 360) % 360);
    on();
    mapInst.on('rotate', on);
    return () => { mapInst.off('rotate', on); };
  }, [mapInst]);
  const faceDirection = useCallback((deg: number) => {
    if (mode === '3d') { setHeadingRequest({ deg, key: Date.now() }); return; }
    // Quay theo đường ngắn nhất (vd 350° → 0° quay 10°, không quay ngược 350°)
    if (mapInst) {
      const cur = mapInst.getBearing();
      mapInst.easeTo({ bearing: cur + ((((deg - cur) % 360) + 540) % 360) - 180, duration: 700 });
    }
  }, [mapInst, mode]);
  const [picking, setPicking] = useState(false);

  // Thẻ sản phẩm trượt ra khi bấm sản phẩm trên bản đồ (bản đồ bay tới + nghiêng 3D)
  const [card, setCard] = useState<string | null>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const q = window.matchMedia('(max-width: 720px)');
    const on = () => setNarrow(q.matches);
    on(); q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);
  // Điện thoại: danh sách là bottom sheet kéo lên/xuống (kiểu Google Maps)
  const mainRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const sheet = useBottomSheet(narrow, mainRef, sheetRef);
  const setSheet = sheet.setSnap;
  // Mở thẻ sản phẩm → thu sheet để thấy bản đồ; chọn dự án → hiện nửa màn hình
  useEffect(() => { if (narrow && card) setSheet('peek'); }, [narrow, card, setSheet]);
  useEffect(() => { if (narrow && selectedId) setSheet('half'); }, [narrow, selectedId, setSheet]);
  // Đang chọn điểm cho Phân tích: thu sheet để có chỗ chạm bản đồ
  useEffect(() => { if (narrow && picking) setSheet('peek'); }, [narrow, picking, setSheet]);
  const onOpenProperty = useCallback((id: string) => { setCard(id); setAnalysis(false); }, []);
  const closeCard = useCallback(() => setCard(null), []);
  /** Bấm sản phẩm / khối lô ở 3D → mở thẻ thông tin sản phẩm giống như 2D */
  const onScenePick = useCallback((p: ScenePick | null) => {
    setPicked(p);
    if (p?.propertyId && (p.kind === 'property' || p.kind === 'building')) onOpenProperty(p.propertyId);
  }, [onOpenProperty]);
  // Thanh địa chỉ theo dự án đang mở: /du-an/khu-do-thi-thanh-ha[?property=…] – chia sẻ được, thân thiện SEO;
  // bỏ chọn dự án → "/". Bỏ lần chạy đầu (để đọc liên kết khi mở trang trước); chờ tải xong dự án để biết tên.
  const routeParams = useParams<{ projectId?: string }>();
  const urlInit = useRef(false);
  const homeTitle = useRef<string | null>(null);
  useEffect(() => {
    if (!urlInit.current) { urlInit.current = true; return; }
    if (selectedId && config?.project.id !== selectedId) return;
    const target = selectedId && config ? projectHref(config.project, { property: card ?? undefined }) : '/';
    if (target !== window.location.pathname + window.location.search) window.history.replaceState(null, '', target);
    if (selectedId && config) document.title = `${config.project.name} · CUDA Home Land`;
    else document.title = homeTitle.current ?? 'CUDA Home Land – Bản đồ GIS bất động sản';
  }, [card, selectedId, config]);

  const fly = (bbox: BBox) => setFitTo({ bbox, key: Date.now() });

  useEffect(() => {
    const u = new URLSearchParams(window.location.search);
    // /du-an/<tên> (trang Astro truyền id dự án) hoặc link cũ /?project=<id>
    const pid = routeParams.projectId || u.get('project');
    if (!pid) homeTitle.current = document.title;
    if (pid) { pendingProperty.current = u.get('property'); pendingPano.current = u.get('pano'); setSelectedId(pid); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { if (!selectedId) setPropertyQuery(''); setSelectedProperty(null); setCard(null); }, [selectedId]);
  useEffect(() => { if (selectedId) setCollapsed(false); }, [selectedId]);

  const openPano = useCallback((id: string) => {
    fetch(`${API}/panoramas/${encodeURIComponent(id)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: PanoramaDetail) => { setPano(d); setMode('360'); setError(null); })
      .catch(() => setError('Không mở được ảnh 360 (ảnh có thể đã bị gỡ).'));
  }, []);

  // Mô hình 3D + ảnh 360 công khai của dự án đang mở
  useEffect(() => {
    // Đổi dự án: ảnh 360 thuộc dự án cũ → về 2D; đang xem 3D thì ở lại 3D và bay tới dự án mới
    setMode((m) => (m === '360' ? '2d' : m)); setModels([]); setPanos([]); setPano(null); setPicked(null); setHiddenModels(new Set());
    if (!selectedId) return;
    let cancelled = false;
    const get = (path: string) => fetch(`${API}${path}`).then((r) => (r.ok ? r.json() : []));
    get(`/projects/${selectedId}/models-3d`).then((m: Model3D[]) => !cancelled && setModels(m)).catch(() => undefined);
    get(`/projects/${selectedId}/panoramas`).then((list: Panorama[]) => {
      if (cancelled) return;
      setPanos(list);
      const want = pendingPano.current;
      pendingPano.current = null;
      if (want) openPano(want);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [selectedId, openPano]);

  // Trang chủ: danh sách dự án có ảnh 360 (cho nút 360 khi chưa chọn dự án)
  const [panoProjects, setPanoProjects] = useState<PanoramaProject[]>([]);
  const [homeBBox, setHomeBBox] = useState<BBox | null>(null);
  useEffect(() => {
    fetch(`${API}/panorama-projects`).then((r) => (r.ok ? r.json() : [])).then(setPanoProjects).catch(() => undefined);
  }, []);
  function openProjectPano(p: PanoramaProject) {
    pendingPano.current = p.panoramaId;
    if (selectedId === p.projectId) openPano(p.panoramaId); else setSelectedId(p.projectId);
  }

  function switchMode(m: Mode) {
    if (m === '3d' && mapInst) {
      const b = mapInst.getBounds();
      setHomeBBox([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
    }
    if (m === '360' && !pano && panos[0]) { openPano(panos[0].id); return; }
    setMode(m);
  }

  // Tìm kiếm toàn bộ dự án công khai (không giới hạn vùng nhìn)
  useEffect(() => {
    const q = query.trim();
    if (!q) { setResults(null); return; }
    const t = setTimeout(() => {
      fetch(`${API}/projects?q=${encodeURIComponent(q)}&limit=50`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((d) => { setResults(d); setError(null); })
        .catch(() => setError('Không tìm kiếm được. Kiểm tra kết nối API.'));
    }, 300);
    return () => clearTimeout(t);
  }, [query]);

  // Danh mục Quy hoạch: mặc định tắt hết, khách bật lớp nào thì lớp đó hiện trên nền bản đồ
  useEffect(() => {
    fetch(`${API}/map/planning`).then((r) => (r.ok ? r.json() : [])).then((cats: PlanningCategory[]) => {
      setPlanning(cats);
      const ls = cats.flatMap((c) => c.layers);
      setLayerState((x) => ({ ...Object.fromEntries(ls.map((l) => [l.id, { visible: false, opacity: l.opacity }])), ...x }));
    }).catch(() => undefined);
  }, []);

  // Mở dự án: tải cấu hình bản đồ (ranh giới + lớp công khai)
  useEffect(() => {
    if (!selectedId) { setConfig(null); return; }
    let cancelled = false;
    fetch(`${API}/projects/${selectedId}/map-config`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((cfg: ProjectMapConfig) => {
        if (cancelled) return;
        setConfig(cfg);
        // Giữ lớp của các dự án đã mở trước; lớp của dự án vừa mở nằm trên cùng.
        // Mở lại một dự án: giữ nguyên bật/tắt, độ đậm người dùng đã chỉnh.
        const ids = new Set(cfg.layers.map((l) => l.id));
        setOpenedLayers((x) => ({ ...x, [cfg.project.id]: cfg.layers }));
        setLayerState((x) => ({ ...Object.fromEntries(cfg.layers.map((l) => [l.id, { visible: l.isVisible, opacity: l.opacity }])), ...x }));
        setOrder((o) => [...o.filter((id) => !ids.has(id)), ...sortForRender(cfg.layers).map((l) => l.id)]);
        const target = cfg.bbox ?? (cfg.project.location ? pointBBox(cfg.project.location) : null);
        const want = pendingProperty.current;
        pendingProperty.current = null;
        if (want) {
          fetch(`${API}/properties/${encodeURIComponent(want)}`).then((r) => (r.ok ? r.json() : Promise.reject()))
            .then((p: PropertySummary) => !cancelled && setSelectedProperty({ id: p.id, location: p.location, key: Date.now() }))
            .catch(() => target && fly(target));
        } else if (target) fly(target);
        setError(null);
      })
      .catch(() => !cancelled && setError('Không tải được dữ liệu dự án.'));
    return () => { cancelled = true; };
  }, [selectedId]);

  const onLayerStatus = useCallback((id: string, s: LayerLoadStatus) => setStatuses((x) => (x[id] === s ? x : { ...x, [id]: s })), []);
  const onProjectsInView = useCallback((list: PublicProject[]) => setInView(list), []);
  const onPropertyQuery = useCallback((q: string) => setPropertyQuery(q), []);
  // Bản đồ (2D & 3D) và danh sách bên trái đều hiện sản phẩm của mọi dự án trong vùng nhìn, không phân theo dự án;
  // bộ lọc (loại, hướng, giá…) áp dụng cho cả hai.
  const mapPropertyQuery = propertyQuery;
  useEffect(() => {
    if (!mapInst) return;
    const update = () => {
      const b = mapInst.getBounds();
      setViewBBox([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
    };
    update();
    mapInst.on('moveend', update);
    return () => { mapInst.off('moveend', update); };
  }, [mapInst]);
  // Bảng "Lớp bản đồ": chỉ lớp của dự án đang chọn; đổi thứ tự trong dự án này, giữ lớp dự án khác ở dưới
  const currentLayerIds = useMemo(() => new Set((config?.layers ?? []).map((l) => l.id)), [config]);
  const currentOrder = useMemo(() => order.filter((id) => currentLayerIds.has(id)), [order, currentLayerIds]);
  const onReorderCurrent = useCallback((next: string[]) => {
    setOrder((o) => [...o.filter((id) => !currentLayerIds.has(id)), ...next]);
  }, [currentLayerIds]);
  const onSelectProperty = useCallback((p: PropertySummary) => setSelectedProperty({ id: p.id, location: p.location, key: Date.now() }), []);
  const featuresUrl = useCallback((id: string) => `${API}/layers/${id}/features`, []);
  const tilesUrl = useCallback((id: string) => `${API}/layers/${id}/vt/{z}/{x}/{y}`, []);

  // Ảnh quy hoạch đang bật ở 2D → phủ lên mặt đất ở chế độ 3D (cùng thứ tự, cùng độ đậm)
  const overlays: SceneOverlay[] = [];
  for (const id of mapOrder) {
    const l = allLayers.find((x) => x.id === id);
    const st = layerState[id];
    const tiles = l?.layerType === 'image' ? imageTileUrl(l.source.url) : null;
    const c = l?.source.coordinates;
    if (!l || !tiles || !c || c.length !== 4 || !(st?.visible ?? l.isVisible)) continue;
    const xs = c.map((p) => p[0]), ys = c.map((p) => p[1]);
    overlays.push({ id, tiles, bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], opacity: st?.opacity ?? l.opacity });
  }

  const list = results ?? inView ?? [];
  const project = config?.project;

  return (
    <div className="app">
      <header className="topbar">
        {/* Tải lại trang chủ hoàn toàn: bỏ dự án/sản phẩm đang chọn, về 2D và khung nhìn mặc định */}
        <a href="/" className="logo" title="Về trang chủ"><img src="/logo.png" alt="CUDA Home Land" width={161} height={40} /></a>
        <input className="search" placeholder="Tìm dự án / khu vực…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <a href="/cao-tang">Cao tầng</a>
        <a href="/tin-tuc" className="tb-next">Tin tức</a>
        <a href="/tai-lieu" className="tb-next">Kho tài liệu</a>
        <a href="/lien-he" className="tb-next">Liên hệ</a>
        <SocialLinksBar className="tb-social" />
        <a href="/admin" className="tb-next">Đăng nhập</a>
      </header>

      <div ref={mainRef} className={`main${collapsed && !narrow ? ' collapsed' : ''}${narrow ? ` has-sheet sheet-${sheet.snap}` : ''}`}>
        <aside ref={sheetRef} className="sidebar" hidden={collapsed && !narrow}>
          {narrow && <button type="button" className="sheet-handle" aria-label="Kéo lên để xem thêm, kéo xuống để thu nhỏ" onClick={sheet.toggle}><span /></button>}
          {error && <p className="notice">{error}</p>}

          {project ? (
            <>
              <button className="back" onClick={() => setSelectedId(null)}>← Tất cả dự án</button>
              <h2 className="project-title">{project.name}</h2>
              <p className="muted small">{[project.province, project.projectType, project.code].filter(Boolean).join(' · ')}</p>
              {project.description && <p className="small">{project.description}</p>}
              <div className="row">
                <button className="btn small" onClick={() => config?.bbox ? fly(config.bbox) : project.location && fly(pointBBox(project.location))}>
                  ⤢ Xem toàn dự án
                </button>
              </div>
              <ProjectNews projectId={project.id} projectName={project.name} />
              <ProjectDocumentsLink projectId={project.id} projectName={project.name} />
              {mode === '3d' && (
                <div className="scene-side">
                  <h3>Chế độ 3D</h3>
                  <label><input type="checkbox" checked={showBuildings} onChange={(e) => setShowBuildings(e.target.checked)} /> Khối công trình theo lô (màu = trạng thái bán)</label>
                  {models.map((m) => (
                    <label key={m.id}>
                      <input type="checkbox" checked={!hiddenModels.has(m.id)} onChange={(e) => setHiddenModels((x) => {
                        const n = new Set(x);
                        if (e.target.checked) n.delete(m.id); else n.add(m.id);
                        return n;
                      })} /> {m.title}
                    </label>
                  ))}
                  {models.length === 0 && <p className="muted small">Dự án chưa có mô hình 3D chi tiết.</p>}
                  {picked ? (
                    <div className="scene-pick">
                      <b>{picked.title}</b>
                      {picked.propertyCode && picked.kind === 'model' && <div>Sản phẩm {picked.propertyCode}</div>}
                      {picked.kind === 'property' && picked.saleStatus && <div>{picked.saleStatus}</div>}
                      {picked.height !== undefined && <div>Chiều cao ước tính {picked.height} m</div>}
                      {picked.propertyId && <a href={propertyHref({ id: picked.propertyId })}>Xem chi tiết sản phẩm →</a>}
                    </div>
                  ) : <p className="muted small">Bấm vào công trình/mô hình để xem thông tin.</p>}
                </div>
              )}
              {mode === '360' && (
                <div className="scene-side">
                  <h3>Ảnh 360 ({panos.length})</h3>
                  <div className="pano-list">
                    {panos.map((x) => (
                      <button key={x.id} aria-pressed={pano?.id === x.id} onClick={() => openPano(x.id)}>
                        <img src={x.thumbUrl} alt="" loading="lazy" />
                        <span>{x.title}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <h3>Lớp bản đồ</h3>
              <LayerPanel
                layers={config!.layers}
                order={currentOrder}
                state={layerState}
                statuses={statuses}
                onChange={(id, s) => setLayerState((x) => ({ ...x, [id]: s }))}
                onReorder={onReorderCurrent}
                onZoomTo={(l: MapLayerConfig) => l.bbox && fly(l.bbox)}
              />
              <PropertyPanel
                bbox={viewBBox}
                selectedId={selectedProperty?.id}
                onQueryChange={onPropertyQuery}
                onSelect={onSelectProperty}
                truncated={propsTruncated}
              />
            </>
          ) : (
            <>
              <h2>{results ? `Kết quả tìm kiếm (${results.length})` : `Dự án trong vùng nhìn (${inView?.length ?? 0})`}</h2>
              {inView === null && !results && <p className="muted small">Đang tải…</p>}
              {list.length === 0 && (inView !== null || results) && (
                <p className="muted small">{results ? 'Không tìm thấy dự án phù hợp.' : 'Không có dự án trong vùng này. Thu nhỏ bản đồ để xem thêm.'}</p>
              )}
              {list.map((p) => (
                <button key={p.id} className={`project${p.id === selectedId ? ' active' : ''}`} onClick={() => setSelectedId(p.id)}>
                  <strong>{p.name}</strong>
                  <small>{[p.province, p.projectType, p.code].filter(Boolean).join(' · ')}</small>
                </button>
              ))}
            </>
          )}
        </aside>

        <section className="map-wrap">
          <button className="toggle" onClick={() => setCollapsed((c) => !c)}>{collapsed ? '☰ Hiện danh sách' : '⟨ Thu gọn'}</button>
          <MapView
            basemap={basemap}
            showProjects
            selectedProjectId={selectedId}
            onSelectProject={setSelectedId}
            onProjectsInView={onProjectsInView}
            focusBoundary={config?.boundary ?? null}
            layers={allLayers}
            layerState={layerState}
            layerOrder={mapOrder}
            featuresUrl={featuresUrl}
            tilesUrl={tilesUrl}
            onLayerStatus={onLayerStatus}
            fitTo={fitTo}
            propertyQuery={mapPropertyQuery}
            selectedProperty={selectedProperty}
            onPropertiesTruncated={setPropsTruncated}
            panoramas={panos}
            onPanorama={openPano}
            onMap={setMapInst}
            showCompass={false}
            drawing={picking}
            onOpenProperty={onOpenProperty}
            activePropertyId={card}
            cardInset={narrow ? { bottomRatio: 0.5 } : { right: 400 }}
          />
          {card && mode !== '360' && <PropertyCard key={card} id={card} onClose={closeCard} onPanorama={openPano} />}
          {analysis && mode === '2d' && (
            <AnalysisPanel map={mapInst} project={project ?? null} onClose={() => setAnalysis(false)}
              onPickingChange={setPicking} onSelectProject={setSelectedId} />
          )}
          {mode === '3d' && (
            <div className="mode-overlay">
              <Scene3D projectId={config?.project.id ?? null} boundary={config?.boundary ?? null} homeBBox={homeBBox}
                projects={selectedId ? undefined : (inView ?? [])} onSelectProject={setSelectedId}
                overlays={overlays} showBuildings={showBuildings} propertyQuery={mapPropertyQuery}
                models={models.filter((m) => !hiddenModels.has(m.id))} onPick={onScenePick}
                onHeading={setHeading3d} headingRequest={headingRequest} />
            </div>
          )}
          {mode === '360' && !pano && (
            <div className="mode-overlay pano-chooser">
              <div className="pano-chooser-box">
                <div className="pano-chooser-head">
                  <h3>Ảnh 360 các dự án</h3>
                  <button className="btn small" onClick={() => setMode('2d')}>← Về bản đồ</button>
                </div>
                {panoProjects.length === 0 ? <p className="muted small">Chưa có dự án nào có ảnh 360.</p> : (
                  <div className="pano-chooser-grid">
                    {panoProjects.map((x) => (
                      <button key={x.projectId} onClick={() => openProjectPano(x)}>
                        <img src={x.thumbUrl} alt="" loading="lazy" />
                        <b>{x.projectName}</b>
                        <small>{[x.province, `${x.count} ảnh 360`].filter(Boolean).join(' · ')}</small>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
          {mode === '360' && pano && (
            <div className="mode-overlay">
              <PanoramaViewer pano={pano} onNavigate={openPano}
                propertyHref={pano.propertyId ? propertyHref({ id: pano.propertyId }) : null}
                onOpenMap={(loc) => { setMode('2d'); fly(pointBBox(loc, 0.0008)); }} />
            </div>
          )}
          <div className="basemaps" role="group" hidden={mode !== '2d'} aria-label="Bản đồ nền">
            <button aria-pressed={basemap === 'satellite'} onClick={() => setBasemap('satellite')}>Vệ tinh</button>
            <button aria-pressed={basemap === 'streets'} onClick={() => setBasemap('streets')}>Bản đồ</button>
          </div>
          <div className="map-tools" hidden={mode !== '2d'}>
            <PlanningMenu categories={planning} state={layerState} statuses={statuses}
              onChange={(id, s) => setLayerState((x) => ({ ...x, [id]: s }))} />
            <button className="map-tool" aria-pressed={analysis} onClick={() => setAnalysis((x) => !x)}>
              📐 Phân tích
            </button>
          </div>
          <NavDial
            bearing={mode === '3d' ? heading3d : bearing2d}
            mode={mode}
            onFace={faceDirection}
            onMode={switchMode}
            modeTitle={project ? 'Xem dự án dạng 3D' : 'Xem vùng đang nhìn dạng 3D'}
            panoDisabled={project ? panos.length === 0 : panoProjects.length === 0}
            panoTitle={project ? (panos.length ? 'Xem ảnh 360' : 'Dự án chưa có ảnh 360') : panoProjects.length ? 'Chọn dự án để xem ảnh 360' : 'Chưa có ảnh 360'}
          />
        </section>
      </div>
    </div>
  );
}
