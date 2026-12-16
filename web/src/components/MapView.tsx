'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import maplibregl, {
  GeoJSONSource, LayerSpecification, Map as MlMap, MapGeoJSONFeature, Popup, SourceSpecification,
} from 'maplibre-gl';
import type { BBox, GeoJsonFeatureCollection, GeoJsonGeometry, MapLayerConfig, PublicProject } from '@/shared/types';
import { PROPERTY_TYPE_LABEL, SALE_STATUS_LABEL, propertyHref } from '@/shared/types';
import {
  formatPriceVnd, priceTag, SALE_STATUS_COLOR, saleStatusColorExpr, bboxToParam, clampBBox, layerIdFromMapLayer, layerIdsOf, layerSpecs, opacityUpdates, sortForRender, sourceIdOf, sourceSpec,
} from '@/shared/map-core';
import { applyBasemap, baseStyle, Basemap, LABEL_FONT } from '@/lib/imagery';

export interface LayerUiState {
  visible: boolean;
  opacity: number;
}
export type LayerLoadStatus = 'loading' | 'ok' | 'truncated' | 'error';

export interface MapViewProps {
  basemap: Basemap;
  /** Hiện điểm dự án (gom cụm) và ranh giới dự án công khai, tải theo vùng nhìn */
  showProjects: boolean;
  selectedProjectId?: string | null;
  onSelectProject?: (id: string) => void;
  onProjectsInView?: (projects: PublicProject[]) => void;
  /** Ranh giới được nhấn mạnh (dự án đang xem / đang chỉnh) */
  focusBoundary?: GeoJsonGeometry | null;
  /** Các lớp của dự án đang mở */
  layers: MapLayerConfig[];
  layerState: Record<string, LayerUiState>;
  /** Thứ tự vẽ: id từ dưới lên trên */
  layerOrder: string[];
  /** URL lấy đối tượng của lớp geojson (không kèm query) */
  featuresUrl: (layerId: string) => string;
  /** Nếu có: lớp geojson được vẽ bằng ô bản đồ vector ({z}/{x}/{y}) thay vì tải theo vùng nhìn – hiện đủ lớp lớn ở mọi mức phóng */
  tilesUrl?: (layerId: string) => string;
  onLayerStatus?: (layerId: string, status: LayerLoadStatus) => void;
  /** Đổi key để bay tới bbox */
  fitTo?: { bbox: BBox; key: number } | null;
  /** Bộ lọc sản phẩm (query string không kèm bbox). null = không hiện sản phẩm. */
  propertyQuery?: string | null;
  /** Sản phẩm đang chọn: tô sáng + mở popup */
  selectedProperty?: { id: string; location: [number, number]; key: number } | null;
  /** Số sản phẩm trên bản đồ vượt giới hạn tải */
  onPropertiesTruncated?: (truncated: boolean) => void;
  /** Điểm chụp ảnh 360 của dự án đang mở (bấm để mở trình xem 360) */
  panoramas?: { id: string; title: string; location: [number, number] }[];
  onPanorama?: (id: string) => void;
  /** Nhận đối tượng bản đồ khi đã tải xong (null khi huỷ) – để công cụ khác vẽ thêm lên bản đồ */
  onMap?: (m: MlMap | null) => void;
  /** Hiện la bàn của MapLibre (false khi trang có vòng điều hướng riêng) */
  showCompass?: boolean;
  /** Đang dùng công cụ vẽ: tắt popup/chọn đối tượng khi bấm bản đồ */
  drawing?: boolean;
  /**
   * Có hàm này: bấm sản phẩm → bản đồ bay tới, nghiêng 3D, tô sáng nhãn giá và gọi hàm (trang hiện thẻ thông tin)
   * thay cho popup nhỏ. Đặt activePropertyId = null để bỏ chọn và trả bản đồ về mặt phẳng.
   */
  onOpenProperty?: (id: string) => void;
  activePropertyId?: string | null;
  /** Khoảng chừa cho thẻ thông tin (px) để sản phẩm nằm giữa phần bản đồ còn thấy */
  cardInset?: { right?: number; bottomRatio?: number };
}

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';
const EMPTY: GeoJsonFeatureCollection = { type: 'FeatureCollection', features: [] };
/** Lớp dự án được chèn ngay dưới lớp này (nằm trên ảnh nền, dưới ranh giới và điểm dự án). */
const OVERLAY_ANCHOR = 'boundaries-fill';
/** Điện thoại: giữa khu Thanh Hà – Mỹ Hưng (cùng vùng với máy tính, thu nhỏ cho vừa màn hình hẹp) */
const PHONE_VIEW = { center: [105.788, 20.922] as [number, number], zoom: 11.6 };
const PHONE_QUERY = '(max-width: 767px)';
/** Máy tính và máy tính bảng: Thanh Hà – Mỹ Hưng – Thanh Lương, từ Yên Nghĩa tới Văn Điển (tỷ lệ ~1 km, tự co theo kích thước màn hình) */
const HOME_BOUNDS: [[number, number], [number, number]] = [[105.706, 20.883], [105.870, 20.962]];
const BOUNDARY_MIN_ZOOM = 8;
/** Hiện sản phẩm từ mức zoom này (dưới đó chỉ hiện dự án) */
export const PROPERTY_MIN_ZOOM = 12;
/** Hình lô của sản phẩm (khớp SHAPES_MIN_ZOOM của API) */
const SHAPES_MIN_ZOOM = 15;
const PROPERTY_LAYERS = new Set(['prop-clusters', 'prop-point', 'prop-price', 'prop-price-selected', 'prop-shape-fill']);
/** Hiện nhãn giá trên từng sản phẩm từ mức zoom này – nhãn nào đè lên nhãn khác thì tự ẩn (chỉ còn chấm),
 *  phóng to đủ chỗ thì hiện lại; điểm quá sát nhau ở mức xa thì được gộp thành cụm số. */
