'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AdminProject, BBox, ImagePlacement, ControlPoint, GeoJsonFeatureCollection, GeoJsonGeometry, GeorefJob, GeorefOptions, MapFile,
  SourceCrs, TransformType,
} from '@/shared/types';
import { VISIBILITIES } from '@/shared/types';
import {
  computeGeoref, describeCrs, imageCorners, makeSourceToLngLat, MIN_POINTS, transformGeometry, VN2000_TOWGS84, XY,
} from '@/shared/map-core/georef';
import { api, GEOREF_STATUS_LABEL, VISIBILITY_LABEL } from '@/lib/api';
import { Local, placementCorners } from '@/lib/placement';
import type { Basemap } from '@/lib/imagery';
import { useCan } from '../../auth-context';

const SourceViewer = dynamic(() => import('@/components/georef/SourceViewer'), { ssr: false });
const GeorefMap = dynamic(() => import('@/components/georef/GeorefMap'), { ssr: false });

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';
const JOB_BADGE: Record<string, string> = { draft: 'draft', review: 'review', published: 'published', superseded: 'archived' };
const TRANSFORM_LABEL: Record<TransformType, string> = {
  similarity: 'Đồng dạng (dời, xoay, tỉ lệ đều) – ≥ 2 điểm',
  affine: 'Affine (thêm co giãn/xiên) – ≥ 3 điểm',
  none: 'Không biến đổi – dùng nguyên hệ toạ độ',
};
const MAX_PREVIEW_FEATURES = 60000;

type Mode = 'view' | 'add' | 'move-src' | 'move-dst';
interface Snapshot { points: ControlPoint[] }

function nextId(points: ControlPoint[]): string {
  const used = new Set(points.map((p) => p.id));
  for (let i = 0; i < 26; i++) { const c = String.fromCharCode(65 + i); if (!used.has(c)) return c; }
  let n = 27;
  while (used.has(`P${n}`)) n++;
  return `P${n}`;
}

function bboxOf(pts: XY[]): BBox | null {
  if (!pts.length) return null;
  return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
}

function geomBBox(g: GeoJsonGeometry | null): BBox | null {
  if (!g) return null;
  const pts: XY[] = [];
  const walk = (c: unknown): void => { if (Array.isArray(c) && typeof c[0] === 'number') pts.push(c as XY); else if (Array.isArray(c)) c.forEach(walk); };
  walk(g.coordinates);
  return bboxOf(pts);
}

