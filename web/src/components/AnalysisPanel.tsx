'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import maplibregl, { GeoJSONSource, Map as MlMap, Marker } from 'maplibre-gl';
import type { ComparedProject, ProjectComparison, PublicProject, RadiusAnalysis } from '@/shared/types';
import { ANALYSIS_RADII } from '@/shared/types';
import { circleRing, destination, formatDistance, formatPriceVnd } from '@/shared/map-core';
import { LABEL_FONT } from '@/lib/imagery';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';
type LngLat = [number, number];

const RING_COLOR: Record<number, string> = { 500: '#f97316', 1000: '#facc15', 3000: '#22d3ee', 5000: '#a78bfa' };
const COMPARE_COLORS = ['#f43f5e', '#3b82f6', '#22c55e', '#f59e0b'];
const SRC = 'analysis';
const LAYERS = ['ana-fill', 'ana-line', 'ana-link', 'ana-label', 'ana-point', 'ana-point-label'];
const EMPTY = { type: 'FeatureCollection', features: [] };

const price = (v: number | null) => (v === null ? '–' : formatPriceVnd(v));
const priceRange = (a: number | null, b: number | null) => (a === null ? '–' : a === b ? price(a) : `${price(a)} – ${price(b)}`);
const perM2 = (v: number | null) => (v === null ? '–' : `${formatPriceVnd(v)}/m²`);

interface Props {
  map: MlMap | null;
  /** Dự án đang mở (làm tâm mặc định, mặc định có trong danh sách so sánh) */
  project: PublicProject | null;
  onClose: () => void;
  /** Đang chờ người dùng bấm chọn điểm trên bản đồ */
  onPickingChange: (picking: boolean) => void;
  onSelectProject: (id: string) => void;
}

