'use client';

/**
 * Dựng căn hộ 3D từ ảnh layout: vẽ ranh sàn (tường bao) rồi vẽ các nét tường trong căn.
 * Diện tích căn quy ảnh ra mét; trang Cao tầng có nút "Thiết kế 3D" cho khách xoay xem.
 */
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { HighriseImage, OpeningKind, UnitModel3D, UnitOpening } from '@/shared/types';
import { api } from '@/lib/api';
import { distToPoly, modelFrame, pointInPoly, simplify, thickness, wallFaces, type XY } from '@/lib/unit3d';
import { Dialog } from '../password-dialogs';

const Unit3DDialog = lazy(() => import('@/components/Unit3DViewer'));

type Tool = 'ring' | 'wall' | 'solid' | 'fill' | 'erase';
type Wall = [XY, XY];
type Snap = { ring: XY[] | null; walls: Wall[]; solids: XY[][]; openings: UnitOpening[] };
type Kind = 'wall' | OpeningKind;
const KINDS: { k: Kind; label: string; title: string }[] = [
  { k: 'wall', label: 'Tường đặc', title: 'Tường cao hết tầng' },
  { k: 'window', label: 'Cửa sổ kính', title: 'Tường thấp 0,8 m dưới bậu + kính + tường trên đầu cửa sổ' },
  { k: 'railing', label: 'Lan can ban công 1 m', title: 'Tường lan can cao 1 m' },
  { k: 'door', label: 'Cửa ra vào', title: 'Cánh cửa gỗ cao 2,1 m + tường trên cửa' },
];
/** vùng kín hẹp hơn mức này (m) coi là tường bị vẽ viền → tô đặc */
const THIN_M = 0.45;

const SNAP_PX = 10;
const r4 = (p: XY): XY => [Math.round(p[0] * 1e4) / 1e4, Math.round(p[1] * 1e4) / 1e4];

/** Khoảng cách điểm p tới đoạn ab (toạ độ điểm ảnh màn hình) và điểm chiếu. */
function project(p: XY, a: XY, b: XY): { d: number; q: XY } {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
  const q: XY = [a[0] + t * dx, a[1] + t * dy];
  return { d: Math.hypot(p[0] - q[0], p[1] - q[1]), q };
}

