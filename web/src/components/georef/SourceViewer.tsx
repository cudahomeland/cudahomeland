'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ControlPoint, GeoJsonFeatureCollection } from '@/shared/types';

/**
 * Khung nguồn của màn hình căn chỉnh: hiển thị ảnh JPG/PNG (toạ độ pixel gốc, y hướng xuống)
 * hoặc bản vẽ CAD (toạ độ bản vẽ, y hướng lên). Cuộn để zoom, kéo để di chuyển, bấm để chọn điểm.
 */

type XY = [number, number];

export interface SourceImage {
  url: string;
  width: number; // kích thước ảnh GỐC
  height: number;
}

export interface CadLayerInfo { name: string; color?: string }

interface Props {
  image?: SourceImage;
  cad?: GeoJsonFeatureCollection | null;
  cadLayers?: CadLayerInfo[];
  /** Layer CAD đang bật (null = tất cả) */
  visibleLayers?: Set<string> | null;
  extent: [number, number, number, number];
  points: ControlPoint[];
  pending?: XY | null;
  selectedId?: string | null;
  outliers?: Set<string>;
  picking: boolean;
  onPick: (p: XY) => void;
  onSelect?: (id: string) => void;
}

const DEFAULT_COLOR = '#1f2937';

export default function SourceViewer(p: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [imgReady, setImgReady] = useState(false);
  const [size, setSize] = useState({ w: 600, h: 400 });
  // view: toạ độ màn hình = (toạ độ nguồn − gốc) × scale + offset (trục y CAD bị lật)
  const [view, setView] = useState<{ scale: number; ox: number; oy: number } | null>(null);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(null);
  const flipY = !p.image;
  const [ex0, ey0, ex1, ey1] = p.extent;
  // Gốc toạ độ cục bộ tránh sai số float khi toạ độ CAD rất lớn (VN-2000 ~ 10^6)
  const origin: XY = useMemo(() => [ex0, flipY ? ey1 : ey0], [ex0, ey0, ey1, flipY]);

  const toScreen = useCallback((q: XY, v = view!): XY => [
    (q[0] - origin[0]) * v.scale + v.ox,
    (flipY ? origin[1] - q[1] : q[1] - origin[1]) * v.scale + v.oy,
  ], [view, origin, flipY]);
  const toSource = useCallback((s: XY, v = view!): XY => [
    (s[0] - v.ox) / v.scale + origin[0],
    flipY ? origin[1] - (s[1] - v.oy) / v.scale : (s[1] - v.oy) / v.scale + origin[1],
  ], [view, origin, flipY]);

  const fit = useCallback(() => {
    const w = Math.max(ex1 - ex0, 1e-9), h = Math.max(ey1 - ey0, 1e-9);
    const scale = Math.min(size.w / w, size.h / h) * 0.92;
    setView({ scale, ox: (size.w - w * scale) / 2, oy: (size.h - h * scale) / 2 });
  }, [ex0, ey0, ex1, ey1, size]);

  // Kích thước khung
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Tự khớp khung khi kích thước thay đổi, cho tới khi người dùng tự zoom/kéo
  const touched = useRef(false);
  useEffect(() => { if (!touched.current) fit(); }, [fit]);

  // Ảnh nguồn
  useEffect(() => {
    if (!p.image) return;
    const img = new Image();
    img.onload = () => { imgRef.current = img; setImgReady(true); };
    img.src = p.image.url;
    return () => { img.onload = null; };
  }, [p.image]);

  // Đường vẽ CAD dựng sẵn theo layer (toạ độ đã trừ gốc)
  const paths = useMemo(() => {
    if (!p.cad) return null;
    const byLayer = new Map<string, { path: Path2D; dots: XY[]; texts: { at: XY; text: string }[] }>();
    const get = (l: string) => {
      let e = byLayer.get(l);
      if (!e) { e = { path: new Path2D(), dots: [], texts: [] }; byLayer.set(l, e); }
      return e;
    };
    const loc = (c: number[]): XY => [c[0] - origin[0], origin[1] - c[1]];
    for (const f of p.cad.features) {
      const g = f.geometry;
      if (!g) continue;
      const e = get(String(f.properties?.layer ?? '0'));
      const line = (cs: number[][], close: boolean) => {
        cs.forEach((c, i) => { const [x, y] = loc(c); if (i) e.path.lineTo(x, y); else e.path.moveTo(x, y); });
        if (close) e.path.closePath();
      };
      if (g.type === 'LineString') line(g.coordinates as number[][], false);
      else if (g.type === 'Polygon') (g.coordinates as number[][][]).forEach((r) => line(r, true));
      else if (g.type === 'Point') {
        const at = loc(g.coordinates as number[]);
        if (f.properties?.text) e.texts.push({ at, text: String(f.properties.text) });
        else e.dots.push(at);
      }
    }
    return byLayer;
  }, [p.cad, origin]);

  // Vẽ
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !view) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = size.w * dpr; c.height = size.h * dpr;
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = p.image ? '#e5e7eb' : '#ffffff';
    ctx.fillRect(0, 0, size.w, size.h);

    if (p.image && imgRef.current && imgReady) {
      const [x, y] = toScreen([0, 0]);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(imgRef.current, x, y, p.image.width * view.scale, p.image.height * view.scale);
    }
    if (paths) {
      const colorOf = new Map((p.cadLayers ?? []).map((l) => [l.name, l.color]));
      ctx.save();
      ctx.setTransform(dpr * view.scale, 0, 0, dpr * view.scale, dpr * view.ox, dpr * view.oy);
      ctx.lineWidth = 1 / view.scale;
      for (const [layer, e] of paths) {
        if (p.visibleLayers && !p.visibleLayers.has(layer)) continue;
        const col = colorOf.get(layer);
        // Màu trắng/vàng nhạt của CAD không nhìn thấy trên nền trắng
        ctx.strokeStyle = !col || col === '#ffffff' || col === '#ffff00' ? DEFAULT_COLOR : col;
        ctx.stroke(e.path);
        ctx.fillStyle = ctx.strokeStyle;
        for (const [x, y] of e.dots) ctx.fillRect(x - 1.5 / view.scale, y - 1.5 / view.scale, 3 / view.scale, 3 / view.scale);
      }
      ctx.restore();
      // Chữ: vẽ ở toạ độ màn hình để cỡ chữ cố định
      ctx.font = '11px system-ui, sans-serif';
      ctx.fillStyle = '#334155';
      let n = 0;
      for (const [layer, e] of paths) {
        if (p.visibleLayers && !p.visibleLayers.has(layer)) continue;
        for (const t of e.texts) {
          const sx = t.at[0] * view.scale + view.ox, sy = t.at[1] * view.scale + view.oy;
          if (sx < -50 || sy < -20 || sx > size.w + 50 || sy > size.h + 20) continue;
          if (++n > 600) break;
          ctx.fillText(t.text.split('\n')[0].slice(0, 40), sx, sy);
        }
      }
    }

    // Điểm khống chế
    const mark = (q: XY, label: string, color: string, r: number) => {
      const [x, y] = toScreen(q);
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = color; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x - r - 4, y); ctx.lineTo(x + r + 4, y); ctx.moveTo(x, y - r - 4); ctx.lineTo(x, y + r + 4);
      ctx.lineWidth = 1; ctx.strokeStyle = color; ctx.stroke();
      ctx.font = 'bold 12px system-ui, sans-serif';
      ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.strokeText(label, x + r + 3, y - r - 2);
      ctx.fillStyle = color; ctx.fillText(label, x + r + 3, y - r - 2);
    };
    for (const pt of p.points) {
      const color = !pt.enabled ? '#94a3b8' : p.outliers?.has(pt.id) ? '#dc2626' : pt.id === p.selectedId ? '#f59e0b' : '#2563eb';
      mark(pt.src, pt.id, color, pt.id === p.selectedId ? 6 : 4.5);
    }
    if (p.pending) mark(p.pending, '?', '#16a34a', 6);
  }, [view, size, p.image, imgReady, paths, p.cadLayers, p.visibleLayers, p.points, p.pending, p.selectedId, p.outliers, toScreen]);

  // Tương tác
  function onWheel(e: React.WheelEvent) {
    if (!view) return;
    const r = canvasRef.current!.getBoundingClientRect();
    const s: XY = [e.clientX - r.left, e.clientY - r.top];
    const k = Math.exp(-e.deltaY * 0.0015);
    const scale = Math.min(Math.max(view.scale * k, 1e-6), 1e6);
    const real = scale / view.scale;
    touched.current = true;
    setView({ scale, ox: s[0] - (s[0] - view.ox) * real, oy: s[1] - (s[1] - view.oy) * real });
  }
  function onDown(e: React.PointerEvent) {
    if (!view) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, ox: view.ox, oy: view.oy, moved: false };
  }
  function onMove(e: React.PointerEvent) {
    const d = drag.current;
    if (!d || !view) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) { d.moved = true; touched.current = true; }
    if (d.moved) setView({ ...view, ox: d.ox + dx, oy: d.oy + dy });
  }
  function onUp(e: React.PointerEvent) {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved || !view) return;
    const r = canvasRef.current!.getBoundingClientRect();
    const s: XY = [e.clientX - r.left, e.clientY - r.top];
    // Bấm gần một điểm có sẵn → chọn điểm đó (khi không ở chế độ đặt điểm)
    if (!p.picking && p.onSelect) {
      const hit = p.points.find((pt) => { const [x, y] = toScreen(pt.src); return Math.hypot(x - s[0], y - s[1]) < 10; });
      if (hit) { p.onSelect(hit.id); return; }
    }
    if (p.picking) {
      const q = toSource(s);
      p.onPick([Number(q[0].toFixed(p.image ? 1 : 4)), Number(q[1].toFixed(p.image ? 1 : 4))]);
    }
  }

  function zoomBy(k: number) {
    if (!view) return;
    touched.current = true;
    const c: XY = [size.w / 2, size.h / 2];
    setView({ scale: view.scale * k, ox: c[0] - (c[0] - view.ox) * k, oy: c[1] - (c[1] - view.oy) * k });
  }

  return (
    <div ref={wrapRef} className="src-viewer">
      <canvas ref={canvasRef} style={{ width: size.w, height: size.h, cursor: p.picking ? 'crosshair' : 'grab' }}
        onWheel={onWheel} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} />
      <div className="viewer-tools">
        <button title="Phóng to" onClick={() => zoomBy(1.5)}>+</button>
        <button title="Thu nhỏ" onClick={() => zoomBy(1 / 1.5)}>−</button>
        <button title="Xem toàn bộ" onClick={() => { touched.current = false; fit(); }}>⤢</button>
      </div>
      {p.image && !imgReady && <div className="viewer-msg">Đang tải ảnh…</div>}
    </div>
  );
}