/** Công cụ phân tích vị trí: vùng bán kính 500 m – 5 km và so sánh vị trí giữa các dự án. */
export default function AnalysisPanel({ map, project, onClose, onPickingChange, onSelectProject }: Props) {
  const [tab, setTab] = useState<'radius' | 'compare'>('radius');
  const [center, setCenter] = useState<LngLat | null>(project?.location ?? null);
  const [radii, setRadii] = useState<number[]>([...ANALYSIS_RADII]);
  const [stats, setStats] = useState<RadiusAnalysis | null>(null);
  const [picking, setPicking] = useState(false);
  const [compareIds, setCompareIds] = useState<string[]>(project ? [project.id] : []);
  const [comparison, setComparison] = useState<ProjectComparison | null>(null);
  const [search, setSearch] = useState('');
  const [suggest, setSuggest] = useState<PublicProject[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const marker = useRef<Marker | null>(null);

  useEffect(() => { onPickingChange(picking); }, [picking, onPickingChange]);
  useEffect(() => () => onPickingChange(false), [onPickingChange]);

  // Đổi dự án đang mở → lấy làm tâm
  useEffect(() => {
    if (project?.location) setCenter(project.location);
    if (project) setCompareIds((ids) => (ids.includes(project.id) ? ids : [project.id, ...ids].slice(0, 4)));
  }, [project]);

  // ---- Lớp vẽ trên bản đồ ----
  useEffect(() => {
    if (!map) return;
    if (!map.getSource(SRC)) {
      map.addSource(SRC, { type: 'geojson', data: EMPTY as never });
      map.addLayer({ id: 'ana-fill', type: 'fill', source: SRC, filter: ['==', ['get', 'kind'], 'ring'],
        paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.06 } });
      map.addLayer({ id: 'ana-line', type: 'line', source: SRC, filter: ['==', ['get', 'kind'], 'ring'],
        paint: { 'line-color': ['get', 'color'], 'line-width': 2, 'line-dasharray': [3, 2] } });
      map.addLayer({ id: 'ana-link', type: 'line', source: SRC, filter: ['==', ['get', 'kind'], 'link'],
        paint: { 'line-color': '#ffffff', 'line-width': 2, 'line-dasharray': [2, 2] } });
      map.addLayer({ id: 'ana-label', type: 'symbol', source: SRC, filter: ['==', ['get', 'kind'], 'label'],
        layout: { 'text-field': ['get', 'text'], 'text-font': LABEL_FONT, 'text-size': 12, 'symbol-placement': 'point',
          'text-allow-overlap': true },
        paint: { 'text-color': ['get', 'color'], 'text-halo-color': '#0f172a', 'text-halo-width': 1.6 } });
      map.addLayer({ id: 'ana-point', type: 'circle', source: SRC, filter: ['==', ['get', 'kind'], 'project'],
        paint: { 'circle-radius': 11, 'circle-color': ['get', 'color'], 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } });
      map.addLayer({ id: 'ana-point-label', type: 'symbol', source: SRC, filter: ['==', ['get', 'kind'], 'project'],
        layout: { 'text-field': ['get', 'text'], 'text-font': LABEL_FONT, 'text-size': 12, 'text-allow-overlap': true },
        paint: { 'text-color': '#ffffff' } });
    }
    return () => {
      marker.current?.remove();
      marker.current = null;
      if (!map.getStyle()) return;
      for (const id of LAYERS) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(SRC)) map.removeSource(SRC);
    };
  }, [map]);

  const setData = useCallback((features: unknown[]) => {
    (map?.getSource(SRC) as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features } as never);
  }, [map]);

  // ---- Bán kính: vẽ vòng + điểm tâm kéo được ----
  useEffect(() => {
    if (!map || tab !== 'radius') return;
    if (!center) { setData([]); marker.current?.remove(); marker.current = null; return; }
    const features: unknown[] = [];
    for (const r of [...radii].sort((a, b) => b - a)) {
      const color = RING_COLOR[r] ?? '#ffffff';
      features.push({ type: 'Feature', properties: { kind: 'ring', color }, geometry: { type: 'Polygon', coordinates: [circleRing(center, r)] } });
      features.push({ type: 'Feature', properties: { kind: 'label', color, text: formatDistance(r) },
        geometry: { type: 'Point', coordinates: destination(center, r, 0) } });
    }
    setData(features);
    if (!marker.current) {
      marker.current = new maplibregl.Marker({ color: '#ef4444', draggable: true }).setLngLat(center).addTo(map);
      marker.current.on('dragend', () => {
        const ll = marker.current!.getLngLat();
        setCenter([Number(ll.lng.toFixed(6)), Number(ll.lat.toFixed(6))]);
      });
    } else marker.current.setLngLat(center);
  }, [map, tab, center, radii, setData]);

  // Tab so sánh không dùng điểm tâm
  useEffect(() => {
    if (tab !== 'radius') { marker.current?.remove(); marker.current = null; }
  }, [tab]);

  // Bay tới vùng 5 km khi đổi tâm bằng cách chọn dự án / bấm "Xem toàn vùng"
  const fitRadius = useCallback(() => {
    if (!map || !center || !radii.length) return;
    const r = Math.max(...radii);
    const sw = destination(destination(center, r, 180), r, 270);
    const ne = destination(destination(center, r, 0), r, 90);
    map.fitBounds([sw, ne], { padding: 30, duration: 600 });
  }, [map, center, radii]);

  // Chọn điểm bằng cách bấm bản đồ
  useEffect(() => {
    if (!map || !picking) return;
    const onClick = (e: maplibregl.MapMouseEvent) => {
      setCenter([Number(e.lngLat.lng.toFixed(6)), Number(e.lngLat.lat.toFixed(6))]);
      setPicking(false);
    };
    map.getCanvas().style.cursor = 'crosshair';
    map.once('click', onClick);
    return () => { map.off('click', onClick); map.getCanvas().style.cursor = ''; };
  }, [map, picking]);

  // Thống kê theo vùng
  useEffect(() => {
    if (tab !== 'radius' || !center || !radii.length) { setStats(null); return; }
    const ctrl = new AbortController();
    setLoading(true);
    fetch(`${API}/analysis/radius?lng=${center[0]}&lat=${center[1]}&radii=${radii.join(',')}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: RadiusAnalysis) => { setStats(d); setError(null); })
      .catch((e) => { if ((e as Error).name !== 'AbortError') setError('Không tải được số liệu phân tích.'); })
      .finally(() => setLoading(false));
    return () => ctrl.abort();
  }, [tab, center, radii]);

  // ---- So sánh dự án ----
  useEffect(() => {
    const q = search.trim();
    if (!q) { setSuggest([]); return; }
    const t = setTimeout(() => {
      fetch(`${API}/projects?q=${encodeURIComponent(q)}&limit=8`).then((r) => (r.ok ? r.json() : []))
        .then((d: PublicProject[]) => setSuggest(d)).catch(() => setSuggest([]));
    }, 250);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (tab !== 'compare' || compareIds.length < 2) { setComparison(null); if (tab === 'compare') setData([]); return; }
    const ctrl = new AbortController();
    setLoading(true);
    fetch(`${API}/analysis/compare?ids=${compareIds.join(',')}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: ProjectComparison) => { setComparison(d); setError(null); })
      .catch((e) => { if ((e as Error).name !== 'AbortError') setError('Không tải được số liệu so sánh.'); })
      .finally(() => setLoading(false));
    return () => ctrl.abort();
  }, [tab, compareIds, setData]);

  // Vẽ các dự án đang so sánh + đường nối có ghi khoảng cách
  useEffect(() => {
    if (!map || tab !== 'compare' || !comparison) return;
    const located = comparison.projects.filter((p) => p.location);
    const idx = new Map(comparison.projects.map((p, i) => [p.id, i]));
    const features: unknown[] = [];
    for (const d of comparison.distances) {
      const a = comparison.projects[idx.get(d.a)!].location!;
      const b = comparison.projects[idx.get(d.b)!].location!;
      features.push({ type: 'Feature', properties: { kind: 'link' }, geometry: { type: 'LineString', coordinates: [a, b] } });
      features.push({ type: 'Feature', properties: { kind: 'label', color: '#ffffff', text: formatDistance(d.distanceM) },
        geometry: { type: 'Point', coordinates: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] } });
    }
    comparison.projects.forEach((p, i) => {
      if (p.location) features.push({ type: 'Feature', properties: { kind: 'project', color: COMPARE_COLORS[i], text: String(i + 1) },
        geometry: { type: 'Point', coordinates: p.location } });
    });
    setData(features);
    if (located.length) {
      const xs = located.map((p) => p.location![0]);
      const ys = located.map((p) => p.location![1]);
      map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: 80, maxZoom: 15, duration: 600 });
    }
  }, [map, tab, comparison, setData]);

  const toggleRadius = (r: number) => setRadii((x) => (x.includes(r) ? x.filter((v) => v !== r) : [...x, r].sort((a, b) => a - b)));
  const addCompare = (p: PublicProject) => {
    setCompareIds((ids) => (ids.includes(p.id) || ids.length >= 4 ? ids : [...ids, p.id]));
    setSearch(''); setSuggest([]);
  };
  const names = new Map(comparison?.projects.map((p) => [p.id, p.name]) ?? []);

  return (
    <div className={`analysis-panel${picking ? ' picking' : ''}`} role="dialog" aria-label="Công cụ phân tích">
      {/* Điện thoại: khi đang chọn điểm, bảng thu thành thanh nhỏ này để chừa chỗ chạm bản đồ (CSS ẩn trên máy tính) */}
      {picking && (
        <div className="analysis-pickbar" role="status">
          <span>Chạm lên bản đồ để chọn tâm</span>
          <button className="btn small" onClick={() => setPicking(false)}>Huỷ</button>
        </div>
      )}
      <div className="analysis-head">
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'radius'} onClick={() => setTab('radius')}>Vùng bán kính</button>
          <button role="tab" aria-selected={tab === 'compare'} onClick={() => setTab('compare')}>So sánh dự án</button>
        </div>
        <button className="close" onClick={onClose} aria-label="Đóng công cụ phân tích">×</button>
      </div>
      {error && <p className="alert error small">{error}</p>}

      {tab === 'radius' && (
        <div className="analysis-body">
          <p className="small muted">
            {center
              ? project && center === project.location ? <>Tâm: <b>{project.name}</b>. </> : <>Tâm: điểm đã chọn ({center[1].toFixed(5)}, {center[0].toFixed(5)}). </>
              : 'Chọn một dự án hoặc bấm "Chọn điểm" rồi bấm lên bản đồ. '}
            Kéo ghim đỏ để dời tâm.
          </p>
          <div className="row">
            <button className="btn small" aria-pressed={picking} onClick={() => setPicking((x) => !x)}>
              {picking ? 'Bấm lên bản đồ… (huỷ)' : 'Chọn điểm trên bản đồ'}
            </button>
            {project?.location && center !== project.location && (
              <button className="btn small" onClick={() => setCenter(project.location)}>Về tâm dự án</button>
            )}
            <button className="btn small" onClick={fitRadius} disabled={!center}>Xem toàn vùng</button>
          </div>
          <div className="radius-toggles">
            {ANALYSIS_RADII.map((r) => (
              <label key={r} style={{ borderColor: RING_COLOR[r] }}>
                <input type="checkbox" checked={radii.includes(r)} onChange={() => toggleRadius(r)} /> {formatDistance(r)}
              </label>
            ))}
          </div>
          {stats && center && (
            <table className="analysis-table">
              <thead><tr><th>Trong vòng</th><th>Dự án</th><th>Sản phẩm<br /><small>(đang bán)</small></th><th>Giá TB/m²</th></tr></thead>
              <tbody>
                {stats.zones.map((z) => (
                  <tr key={z.radiusM}>
                    <td><span className="dot" style={{ background: RING_COLOR[z.radiusM] ?? '#fff' }} />{formatDistance(z.radiusM)}</td>
                    <td>{z.projects}</td>
                    <td>{z.properties} <small className="muted">({z.available})</small></td>
                    <td title={z.minPrice !== null ? `Giá: ${priceRange(z.minPrice, z.maxPrice)}` : undefined}>{perM2(z.avgPricePerM2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {stats && stats.nearbyProjects.length > 0 && (
            <>
              <h4>Dự án gần nhất</h4>
              <ul className="nearby">
                {stats.nearbyProjects.slice(0, 8).map((n) => (
                  <li key={n.id}>
                    <button className="link" onClick={() => onSelectProject(n.id)}>{n.name}</button>
                    <span className="muted small">{formatDistance(n.distanceM)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {loading && <p className="small muted">Đang tính…</p>}
          <p className="small muted">Khoảng cách đường chim bay. Số liệu chỉ gồm dự án và sản phẩm đang công khai; giá TB/m² tính trên các sản phẩm bán có công bố giá.</p>
        </div>
      )}

      {tab === 'compare' && (
        <div className="analysis-body">
          <div className="chips">
            {compareIds.map((id, i) => (
              <span key={id} className="chip" style={{ borderColor: COMPARE_COLORS[i] }}>
                <b style={{ background: COMPARE_COLORS[i] }}>{i + 1}</b> {names.get(id) ?? (project?.id === id ? project.name : '…')}
                <button aria-label="Bỏ khỏi so sánh" onClick={() => setCompareIds((x) => x.filter((v) => v !== id))}>×</button>
              </span>
            ))}
          </div>
          {compareIds.length < 4 && (
            <div className="compare-search">
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Thêm dự án để so sánh (gõ tên)…" aria-label="Tìm dự án để so sánh" />
              {suggest.length > 0 && (
                <ul>
                  {suggest.filter((p) => !compareIds.includes(p.id)).map((p) => (
                    <li key={p.id}><button onClick={() => addCompare(p)}>{p.name} <small className="muted">{p.province ?? ''}</small></button></li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {compareIds.length < 2 && <p className="small muted">Chọn ít nhất 2 dự án (tối đa 4).</p>}
          {comparison && <CompareTable c={comparison} names={names} />}
          {loading && <p className="small muted">Đang tính…</p>}
        </div>
      )}
    </div>
  );
}

function CompareTable({ c, names }: { c: ProjectComparison; names: Map<string, string> }) {
  const dist = (a: string, b: string) => c.distances.find((d) => (d.a === a && d.b === b) || (d.a === b && d.b === a))?.distanceM;
  const row = (label: string, f: (p: ComparedProject) => React.ReactNode) => (
    <tr key={label}><th>{label}</th>{c.projects.map((p) => <td key={p.id}>{f(p)}</td>)}</tr>
  );
  return (
    <div className="compare-wrap">
      <table className="analysis-table compare">
        <thead>
          <tr><th />{c.projects.map((p, i) => (
            <th key={p.id}><span className="num" style={{ background: COMPARE_COLORS[i] }}>{i + 1}</span> {p.name}</th>
          ))}</tr>
        </thead>
        <tbody>
          {row('Tỉnh/thành', (p) => p.province ?? '–')}
          {row('Loại dự án', (p) => p.projectType ?? '–')}
          {row('Diện tích', (p) => (p.areaHa === null ? '–' : `${p.areaHa.toLocaleString('vi-VN')} ha`))}
          {row('Cách trung tâm', (p) => (p.landmark ? <span title={p.landmark.name}>{formatDistance(p.landmark.distanceM)}</span> : '–'))}
          {row('Dự án khác trong 3 km', (p) => p.projectsWithin3km)}
          {row('Sản phẩm công khai', (p) => p.properties)}
          {row('Đang mở bán', (p) => p.available)}
          {row('Khoảng giá', (p) => priceRange(p.minPrice, p.maxPrice))}
          {row('Giá TB/m²', (p) => perM2(p.avgPricePerM2))}
          {c.projects.map((q) => row(`Cách ${names.get(q.id)}`, (p) => {
            if (p.id === q.id) return '—';
            const d = dist(p.id, q.id);
            return d === undefined ? '–' : formatDistance(d);
          }))}
        </tbody>
      </table>
      <p className="small muted">
        "Cách trung tâm": tới {[...new Set(c.projects.map((p) => p.landmark?.name).filter(Boolean))].join('; ') || 'trung tâm đô thị gần nhất'}.
        Khoảng cách đường chim bay.
      </p>
    </div>
  );
}