export const PRICE_MIN_ZOOM = PROPERTY_MIN_ZOOM;

/** Ảnh nền nhãn giá: hình chữ nhật bo góc dạng SDF (tô màu theo trạng thái bán, co giãn theo chữ). */
function pricePill(): { width: number; height: number; data: Uint8Array } {
  const w = 40, h = 32, r = 12;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // khoảng cách tới hình chữ nhật bo góc (âm = bên trong), mã hoá SDF: 0.75 ≈ biên
      const qx = Math.abs(x + 0.5 - w / 2) - (w / 2 - r - 2);
      const qy = Math.abs(y + 0.5 - h / 2) - (h / 2 - r - 2);
      const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
      const a = Math.max(0, Math.min(255, Math.round(255 * (0.75 - d / 8))));
      data.set([0, 0, 0, a], (y * w + x) * 4);
    }
  }
  return { width: w, height: h, data };
}

/** Gắn nhãn giá (tới triệu đồng) vào từng điểm sản phẩm trước khi đưa lên bản đồ */
function withPriceTags(fc: GeoJsonFeatureCollection): GeoJsonFeatureCollection {
  return { ...fc, features: fc.features.map((f) => {
    const p = (f.properties ?? {}) as Record<string, unknown>;
    return { ...f, properties: { ...p,
      priceTag: priceTag(p.price as number | null, { rent: p.transactionType === 'rent', saleStatus: p.saleStatus as string }) } };
  }) };
}
const PROJECT_LAYERS = new Set(['project-point', 'project-selected', 'project-label', 'boundaries-fill', 'boundaries-line', 'boundaries-selected']);

// ---- Lô đất quy hoạch (chia lô) của dự án công khai ----
/** Hiện lô từ mức zoom này (khớp PUBLIC_PARCEL_MIN_ZOOM của API) */
export const PARCEL_MIN_ZOOM = 15;
/** Hiện mã lô từ mức zoom này */
const PARCEL_LABEL_MIN_ZOOM = 17.5;
/** Nghiêng bản đồ quá góc này thì lô dựng thành khối 3D theo số tầng */
const PARCEL_3D_PITCH = 20;
/** Chiều cao một tầng (m) khi dựng khối; lô không ghi số tầng dựng 1 tầng */
const FLOOR_HEIGHT_M = 3.6;
const PARCEL_LAYERS = new Set(['parcel-fill', 'parcel-3d']);
/** Màu theo loại đất khi lô chưa gắn sản phẩm đang bán (nhạt, không trùng màu trạng thái bán) */
const LAND_USE_COLOR: Record<string, string> = { 'Liền kề': '#fde68a', 'Biệt thự': '#fdba74', 'Shophouse': '#f9a8d4', 'Nhà ở': '#fde68a' };
function parcelColorExpr(): unknown[] {
  return ['case', ['has', 'saleStatus'], saleStatusColorExpr(),
    ['match', ['get', 'landUse'], ...Object.entries(LAND_USE_COLOR).flat(), '#e2e8f0']];
}

/** Mã lô ngắn để ghi lên bản đồ: bỏ tiền tố phân khu ("A1.2-LK01_07" → "LK01_07") khi ô đất có cùng tiền tố. */
function withParcelLabels(fc: GeoJsonFeatureCollection): GeoJsonFeatureCollection {
  return { ...fc, features: fc.features.map((f) => {
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const code = String(p.parcelCode ?? '');
    const zone = String(p.block ?? '').split('-')[0];
    const label = zone && code.startsWith(`${zone}-`) ? code.slice(zone.length + 1) : code;
    // Bỏ khoá rỗng để biểu thức ['has', …] của MapLibre đúng
    const props = Object.fromEntries(Object.entries({ ...p, label }).filter(([, v]) => v !== null && v !== undefined));
    return { ...f, properties: props };
  }) };
}

function parcelPopupHtml(p: Record<string, unknown>) {
  const area = p.areaM2 === null || p.areaM2 === undefined ? '' : `${Number(p.areaM2).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} m²`;
  const rows: [string, string][] = [
    ['Ô đất', String(p.block ?? '')],
    ['Loại', String(p.landUse ?? '')],
    ['Diện tích', area],
    ['Tầng cao', p.floors ? `${p.floors} tầng` : ''],
  ];
  const table = rows.filter(([, v]) => v).map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`).join('');
  return `<div class="pop parcel-pop"><strong>Lô ${escapeHtml(String(p.parcelCode ?? ''))}</strong>
    ${table ? `<table>${table}</table>` : ''}
    <div class="muted">Lô theo quy hoạch chia lô 1/500 – chưa có tin đăng bán.</div>
    <a class="more" href="/lien-he">Hỏi thông tin lô này →</a></div>`;
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function featurePopupHtml(title: string, props: Record<string, unknown>) {
  const rows = Object.entries(props)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .slice(0, 30)
    .map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(typeof v === 'object' ? JSON.stringify(v) : String(v))}</td></tr>`)
    .join('');
  return `<div class="pop"><strong>${escapeHtml(title)}</strong>${rows ? `<table>${rows}</table>` : ''}</div>`;
}

