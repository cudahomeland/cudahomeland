'use client';

import maplibregl, { GeoJSONSource, Map as MlMap, Marker } from 'maplibre-gl';
import { useEffect, useRef, useState } from 'react';
import type { AdminMapLayer, BBox, GeoJsonGeometry } from '@/shared/types';
import { bboxToParam, layerSpecs, saleStatusColorExpr, sortForRender, sourceIdOf, sourceSpec } from '@/shared/map-core';
import { baseStyle, Basemap, LABEL_FONT } from '@/lib/imagery';
import { geometryBBox } from '@/lib/property';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';
const EMPTY = { type: 'FeatureCollection', features: [] } as const;

export interface ParcelHit {
  id: string;
  parcelCode: string;
  /** Điểm đã bấm trong lô */
  at: [number, number];
}

interface Props {
  projectId: string;
  boundary?: GeoJsonGeometry | null;
  /** Chế độ chọn vị trí: bấm bản đồ để đặt điểm (hoặc bấm vào lô để gắn lô) */
  picking?: boolean;
  value?: [number, number] | null;
  onPick?: (p: [number, number]) => void;
  onParcel?: (p: ParcelHit) => void;
  onProperty?: (id: string) => void;
  selectedId?: string | null;
  /** Đổi giá trị để tải lại dữ liệu (sau khi lưu/nhập) */
  reloadKey?: number;
  /** Vùng cần bay tới khi mở (mặc định: ranh giới dự án hoặc vị trí đang chọn) */
  focus?: BBox | null;
  className?: string;
}