export function Model3DDialog({ i, defaultArea, label, onClose, run }: {
  i: HighriseImage; defaultArea: number | null; label: string; onClose: () => void;
  run: (fn: () => Promise<string | void>) => void;
}) {
  const m0 = i.model3d ?? null;
  const [cur, setCur] = useState<Snap>(() => ({ ring: m0?.ring ?? null, walls: m0?.walls ?? [], solids: m0?.solids ?? [], openings: m0?.openings ?? [] }));
  const [kind, setKind] = useState<Kind>('wall');
  const [outer, setOuter] = useState(m0?.outer !== false);
  const [note, setNote] = useState<string | null>(null);
  const [hist, setHist] = useState<Snap[]>([]);
  const [tool, setTool] = useState<Tool>(m0 ? 'wall' : 'ring');
  const [draft, setDraft] = useState<XY[]>([]);
  const [chain, setChain] = useState<XY | null>(null);
  const [hover, setHover] = useState<XY | null>(null);
  const [drag, setDrag] = useState<{ a: XY; b: XY; px: XY; moved: boolean } | null>(null);
  const [ortho, setOrtho] = useState(true);
  const [area, setArea] = useState(m0 ? String(m0.area) : defaultArea ? String(defaultArea) : '');
  const [height, setHeight] = useState(String(m0?.height ?? 2.8));
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [nat, setNat] = useState<XY | null>(i.width && i.height ? [i.width, i.height] : null);
  const boxRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // phóng to / thu nhỏ (lăn chuột tại con trỏ), kéo chuột phải / giữa để di chuyển ảnh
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

  const areaN = Number(area.replace(',', '.'));
  const heightN = Number(height.replace(',', '.'));
  const frame = useMemo(() => (cur.ring && nat && areaN > 0 ? modelFrame({ ring: cur.ring, area: areaN }, nat[0], nat[1]) : null), [cur.ring, nat, areaN]);
  const model: UnitModel3D | null = cur.ring ? { ring: cur.ring, walls: cur.walls, solids: cur.solids, openings: cur.openings, outer, area: areaN, height: heightN } : null;
  const valid = !!cur.ring && areaN >= 5 && areaN <= 2000 && heightN >= 2 && heightN <= 6;
  const dirty = JSON.stringify(cur) !== JSON.stringify({ ring: m0?.ring ?? null, walls: m0?.walls ?? [], solids: m0?.solids ?? [], openings: m0?.openings ?? [] })
    || (!!m0 && (areaN !== m0.area || heightN !== m0.height || outer !== (m0.outer !== false)));

  // vùng kín tạo bởi nét tường + ranh sàn (toạ độ điểm ảnh gốc); vùng hẹp = tường đang bị vẽ viền rỗng
  const faces = useMemo(() => {
    if (!nat || !cur.ring) return [];
    const [w, h] = nat, px = (p: XY): XY => [p[0] * w, p[1] * h];
    const segs: Wall[] = [...cur.ring.map((a, k): Wall => [px(a), px(cur.ring![(k + 1) % cur.ring!.length])]), ...cur.walls.map(([a, b]): Wall => [px(a), px(b)])];
    if (segs.length > 700) return [];
    return wallFaces(segs, Math.max(w, h) * 0.002).map((fpx) => ({ fpx, f: fpx.map(([x, y]): XY => [x / w, y / h]) }));
  }, [nat, cur.ring, cur.walls]);
  const thinFaces = useMemo(() => !frame ? [] : faces.filter(({ fpx, f }) => thickness(fpx) * frame.s <= THIN_M && Math.abs(fpx.length) >= 3
    && !cur.solids.some((so) => pointInPoly(centroid(f), so))), [faces, frame, cur.solids]);
  /** Đổi các vùng thành khối đặc, bỏ các nét tường nằm trên viền của chúng. */
  const fillFaces = (list: { fpx: XY[]; f: XY[] }[]) => {
    if (!nat || !list.length) return;
    const [w, h] = nat, eps = Math.max(w, h) * 0.003;
    const px = (p: XY): XY => [p[0] * w, p[1] * h];
    const onEdge = (p: XY) => list.some(({ fpx }) => distToPoly(px(p), fpx) < eps);
    const solids = list.map(({ fpx }) => simplify(fpx, Math.max(w, h) * 0.002).map(([x, y]) => r4([x / w, y / h])));
    commit({ ...cur, solids: [...cur.solids, ...solids], walls: cur.walls.filter(([a, b]) => !(onEdge(a) && onEdge(b) && onEdge([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]))) });
    setNote(`Đã tô đặc ${list.length} đoạn tường.`);
  };

  const commit = (next: Snap) => { setHist((h) => [...h.slice(-99), cur]); setCur(next); };
  const undo = () => {
    if (draft.length) { setDraft(draft.slice(0, -1)); return; }
    if (chain) { setChain(null); return; }
    const prev = hist[hist.length - 1];
    if (prev) { setCur(prev); setHist(hist.slice(0, -1)); }
  };
  const close = () => { if (!dirty || confirm('Bỏ các thay đổi chưa lưu?')) onClose(); };
  const pickTool = (t: Tool) => { setTool(t); setDraft([]); setChain(null); setNote(null); };
  const addSolid = (r: XY[]) => {
    if (r.length < 3) return;
    const p = r.map(r4);
    commit(kind === 'wall' ? { ...cur, solids: [...cur.solids, p] } : { ...cur, openings: [...cur.openings, { k: kind, p }] });
    setDraft([]);
  };

  const rect = () => boxRef.current!.getBoundingClientRect();
  const raw = (e: { clientX: number; clientY: number }): XY => {
    const r = rect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  };
  /** Bắt điểm: đầu tường / góc ranh → thẳng góc với điểm trước → bám lên nét tường gần nhất. */
  const snap = (e: { clientX: number; clientY: number }, from: XY | null): XY => {
    const r = rect();
    const toPx = (p: XY): XY => [p[0] * r.width, p[1] * r.height];
    const toF = (p: XY): XY => [Math.min(1, Math.max(0, p[0] / r.width)), Math.min(1, Math.max(0, p[1] / r.height))];
    const p = toPx(raw(e));
    const ringSegs: Wall[] = cur.ring ? cur.ring.map((a, k) => [a, cur.ring![(k + 1) % cur.ring!.length]]) : [];
    const solidSegs: Wall[] = [...cur.solids, ...cur.openings.map((o) => o.p)].flatMap((so) => so.map((a, k): Wall => [a, so[(k + 1) % so.length]]));
    const segs = [...ringSegs, ...cur.walls, ...solidSegs].map(([a, b]) => [toPx(a), toPx(b)] as Wall);
    const pts = [...(cur.ring ?? []), ...cur.walls.flat(), ...cur.solids.flat(), ...cur.openings.flatMap((o) => o.p), ...draft].map(toPx);
    let best: XY | null = null, bd = SNAP_PX;
    for (const q of pts) { const d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (d < bd) { bd = d; best = q; } }
    if (best) return r4(toF(best));
    if (ortho && from) {
      const f = toPx(from);
      const dx = p[0] - f[0], dy = p[1] - f[1];
      const ang = Math.abs(Math.atan2(dy, dx) * 180 / Math.PI);
      const horiz = ang < 10 || ang > 170, vert = Math.abs(ang - 90) < 10;
      if (horiz || vert) {
        const o: XY = horiz ? [p[0], f[1]] : [f[0], p[1]];
        // trượt dọc đường thẳng góc tới chỗ cắt nét tường gần nhất
        let hit: XY | null = null, hd = SNAP_PX;
        for (const [a, b] of segs) {
          if (horiz && (a[1] - o[1]) * (b[1] - o[1]) <= 0 && a[1] !== b[1]) {
            const x = a[0] + (o[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0]);
            if (Math.abs(x - o[0]) < hd) { hd = Math.abs(x - o[0]); hit = [x, o[1]]; }
          } else if (vert && (a[0] - o[0]) * (b[0] - o[0]) <= 0 && a[0] !== b[0]) {
            const y = a[1] + (o[0] - a[0]) / (b[0] - a[0]) * (b[1] - a[1]);
            if (Math.abs(y - o[1]) < hd) { hd = Math.abs(y - o[1]); hit = [o[0], y]; }
          }
        }
        return r4(toF(hit ?? o));
      }
    }
    let on: XY | null = null, od = SNAP_PX * 0.8;
    for (const [a, b] of segs) { const { d, q } = project(p, a, b); if (d < od) { od = d; on = q; } }
    return r4(toF(on ?? p));
  };

  const finishRing = (ring: XY[]) => {
    if (ring.length < 3) return;
    commit({ ...cur, ring: ring.map(r4) });
    setDraft([]);
    setTool('wall');
  };
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button === 1 || e.button === 2) {
      const sc = scrollRef.current!;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      pan.current = { x: e.clientX, y: e.clientY, sl: sc.scrollLeft, st: sc.scrollTop };
      return;
    }
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = raw(e);
    setDrag({ a: p, b: p, px: [e.clientX, e.clientY], moved: false });
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pan.current) {
      const sc = scrollRef.current!, p = pan.current;
      sc.scrollLeft = p.sl - (e.clientX - p.x); sc.scrollTop = p.st - (e.clientY - p.y);
      return;
    }
    if (drag) {
      const moved = drag.moved || Math.hypot(e.clientX - drag.px[0], e.clientY - drag.px[1]) > 6;
      setDrag({ ...drag, b: raw(e), moved });
    }
    setHover(tool === 'erase' ? null : snap(e, tool === 'wall' ? chain : draft[draft.length - 1] ?? null));
  };
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pan.current) { pan.current = null; return; }
    if (!drag) return;
    const d = drag; setDrag(null);
    if (tool === 'ring' || tool === 'solid') {
      const done = tool === 'ring' ? finishRing : addSolid;
      if (d.moved && !draft.length) {
        // kéo hình chữ nhật: góc đầu / góc cuối bám vào góc và nét gần nhất
        const a = snap({ clientX: d.px[0], clientY: d.px[1] }, null), b = snap(e, null);
        const [x0, y0] = a, [x1, y1] = b;
        if (Math.abs(x1 - x0) > 0.002 && Math.abs(y1 - y0) > 0.002) done([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
        return;
      }
      const p = snap(e, draft[draft.length - 1] ?? null);
      const r = rect();
      if (draft.length >= 3 && Math.hypot((p[0] - draft[0][0]) * r.width, (p[1] - draft[0][1]) * r.height) < 12) { done(draft); return; }
      setDraft([...draft, p]);
      return;
    }
    if (tool === 'fill') {
      const p = raw(e);
      const hit = faces.filter(({ f }) => pointInPoly(p, f)).sort((x, y) => Math.abs(polyAreaXY(x.f)) - Math.abs(polyAreaXY(y.f)))[0];
      if (!hit) { setNote('Chỗ này chưa có viền kín – vẽ thêm nét cho kín, hoặc dùng “▮ Tô tường” kéo hình chữ nhật.'); return; }
      if (frame && thickness(hit.fpx) * frame.s > 1) { setNote('Vùng này rộng quá (giống một phòng), không tô thành tường.'); return; }
      fillFaces([hit]);
      return;
    }
    if (tool === 'erase') {
      const r = rect();
      const toPx = (p: XY): XY => [p[0] * r.width, p[1] * r.height];
      const pr = raw(e);
      const oi = cur.openings.findIndex((o) => pointInPoly(pr, o.p));
      if (oi >= 0) { commit({ ...cur, openings: cur.openings.filter((_, j) => j !== oi) }); return; }
      const si = cur.solids.findIndex((so) => pointInPoly(pr, so));
      if (si >= 0) { commit({ ...cur, solids: cur.solids.filter((_, j) => j !== si) }); return; }
      const p = toPx(pr);
      let k = -1, bd = SNAP_PX;
      cur.walls.forEach(([a, b], j) => { const { d: dd } = project(p, toPx(a), toPx(b)); if (dd < bd) { bd = dd; k = j; } });
      if (k >= 0) commit({ ...cur, walls: cur.walls.filter((_, j) => j !== k) });
      return;
    }
    // tường: bấm điểm đầu, bấm tiếp từng điểm; nét nối liền cho tới khi ngắt (bấm đúp, Enter, Esc)
    const p = snap(e, chain);
    if (chain) {
      const r = rect();
      if (Math.hypot((p[0] - chain[0]) * r.width, (p[1] - chain[1]) * r.height) < 3) return;
      commit({ ...cur, walls: [...cur.walls, [chain, p]] });
    }
    setChain(p);
  };
  const endChain = () => setChain(null);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && (chain || draft.length)) { e.preventDefault(); setChain(null); setDraft([]); }
    else if (e.key === 'Enter') { e.preventDefault(); if (draft.length >= 3) (tool === 'solid' ? addSolid : finishRing)(draft); else endChain(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
  };

  const save = (del = false) => {
    if (del && !confirm('Xoá mô hình 3D của ảnh này? Khách sẽ không còn thấy nút "Thiết kế 3D".')) return;
    setSaving(true);
    run(async () => {
      try { await api(`/admin/highrise-images/${i.id}`, { method: 'PATCH', body: { model3d: del ? null : model } }); } finally { setSaving(false); }
      onClose();
      return del ? 'Đã xoá mô hình 3D.' : `Đã lưu mô hình 3D (${cur.walls.length} nét tường, ${cur.solids.length} khối tường${cur.openings.length ? `, ${openText(cur.openings)}` : ''}).`;
    });
  };

  const poly = (r: XY[]) => r.map(([x, y]) => `${x},${y}`).join(' ');
  const rectDraft = (tool === 'ring' || tool === 'solid') && drag?.moved && !draft.length ? [drag.a, [drag.b[0], drag.a[1]], drag.b, [drag.a[0], drag.b[1]]] as XY[] : null;
  const from = tool === 'wall' ? chain : tool === 'ring' ? draft[draft.length - 1] ?? null : null;
  const live = from && hover ? { a: from, b: hover, m: frame ? frame.len(from, hover) : null } : null;
  const fmt = (n: number) => n.toLocaleString('vi-VN', { maximumFractionDigits: 2 });

  return (
    <Dialog title={`Dựng 3D – ${label}`} onClose={close}>
      <div className="hr-axpt m3d" onKeyDown={onKey}>
        <p className="muted small">
          <b>1. Ranh sàn:</b> kéo chuột thành hình chữ nhật bao căn, hoặc bấm từng góc theo <b>tim tường bao</b> rồi bấm lại góc đầu. Diện tích ranh = diện tích căn để quy ra mét.{' '}
          <b>2. Tường:</b> bấm điểm đầu rồi bấm tiếp từng điểm theo tim tường ngăn phòng; bấm đúp / Enter / Esc để ngắt nét. Chừa khoảng trống ở cửa đi.
          Điểm tự bám vào đầu tường, góc ranh và nét tường gần con trỏ.
          <br /><b>Cửa sổ, lan can, cửa ra vào:</b> chọn “▮ Tô tường” rồi chọn loại (Cửa sổ kính / Lan can ban công 1 m / Cửa ra vào) và kéo hình chữ nhật đúng chỗ đó.
          <br /><b>Tường dày cho nhanh:</b> “▮ Tô tường” – kéo hình chữ nhật phủ lên bức tường trên bản vẽ là thành tường đặc. Nếu đã vẽ viền quanh tường (bị rỗng), bấm “⚡ Tô kín … tường rỗng” hoặc dùng “🪣 Tô vùng kín” bấm vào giữa viền.
        </p>
        <div className="m3d-bar" role="group" aria-label="Công cụ vẽ">
          <button type="button" className={`btn small${tool === 'ring' ? ' primary' : ''}`} aria-pressed={tool === 'ring'} onClick={() => pickTool('ring')}>▭ {cur.ring ? 'Vẽ lại ranh sàn' : 'Ranh sàn'}</button>
          <button type="button" className={`btn small${tool === 'wall' ? ' primary' : ''}`} aria-pressed={tool === 'wall'} onClick={() => pickTool('wall')} disabled={!cur.ring}>╱ Tường</button>
          <button type="button" className={`btn small${tool === 'solid' ? ' primary' : ''}`} aria-pressed={tool === 'solid'} onClick={() => pickTool('solid')} disabled={!cur.ring} title="Kéo hình chữ nhật phủ lên bức tường trên bản vẽ (hoặc bấm từng góc) → tường đặc">▮ Tô tường</button>
          <button type="button" className={`btn small${tool === 'fill' ? ' primary' : ''}`} aria-pressed={tool === 'fill'} onClick={() => pickTool('fill')} disabled={!cur.ring} title="Bấm vào bên trong một viền tường đã vẽ kín → tô đặc">🪣 Tô vùng kín</button>
          <button type="button" className={`btn small${tool === 'erase' ? ' primary' : ''}`} aria-pressed={tool === 'erase'} onClick={() => pickTool('erase')} disabled={!cur.walls.length && !cur.solids.length && !cur.openings.length}>⌫ Xoá tường</button>
          {thinFaces.length > 0 && <button type="button" className="btn small m3d-auto" onClick={() => fillFaces(thinFaces)}>⚡ Tô kín {thinFaces.length} tường rỗng</button>}
          <label className="small row" style={{ gap: 4 }}><input type="checkbox" checked={ortho} onChange={(e) => setOrtho(e.target.checked)} /> Bám thẳng góc</label>
          <label className="small row" style={{ gap: 4 }} title="Tự dựng tường mỏng theo ranh sàn. Tắt nếu đã tô tường bao bằng “Tô tường”."><input type="checkbox" checked={outer} onChange={(e) => setOuter(e.target.checked)} /> Tường bao theo ranh</label>
          <button type="button" className="btn small" onClick={undo} disabled={!hist.length && !draft.length && !chain}>↶ Hoàn tác</button>
          <span style={{ flex: 1 }} />
          <label className="small">Diện tích căn (m²) <input className="m3d-num" aria-label="Diện tích căn" inputMode="decimal" value={area} onChange={(e) => setArea(e.target.value)} /></label>
          <label className="small">Cao tường (m) <input className="m3d-num" aria-label="Chiều cao tường" inputMode="decimal" value={height} onChange={(e) => setHeight(e.target.value)} /></label>
        </div>
        {tool === 'solid' && (
          <div className="m3d-kinds" role="radiogroup" aria-label="Loại tô">
            <span className="small muted">Tô thành:</span>
            {KINDS.map((o) => (
              <button key={o.k} type="button" role="radio" aria-checked={kind === o.k} className={`m3d-kind k-${o.k}${kind === o.k ? ' on' : ''}`} title={o.title} onClick={() => setKind(o.k)}><i />{o.label}</button>
            ))}
            <span className="small muted">Kéo hình chữ nhật phủ đúng chỗ trên bản vẽ (không chồng lên tường đặc).</span>
          </div>
        )}
        <div className="hr-axpt-zoom" role="group" aria-label="Phóng to thu nhỏ">
          <button type="button" className="btn small" onClick={() => setZoom(zoom / 1.5)} disabled={zoom <= 1} aria-label="Thu nhỏ">−</button>
          <span className="mono" aria-live="polite">{Math.round(zoom * 100)}%</span>
          <button type="button" className="btn small" onClick={() => setZoom(zoom * 1.5)} disabled={zoom >= 8} aria-label="Phóng to">+</button>
          <button type="button" className="btn small" onClick={() => setZoom(1)} disabled={zoom === 1}>Vừa khung</button>
          <span className="muted small">Lăn chuột để phóng to tại con trỏ · giữ chuột phải (hoặc nút giữa) và kéo để di chuyển ảnh</span>
        </div>
        <div ref={scrollRef} className="hr-axpt-scroll" onContextMenu={(e) => e.preventDefault()}>
          <div ref={boxRef} className={`hr-axpt-img picking${tool === 'erase' ? ' erasing' : ''}`} style={{ width: nat ? `calc(${zoom} * min(100%, ${(64 * nat[0] / nat[1]).toFixed(2)}vh))` : `${zoom * 100}%` }} tabIndex={0}
            onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => setHover(null)} onDoubleClick={endChain} data-testid="model3d-plan">
            <img src={i.url} alt={i.title ?? 'Layout căn'} draggable={false} onLoad={(e) => { const im = e.currentTarget; if (im.naturalWidth) setNat([im.naturalWidth, im.naturalHeight]); }} />
            <svg className="hr-axpt-svg m3d-svg" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
              {cur.ring && <polygon className="m3d-ring" points={poly(cur.ring)} />}
              {cur.solids.map((so, k) => <polygon key={`s${k}`} className="m3d-solid" points={poly(so)} />)}
              {cur.openings.map((o, k) => <polygon key={`o${k}`} className={`m3d-open k-${o.k}`} points={poly(o.p)} />)}
              {thinFaces.map(({ f }, k) => <polygon key={`t${k}`} className="m3d-thin" points={poly(f)} />)}
              {cur.walls.map(([a, b], k) => <line key={k} className="m3d-wall" x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />)}
              {rectDraft && <polygon className="draft" points={poly(rectDraft)} />}
              {draft.length > 0 && <polyline className="draft" points={poly([...draft, ...(hover ? [hover] : [])])} />}
              {live && tool === 'wall' && <line className="m3d-live" x1={live.a[0]} y1={live.a[1]} x2={live.b[0]} y2={live.b[1]} />}
            </svg>
            {draft.map(([x, y], k) => <span key={k} className={`hr-axpt-vx${k === 0 && draft.length >= 3 ? ' first' : ''}`} style={{ left: `${x * 100}%`, top: `${y * 100}%` }} />)}
            {chain && <span className="hr-axpt-vx" style={{ left: `${chain[0] * 100}%`, top: `${chain[1] * 100}%` }} />}
            {hover && tool !== 'erase' && <span className="m3d-cursor" style={{ left: `${hover[0] * 100}%`, top: `${hover[1] * 100}%` }} />}
            {live?.m != null && live.m > 0.05 && <span className="m3d-len" style={{ left: `${(live.a[0] + live.b[0]) * 50}%`, top: `${(live.a[1] + live.b[1]) * 50}%` }}>{fmt(live.m)} m</span>}
          </div>
        </div>
        <div className="row hr-axpt-foot">
          <span className="muted small" data-testid="model3d-info">
            {cur.ring ? `${cur.walls.length} nét tường · ${cur.solids.length} khối tường${cur.openings.length ? ` · ${openText(cur.openings)}` : ''}` : 'Chưa có ranh sàn'}
            {frame ? ` · sàn ${fmt(frame.size[0])} × ${fmt(frame.size[1])} m` : ''}
            {tool === 'wall' && chain ? ' · đang vẽ nét tường (bấm đúp để ngắt)' : ''}
            {draft.length ? ` · ${draft.length} góc` : ''}
          </span>
          {draft.length >= 3 && <button type="button" className="btn small primary" onClick={() => finishRing(draft)}>Xong ranh</button>}
          {chain && <button type="button" className="btn small" onClick={endChain}>Ngắt nét</button>}
          {(cur.walls.length > 0 || cur.solids.length > 0 || cur.openings.length > 0) && <button type="button" className="btn small" onClick={() => confirm('Xoá hết các nét tường và khối tường?') && commit({ ...cur, walls: [], solids: [], openings: [] })}>Xoá hết tường</button>}
          <span style={{ flex: 1 }} />
          {m0 && <button type="button" className="btn small danger" disabled={saving} onClick={() => save(true)}>Xoá mô hình 3D</button>}
          <button type="button" className="btn" disabled={!valid} onClick={() => setPreview(true)}>🧊 Xem thử 3D</button>
          <button type="button" className="btn" onClick={close}>Đóng</button>
          <button type="button" className="btn primary" disabled={!valid || !dirty || saving} onClick={() => save()}>{saving ? 'Đang lưu…' : 'Lưu mô hình 3D'}</button>
        </div>
        {note && <p className="small m3d-note" role="status">{note}</p>}
        {!valid && cur.ring && <p className="small" style={{ color: '#b45309', margin: 0 }}>Diện tích căn cần 5–2000 m², cao tường 2–6 m.</p>}
      </div>
      {preview && model && valid && (
        <Suspense fallback={null}>
          <Unit3DDialog title={`Xem thử 3D – ${label}`} model={model} imageUrl={i.url} imageSize={nat} onClose={() => setPreview(false)} />
        </Suspense>
      )}
    </Dialog>
  );
}

const polyAreaXY = (f: XY[]) => f.reduce((a, [x1, y1], k) => { const [x2, y2] = f[(k + 1) % f.length]; return a + x1 * y2 - x2 * y1; }, 0) / 2;
const centroid = (f: XY[]): XY => [f.reduce((a, p) => a + p[0], 0) / f.length, f.reduce((a, p) => a + p[1], 0) / f.length];
const OPEN_NAME: Record<OpeningKind, string> = { window: 'cửa sổ', railing: 'lan can', door: 'cửa ra vào' };
const openText = (os: UnitOpening[]) => (Object.keys(OPEN_NAME) as OpeningKind[]).map((k) => [k, os.filter((o) => o.k === k).length] as const).filter(([, n]) => n).map(([k, n]) => `${n} ${OPEN_NAME[k]}`).join(' · ');
