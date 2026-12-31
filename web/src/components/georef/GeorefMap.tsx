'use client';

import maplibregl, { GeoJSONSource, ImageSource, Map as MlMap } from 'maplibre-gl';
import { useEffect, useRef, useState } from 'react';
import type { BBox, ControlPoint, GeoJsonFeatureCollection, GeoJsonGeometry, ImagePlacement } from '@/shared/types';
import { Local, placementCorners } from '@/lib/placement';
import { applyBasemap, baseStyle, Basemap, LABEL_FONT } from '@/lib/imagery';

type XY = [number, number];
const EMPTY = { type: 'FeatureCollection', features: [] } as const;

export type Overlay =
  | { kind: 'image'; url: string; corners: XY[]; opacity: number }
  | { kind: 'vector'; data: GeoJsonFeatureCollection; color: string; opacity: number }
  | null;

interface Props {
  basemap: Basemap;
  boundary: GeoJsonGeometry | null;
  points: ControlPoint[];
  /** Vị trí dự đoán của từng điểm theo phép biến đổi hiện tại → vẽ vector sai số */
  predicted?: Record<string, XY>;
  pending?: XY | null;
  selectedId?: string | null;
  outliers?: Set<string>;
  overlay: Overlay;
  picking: boolean;
  onPick: (p: XY) => void;
  onSelect?: (id: string) => void;
  fitTo: { bbox: BBox; key: number } | null;
  /** Đặt ảnh bằng tay: tay nắm ✥ (dời) ở tâm và ↻ (xoay + phóng) ở góc phải-trên ảnh */
  place?: { pl: ImagePlacement; aspect: number; onChange: (pl: ImagePlacement) => void } | null;
}