export default function GeorefEditorPage() {
  const { id } = useParams<{ id: string }>();
  const canManage = useCan('layer.manage');
  const canPublish = useCan('layer.publish');

  const [job, setJob] = useState<GeorefJob | null>(null);
  const [file, setFile] = useState<MapFile | null>(null);
  const [project, setProject] = useState<AdminProject | null>(null);
  const [boundary, setBoundary] = useState<GeoJsonGeometry | null>(null);
  const [cad, setCad] = useState<GeoJsonFeatureCollection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Trạng thái đang soạn (lưu nháp mới gửi lên máy chủ)
  const [points, setPoints] = useState<ControlPoint[]>([]);
  const [crs, setCrs] = useState<SourceCrs>({ kind: 'local' });
  const [transform, setTransform] = useState<TransformType>('affine');
  const [options, setOptions] = useState<GeorefOptions>({});
  const [dirty, setDirty] = useState(false);
  const [undo, setUndo] = useState<Snapshot[]>([]);
  const [redo, setRedo] = useState<Snapshot[]>([]);

  const [mode, setMode] = useState<Mode>('view');
  const [pendingSrc, setPendingSrc] = useState<XY | null>(null);
  const [pendingDst, setPendingDst] = useState<XY | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(true);
  const [previewOpacity, setPreviewOpacity] = useState(0.7);
  const [basemap, setBasemap] = useState<Basemap>('satellite');
  const [fitTo, setFitTo] = useState<{ bbox: BBox; key: number } | null>(null);
  // Đặt ảnh bằng tay (kéo ✥ dời, kéo ↻ xoay + phóng, gõ số) – như mục Cao tầng; Áp dụng → 4 điểm góc ảnh, phép đồng dạng
  const [placing, setPlacing] = useState<ImagePlacement | null>(null);

  const applyJob = useCallback((j: GeorefJob) => {
    setJob(j);
    setPoints(j.controlPoints);
    setCrs(j.sourceCrs);
    setTransform(j.transformType);
    setOptions(j.options);
    setDirty(false);
    setUndo([]); setRedo([]);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const r = await api<{ job: GeorefJob; file: MapFile }>(`/admin/georeference/${id}`);
        applyJob(r.job);
        setFile(r.file);
        const [pj, b] = await Promise.all([
          api<AdminProject>(`/admin/projects/${r.job.projectId}`),
          api<{ boundary: GeoJsonGeometry | null }>(`/admin/projects/${r.job.projectId}/boundary`),
        ]);
        setProject(pj);
        setBoundary(b.boundary);
        if (r.file.metadata.kind === 'cad') setCad(await api<GeoJsonFeatureCollection>(`/admin/files/${r.file.id}/source`));
        // Khung bản đồ ban đầu: điểm đã đặt → ranh giới dự án → vị trí dự án
        const box = bboxOf(r.job.controlPoints.map((p) => p.dst)) ?? geomBBox(b.boundary)
          ?? (pj.location ? [pj.location[0] - 0.01, pj.location[1] - 0.01, pj.location[0] + 0.01, pj.location[1] + 0.01] as BBox : null);
        if (box) setFitTo({ bbox: box, key: Date.now() });
      } catch (e) { setError((e as Error).message); }
    })();
  }, [id, applyJob]);

  const editable = !!job && job.status === 'draft' && canManage;
  const kind = file?.metadata.kind === 'image' ? 'image' : 'cad';
  const m = file?.metadata;
  const extent = useMemo<[number, number, number, number] | null>(() => (!m ? null : kind === 'image'
    ? [0, 0, m.width ?? 1, m.height ?? 1] : (m.extent ?? null)), [m, kind]);
  const cadLayerNames = useMemo(() => m?.layers?.map((l) => l.name) ?? [], [m]);
  const included = useMemo(() => (options.cadLayers?.length ? new Set(options.cadLayers) : null), [options.cadLayers]);

  // Tính toán trực tiếp trên trình duyệt bằng cùng thư viện với máy chủ (@vreg/map-core)
  const result = useMemo(() => (extent ? computeGeoref({
    points, transformType: transform, sourceCrs: crs, sourceKind: kind, extent, toleranceM: options.toleranceM,
  }) : null), [points, transform, crs, kind, extent, options.toleranceM]);
  const residualOf = useMemo(() => Object.fromEntries((result?.residuals ?? []).map((r) => [r.id, r])), [result]);
  const outliers = useMemo(() => new Set((result?.residuals ?? []).filter((r) => r.outlier).map((r) => r.id)), [result]);

  const toLngLat = useMemo(() => {
    if (!result?.ok || !result.params) return null;
    try { return makeSourceToLngLat(result.params, crs, kind); } catch { return null; }
  }, [result, crs, kind]);
  const predicted = useMemo(() => (toLngLat ? Object.fromEntries(points.map((p) => [p.id, toLngLat(p.src)])) : undefined), [toLngLat, points]);

  const aspect = m?.width && m?.height ? m.height / m.width : 1;
  const overlay = useMemo(() => {
    if (placing && file) return { kind: 'image' as const, url: `${API}/admin/files/${file.id}/preview`, corners: placementCorners(placing, aspect) as XY[], opacity: previewOpacity };
    if (!showPreview || !toLngLat || !file || !result?.params) return null;
    if (kind === 'image') {
      return { kind: 'image' as const, url: `${API}/admin/files/${file.id}/preview`, corners: imageCorners(result.params, m!.width!, m!.height!), opacity: previewOpacity };
    }
    if (!cad) return null;
    const feats = cad.features.filter((f) => f.geometry && (!included || included.has(String(f.properties?.layer)))).slice(0, MAX_PREVIEW_FEATURES);
    return {
      kind: 'vector' as const, color: options.color ?? '#e11d48', opacity: previewOpacity,
      data: { type: 'FeatureCollection' as const, features: feats.map((f) => ({ ...f, geometry: transformGeometry(f.geometry!, toLngLat) })) },
    };
  }, [placing, aspect, showPreview, toLngLat, file, result, kind, m, cad, included, options.color, previewOpacity]);

  /** Bắt đầu đặt ảnh: lấy theo căn chỉnh hiện có, chưa có thì đặt giữa ranh dự án / vị trí dự án, rộng bằng ranh. */
  function startPlacing() {
    setModeSafe('view');
    let pl: ImagePlacement | null = null;
    if (result?.ok && result.params && m?.width && m?.height) {
      const [tl, tr, br, bl] = imageCorners(result.params, m.width, m.height);
      const c: XY = [(tl[0] + tr[0] + br[0] + bl[0]) / 4, (tl[1] + tr[1] + br[1] + bl[1]) / 4];
      const L = new Local(c);
      const [ax, ay] = L.toM(tl); const [bx, by] = L.toM(tr);
      const rot = (Math.atan2(-(by - ay), bx - ax) * 180) / Math.PI;
      pl = { lng: c[0], lat: c[1], width: Math.round(Math.hypot(bx - ax, by - ay) * 100) / 100, rotation: Math.round((((rot % 360) + 360) % 360) * 100) / 100 };
    } else {
      const box = geomBBox(boundary) ?? (project?.location ? [project.location[0], project.location[1], project.location[0], project.location[1]] as BBox : null);
      const c: XY = box ? [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2] : [105.85, 21.03];
      const wM = box && box[2] > box[0] ? new Local(c).toM([box[2], c[1]])[0] * 2 : 500;
      pl = { lng: c[0], lat: c[1], width: Math.round(Math.max(50, wM)), rotation: 0 };
    }
    setPlacing(pl);
    const corners = placementCorners(pl, aspect) as XY[];
    const b = bboxOf(corners);
    if (b) setFitTo({ bbox: b, key: Date.now() });
  }
  /** Áp dụng vị trí ảnh: thay các điểm khống chế bằng 4 góc ảnh (hoàn tác được), dùng phép đồng dạng. */
  function applyPlacing() {
    if (!placing || !m?.width || !m?.height) return;
    if (points.length && !confirm(`Thay ${points.length} điểm khống chế hiện có bằng 4 điểm ở 4 góc ảnh theo vị trí vừa đặt? (Có thể Hoàn tác.)`)) return;
    const W = m.width, H = m.height;
    const dst = placementCorners(placing, aspect) as XY[];
    const src: XY[] = [[0, 0], [W, 0], [W, H], [0, H]];
    commit(src.map((q, i) => ({ id: String.fromCharCode(65 + i), src: q, dst: [Number(dst[i][0].toFixed(8)), Number(dst[i][1].toFixed(8))] as XY, enabled: true })));
    setTransform('similarity');
    setSelected(null);
    setPlacing(null);
    setShowPreview(true);
    setNotice('Đã đặt ảnh theo 4 góc (phép đồng dạng – ảnh giữ nguyên hình dạng). Có thể thêm điểm để tinh chỉnh, rồi bấm Lưu nháp.');
  }
  const setPlaceNum = (k: 'width' | 'rotation') => (e: React.ChangeEvent<HTMLInputElement>) => {
    const n = Number(e.target.value.replace(',', '.'));
    if (Number.isFinite(n) && placing) setPlacing({ ...placing, [k]: k === 'width' ? Math.max(1, n) : n });
  };

  // ---- Chỉnh sửa điểm (có undo/redo) ----
  function commit(next: ControlPoint[]) {
    setUndo((u) => [...u.slice(-49), { points }]);
    setRedo([]);
    setPoints(next);
    setDirty(true);
  }
  function doUndo() {
    const last = undo[undo.length - 1];
    if (!last) return;
    setRedo((r) => [...r, { points }]); setUndo((u) => u.slice(0, -1)); setPoints(last.points); setDirty(true);
  }
  function doRedo() {
    const last = redo[redo.length - 1];
    if (!last) return;
    setUndo((u) => [...u, { points }]); setRedo((r) => r.slice(0, -1)); setPoints(last.points); setDirty(true);
  }

  function pickSrc(q: XY) {
    if (mode === 'move-src' && selected) { commit(points.map((p) => (p.id === selected ? { ...p, src: q } : p))); setMode('view'); return; }
    if (mode !== 'add') return;
    if (pendingDst) { const pid = nextId(points); commit([...points, { id: pid, src: q, dst: pendingDst, enabled: true }]); setSelected(pid); setPendingDst(null); }
    else setPendingSrc(q);
  }
  function pickDst(q: XY) {
    if (mode === 'move-dst' && selected) { commit(points.map((p) => (p.id === selected ? { ...p, dst: q } : p))); setMode('view'); return; }
    if (mode !== 'add') return;
    if (pendingSrc) { const pid = nextId(points); commit([...points, { id: pid, src: pendingSrc, dst: q, enabled: true }]); setSelected(pid); setPendingSrc(null); }
    else setPendingDst(q);
  }
  function setModeSafe(next: Mode) {
    setMode(next); setPendingSrc(null); setPendingDst(null);
  }

  // ---- Lưu / gửi duyệt / duyệt ----
  async function call<T>(fn: () => Promise<T>, ok?: string): Promise<T | null> {
    setBusy(true); setError(null); setNotice(null);
    try { const r = await fn(); if (ok) setNotice(ok); return r; } catch (e) { setError((e as Error).message); return null; } finally { setBusy(false); }
  }
  async function saveDraft(): Promise<boolean> {
    const r = await call(async () => {
      await api(`/admin/georeference/${id}`, { method: 'PATCH', body: { sourceCrs: crs, transformType: transform, options } });
      return api<GeorefJob>(`/admin/georeference/${id}/control-points`, { method: 'POST', body: { points } });
    }, 'Đã lưu nháp.');
    if (r) applyJob(r);
    return !!r;
  }
  async function submit() {
    if (dirty && !(await saveDraft())) return;
    const r = await call(() => api<GeorefJob>(`/admin/georeference/${id}/submit`, { method: 'POST' }), 'Đã gửi duyệt. Quản trị viên sẽ kiểm tra và công bố.');
    if (r) applyJob(r);
  }
  async function review(action: 'approve' | 'reject') {
    let body: { note?: string } | undefined;
    if (action === 'reject') {
      const note = prompt('Lý do trả lại (người soạn sẽ thấy ghi chú này):');
      if (note === null) return;
      body = { note };
    } else if (!confirm('Duyệt và công bố thành một lớp bản đồ mới? Phiên bản đang công bố trước đó (nếu có) sẽ được lưu trữ và có thể khôi phục.')) return;
    const r = await call(() => api<GeorefJob>(`/admin/georeference/${id}/${action}`, { method: 'POST', body }),
      action === 'approve' ? 'Đã duyệt và công bố lớp mới.' : 'Đã trả lại cho người soạn.');
    if (r) applyJob(r);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select')) return;
      if (e.key === 'Escape') setModeSafe('view');
      if (!editable) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); doRedo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  if (error && !job) return <><p className="alert error">{error}</p><Link href="/admin/projects">← Danh sách dự án</Link></>;
  if (!job || !file || !extent) return <p className="muted">Đang tải…</p>;

  const enabledCount = points.filter((p) => p.enabled).length;
  const setOpt = (o: Partial<GeorefOptions>) => { setOptions((x) => ({ ...x, ...o })); setDirty(true); };
  const lon0 = crs.kind === 'vn2000' ? crs.lon0 : NaN;
  const hint = mode === 'add'
    ? (pendingSrc ? 'Đã chọn điểm trên bản vẽ – giờ bấm vị trí tương ứng trên bản đồ (phải).'
      : pendingDst ? 'Đã chọn điểm trên bản đồ – giờ bấm vị trí tương ứng trên bản vẽ (trái).'
        : 'Bấm một vị trí dễ nhận biết (góc nhà, ngã ba đường, mốc) trên bản vẽ, rồi bấm đúng vị trí đó trên bản đồ.')
    : mode === 'move-src' ? `Bấm vị trí mới của điểm ${selected} trên bản vẽ.`
      : mode === 'move-dst' ? `Bấm vị trí mới của điểm ${selected} trên bản đồ.` : null;

  return (
    <div className="georef">
      {/* Thanh trên: dự án / file / trạng thái / thao tác */}
      <div className="georef-head">
        <div>
          <div className="muted small">
            <Link href={`/admin/projects/${job.projectId}`}>{project?.name ?? 'Dự án'}</Link> › {file.originalName} (phiên bản file {file.version}) › Căn chỉnh lần #{job.version}
          </div>
          <h1>Căn chỉnh bản vẽ <span className={`badge s-${JOB_BADGE[job.status]}`}>{GEOREF_STATUS_LABEL[job.status]}</span>{dirty && <span className="badge">Chưa lưu</span>}</h1>
        </div>
        <div className="row wrap">
          {editable && <>
            <button className="btn small" disabled={!undo.length} onClick={doUndo} title="Ctrl+Z">↶ Hoàn tác</button>
            <button className="btn small" disabled={!redo.length} onClick={doRedo} title="Ctrl+Y">↷ Làm lại</button>
            <button className="btn small" disabled={busy || !dirty} onClick={saveDraft}>Lưu nháp</button>
            <button className="btn small primary" disabled={busy || !result?.ok} onClick={submit}>Gửi duyệt</button>
          </>}
          {canPublish && job.status === 'review' && <>
            <button className="btn small danger" disabled={busy} onClick={() => review('reject')}>Trả lại</button>
            <button className="btn small primary" disabled={busy} onClick={() => review('approve')}>Duyệt & công bố</button>
          </>}
        </div>
      </div>
      {error && <p className="alert error">{error}</p>}
      {notice && <p className="alert ok">{notice}</p>}
      {job.reviewNote && job.status === 'draft' && <p className="alert error">Ghi chú khi trả lại: {job.reviewNote}</p>}
      {!editable && job.status !== 'review' && <p className="notice">Phiên này ở trạng thái “{GEOREF_STATUS_LABEL[job.status]}” – chỉ xem. Muốn chỉnh tiếp, tạo lần căn chỉnh mới từ mục Bản vẽ của dự án.</p>}

      {/* Thanh công cụ */}
      {editable && (
        <div className="georef-tools">
          {kind === 'image' && !placing && <button className="btn small" onClick={startPlacing} title="Kéo thả, xoay, phóng ảnh trực tiếp trên bản đồ vệ tinh">🖼 Đặt ảnh lên bản đồ</button>}
          <button className={`btn small ${mode === 'add' ? 'primary' : ''}`} disabled={!!placing} onClick={() => setModeSafe(mode === 'add' ? 'view' : 'add')}>＋ Thêm cặp điểm</button>
          <button className="btn small" disabled={!selected} onClick={() => setModeSafe('move-src')}>Đặt lại trên bản vẽ</button>
          <button className="btn small" disabled={!selected} onClick={() => setModeSafe('move-dst')}>Đặt lại trên bản đồ</button>
          <button className="btn small danger" disabled={!selected} onClick={() => { commit(points.filter((p) => p.id !== selected)); setSelected(null); }}>Xoá điểm</button>
        </div>
      )}

      {placing && (
        <div className="georef-tools georef-place" role="group" aria-label="Đặt ảnh lên bản đồ">
          <b>🖼 Đặt ảnh</b>
          <label className="inline">Xoay (°)<input type="number" step="0.1" value={placing.rotation} onChange={setPlaceNum('rotation')} aria-label="Góc xoay ảnh" /></label>
          <label className="inline">Rộng (m)<input type="number" step="0.5" min="1" value={placing.width} onChange={setPlaceNum('width')} aria-label="Bề rộng ảnh" /></label>
          <label className="inline">Độ đậm<input type="range" min="0.1" max="1" step="0.05" value={previewOpacity} onChange={(e) => setPreviewOpacity(Number(e.target.value))} aria-label="Độ đậm ảnh" /><span className="muted small">{Math.round(previewOpacity * 100)}%</span></label>
          <button className="btn small primary" onClick={applyPlacing}>Áp dụng vị trí</button>
          <button className="btn small" onClick={() => setPlacing(null)}>Huỷ</button>
          <span className="muted small" style={{ flexBasis: '100%' }}>Kéo <b>✥</b> (giữa ảnh) để dời, kéo <b>↻</b> (góc phải-trên) để xoay và phóng to / thu nhỏ cho khớp ảnh vệ tinh; gõ số để chỉnh nhỏ. Kéo thanh Độ đậm để nhìn xuyên ảnh. Khớp xong bấm <b>Áp dụng vị trí</b>.</span>
        </div>
      )}

      {/* Hai khung */}
      <div className="georef-panes">
        {hint && <div className="pick-hint">{hint} <button className="link" onClick={() => setModeSafe('view')}>Thoát (Esc)</button></div>}
        <div className="pane">
          <div className="pane-title">Bản vẽ nguồn · {kind === 'image' ? `${m!.width}×${m!.height} px` : `${m!.featureCount} đối tượng${m!.units ? ` · ${m!.units}` : ''}`}</div>
          <SourceViewer
            image={kind === 'image' ? { url: `${API}/admin/files/${file.id}/preview`, width: m!.width!, height: m!.height! } : undefined}
            cad={cad} cadLayers={m?.layers} visibleLayers={included} extent={extent}
            points={points} pending={pendingSrc} selectedId={selected} outliers={outliers}
            picking={mode === 'add' || mode === 'move-src'} onPick={pickSrc} onSelect={setSelected}
          />
        </div>
        <div className="pane">
          <div className="pane-title">
            Bản đồ vệ tinh
            <span className="row">
              <button className="link" onClick={() => { const b = bboxOf(points.map((p) => p.dst)) ?? geomBBox(boundary); if (b) setFitTo({ bbox: b, key: Date.now() }); }}>Về vùng điểm</button>
              <button className="link" onClick={() => setBasemap(basemap === 'satellite' ? 'streets' : 'satellite')}>{basemap === 'satellite' ? 'Bản đồ đường' : 'Vệ tinh'}</button>
            </span>
          </div>
          <GeorefMap
            basemap={basemap} boundary={boundary} points={points} predicted={predicted} pending={pendingDst}
            selectedId={selected} outliers={outliers} overlay={overlay}
            picking={!placing && (mode === 'add' || mode === 'move-dst')} onPick={pickDst} onSelect={setSelected} fitTo={fitTo}
            place={placing ? { pl: placing, aspect, onChange: setPlacing } : null}
          />
        </div>
      </div>

      {/* Bảng dưới */}
      <div className="georef-panels">
        <section className="card">
          <h2>Hệ toạ độ & phép biến đổi</h2>
          <fieldset disabled={!editable}>
            <label>Hệ toạ độ nguồn
              <select value={crs.kind === 'epsg' ? `epsg:${crs.code}` : crs.kind} disabled={kind === 'image'}
                onChange={(e) => {
                  const v = e.target.value;
                  const next: SourceCrs = v === 'local' ? { kind: 'local' } : v === 'vn2000' ? { kind: 'vn2000', lon0: NaN, zone: 3 } : { kind: 'epsg', code: Number(v.split(':')[1]) as 4326 };
                  setCrs(next); setDirty(true);
                  if (next.kind === 'local' && transform === 'none') setTransform('affine');
                }}>
                <option value="local">Cục bộ – chưa có hệ quy chiếu (căn bằng điểm khống chế)</option>
                {kind === 'cad' && <>
                  <option value="vn2000">VN-2000 (khai báo kinh tuyến trục)</option>
                  <option value="epsg:32648">WGS84 / UTM múi 48N</option>
                  <option value="epsg:32649">WGS84 / UTM múi 49N</option>
                  <option value="epsg:4326">WGS84 kinh/vĩ độ</option>
                </>}
              </select>
            </label>
            {crs.kind === 'vn2000' && (
              <div className="form-grid">
                <label>Kinh tuyến trục (độ thập phân) *
                  <input inputMode="decimal" placeholder="VD: 105.5 = 105°30′" value={Number.isNaN(lon0) ? '' : lon0}
                    onChange={(e) => { setCrs({ ...crs, lon0: e.target.value === '' ? NaN : Number(e.target.value) }); setDirty(true); }} />
                </label>
                <label>Múi chiếu
                  <select value={crs.zone} onChange={(e) => { setCrs({ ...crs, zone: Number(e.target.value) as 3 }); setDirty(true); }}>
                    <option value={3}>3° (k = 0.9999) – bản đồ địa chính</option>
                    <option value={6}>6° (k = 0.9996)</option>
                  </select>
                </label>
                <label className="inline"><input type="checkbox" checked={!!crs.swapXY} onChange={(e) => { setCrs({ ...crs, swapXY: e.target.checked || undefined }); setDirty(true); }} /> Đảo X/Y (X là hướng Bắc)</label>
                <label>Đơn vị bản vẽ
                  <select value={crs.unitScale ?? 1} onChange={(e) => { const u = Number(e.target.value); setCrs({ ...crs, unitScale: u === 1 ? undefined : u }); setDirty(true); }}>
                    <option value={1}>mét</option><option value={0.001}>milimét</option><option value={0.01}>centimét</option>
                  </select>
                </label>
                <p className="muted small full">Kinh tuyến trục tra theo tỉnh/thành của dự án (do đơn vị đo đạc cung cấp) – hệ thống không tự đoán.
                  Tham số chuyển sang WGS84 theo QĐ 05/2007/QĐ-BTNMT: {VN2000_TOWGS84.join(', ')}.</p>
              </div>
            )}
            <label>Phép biến đổi
              <select value={transform} onChange={(e) => { setTransform(e.target.value as TransformType); setDirty(true); }}>
                {(['similarity', 'affine', 'none'] as TransformType[]).filter((t) => t !== 'none' || crs.kind !== 'local')
                  .map((t) => <option key={t} value={t}>{TRANSFORM_LABEL[t]}</option>)}
              </select>
            </label>
            <p className="muted small">{describeCrs(crs)} → WGS84 (EPSG:4326), hiển thị Web Mercator (EPSG:3857).</p>
          </fieldset>

          <h2>Lớp sẽ công bố</h2>
          <fieldset disabled={!editable}>
            <label>Tên lớp *<input value={options.layerTitle ?? ''} maxLength={255} onChange={(e) => setOpt({ layerTitle: e.target.value })} /></label>
            <div className="form-grid">
              <label>Hiển thị
                <select value={options.visibility ?? 'private'} onChange={(e) => setOpt({ visibility: e.target.value as GeorefOptions['visibility'] })}>
                  {VISIBILITIES.map((v) => <option key={v} value={v}>{VISIBILITY_LABEL[v]}</option>)}
                </select>
              </label>
              {kind === 'cad' ? (
                <label>Màu<input type="color" value={options.color ?? '#e11d48'} onChange={(e) => setOpt({ color: e.target.value })} /></label>
              ) : (
                <label>Độ trong suốt khi công bố<input inputMode="decimal" value={options.opacity ?? 0.8} onChange={(e) => setOpt({ opacity: Number(e.target.value) })} /></label>
              )}
              <label className="full">Ngưỡng sai số chấp nhận (m, tuỳ loại bản vẽ)
                <input inputMode="decimal" placeholder="Chưa đặt" value={options.toleranceM ?? ''}
                  onChange={(e) => setOpt({ toleranceM: e.target.value === '' ? undefined : Number(e.target.value) })} />
              </label>
            </div>
            {kind === 'cad' && cadLayerNames.length > 0 && (
              <>
                <p className="small"><b>Layer CAD</b> (bật = hiển thị và đưa vào lớp công bố)</p>
                <div className="checks cad-layers">
                  {m!.layers!.map((l) => (
                    <label key={l.name}>
                      <input type="checkbox" checked={!included || included.has(l.name)} onChange={(e) => {
                        const cur = included ? new Set(included) : new Set(cadLayerNames);
                        if (e.target.checked) cur.add(l.name); else cur.delete(l.name);
                        setOpt({ cadLayers: cur.size === cadLayerNames.length ? [] : [...cur] });
                      }} />
                      <span className="swatch" style={{ background: l.color ?? '#1f2937' }} />{l.name} <span className="muted">({l.count})</span>
                    </label>
                  ))}
                </div>
              </>
            )}
          </fieldset>
        </section>

        <section className="card">
          <h2>Điểm khống chế ({enabledCount} đang dùng / tối thiểu {MIN_POINTS[transform]})</h2>
          {points.length === 0 ? <p className="muted">Chưa có điểm. Bấm “Thêm cặp điểm”, chọn một vị trí trên bản vẽ rồi chọn đúng vị trí đó trên bản đồ. Nên dùng 4–8 điểm rải đều các góc.</p> : (
            <table className="table compact gcp-table">
              <thead><tr><th></th><th>Điểm</th><th>Nguồn (x, y)</th><th>Bản đồ (kinh, vĩ)</th><th>dx / dy (m)</th><th>Sai số</th><th></th></tr></thead>
              <tbody>
                {points.map((p) => {
                  const r = residualOf[p.id];
                  return (
                    <tr key={p.id} className={`${p.id === selected ? 'sel' : ''} ${outliers.has(p.id) ? 'bad' : ''}`} onClick={() => setSelected(p.id)}>
                      <td><input type="checkbox" title="Dùng điểm này" disabled={!editable} checked={p.enabled}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => commit(points.map((q) => (q.id === p.id ? { ...q, enabled: e.target.checked } : q)))} /></td>
                      <td><b>{p.id}</b></td>
                      <td className="mono">{p.src[0].toFixed(kind === 'image' ? 1 : 3)}, {p.src[1].toFixed(kind === 'image' ? 1 : 3)}</td>
                      <td className="mono">{editable
                        ? <CoordInput id={p.id} value={p.dst} onChange={(dst) => commit(points.map((q) => (q.id === p.id ? { ...q, dst } : q)))} />
                        : <>{p.dst[0].toFixed(7)}, {p.dst[1].toFixed(7)}</>}</td>
                      <td className="mono">{r ? `${r.dx.toFixed(2)} / ${r.dy.toFixed(2)}` : '—'}</td>
                      <td className="mono">{r ? `${r.m.toFixed(2)} m` : p.enabled ? '—' : 'tắt'}{outliers.has(p.id) && ' ⚠'}</td>
                      <td>{editable && <button className="link" onClick={(e) => { e.stopPropagation(); commit(points.filter((q) => q.id !== p.id)); }}>Xoá</button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <p className="muted small">Đường đỏ trên bản đồ nối vị trí đã đặt với vị trí tính theo phép biến đổi (độ dài = sai số).</p>
        </section>

        <section className="card">
          <h2>Kết quả</h2>
          {result && !result.ok && result.errors.map((e, i) => <p key={i} className="alert error">{e}</p>)}
          {result?.ok && (
            <dl className="result-grid">
              <dt>Sai số tổng hợp (RMSE)</dt><dd><b>{result.rmseM != null ? `${result.rmseM} m` : '—'}</b>
                {options.toleranceM !== undefined && result.rmseM != null && (result.rmseM <= options.toleranceM ? ' ✓ đạt ngưỡng' : ' ✗ vượt ngưỡng')}</dd>
              {result.scale !== undefined && <><dt>Tỉ lệ</dt><dd>{result.scale} m / {kind === 'image' ? 'pixel' : 'đơn vị bản vẽ'}</dd></>}
              {result.rotationDeg !== undefined && <><dt>Góc xoay</dt><dd>{result.rotationDeg}°</dd></>}
              {transform === 'affine' && <><dt>Lệch tỉ lệ X/Y · góc xiên</dt><dd>{result.anisotropyPct}% · {result.shearDeg}°</dd></>}
            </dl>
          )}
          {result?.warnings.map((w, i) => <p key={i} className="notice small">⚠ {w}</p>)}
          {result?.ok && !result.warnings.length && <p className="alert ok small">Không có cảnh báo.</p>}

          <h2>Xem trước</h2>
          <label className="inline"><input type="checkbox" checked={showPreview} onChange={(e) => setShowPreview(e.target.checked)} /> Chồng bản vẽ đã căn chỉnh lên bản đồ</label>
          <label className="opacity"><span>Độ đậm {Math.round(previewOpacity * 100)}%</span>
            <input type="range" min={0} max={1} step={0.05} value={previewOpacity} onChange={(e) => setPreviewOpacity(Number(e.target.value))} />
          </label>
          {overlay && <button className="btn small" onClick={() => {
            const pts = overlay.kind === 'image' ? overlay.corners : null;
            const b = pts ? bboxOf(pts) : extent && toLngLat ? bboxOf([toLngLat([extent[0], extent[1]]), toLngLat([extent[2], extent[3]]), toLngLat([extent[0], extent[3]]), toLngLat([extent[2], extent[1]])]) : null;
            if (b) setFitTo({ bbox: b, key: Date.now() });
          }}>Zoom tới bản vẽ</button>}

          <h2>Thông tin</h2>
          <dl className="result-grid small">
            <dt>Người tạo</dt><dd>{job.createdByEmail ?? '—'}</dd>
            <dt>Gửi duyệt</dt><dd>{job.submittedAt ? new Date(job.submittedAt).toLocaleString('vi-VN') : '—'}</dd>
            <dt>Người duyệt</dt><dd>{job.reviewedByEmail ? `${job.reviewedByEmail} (${new Date(job.reviewedAt!).toLocaleString('vi-VN')})` : '—'}</dd>
            {job.layerId && <><dt>Lớp đã tạo</dt><dd><Link href={`/admin/projects/${job.projectId}`}>Xem trong dự án</Link></dd></>}
          </dl>
        </section>
      </div>
    </div>
  );
}

/**
 * Đọc toạ độ gõ tay → [kinh độ, vĩ độ]. Nhận:
 *  - "105.8573488, 20.8893535" (kinh, vĩ – như bảng) hoặc "20.8893535, 105.8573488" (vĩ, kinh – như Google Maps):
 *    số nào lớn hơn 90 là kinh độ (Việt Nam: kinh ~102–110, vĩ ~8–24);
 *  - độ phút giây có chữ hướng: 20°53'21.7"N 105°51'26.5"E (Google Maps), chữ N/S/E/W quyết định đâu là vĩ/kinh;
 *  - dấu phẩy thập phân kiểu Việt Nam khi hai số cách nhau bằng dấu chấm phẩy/khoảng trắng: "105,857; 20,889".
 */
export function parseLngLat(text: string): [number, number] | null {
  const t = text.trim().replace(/[′’']/g, "'").replace(/[″”"]/g, '"').replace(/º/g, '°');
  // độ phút giây kèm hướng
  const dms = [...t.matchAll(/(-?\d+(?:[.,]\d+)?)\s*°\s*(?:(\d+(?:[.,]\d+)?)\s*'\s*)?(?:(\d+(?:[.,]\d+)?)\s*"\s*)?([NSEWnsewBĐTbđt])?/g)];
  if (dms.length === 2) {
    let lng: number | null = null, lat: number | null = null;
    for (const m of dms) {
      const n = (x?: string) => (x ? Number(x.replace(',', '.')) : 0);
      let v = Math.abs(n(m[1])) + n(m[2]) / 60 + n(m[3]) / 3600;
      const h = (m[4] ?? '').toUpperCase();
      if (m[1].startsWith('-') || h === 'S' || h === 'W' || h === 'T') v = -v;
      if (h === 'N' || h === 'S' || h === 'B') lat = v; else if (h === 'E' || h === 'W' || h === 'Đ' || h === 'T') lng = v;
      else if (lat == null) lat = v; else lng = v;
    }
    return lng != null && lat != null ? check(lng, lat) : null;
  }
  // hai số thập phân
  let parts = t.split(/\s*[;\s]\s*|\s*,\s+/).filter(Boolean);
  if (parts.length !== 2) parts = t.split(/\s*,\s*/).filter(Boolean);
  if (parts.length !== 2) return null;
  const [a, b] = parts.map((x) => Number(x.replace(/,/g, '.')));
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  // vĩ độ không vượt 90 → số nào lớn hơn 90 là kinh độ; mặc định thứ tự kinh, vĩ như bảng
  return Math.abs(a) <= 90 && Math.abs(b) > 90 ? check(b, a) : check(a, b);
}
function check(lng: number, lat: number): [number, number] | null {
  return Math.abs(lng) <= 180 && Math.abs(lat) <= 90 ? [lng, lat] : null;
}

/** Ô gõ toạ độ bản đồ của một điểm khống chế: Enter / rời ô để lưu, Esc để huỷ. */
function CoordInput({ id, value, onChange }: { id: string; value: [number, number]; onChange: (v: [number, number]) => void }) {
  const shown = `${value[0].toFixed(7)}, ${value[1].toFixed(7)}`;
  const [text, setText] = useState(shown);
  const [bad, setBad] = useState(false);
  useEffect(() => { setText(shown); setBad(false); }, [shown]);
  const apply = () => {
    if (text.trim() === shown) { setBad(false); return; }
    const v = parseLngLat(text);
    if (!v) { setBad(true); return; }
    setBad(false);
    if (v[0] !== value[0] || v[1] !== value[1]) onChange(v);
  };
  return (
    <span className="gcp-coord">
      <input className={`mono${bad ? ' bad' : ''}`} value={text} aria-label={`Toạ độ bản đồ điểm ${id} (kinh độ, vĩ độ)`}
        title="Gõ kinh độ, vĩ độ (vd 105.8573488, 20.8893535). Dán toạ độ từ Google Maps (vĩ độ, kinh độ) cũng được. Enter để lưu, Esc để huỷ."
        onClick={(e) => e.stopPropagation()} onChange={(e) => { setText(e.target.value); setBad(false); }} onBlur={apply}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); apply(); } else if (e.key === 'Escape') { setText(shown); setBad(false); } }} />
      {bad && <small className="gcp-coord-err" role="alert">Toạ độ không đúng – gõ “kinh độ, vĩ độ”, vd 105.8573488, 20.8893535</small>}
    </span>
  );
}