function propertyPopupHtml(p: Record<string, unknown>) {
  const rent = p.transactionType === 'rent';
  const status = String(p.saleStatus);
  const area = p.areaM2 === null || p.areaM2 === undefined ? '' : `${Number(p.areaM2).toLocaleString('vi-VN')} m²`;
  const price = formatPriceVnd(p.price === null || p.price === undefined ? null : Number(p.price), rent);
  const type = PROPERTY_TYPE_LABEL[p.propertyType as keyof typeof PROPERTY_TYPE_LABEL] ?? '';
  return `<div class="pop prop-pop">
    <div><strong>${escapeHtml(String(p.code))}</strong>${p.title ? ` · ${escapeHtml(String(p.title))}` : ''}</div>
    <div class="muted">${escapeHtml([type, rent ? 'Cho thuê' : '', area].filter(Boolean).join(' · '))}</div>
    <div class="price">${escapeHtml(price)}</div>
    <span class="badge sale" style="background:${SALE_STATUS_COLOR[status as keyof typeof SALE_STATUS_COLOR] ?? '#64748b'};color:#fff">${escapeHtml(SALE_STATUS_LABEL[status as keyof typeof SALE_STATUS_LABEL] ?? status)}</span>
    <a class="more" href="${escapeHtml(propertyHref({ id: String(p.id), slug: p.slug ? String(p.slug) : null }))}">Xem chi tiết →</a>
  </div>`;
}