/** Bản đồ quản trị sản phẩm: lô đất (xám), sản phẩm (màu theo trạng thái bán), chọn vị trí. */
export default function PropertyAdminMap(p: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const marker = useRef<Marker | null>(null);
  const [ready, setReady] = useState(false);
  const [basemap, setBasemap] = useState<Basemap>('satellite');
  /** Ảnh quy hoạch / bản vẽ của dự án làm nền (để chọn vị trí chính xác) */
  const [plans, setPlans] = useState<AdminMapLayer[]>([]);
  const [showPlan, setShowPlan] = useState(true);
  const cb = useRef(p);
  cb.current = p;
  const reload = useRef<() => void>(() => undefined);

  useEffect(() => {
    const m = new maplibregl.Map({
      container: ref.current!, style: baseStyle('satellite'), center: [105.85, 21.03], zoom: 12,
      attributionControl: { compact: true }, maxPitch: 0,
    });
    m.dragRotate.disable();
    m.touchZoomRotate.disableRotation();
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    m.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
    m.on('load', () => {
      m.addSource('boundary', { type: 'geojson', data: EMPTY as never });
      m.addSource('parcels', { type: 'geojson', data: EMPTY as never });
      m.addSource('props', { type: 'geojson', data: EMPTY as never });
      m.addLayer({ id: 'boundary-line', type: 'line', source: 'boundary', paint: { 'line-color': '#facc15', 'line-width': 2, 'line-dasharray': [2, 1.5] } });
      m.addLayer({ id: 'parcel-fill', type: 'fill', source: 'parcels', paint: { 'fill-color': '#e2e8f0', 'fill-opacity': ['case', ['>', ['get', 'propertyCount'], 0], 0.08, 0.25] } });
      m.addLayer({ id: 'parcel-line', type: 'line', source: 'parcels', paint: { 'line-color': '#f8fafc', 'line-width': 1, 'line-opacity': 0.8 } });
      m.addLayer({ id: 'shape-fill', type: 'fill', source: 'props', filter: ['==', ['get', 'kind'], 'shape'],
        paint: { 'fill-color': saleStatusColorExpr() as never, 'fill-opacity': 0.45 } });
      m.addLayer({ id: 'shape-sel', type: 'line', source: 'props', filter: ['==', ['get', 'id'], ''], paint: { 'line-color': '#facc15', 'line-width': 3 } });
      m.addLayer({ id: 'parcel-label', type: 'symbol', source: 'parcels', minzoom: 17,
        layout: { 'text-field': ['get', 'parcelCode'], 'text-font': LABEL_FONT, 'text-size': 11 },
        paint: { 'text-color': '#fff', 'text-halo-color': '#0f172a', 'text-halo-width': 1.2 } });
      m.addLayer({ id: 'prop-point', type: 'circle', source: 'props', filter: ['==', ['get', 'kind'], 'point'],
        paint: {
          'circle-color': saleStatusColorExpr() as never, 'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 3, 17, 6],
          'circle-stroke-color': ['match', ['get', 'status'], 'published', '#ffffff', '#0f172a'], 'circle-stroke-width': 1.5,
        } });
      m.addLayer({ id: 'prop-label', type: 'symbol', source: 'props', minzoom: 17.5, filter: ['==', ['get', 'kind'], 'point'],
        layout: { 'text-field': ['get', 'code'], 'text-font': LABEL_FONT, 'text-size': 11, 'text-offset': [0, 1.1], 'text-anchor': 'top' },
        paint: { 'text-color': '#fff', 'text-halo-color': '#0f172a', 'text-halo-width': 1.2 } });
      setReady(true);
    });

    m.on('click', (e) => {
      const c = cb.current;
      const hits = m.queryRenderedFeatures(e.point, { layers: ['prop-point', 'shape-fill', 'parcel-fill'] });
      if (c.picking) {
        const parcel = hits.find((h) => h.layer.id === 'parcel-fill');
        const at: [number, number] = [Number(e.lngLat.lng.toFixed(7)), Number(e.lngLat.lat.toFixed(7))];
        if (parcel && c.onParcel) c.onParcel({ id: String(parcel.properties.id), parcelCode: String(parcel.properties.parcelCode), at });
        else c.onPick?.(at);
        return;
      }
      const prop = hits.find((h) => h.layer.id === 'prop-point' || h.layer.id === 'shape-fill');
      if (prop) c.onProperty?.(String(prop.properties.id));
    });
    m.on('mousemove', (e) => {
      const c = cb.current;
      const hit = m.queryRenderedFeatures(e.point, { layers: c.picking ? ['parcel-fill'] : ['prop-point', 'shape-fill'] }).length > 0;
      m.getCanvas().style.cursor = c.picking ? (hit ? 'pointer' : 'crosshair') : hit ? 'pointer' : '';
    });

    let ctrl: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    reload.current = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        ctrl?.abort();
        ctrl = new AbortController();
        const b = m.getBounds();
        const bbox = bboxToParam([Math.max(-180, b.getWest()), Math.max(-90, b.getSouth()), Math.min(180, b.getEast()), Math.min(90, b.getNorth())]);
        const pid = cb.current.projectId;
        const get = (u: string) => fetch(`${API}${u}`, { signal: ctrl!.signal, credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : EMPTY));
        try {
          const [parcels, props] = await Promise.all([
            get(`/admin/projects/${pid}/parcels/geojson?bbox=${bbox}`),
            get(`/admin/projects/${pid}/properties/map?bbox=${bbox}`),
          ]);
          (m.getSource('parcels') as GeoJSONSource | undefined)?.setData(parcels);
          (m.getSource('props') as GeoJSONSource | undefined)?.setData(props);
        } catch { /* bị huỷ */ }
      }, 200);
    };
    m.on('moveend', () => reload.current());
    map.current = m;
    return () => { ctrl?.abort(); clearTimeout(timer); m.remove(); map.current = null; };
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    m.setLayoutProperty('base-satellite', 'visibility', basemap === 'satellite' ? 'visible' : 'none');
    m.setLayoutProperty('base-streets', 'visibility', basemap === 'streets' ? 'visible' : 'none');
  }, [basemap, ready]);

  // Ranh giới + bay tới vùng ban đầu
  const fitted = useRef(false);
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    (m.getSource('boundary') as GeoJSONSource).setData((p.boundary ? { type: 'Feature', geometry: p.boundary, properties: {} } : EMPTY) as never);
    if (fitted.current) return;
    const target = p.focus ?? (p.value ? [p.value[0] - 0.0015, p.value[1] - 0.001, p.value[0] + 0.0015, p.value[1] + 0.001] as BBox : geometryBBox(p.boundary));
    if (target) {
      fitted.current = true;
      m.fitBounds([[target[0], target[1]], [target[2], target[3]]], { padding: 30, maxZoom: 18, duration: 0 });
    }
    reload.current();
  }, [ready, p.boundary, p.focus, p.value]);

  useEffect(() => { if (ready) reload.current(); }, [ready, p.reloadKey]);

  // Tải các lớp ảnh (ảnh JPG/PNG đã căn chỉnh, tile raster) của dự án – kể cả lớp chưa công bố
  useEffect(() => {
    const ctrl = new AbortController();
    fetch(`${API}/admin/projects/${p.projectId}/layers`, { signal: ctrl.signal, credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : []))
      .then((ls: AdminMapLayer[]) => setPlans(sortForRender(ls.filter((l) => l.status !== 'archived'
        && (l.layerType === 'image' ? l.source.coordinates?.length === 4 : (l.layerType === 'raster_xyz' || l.layerType === 'wms') && l.isVisible)))))
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [p.projectId]);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    const ids: string[] = [];
    for (const l of plans) {
      const src = sourceIdOf(l.id);
      if (!m.getSource(src)) m.addSource(src, sourceSpec(l) as never);
      for (const spec of layerSpecs({ ...l, opacity: Math.max(l.opacity, 0.85) }, true)) {
        ids.push(String(spec.id));
        if (!m.getLayer(String(spec.id))) m.addLayer(spec as never, 'boundary-line'); // dưới ranh giới, lô và sản phẩm
      }
    }
    return () => {
      if (!map.current) return;
      for (const id of ids) if (m.getLayer(id)) m.removeLayer(id);
      for (const l of plans) if (m.getSource(sourceIdOf(l.id))) m.removeSource(sourceIdOf(l.id));
    };
  }, [ready, plans]);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    for (const l of plans) {
      const id = `lyr-${l.id}-raster`;
      if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', showPlan ? 'visible' : 'none');
    }
  }, [ready, plans, showPlan]);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    m.setFilter('shape-sel', ['==', ['get', 'id'], p.selectedId ?? '']);
  }, [ready, p.selectedId]);

  // Điểm đang chọn (kéo được)
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    if (!p.value) { marker.current?.remove(); marker.current = null; return; }
    if (!marker.current) {
      marker.current = new maplibregl.Marker({ color: '#facc15', draggable: true }).setLngLat(p.value).addTo(m);
      marker.current.on('dragend', () => {
        const ll = marker.current!.getLngLat();
        cb.current.onPick?.([Number(ll.lng.toFixed(7)), Number(ll.lat.toFixed(7))]);
      });
    } else marker.current.setLngLat(p.value);
    marker.current.setDraggable(!!p.onPick);
  }, [ready, p.value, p.onPick]);

  return (
    <div className={`prop-map ${p.className ?? ''}`}>
      <div ref={ref} className="map" />
      <div className="basemaps" role="group" aria-label="Bản đồ nền">
        <button type="button" aria-pressed={basemap === 'satellite'} onClick={() => setBasemap('satellite')}>Vệ tinh</button>
        <button type="button" aria-pressed={basemap === 'streets'} onClick={() => setBasemap('streets')}>Bản đồ</button>
        {plans.length > 0 && (
          <button type="button" aria-pressed={showPlan} onClick={() => setShowPlan((x) => !x)} title="Bật/tắt ảnh quy hoạch của dự án">Ảnh quy hoạch</button>
        )}
      </div>
    </div>
  );
}
