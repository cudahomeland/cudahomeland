'use client';

// Trình xem 360 (mục 10.3 đề cương) dùng Marzipano (Apache-2.0).
// Ảnh equirectangular 2:1; mũi tên chuyển điểm đặt theo hướng thực tế tới panorama lân cận.
import { MutableRefObject, useEffect, useRef, useState } from 'react';
import type { Panorama } from '@/shared/types';
import type { PanoLink } from '@/shared/map-core';
import { hasWebGL } from './Scene3D';

export type PanoramaDetail = Panorama & { links: PanoLink[]; projectName?: string };

interface Props {
  pano: PanoramaDetail;
  onNavigate?: (id: string) => void;
  /** Mở vị trí điểm chụp trên bản đồ 2D */
  onOpenMap?: (location: [number, number]) => void;
  /** Link tới trang sản phẩm gắn với panorama */
  propertyHref?: string | null;
  /** Cho trang quản trị đọc góc đang nhìn (radian, so với tâm ảnh) */
  yawRef?: MutableRefObject<(() => number) | null>;
  className?: string;
}

const DIRS = ['Bắc', 'Đông Bắc', 'Đông', 'Đông Nam', 'Nam', 'Tây Nam', 'Tây', 'Tây Bắc'];
export function compassName(deg: number): string {
  const d = ((deg % 360) + 360) % 360;
  return DIRS[Math.round(d / 45) % 8];
}
const deg = (r: number) => (r * 180) / Math.PI;
const rad = (d: number) => (d * Math.PI) / 180;

export default function PanoramaViewer(p: Props) {
  const el = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const viewer = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lib = useRef<any>(null);
  // Hướng nhìn tuyệt đối (độ từ Bắc) – giữ nguyên khi chuyển sang điểm kế tiếp
  const lookDir = useRef<number | null>(null);
  const cb = useRef(p);
  cb.current = p;
  const [noWebGL, setNoWebGL] = useState(false);
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [heading, setHeading] = useState(0);

  useEffect(() => {
    if (!hasWebGL()) { setNoWebGL(true); return; }
    let disposed = false;
    (async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mod: any = await import('marzipano');
      if (disposed) return;
      lib.current = mod.default ?? mod;
      viewer.current = new lib.current.Viewer(el.current!, { controls: { mouseViewMode: 'drag' } });
      setReady(true);
    })().catch((e) => setError(`Không khởi tạo được trình xem 360: ${(e as Error).message}`));
    return () => {
      disposed = true;
      viewer.current?.destroy();
      viewer.current = null;
    };
  }, []);

  useEffect(() => {
    const M = lib.current;
    const v = viewer.current;
    if (!ready || !M || !v) return;
    const pano = p.pano;
    setLoading(true);
    setError(null);
    const w = pano.displayWidth || 4096;
    const source = M.ImageUrlSource.fromString(pano.imageUrl);
    const geometry = new M.EquirectGeometry([{ width: w }]);
    const limiter = M.RectilinearView.limit.traditional(w, rad(110));
    const startYaw = lookDir.current === null ? 0 : rad(wrap180(lookDir.current - pano.heading));
    const view = new M.RectilinearView({ yaw: startYaw, pitch: 0, fov: rad(85) }, limiter);
    const scene = v.createScene({ source, geometry, view, pinFirstLevel: true });

    for (const l of pano.links) scene.hotspotContainer().createHotspot(linkHotspot(l, () => cb.current.onNavigate?.(l.id)), { yaw: l.yaw, pitch: 0.18 });

    const onChange = () => {
      const h = norm360(pano.heading + deg(view.yaw()));
      lookDir.current = h;
      setHeading(h);
    };
    view.addEventListener('change', onChange);
    onChange();
    const layer = scene.layer();
    // Ảnh đã lên GPU → ẩn trạng thái "đang tải"
    layer.textureStore().addEventListener('textureLoad', () => setLoading(false));
    layer.textureStore().addEventListener('textureError', () => {
      setLoading(false);
      setError('Không tải được ảnh panorama.');
    });
    scene.switchTo({ transitionDuration: 500 });
    if (p.yawRef) p.yawRef.current = () => view.yaw();

    return () => {
      view.removeEventListener('change', onChange);
      if (p.yawRef) p.yawRef.current = null;
      // Xoá cảnh cũ sau khi chuyển để giải phóng bộ nhớ GPU
      setTimeout(() => { try { v.destroyScene(scene); } catch { /* đã huỷ */ } }, 800);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, p.pano.id, p.pano.imageUrl, p.pano.heading, JSON.stringify(p.pano.links)]);

  if (noWebGL) {
    return (
      <div className={`pano-viewer fallback ${p.className ?? ''}`}>
        <div>
          <b>Trình duyệt không hỗ trợ WebGL nên không xoay được ảnh 360.</b>
          <p className="muted">Ảnh phẳng toàn cảnh:</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={p.pano.thumbUrl} alt={p.pano.title} style={{ maxWidth: '100%' }} />
        </div>
      </div>
    );
  }

  return (
    <div className={`pano-viewer ${p.className ?? ''}`}>
      <div ref={el} className="pano-canvas" />
      <div className="pano-top">
        <div>
          <b>{p.pano.title}</b>
          {p.pano.captureDate && <span className="muted"> · chụp {new Date(p.pano.captureDate).toLocaleDateString('vi-VN')}</span>}
        </div>
        <div className="pano-compass" title="Hướng đang nhìn">
          <span style={{ transform: `rotate(${-heading}deg)` }}>▲</span>
          {compassName(heading)} {Math.round(heading)}°
        </div>
      </div>
      <div className="pano-actions">
        {p.onOpenMap && <button className="btn small" onClick={() => p.onOpenMap!(p.pano.location)}>Mở vị trí trên bản đồ</button>}
        {p.propertyHref && p.pano.propertyCode && <a className="btn small primary" href={p.propertyHref}>Sản phẩm {p.pano.propertyCode}</a>}
      </div>
      {loading && !error && <div className="scene3d-status">Đang tải ảnh 360…</div>}
      {error && <div className="scene3d-errors"><div>{error}</div></div>}
      <div className="scene3d-help">Kéo để nhìn quanh · Cuộn để phóng to · Bấm mũi tên để đi tới điểm chụp khác</div>
    </div>
  );
}

function linkHotspot(l: PanoLink, go: () => void): HTMLElement {
  const b = document.createElement('button');
  b.className = 'pano-link';
  b.type = 'button';
  b.title = `${l.title} (${l.distance} m)`;
  b.innerHTML = '<span class="arrow">➜</span><span class="label"></span>';
  (b.querySelector('.label') as HTMLElement).textContent = `${l.title} · ${l.distance} m`;
  b.addEventListener('click', go);
  // Marzipano bắt sự kiện kéo trên hotspot – chặn để bấm được
  b.addEventListener('mousedown', (e) => e.stopPropagation());
  b.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
  return b;
}

function norm360(d: number) {
  return ((d % 360) + 360) % 360;
}
function wrap180(d: number) {
  const x = norm360(d);
  return x > 180 ? x - 360 : x;
}