/** Khung bản đồ vệ tinh của màn hình căn chỉnh. */
export default function GeorefMap(p: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const [ready, setReady] = useState(false);
  const cb = useRef(p);
  cb.current = p;

  useEffect(() => {
    const m = new maplibregl.Map({
      container: ref.current!, style: baseStyle(p.basemap), center: [105.85, 21.03], zoom: 12,
      attributionControl: { compact: true }, maxPitch: 0,
    });
    m.dragRotate.disable();
    m.touchZoomRotate.disableRotation();
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    m.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
    m.on('load', () => {
      m.addSource('boundary', { type: 'geojson', data: EMPTY as never });
      m.addLayer({ id: 'boundary-line', type: 'line', source: 'boundary', paint: { 'line-color': '#facc15', 'line-width': 2, 'line-dasharray': [2, 1.5] } });
      m.addSource('ov-vec', { type: 'geojson', data: EMPTY as never });
      m.addLayer({ id: 'ov-fill', type: 'fill', source: 'ov-vec', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#e11d48', 'fill-opacity': 0.1 } });
      m.addLayer({ id: 'ov-line', type: 'line', source: 'ov-vec', paint: { 'line-color': '#e11d48', 'line-width': 1.5 } });
      m.addLayer({ id: 'ov-text', type: 'symbol', source: 'ov-vec', filter: ['has', 'text'], minzoom: 16,
        layout: { 'text-field': ['get', 'text'], 'text-font': LABEL_FONT, 'text-size': 11 },
        paint: { 'text-color': '#fff', 'text-halo-color': '#000', 'text-halo-width': 1 } });
      m.addSource('resid', { type: 'geojson', data: EMPTY as never });
      m.addLayer({ id: 'resid-line', type: 'line', source: 'resid', paint: { 'line-color': '#f43f5e', 'line-width': 2 } });
      m.addSource('gcp', { type: 'geojson', data: EMPTY as never });
      m.addLayer({ id: 'gcp-circle', type: 'circle', source: 'gcp', paint: {
        'circle-radius': ['case', ['get', 'selected'], 7, 5],
        'circle-color': ['match', ['get', 'state'], 'off', '#94a3b8', 'outlier', '#dc2626', 'selected', '#f59e0b', 'pending', '#16a34a', '#2563eb'],
        'circle-stroke-color': '#fff', 'circle-stroke-width': 2,
      } });
      m.addLayer({ id: 'gcp-label', type: 'symbol', source: 'gcp', layout: {
        'text-field': ['get', 'id'], 'text-font': LABEL_FONT, 'text-size': 13, 'text-offset': [0.9, -0.9], 'text-anchor': 'left',
        'text-allow-overlap': true,
      }, paint: { 'text-color': '#fff', 'text-halo-color': '#1e3a8a', 'text-halo-width': 2 } });
      setReady(true);
    });
    m.on('click', (e) => {
      const c = cb.current;
      if (!c.picking && c.onSelect) {
        const hit = m.queryRenderedFeatures([[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]], { layers: ['gcp-circle'] })[0];
        if (hit && hit.properties?.id !== '?') { c.onSelect(String(hit.properties?.id)); return; }
      }
      if (c.picking) c.onPick([Number(e.lngLat.lng.toFixed(8)), Number(e.lngLat.lat.toFixed(8))]);
    });
    map.current = m;
    return () => { m.remove(); map.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    applyBasemap(m, p.basemap);
  }, [p.basemap, ready]);

  useEffect(() => {
    if (!ready) return;
    (map.current!.getSource('boundary') as GeoJSONSource).setData((p.boundary
      ? { type: 'Feature', geometry: p.boundary, properties: {} } : EMPTY) as never);
  }, [p.boundary, ready]);

  useEffect(() => {
    if (!ready) return;
    const feats = p.points.map((pt) => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: pt.dst },
      properties: {
        id: pt.id, selected: pt.id === p.selectedId,
        state: !pt.enabled ? 'off' : p.outliers?.has(pt.id) ? 'outlier' : pt.id === p.selectedId ? 'selected' : 'on',
      },
    }));
    if (p.pending) feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: p.pending }, properties: { id: '?', selected: true, state: 'pending' } });
    (map.current!.getSource('gcp') as GeoJSONSource).setData({ type: 'FeatureCollection', features: feats } as never);
    const lines = p.points.filter((pt) => pt.enabled && p.predicted?.[pt.id]).map((pt) => ({
      type: 'Feature', geometry: { type: 'LineString', coordinates: [pt.dst, p.predicted![pt.id]] }, properties: {},
    }));
    (map.current!.getSource('resid') as GeoJSONSource).setData({ type: 'FeatureCollection', features: lines } as never);
  }, [p.points, p.pending, p.selectedId, p.outliers, p.predicted, ready]);

  // Lớp xem trước (bản vẽ đã căn chỉnh chồng lên ảnh vệ tinh)
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    const ov = p.overlay;
    const vec = m.getSource('ov-vec') as GeoJSONSource;
    if (ov?.kind === 'vector') {
      vec.setData(ov.data as never);
      m.setPaintProperty('ov-line', 'line-color', ov.color);
      m.setPaintProperty('ov-fill', 'fill-color', ov.color);
      m.setPaintProperty('ov-line', 'line-opacity', ov.opacity);
      m.setPaintProperty('ov-fill', 'fill-opacity', 0.12 * ov.opacity);
    } else vec.setData(EMPTY as never);

    const img = m.getSource('ov-img') as ImageSource | undefined;
    if (ov?.kind === 'image') {
      const coords = ov.corners as [XY, XY, XY, XY];
      if (!img) {
        m.addSource('ov-img', { type: 'image', url: ov.url, coordinates: coords });
        m.addLayer({ id: 'ov-img', type: 'raster', source: 'ov-img', paint: { 'raster-opacity': ov.opacity, 'raster-fade-duration': 0 } }, 'boundary-line');
      } else {
        img.setCoordinates(coords);
        m.setPaintProperty('ov-img', 'raster-opacity', ov.opacity);
      }
    } else if (img) {
      m.removeLayer('ov-img');
      m.removeSource('ov-img');
    }
  }, [p.overlay, ready]);

  useEffect(() => {
    if (!ready || !p.fitTo) return;
    const [a, b, c, d] = p.fitTo.bbox;
    map.current!.fitBounds([[a, b], [c, d]], { padding: 40, maxZoom: 18, duration: 600 });
  }, [p.fitTo, ready]);

  useEffect(() => {
    if (map.current) map.current.getCanvas().style.cursor = p.picking ? 'crosshair' : '';
  }, [p.picking, ready]);

  // Tay nắm đặt ảnh (giống mục Cao tầng)
  const handles = useRef<{ move: maplibregl.Marker; corner: maplibregl.Marker; dragging: boolean } | null>(null);
  const placing = !!p.place;
  const aspect = p.place?.aspect ?? 1;
  useEffect(() => {
    const m = map.current;
    if (!m || !ready || !placing) return;
    const cur = () => cb.current.place!;
    const mk = (cls: string, text: string, title: string) => { const el = document.createElement('div'); el.className = `hr-ov-handle ${cls}`; el.textContent = text; el.title = title; el.setAttribute('aria-label', title); return el; };
    const pl0 = cur().pl;
    const move = new maplibregl.Marker({ element: mk('move', '✥', 'Kéo để dời ảnh'), draggable: true }).setLngLat([pl0.lng, pl0.lat]).addTo(m);
    const corner = new maplibregl.Marker({ element: mk('rot', '↻', 'Kéo để xoay và phóng to / thu nhỏ ảnh'), draggable: true }).setLngLat(placementCorners(pl0, aspect)[1] as XY).addTo(m);
    const hs = { move, corner, dragging: false };
    handles.current = hs;
    for (const k of [move, corner]) { k.on('dragstart', () => { hs.dragging = true; }); k.on('dragend', () => { hs.dragging = false; }); }
    move.on('drag', () => {
      const c = cur(); const ll = move.getLngLat();
      const next = { ...c.pl, lng: +ll.lng.toFixed(8), lat: +ll.lat.toFixed(8) };
      c.onChange(next); corner.setLngLat(placementCorners(next, aspect)[1] as XY);
    });
    corner.on('drag', () => {
      const c = cur(); const ll = corner.getLngLat();
      const [dx, dy] = new Local([c.pl.lng, c.pl.lat]).toM([ll.lng, ll.lat]);
      const width = Math.max(1, (2 * Math.hypot(dx, dy)) / Math.sqrt(1 + aspect * aspect));
      const rot = -((Math.atan2(dy, dx) - Math.atan(aspect)) * 180) / Math.PI;
      c.onChange({ ...c.pl, width: Math.round(width * 100) / 100, rotation: Math.round((((rot % 360) + 360) % 360) * 100) / 100 });
    });
    corner.on('dragend', () => corner.setLngLat(placementCorners(cur().pl, aspect)[1] as XY));
    return () => { move.remove(); corner.remove(); handles.current = null; };
  }, [ready, placing, aspect]);
  // gõ số xoay / bề rộng → đưa tay nắm về đúng chỗ
  useEffect(() => {
    const h = handles.current;
    if (!h || h.dragging || !p.place) return;
    h.move.setLngLat([p.place.pl.lng, p.place.pl.lat]);
    h.corner.setLngLat(placementCorners(p.place.pl, aspect)[1] as XY);
  }, [p.place, aspect]);

  return <div ref={ref} className="georef-map" />;
}