function boundsOf(m: MlMap): BBox {
  const b = m.getBounds();
  return clampBBox([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
}

export default function MapView(props: MapViewProps) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const [ready, setReady] = useState(false);
  const propsRef = useRef(props);
  propsRef.current = props;
  const added = useRef(new Map<string, MapLayerConfig>());
  const overlayCtrl = useRef(new Map<string, AbortController>());
  const prevVisible = useRef<Record<string, boolean>>({});
  const popupRef = useRef<Popup | null>(null);
  const propCtrl = useRef<AbortController | null>(null);

  // ---- Sản phẩm: tải điểm + hình lô theo vùng nhìn và bộ lọc ----
  const loadProperties = useRef<() => void>(() => undefined);
  loadProperties.current = () => {
    const m = mapRef.current;
    if (!m) return;
    const q = propsRef.current.propertyQuery;
    const zoom = m.getZoom();
    propCtrl.current?.abort();
    if (q === null || q === undefined || zoom < PROPERTY_MIN_ZOOM) {
      (m.getSource('props') as GeoJSONSource | undefined)?.setData(EMPTY as never);
      (m.getSource('prop-shapes') as GeoJSONSource | undefined)?.setData(EMPTY as never);
      propsRef.current.onPropertiesTruncated?.(false);
      return;
    }
    const ctrl = new AbortController();
    propCtrl.current = ctrl;
    const base = `bbox=${bboxToParam(boundsOf(m))}${q ? `&${q}` : ''}`;
    const get = (u: string) => fetch(u, { signal: ctrl.signal }).then((r) => (r.ok ? r.json() : EMPTY));
    Promise.all([
      get(`${API}/properties/map?${base}`),
      zoom >= SHAPES_MIN_ZOOM ? get(`${API}/properties/shapes?${base}&zoom=${Math.floor(zoom)}`) : Promise.resolve(EMPTY),
    ]).then(([pts, shapes]) => {
      (m.getSource('props') as GeoJSONSource | undefined)?.setData(withPriceTags(pts) as never);
      (m.getSource('prop-shapes') as GeoJSONSource | undefined)?.setData(shapes as never);
      propsRef.current.onPropertiesTruncated?.(!!pts.truncated);
    }).catch(() => undefined);
  };

  // ---- Lô đất quy hoạch: tải theo vùng nhìn (nới rộng 50% mỗi phía, kéo nhẹ trong vùng đã tải thì không tải lại) ----
  const parcelCtrl = useRef<AbortController | null>(null);
  const parcelBox = useRef<BBox | null>(null);
  const loadParcels = useRef<() => void>(() => undefined);
  loadParcels.current = () => {
    const m = mapRef.current;
    if (!m) return;
    const src = m.getSource('parcels') as GeoJSONSource | undefined;
    if (m.getZoom() < PARCEL_MIN_ZOOM) {
      parcelCtrl.current?.abort();
      if (parcelBox.current) { src?.setData(EMPTY as never); parcelBox.current = null; }
      return;
    }
    const v = boundsOf(m);
    const have = parcelBox.current;
    if (have && v[0] >= have[0] && v[1] >= have[1] && v[2] <= have[2] && v[3] <= have[3]) return;
    const dx = (v[2] - v[0]) / 2, dy = (v[3] - v[1]) / 2;
    const want = clampBBox([v[0] - dx, v[1] - dy, v[2] + dx, v[3] + dy]);
    parcelCtrl.current?.abort();
    const ctrl = new AbortController();
    parcelCtrl.current = ctrl;
    fetch(`${API}/parcels?bbox=${bboxToParam(want)}&zoom=${Math.floor(m.getZoom())}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((fc: GeoJsonFeatureCollection & { truncated?: boolean }) => {
        src?.setData(withParcelLabels(fc) as never);
        // Bị cắt bớt: không coi là đã tải đủ vùng → lần di chuyển sau tải lại theo vùng mới
        parcelBox.current = fc.truncated ? null : want;
      })
      .catch(() => undefined);
  };

  /** Nghiêng bản đồ: lô thành khối 3D; nhìn thẳng: lô phẳng (rẻ hơn, viền rõ) */
  const syncParcel3d = useRef<() => void>(() => undefined);
  syncParcel3d.current = () => {
    const m = mapRef.current;
    if (!m || !m.getLayer('parcel-3d')) return;
    const tilted = m.getPitch() > PARCEL_3D_PITCH;
    m.setLayoutProperty('parcel-3d', 'visibility', tilted ? 'visible' : 'none');
    m.setLayoutProperty('parcel-fill', 'visibility', tilted ? 'none' : 'visible');
  };

  /** Tô sáng sản phẩm đang chọn (viền điểm, viền lô, nhãn giá vàng); '' = bỏ chọn */
  const highlightProperty = useRef<(id: string) => void>(() => undefined);
  highlightProperty.current = (id) => {
    const m = mapRef.current;
    if (!m) return;
    if (m.getLayer('prop-point')) m.setPaintProperty('prop-point', 'circle-stroke-color', ['case', ['==', ['get', 'id'], id], '#facc15', '#ffffff']);
    for (const lid of ['prop-shape-selected', 'prop-price-selected']) if (m.getLayer(lid)) m.setFilter(lid, ['all', ['!', ['has', 'point_count']], ['==', ['get', 'id'], id]]);
  };

  /** Mở popup sản phẩm (lấy thông tin từ dữ liệu điểm đã tải hoặc từ API) */
  const openProperty = useRef<(id: string, at: [number, number]) => void>(() => undefined);
  openProperty.current = (id, at) => {
    const m = mapRef.current;
    const popup = popupRef.current;
    if (!m || !popup) return;
    highlightProperty.current(id);
    const onOpen = propsRef.current.onOpenProperty;
    if (onOpen) {
      // Hiệu ứng "bay tới": phóng sát, nghiêng ~60° và xoay nhẹ; chừa chỗ cho thẻ thông tin
      const inset = propsRef.current.cardInset ?? {};
      const flat = m.getPitch() < 20;
      m.flyTo({
        center: at, zoom: Math.max(m.getZoom(), 18.3), pitch: 60, bearing: flat ? m.getBearing() - 25 : m.getBearing(),
        padding: { top: 40, left: 0, right: inset.right ?? 0, bottom: Math.round(m.getContainer().clientHeight * (inset.bottomRatio ?? 0)) },
        speed: m.getZoom() < 12 ? 1.8 : 0.9, curve: 1.5, essential: true, // từ xa thì bay nhanh hơn
      });
      onOpen(id);
      return;
    }
    fetch(`${API}/properties/${encodeURIComponent(id)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => { popup.setLngLat(at).setHTML(propertyPopupHtml(d)).addTo(m); })
      .catch(() => undefined);
  };

  // ---- Tải đối tượng lớp geojson theo vùng nhìn ----
  const loadOverlay = useRef<(only?: string[]) => void>(() => undefined);
  loadOverlay.current = (only?: string[]) => {
    const m = mapRef.current;
    if (!m) return;
    const p = propsRef.current;
    const bbox = bboxToParam(boundsOf(m));
    const zoom = Math.round(m.getZoom());
    for (const l of added.current.values()) {
      if (l.layerType !== 'geojson' || (only && !only.includes(l.id))) continue;
      if (!(p.layerState[l.id]?.visible ?? l.isVisible)) continue;
      overlayCtrl.current.get(l.id)?.abort();
      const ctrl = new AbortController();
      overlayCtrl.current.set(l.id, ctrl);
      p.onLayerStatus?.(l.id, 'loading');
      fetch(`${p.featuresUrl(l.id)}?bbox=${bbox}&zoom=${zoom}`, { signal: ctrl.signal, credentials: 'same-origin' })
        .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
        .then((fc: GeoJsonFeatureCollection & { truncated?: boolean }) => {
          (m.getSource(sourceIdOf(l.id)) as GeoJSONSource | undefined)?.setData(fc as never);
          propsRef.current.onLayerStatus?.(l.id, fc.truncated ? 'truncated' : 'ok');
        })
        .catch((e) => { if (e.name !== 'AbortError') propsRef.current.onLayerStatus?.(l.id, 'error'); });
    }
  };

  // ---- Khởi tạo bản đồ ----
  useEffect(() => {
    if (!container.current) return;
    const m = new maplibregl.Map({
      container: container.current,
      style: baseStyle(propsRef.current.basemap),
      ...(window.matchMedia(PHONE_QUERY).matches ? PHONE_VIEW : { bounds: HOME_BOUNDS }),
      attributionControl: { compact: true },
      // Phóng to/kéo mượt: giữ nhiều ô ảnh trong bộ nhớ, tải luôn ô ở các mức zoom đi qua (đã có cache biên Cloudflare)
      maxTileCacheSize: 2048,
      cancelPendingTileRequestsWhileZooming: false,
    });
    mapRef.current = m;
    m.addControl(new maplibregl.NavigationControl({ showCompass: propsRef.current.showCompass !== false }), 'top-right');
    m.addControl(new maplibregl.GeolocateControl({}), 'top-right');
    m.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');

    // Điện thoại: dòng ghi nguồn bản đồ để thu gọn (nút ⓘ) — MapLibre mặc định mở sẵn tới khi người dùng kéo bản đồ.
    // Chỉ tự thu khi người dùng chưa tự bấm ⓘ mở ra.
    const box = container.current;
    let attribUserOpened = false;
    const collapseAttrib = () => {
      if (attribUserOpened || !window.matchMedia('(max-width: 720px)').matches) return;
      const el = box.querySelector('.maplibregl-ctrl-attrib.maplibregl-compact-show');
      if (el) { el.classList.remove('maplibregl-compact-show'); el.removeAttribute('open'); }
    };
    const onAttribClick = (e: MouseEvent) => { if ((e.target as Element | null)?.closest?.('.maplibregl-ctrl-attrib-button')) attribUserOpened = true; };
    box.addEventListener('click', onAttribClick, true);
    m.on('styledata', collapseAttrib);
    // Đang mở mà chạm lên bản đồ → đóng lại (trên màn hẹp nút ⓘ có thể nằm sát la bàn)
    m.on('click', () => { attribUserOpened = false; collapseAttrib(); });
    m.on('idle', collapseAttrib);

    m.on('load', () => {
      m.addSource('boundaries', { type: 'geojson', data: EMPTY as never });
      m.addSource('focus-boundary', { type: 'geojson', data: EMPTY as never });
      m.addSource('projects', { type: 'geojson', data: EMPTY as never, cluster: true, clusterRadius: 50, clusterMaxZoom: 12 });

      m.addLayer({ id: 'boundaries-fill', type: 'fill', source: 'boundaries', paint: { 'fill-color': '#f0a530', 'fill-opacity': 0 } }); // ranh giới chỉ khoanh viền, không phủ màu (lớp giữ lại làm mốc xếp ảnh quy hoạch)
      m.addLayer({ id: 'boundaries-line', type: 'line', source: 'boundaries', paint: { 'line-color': '#f0a530', 'line-width': 2 } });
      m.addLayer({ id: 'boundaries-selected', type: 'line', source: 'boundaries', filter: ['==', ['get', 'id'], ''],
        paint: { 'line-color': '#facc15', 'line-width': 3.5 } });
      m.addLayer({ id: 'focus-boundary-line', type: 'line', source: 'focus-boundary',
        paint: { 'line-color': '#facc15', 'line-width': 3, 'line-dasharray': [2, 1] } });
      m.addLayer({ id: 'clusters', type: 'circle', source: 'projects', filter: ['has', 'point_count'],
        paint: {
          'circle-color': ['step', ['get', 'point_count'], '#2e9e4f', 10, '#23883f', 50, '#1a6a31'],
          'circle-radius': ['step', ['get', 'point_count'], 16, 10, 22, 50, 28],
          'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2,
        } });
      m.addLayer({ id: 'cluster-count', type: 'symbol', source: 'projects', filter: ['has', 'point_count'],
        layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-font': LABEL_FONT, 'text-size': 13, 'text-allow-overlap': true },
        paint: { 'text-color': '#ffffff' } });
      m.addLayer({ id: 'project-point', type: 'circle', source: 'projects', filter: ['!', ['has', 'point_count']],
        paint: { 'circle-color': '#23883f', 'circle-radius': 8, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2.5 } });
      m.addLayer({ id: 'project-selected', type: 'circle', source: 'projects',
        filter: ['all', ['!', ['has', 'point_count']], ['==', ['get', 'id'], '']],
        paint: { 'circle-color': '#facc15', 'circle-radius': 11, 'circle-stroke-color': '#0f172a', 'circle-stroke-width': 2 } });
      m.addLayer({ id: 'project-label', type: 'symbol', source: 'projects', minzoom: 9, filter: ['!', ['has', 'point_count']],
        layout: { 'text-field': ['get', 'name'], 'text-font': LABEL_FONT, 'text-size': 13, 'text-offset': [0, 1.4], 'text-anchor': 'top' },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#0f172a', 'text-halo-width': 1.5 } });
      // Lô đất quy hoạch: nằm trên ảnh quy hoạch, dưới ranh giới/điểm dự án và sản phẩm
      m.addSource('parcels', { type: 'geojson', data: EMPTY as never, promoteId: 'id' });
      m.addLayer({ id: 'parcel-fill', type: 'fill', source: 'parcels', minzoom: PARCEL_MIN_ZOOM,
        paint: { 'fill-color': parcelColorExpr() as never, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 15, 0.45, 18, 0.6] } }, 'boundaries-line');
      m.addLayer({ id: 'parcel-3d', type: 'fill-extrusion', source: 'parcels', minzoom: PARCEL_MIN_ZOOM, layout: { visibility: 'none' },
        paint: {
          'fill-extrusion-color': parcelColorExpr() as never,
          'fill-extrusion-height': ['*', ['coalesce', ['get', 'floors'], 1], FLOOR_HEIGHT_M],
          'fill-extrusion-opacity': 0.85,
        } }, 'boundaries-line');
      m.addLayer({ id: 'parcel-line', type: 'line', source: 'parcels', minzoom: PARCEL_MIN_ZOOM,
        paint: { 'line-color': '#ffffff', 'line-opacity': 0.9, 'line-width': ['interpolate', ['linear'], ['zoom'], 15, 0.3, 18, 1, 20, 1.6] } }, 'boundaries-line');
      m.addLayer({ id: 'parcel-selected', type: 'line', source: 'parcels', filter: ['==', ['get', 'id'], ''],
        paint: { 'line-color': '#facc15', 'line-width': 3 } }, 'boundaries-line');
      m.addLayer({ id: 'parcel-label', type: 'symbol', source: 'parcels', minzoom: PARCEL_LABEL_MIN_ZOOM,
        layout: { 'text-field': ['get', 'label'], 'text-font': LABEL_FONT, 'text-size': ['interpolate', ['linear'], ['zoom'], 17.5, 9, 20, 13], 'text-padding': 1 },
        paint: { 'text-color': '#1f2937', 'text-halo-color': '#ffffff', 'text-halo-width': 1.2 } }, 'boundaries-line');
      m.on('pitchend', () => syncParcel3d.current());
      syncParcel3d.current();
      // Sản phẩm: hình lô (zoom lớn) + điểm gom cụm, màu theo trạng thái bán
      m.addSource('prop-shapes', { type: 'geojson', data: EMPTY as never });
      m.addSource('props', { type: 'geojson', data: EMPTY as never, cluster: true, clusterRadius: 40, clusterMaxZoom: 15 });
      m.addLayer({ id: 'prop-shape-fill', type: 'fill', source: 'prop-shapes', minzoom: SHAPES_MIN_ZOOM,
        paint: { 'fill-color': saleStatusColorExpr() as never, 'fill-opacity': 0.4 } });
      m.addLayer({ id: 'prop-shape-line', type: 'line', source: 'prop-shapes', minzoom: SHAPES_MIN_ZOOM,
        paint: { 'line-color': saleStatusColorExpr() as never, 'line-width': 1.2 } });
      m.addLayer({ id: 'prop-shape-selected', type: 'line', source: 'prop-shapes', filter: ['==', ['get', 'id'], ''],
        paint: { 'line-color': '#facc15', 'line-width': 3.5 } });
      m.addLayer({ id: 'prop-clusters', type: 'circle', source: 'props', filter: ['has', 'point_count'],
        paint: {
          'circle-color': '#334155', 'circle-opacity': 0.85,
          'circle-radius': ['step', ['get', 'point_count'], 13, 20, 17, 100, 22],
          'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5,
        } });
      m.addLayer({ id: 'prop-cluster-count', type: 'symbol', source: 'props', filter: ['has', 'point_count'],
        layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-font': LABEL_FONT, 'text-size': 12, 'text-allow-overlap': true },
        paint: { 'text-color': '#ffffff' } });
      m.addLayer({ id: 'prop-point', type: 'circle', source: 'props', filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-color': saleStatusColorExpr() as never,
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 4, 16, 6, 19, 9],
          'circle-stroke-color': ['case', ['==', ['get', 'id'], ''], '#facc15', '#ffffff'], 'circle-stroke-width': 1.5,
        } });
      m.addLayer({ id: 'prop-label', type: 'symbol', source: 'props', minzoom: 17, filter: ['!', ['has', 'point_count']],
        layout: { 'text-field': ['get', 'code'], 'text-font': LABEL_FONT, 'text-size': 11, 'text-offset': [0, 1], 'text-anchor': 'top' },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#0f172a', 'text-halo-width': 1.2 } });
      // Nhãn giá phía trên điểm sản phẩm, màu theo trạng thái bán; chồng nhau thì tự ẩn bớt
      m.addImage('price-pill', pricePill(), { sdf: true, pixelRatio: 2, stretchX: [[14, 26]], stretchY: [[14, 18]], content: [8, 6, 32, 26] });
      m.addLayer({ id: 'prop-price', type: 'symbol', source: 'props', minzoom: PRICE_MIN_ZOOM,
        filter: ['all', ['!', ['has', 'point_count']], ['has', 'priceTag']],
        layout: {
          'text-field': ['get', 'priceTag'], 'text-font': LABEL_FONT, 'text-size': 12,
          'text-anchor': 'bottom', 'text-offset': [0, -1.05],
          'icon-image': 'price-pill', 'icon-text-fit': 'both', 'icon-text-fit-padding': [1, 5, 1, 5], 'icon-anchor': 'bottom',
          'symbol-sort-key': ['case', ['in', ['get', 'saleStatus'], ['literal', ['sold', 'rented']]], 1, 0],
          'text-padding': 1,
        },
        paint: { 'icon-color': saleStatusColorExpr() as never, 'icon-halo-color': '#ffffff', 'icon-halo-width': 1,
          'text-color': '#ffffff' } });
      // Nhãn giá của sản phẩm đang chọn: to hơn, màu vàng, luôn hiện (kể cả khi xa hơn mức PRICE_MIN_ZOOM)
      m.addLayer({ id: 'prop-price-selected', type: 'symbol', source: 'props', filter: ['==', ['get', 'id'], ''],
        layout: {
          'text-field': ['coalesce', ['get', 'priceTag'], ['get', 'code']], 'text-font': LABEL_FONT, 'text-size': 15,
          'text-anchor': 'bottom', 'text-offset': [0, -1.1],
          'icon-image': 'price-pill', 'icon-text-fit': 'both', 'icon-text-fit-padding': [3, 8, 3, 8], 'icon-anchor': 'bottom',
          'text-allow-overlap': true, 'icon-allow-overlap': true,
        },
        paint: { 'icon-color': '#facc15', 'icon-halo-color': '#0f172a', 'icon-halo-width': 1.5, 'text-color': '#0f172a' } });
      m.addSource('panos', { type: 'geojson', data: EMPTY as never });
      m.addLayer({ id: 'pano-point', type: 'circle', source: 'panos', minzoom: 13,
        paint: { 'circle-color': '#7c3aed', 'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 4, 18, 9],
          'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } });
      m.addLayer({ id: 'pano-icon', type: 'symbol', source: 'panos', minzoom: 16,
        layout: { 'text-field': '360', 'text-font': LABEL_FONT, 'text-size': 9, 'text-allow-overlap': true },
        paint: { 'text-color': '#ffffff' } });
      // Tên dự án được ưu tiên hơn nhãn giá khi chồng nhau (MapLibre xếp chỗ cho lớp chữ nằm trên trước)
      m.moveLayer('project-label');
      setReady(true);
      propsRef.current.onMap?.(m);
    });

    // Một bộ xử lý click: ưu tiên đối tượng nằm trên cùng
    const popup = new Popup({ maxWidth: '320px', offset: 10 });
    popupRef.current = popup;
    popup.on('close', () => { if (m.getLayer('parcel-selected')) m.setFilter('parcel-selected', ['==', ['get', 'id'], '']); });
    m.on('click', (e) => {
      if (propsRef.current.drawing) return;
      // Ưu tiên: điểm/cụm dự án → đối tượng của lớp → ranh giới dự án (ranh giới phủ rộng nên xét sau cùng)
      const hits = m.queryRenderedFeatures(e.point);
      const rank = (id: string) => (id === 'pano-point' ? -1 : id === 'prop-point' || id === 'prop-price' || id === 'prop-price-selected' || id === 'prop-clusters' ? 0 : id === 'prop-shape-fill' ? 1
        : PARCEL_LAYERS.has(id) ? 1.5 : id === 'clusters' || id.startsWith('project-') ? 2 : id.startsWith('lyr-') ? 3 : id.startsWith('boundaries') ? 4 : 9);
      const f: MapGeoJSONFeature | undefined = hits
        .filter((x) => rank(x.layer.id) < 9)
        .sort((a, b) => rank(a.layer.id) - rank(b.layer.id))[0];
      if (!f) return;
      const id = f.layer.id;
      if (id === 'pano-point') {
        propsRef.current.onPanorama?.(String(f.properties.id));
      } else if (id === 'prop-clusters') {
        const src = m.getSource('props') as GeoJSONSource;
        src.getClusterExpansionZoom(f.properties.cluster_id as number).then((z) => {
          m.easeTo({ center: (f.geometry as unknown as { coordinates: [number, number] }).coordinates, zoom: z + 0.5 });
        });
      } else if (id === 'prop-point' || id === 'prop-price' || id === 'prop-price-selected' || id === 'prop-shape-fill') {
        // Điểm sản phẩm: lấy đúng toạ độ điểm (không phải chỗ bấm trên nhãn giá)
        const at = f.geometry.type === 'Point' ? (f.geometry.coordinates as [number, number]) : (e.lngLat.toArray() as [number, number]);
        openProperty.current(String(f.properties.id), at);
      } else if (PARCEL_LAYERS.has(id)) {
        const p = f.properties ?? {};
        // Lô đã có sản phẩm đang bán → mở sản phẩm; chưa có → thông tin lô theo quy hoạch
        if (p.propertyId) { openProperty.current(String(p.propertyId), e.lngLat.toArray() as [number, number]); return; }
        m.setFilter('parcel-selected', ['==', ['get', 'id'], String(p.id ?? '')]);
        popup.setLngLat(e.lngLat).setHTML(parcelPopupHtml(p)).addTo(m);
      } else if (id === 'clusters') {
        const src = m.getSource('projects') as GeoJSONSource;
        src.getClusterExpansionZoom(f.properties.cluster_id as number).then((z) => {
          m.easeTo({ center: (f.geometry as unknown as { coordinates: [number, number] }).coordinates, zoom: z });
        });
      } else if (PROJECT_LAYERS.has(id)) {
        if (f.properties.id) propsRef.current.onSelectProject?.(String(f.properties.id));
      } else {
        const layerId = layerIdFromMapLayer(id);
        const cfg = layerId ? added.current.get(layerId) : undefined;
        popup.setLngLat(e.lngLat).setHTML(featurePopupHtml(cfg?.title ?? 'Đối tượng', f.properties ?? {})).addTo(m);
      }
    });
    m.on('mousemove', (e) => {
      if (propsRef.current.drawing) return;
      const hit = m.queryRenderedFeatures(e.point).some((x) => x.layer.id === 'clusters' || x.layer.id === 'pano-point' || PROPERTY_LAYERS.has(x.layer.id) || PARCEL_LAYERS.has(x.layer.id) || PROJECT_LAYERS.has(x.layer.id) || x.layer.id.startsWith('lyr-'));
      m.getCanvas().style.cursor = hit ? 'pointer' : '';
    });

    return () => {
      box.removeEventListener('click', onAttribClick, true);
      overlayCtrl.current.forEach((c) => c.abort());
      propCtrl.current?.abort();
      parcelCtrl.current?.abort();
      propsRef.current.onMap?.(null);
      m.remove();
      mapRef.current = null;
    };
  }, []);

  // ---- Bản đồ nền ----
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready) return;
    applyBasemap(m, props.basemap);
  }, [ready, props.basemap]);

  // ---- Tải dự án + ranh giới theo vùng nhìn ----
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ctrl: AbortController | null = null;

    const reload = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        loadOverlay.current();
        loadProperties.current();
        loadParcels.current();
        if (!propsRef.current.showProjects) return;
        ctrl?.abort();
        ctrl = new AbortController();
        const bbox = bboxToParam(boundsOf(m));
        const zoom = m.getZoom();
        try {
          const [list, bounds] = await Promise.all([
            fetch(`${API}/projects?bbox=${bbox}&limit=1000`, { signal: ctrl.signal }).then((r) => (r.ok ? r.json() : [])) as Promise<PublicProject[]>,
            zoom >= BOUNDARY_MIN_ZOOM
              ? fetch(`${API}/projects/boundaries?bbox=${bbox}&zoom=${Math.round(zoom)}`, { signal: ctrl.signal }).then((r) => (r.ok ? r.json() : EMPTY))
              : Promise.resolve(EMPTY),
          ]);
          const points: GeoJsonFeatureCollection = {
            type: 'FeatureCollection',
            features: list.filter((p) => p.location).map((p) => ({
              type: 'Feature', geometry: { type: 'Point', coordinates: p.location },
              properties: { id: p.id, name: p.name, code: p.code, province: p.province },
            })),
          };
          (m.getSource('projects') as GeoJSONSource).setData(points as never);
          (m.getSource('boundaries') as GeoJSONSource).setData(bounds as never);
          propsRef.current.onProjectsInView?.(list);
        } catch (e) {
          if ((e as Error).name !== 'AbortError') propsRef.current.onProjectsInView?.([]);
        }
      }, 250);
    };

    m.on('moveend', reload);
    reload();
    return () => { m.off('moveend', reload); clearTimeout(timer); ctrl?.abort(); };
  }, [ready]);

  // ---- Đồng bộ lớp của dự án (thêm/xoá khi cấu hình thay đổi) ----
  const layersKey = useMemo(() => JSON.stringify(props.layers), [props.layers]);
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready) return;
    for (const [id, cfg] of added.current) {
      for (const lid of layerIdsOf(cfg)) if (m.getLayer(lid)) m.removeLayer(lid);
      if (m.getSource(sourceIdOf(id))) m.removeSource(sourceIdOf(id));
      overlayCtrl.current.get(id)?.abort();
    }
    added.current.clear();
    const { layers, layerState } = propsRef.current;
    for (const l of sortForRender(layers).map((x) => asTiled(x, propsRef.current.tilesUrl))) {
      const st = layerState[l.id] ?? { visible: l.isVisible, opacity: l.opacity };
      m.addSource(sourceIdOf(l.id), sourceSpec(l) as unknown as SourceSpecification);
      for (const spec of layerSpecs({ ...l, opacity: st.opacity }, st.visible)) {
        m.addLayer(spec as unknown as LayerSpecification, OVERLAY_ANCHOR);
      }
      added.current.set(l.id, l);
      prevVisible.current[l.id] = st.visible;
    }
    loadOverlay.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, layersKey]);

  // ---- Bật/tắt + độ trong suốt ----
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready) return;
    const turnedOn: string[] = [];
    for (const l of added.current.values()) {
      const st = props.layerState[l.id];
      if (!st) continue;
      for (const lid of layerIdsOf(l)) if (m.getLayer(lid)) m.setLayoutProperty(lid, 'visibility', st.visible ? 'visible' : 'none');
      for (const [lid, prop, val] of opacityUpdates(l, st.opacity)) if (m.getLayer(lid)) m.setPaintProperty(lid, prop, val);
      if (st.visible && !prevVisible.current[l.id]) turnedOn.push(l.id);
      prevVisible.current[l.id] = st.visible;
    }
    if (turnedOn.length) loadOverlay.current(turnedOn);
  }, [ready, props.layerState]);

  // ---- Thứ tự vẽ ----
  const orderKey = props.layerOrder.join(',');
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready) return;
    for (const id of props.layerOrder) {
      const cfg = added.current.get(id);
      if (!cfg) continue;
      for (const lid of layerIdsOf(cfg)) if (m.getLayer(lid)) m.moveLayer(lid, OVERLAY_ANCHOR);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, orderKey, layersKey]);

  // ---- Dự án đang chọn ----
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready) return;
    const sel = props.selectedProjectId ?? '';
    m.setFilter('project-selected', ['all', ['!', ['has', 'point_count']], ['==', ['get', 'id'], sel]]);
    m.setFilter('boundaries-selected', ['==', ['get', 'id'], sel]);  },[ready, props.selectedProjectId]);

  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready) return;
    const g = props.focusBoundary;
    (m.getSource('focus-boundary') as GeoJSONSource).setData(
      (g ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: g, properties: {} }] } : EMPTY) as never,
    );
  }, [ready, props.focusBoundary]);

  // ---- Bộ lọc sản phẩm đổi → tải lại ----
  useEffect(() => {
    if (ready) loadProperties.current();
  }, [ready, props.propertyQuery]);

  // ---- Chọn sản phẩm từ danh sách → bay tới + popup ----
  useEffect(() => {
    const m = mapRef.current;
    const s = props.selectedProperty;
    if (!m || !ready || !s) return;
    if (!props.onOpenProperty) m.easeTo({ center: s.location, zoom: Math.max(m.getZoom(), 17.5), duration: 700 });
    openProperty.current(s.id, s.location);
  }, [ready, props.selectedProperty?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Đóng thẻ sản phẩm → bỏ tô sáng, trả bản đồ về mặt phẳng ----
  const hadActive = useRef(false);
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready) return;
    if (props.activePropertyId) { hadActive.current = true; return; }
    if (!hadActive.current) return;
    hadActive.current = false;
    highlightProperty.current('');
    m.easeTo({ pitch: 0, bearing: 0, padding: { top: 0, left: 0, right: 0, bottom: 0 }, zoom: Math.min(m.getZoom(), 17.5), duration: 1200 });
  }, [ready, props.activePropertyId]);

  // ---- Điểm ảnh 360 ----
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready) return;
    (m.getSource('panos') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: (props.panoramas ?? []).map((p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: p.location }, properties: { id: p.id, title: p.title } })),
    } as never);
  }, [ready, props.panoramas]);

  // ---- Bay tới vùng ----
  useEffect(() => {
    const m = mapRef.current;
    const f = props.fitTo;
    if (!m || !ready || !f) return;
    m.fitBounds([[f.bbox[0], f.bbox[1]], [f.bbox[2], f.bbox[3]]], { padding: 48, maxZoom: 17, duration: 800 });
  }, [ready, props.fitTo?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={container} className="map" />;
}

/** Lớp geojson → nguồn ô bản đồ vector của API (lớp "features"); ô z16 đã đủ chi tiết nên phóng to hơn dùng lại ô z16. */
function asTiled(l: MapLayerConfig, tilesUrl?: (layerId: string) => string): MapLayerConfig {
  if (!tilesUrl || l.layerType !== 'geojson') return l;
  let url = tilesUrl(l.id);
  if (url.startsWith('/') && typeof window !== 'undefined') url = window.location.origin + url;
  return { ...l, layerType: 'vector_tiles', source: { ...l.source, url, sourceLayer: 'features', minzoom: 0, maxzoom: 16 } };
}
