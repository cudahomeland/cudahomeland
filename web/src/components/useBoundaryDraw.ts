'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { GeoJSONSource, Map as MlMap, MapLayerMouseEvent, MapMouseEvent, MapTouchEvent } from 'maplibre-gl';
import type { GeoJsonGeometry } from '@/shared/types';

export type LngLat = [number, number];

const SRC = 'draw-boundary';
const LAYERS = ['draw-fill', 'draw-line', 'draw-mid', 'draw-vertex'] as const;
const R = 6378137;

/** Diện tích (m²) của đa giác trên mặt cầu – đủ chính xác để hiển thị cho người dùng. */
export function ringAreaM2(pts: LngLat[]): number {
  if (pts.length < 3) return 0;
  const rad = (d: number) => (d * Math.PI) / 180;
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [l1, p1] = pts[i];
    const [l2, p2] = pts[(i + 1) % pts.length];
    s += rad(l2 - l1) * (2 + Math.sin(rad(p1)) + Math.sin(rad(p2)));
  }
  return Math.abs((s * R * R) / 2);
}

export function formatArea(m2: number): string {
  if (m2 >= 10_000) return `${(m2 / 10_000).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} ha`;
  return `${Math.round(m2).toLocaleString('vi-VN')} m²`;
}

/** Lấy các đỉnh để sửa tiếp từ ranh giới hiện có (chỉ khi ranh giới là một vùng, không có lỗ). */
export function ringFromBoundary(g: GeoJsonGeometry | null | undefined): LngLat[] | null {
  if (!g) return null;
  const c = (g as { coordinates?: unknown }).coordinates as number[][][] | number[][][][] | undefined;
  const polys = (g.type === 'Polygon' ? [c] : g.type === 'MultiPolygon' ? c : null) as number[][][][] | null;
  if (!polys || polys.length !== 1 || polys[0].length !== 1) return null;
  const ring = polys[0][0] as LngLat[];
  return ring.slice(0, -1).map(([x, y]) => [x, y]);
}

/** Đọc toạ độ dán từ Google Maps ("21.0278, 105.8342" = vĩ độ, kinh độ) hoặc dạng kinh độ, vĩ độ. */
export function parseLatLng(text: string): LngLat | null {
  const m = text.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  // Việt Nam: vĩ độ ~8–24, kinh độ ~102–118 → số nào > 90 là kinh độ
  const [lng, lat] = Math.abs(a) > 90 ? [a, b] : [b, a];
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return [lng, lat];
}

const round = (v: number) => Number(v.toFixed(7));

function toGeoJson(pts: LngLat[]) {
  const features: unknown[] = [];
  if (pts.length >= 3) features.push({ type: 'Feature', properties: { kind: 'area' }, geometry: { type: 'Polygon', coordinates: [[...pts, pts[0]]] } });
  if (pts.length >= 2) {
    features.push({ type: 'Feature', properties: { kind: 'edge' },
      geometry: { type: 'LineString', coordinates: pts.length >= 3 ? [...pts, pts[0]] : pts } });
  }
  pts.forEach((p, i) => features.push({ type: 'Feature', properties: { kind: 'vertex', i, first: i === 0 }, geometry: { type: 'Point', coordinates: p } }));
  if (pts.length >= 2) {
    const edges = pts.length >= 3 ? pts.length : 1;
    for (let i = 0; i < edges; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      features.push({ type: 'Feature', properties: { kind: 'mid', i: i + 1 },
        geometry: { type: 'Point', coordinates: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] } });
    }
  }
  return { type: 'FeatureCollection', features };
}

/**
 * Vẽ ranh giới dự án trực tiếp trên bản đồ MapLibre:
 * bấm để thêm góc, kéo góc để sửa, bấm điểm giữa cạnh để chèn góc, bấm chuột phải (hoặc giữ lâu) vào góc để xoá.
 */
export function useBoundaryDraw(map: MlMap | null, active: boolean) {
  const [points, setPoints] = useState<LngLat[]>([]);
  const [history, setHistory] = useState<LngLat[][]>([]);
  const pts = useRef(points);
  pts.current = points;

  const commit = useCallback((next: LngLat[]) => {
    setHistory((h) => [...h.slice(-50), pts.current]);
    setPoints(next);
  }, []);
  const undo = useCallback(() => {
    setHistory((h) => {
      if (!h.length) return h;
      setPoints(h[h.length - 1]);
      return h.slice(0, -1);
    });
  }, []);
  const reset = useCallback((initial: LngLat[]) => { setHistory([]); setPoints(initial); }, []);

  // Thêm nguồn/lớp vẽ khi bật, gỡ khi tắt
  useEffect(() => {
    if (!map || !active) return;
    if (!map.getSource(SRC)) {
      map.addSource(SRC, { type: 'geojson', data: toGeoJson([]) as never });
      map.addLayer({ id: 'draw-fill', type: 'fill', source: SRC, filter: ['==', ['get', 'kind'], 'area'],
        paint: { 'fill-color': '#facc15', 'fill-opacity': 0.15 } });
      map.addLayer({ id: 'draw-line', type: 'line', source: SRC, filter: ['==', ['get', 'kind'], 'edge'],
        paint: { 'line-color': '#facc15', 'line-width': 2.5 } });
      map.addLayer({ id: 'draw-mid', type: 'circle', source: SRC, filter: ['==', ['get', 'kind'], 'mid'],
        paint: { 'circle-radius': 4, 'circle-color': '#facc15', 'circle-opacity': 0.55, 'circle-stroke-color': '#0f172a', 'circle-stroke-width': 1 } });
      map.addLayer({ id: 'draw-vertex', type: 'circle', source: SRC, filter: ['==', ['get', 'kind'], 'vertex'],
        paint: { 'circle-radius': 6.5, 'circle-color': ['case', ['get', 'first'], '#f97316', '#ffffff'],
          'circle-stroke-color': '#0f172a', 'circle-stroke-width': 2 } });
    }
    map.doubleClickZoom.disable();
    const canvas = map.getCanvas();

    let drag: number | null = null;
    let moved = false;
    let before: LngLat[] | null = null;
    let longPress: ReturnType<typeof setTimeout> | undefined;

    const hit = (e: MapMouseEvent | MapTouchEvent, layer: string) => map.queryRenderedFeatures(
      [[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]], { layers: [layer] })[0];
    const removeAt = (i: number) => commit(pts.current.filter((_, k) => k !== i));

    const startDrag = (e: MapLayerMouseEvent | MapTouchEvent) => {
      const v = hit(e, 'draw-vertex');
      if (!v) return false;
      e.preventDefault();
      drag = Number(v.properties.i);
      moved = false;
      before = pts.current;
      map.dragPan.disable();
      return true;
    };
    const onDown = (e: MapLayerMouseEvent) => { if (e.originalEvent.button === 0) startDrag(e); };
    const onTouchStart = (e: MapTouchEvent) => {
      if (e.points.length !== 1 || !startDrag(e)) return;
      const i = drag!;
      longPress = setTimeout(() => { if (!moved) { drag = null; map.dragPan.enable(); removeAt(i); } }, 650);
    };
    const onMove = (e: MapMouseEvent | MapTouchEvent) => {
      if (drag === null) {
        if (e.type === 'mousemove') {
          canvas.style.cursor = hit(e, 'draw-vertex') ? 'move' : hit(e, 'draw-mid') ? 'copy' : 'crosshair';
        }
        return;
      }
      moved = true;
      clearTimeout(longPress);
      const i = drag;
      const p: LngLat = [round(e.lngLat.lng), round(e.lngLat.lat)];
      setPoints(pts.current.map((q, k) => (k === i ? p : q)));
    };
    const onUp = () => {
      clearTimeout(longPress);
      if (drag === null) return;
      map.dragPan.enable();
      if (moved && before) setHistory((h) => [...h.slice(-50), before!]);
      drag = null;
      setTimeout(() => { moved = false; }, 0);
    };
    const onClick = (e: MapMouseEvent) => {
      if (moved) return;
      if (hit(e, 'draw-vertex')) return;
      const mid = hit(e, 'draw-mid');
      const p: LngLat = [round(e.lngLat.lng), round(e.lngLat.lat)];
      if (mid) {
        const at = Number(mid.properties.i);
        commit([...pts.current.slice(0, at), p, ...pts.current.slice(at)]);
      } else {
        commit([...pts.current, p]);
      }
    };
    const onContext = (e: MapMouseEvent) => {
      const v = hit(e, 'draw-vertex');
      if (!v) return;
      e.preventDefault();
      removeAt(Number(v.properties.i));
    };

    map.on('mousedown', 'draw-vertex', onDown);
    map.on('touchstart', onTouchStart);
    map.on('mousemove', onMove);
    map.on('touchmove', onMove);
    map.on('mouseup', onUp);
    map.on('touchend', onUp);
    map.on('click', onClick);
    map.on('contextmenu', onContext);
    canvas.style.cursor = 'crosshair';
    return () => {
      clearTimeout(longPress);
      map.off('mousedown', 'draw-vertex', onDown);
      map.off('touchstart', onTouchStart);
      map.off('mousemove', onMove);
      map.off('touchmove', onMove);
      map.off('mouseup', onUp);
      map.off('touchend', onUp);
      map.off('click', onClick);
      map.off('contextmenu', onContext);
      map.dragPan.enable();
      map.doubleClickZoom.enable();
      canvas.style.cursor = '';
      // Bản đồ có thể đã bị huỷ
      if (map.getStyle()) {
        for (const id of LAYERS) if (map.getLayer(id)) map.removeLayer(id);
        if (map.getSource(SRC)) map.removeSource(SRC);
      }
    };
  }, [map, active, commit]);

  // Vẽ lại khi đỉnh thay đổi
  useEffect(() => {
    if (!map || !active) return;
    (map.getSource(SRC) as GeoJSONSource | undefined)?.setData(toGeoJson(points) as never);
  }, [map, active, points]);

  return { points, undo, canUndo: history.length > 0, reset, clear: () => commit([]) };
}
