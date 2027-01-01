'use client';

/**
 * Xem căn hộ 3D dựng từ ảnh layout: sàn dán ảnh bản vẽ, tường dựng theo ranh sàn (tường bao) và các nét tường vẽ trong quản trị.
 * Kiểu "nhà búp bê" không trần: khách xoay, phóng to, nhìn từ trên xuống.
 */
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { UnitModel3D } from '@/shared/types';
import { modelFrame, polyArea, type XY } from '@/lib/unit3d';

const OUTER = 0.22, INNER = 0.12, SLAB = 0.3;

type View = '3d' | 'top';

function buildScene(scene: THREE.Scene, m: UnitModel3D, tex: THREE.Texture | null, w: number, h: number) {
  const f = modelFrame(m, w, h);
  const group = new THREE.Group();
  let ring = m.ring.map(f.toM);
  if (polyArea(ring) < 0) ring = [...ring].reverse();
  // ShapeGeometry nằm trong mặt XY; xoay −90° quanh X: (x, y) → (x, 0, −y) nên dùng y = −z
  const shape = new THREE.Shape(ring.map(([x, z]) => new THREE.Vector2(x, -z)));
  const floor = new THREE.ShapeGeometry(shape);
  const pos = floor.attributes.position, uv = floor.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const [u, v] = f.toImg([pos.getX(i), -pos.getY(i)]);
    uv.setXY(i, u, 1 - v);
  }
  const floorMesh = new THREE.Mesh(floor, new THREE.MeshStandardMaterial({ map: tex, color: tex ? 0xffffff : 0xe7e2d8, roughness: 0.95 }));
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.position.y = 0.002;
  floorMesh.receiveShadow = true;
  group.add(floorMesh);
  const slab = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: SLAB, bevelEnabled: false }), new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 1 }));
  slab.rotation.x = -Math.PI / 2;
  slab.position.y = -SLAB;
  group.add(slab);

  // tường: mặt cắt phía trên sẫm màu như bản vẽ kiến trúc
  const side = new THREE.MeshStandardMaterial({ color: 0xf8f5ef, roughness: 0.85 });
  const outerSide = new THREE.MeshStandardMaterial({ color: 0xece6db, roughness: 0.85 });
  const cap = new THREE.MeshStandardMaterial({ color: 0x374151, roughness: 0.7 });
  const H = m.height;
  const wall = (a: XY, b: XY, t: number, mat: THREE.Material) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.05) return;
    const g = new THREE.BoxGeometry(len + t, H, t);
    const mesh = new THREE.Mesh(g, [mat, mat, cap, mat, mat, mat]);
    mesh.position.set((a[0] + b[0]) / 2, H / 2, (a[1] + b[1]) / 2);
    mesh.rotation.y = -Math.atan2(b[1] - a[1], b[0] - a[0]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  if (m.outer !== false) ring.forEach((p, i) => wall(p, ring[(i + 1) % ring.length], OUTER, outerSide));
  for (const [a, b] of m.walls) wall(f.toM(a), f.toM(b), INNER, side);
  // đùn đa giác (toạ độ ảnh) từ độ cao y0 tới y1
  const prism = (so: XY[], y0: number, y1: number, mats: THREE.Material | THREE.Material[], shadow = true) => {
    if (y1 - y0 < 0.01) return null;
    let pts = so.map(f.toM);
    if (polyArea(pts) < 0) pts = [...pts].reverse();
    const g = new THREE.ExtrudeGeometry(new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z))), { depth: y1 - y0, bevelEnabled: false });
    const mesh = new THREE.Mesh(g, mats);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = y0;
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  // khối tường đặc: cao H, mặt trên sẫm như mặt cắt
  for (const so of m.solids ?? []) prism(so, 0, H, [cap, outerSide]);
  // cửa sổ kính: tường dưới bậu 0,8 m + kính + lanh tô; lan can ban công cao 1 m; cửa ra vào: cánh gỗ cao 2,1 m + tường trên cửa
  const sill = Math.min(0.8, H * 0.3), head = H - Math.min(0.3, H * 0.12), doorTop = Math.min(2.1, H - 0.1);
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x9fd3f0, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.38, depthWrite: false });
  const frame = new THREE.LineBasicMaterial({ color: 0x334155 });
  const wood = new THREE.MeshStandardMaterial({ color: 0x8b5a2b, roughness: 0.6 });
  for (const o of m.openings ?? []) {
    if (o.k === 'window') {
      prism(o.p, 0, sill, [cap, outerSide]);
      const gl = prism(o.p, sill, head, glass, false);
      if (gl) gl.add(new THREE.LineSegments(new THREE.EdgesGeometry(gl.geometry), frame));
      prism(o.p, head, H, [outerSide, outerSide]);
    } else if (o.k === 'railing') {
      prism(o.p, 0, Math.min(1, H), [cap, outerSide]);
    } else {
      const d = prism(o.p, 0, doorTop, wood);
      if (d) d.add(new THREE.LineSegments(new THREE.EdgesGeometry(d.geometry), frame));
      prism(o.p, doorTop, H, [outerSide, outerSide]);
    }
  }
  scene.add(group);
  const radius = Math.hypot(f.size[0], f.size[1]) / 2;
  return { group, radius };
}

export function Unit3DViewer({ model, imageUrl, imageSize, label }: { model: UnitModel3D; imageUrl: string; imageSize?: [number, number] | null; label?: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const api = useRef<{ setView: (v: View) => void; setSpin: (on: boolean) => void } | null>(null);
  const [view, setView] = useState<View>('3d');
  const [spin, setSpin] = useState(true);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    box.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 800);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI * 0.47;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.7;
    scene.add(new THREE.HemisphereLight(0xffffff, 0xd6dde4, 1.5), new THREE.AmbientLight(0xffffff, 0.7));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.castShadow = true;
    sun.shadow.intensity = 0.4;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0005;
    scene.add(sun, sun.target);

    let disposed = false;
    let radius = 6;
    let anim: { from: THREE.Vector3; to: THREE.Vector3; t0: number } | null = null;
    const viewPos = (v: View) => {
      const d = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * (v === 'top' ? 1.1 : 1.2);
      return v === 'top' ? new THREE.Vector3(0, d, 0.001) : new THREE.Vector3(0.25, 1.15, 0.8).normalize().multiplyScalar(d);
    };
    const build = (tex: THREE.Texture | null) => {
      if (disposed) return;
      // chỉ tỉ lệ ảnh là quan trọng: ưu tiên kích thước ảnh thật đã tải
      const img = tex?.image as { width?: number; height?: number } | undefined;
      const w = img?.width || imageSize?.[0] || 1, h = img?.height || imageSize?.[1] || 1;
      const r = buildScene(scene, model, tex, w, h);
      radius = Math.max(2, r.radius);
      const sc = sun.shadow.camera as THREE.OrthographicCamera;
      sc.left = sc.bottom = -radius * 1.3; sc.right = sc.top = radius * 1.3; sc.near = 0.1; sc.far = radius * 8;
      sc.updateProjectionMatrix();
      sun.position.set(radius * 1.2, radius * 2.5, radius * 0.8);
      controls.minDistance = radius * 0.5;
      controls.maxDistance = radius * 5;
      camera.position.copy(viewPos('3d'));
      controls.target.set(0, 0, 0);
      setReady(true);
    };
    new THREE.TextureLoader().load(imageUrl, (t) => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = renderer.capabilities.getMaxAnisotropy();
      build(t);
    }, undefined, () => build(null));

    controls.addEventListener('start', () => { anim = null; if (controls.autoRotate) { controls.autoRotate = false; setSpin(false); } });
    api.current = {
      setView: (v) => { anim = { from: camera.position.clone(), to: viewPos(v), t0: performance.now() }; controls.target.set(0, 0, 0); },
      setSpin: (on) => { controls.autoRotate = on; },
    };

    const resize = () => {
      const w = box.clientWidth, h = box.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(box);
    resize();
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      if (anim) {
        const k = Math.min(1, (performance.now() - anim.t0) / 700);
        const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
        camera.position.lerpVectors(anim.from, anim.to, e);
        if (k >= 1) anim = null;
      }
      controls.update();
      renderer.render(scene, camera);
    };
    loop();
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          for (const mt of [o.material].flat()) { (mt as THREE.MeshStandardMaterial).map?.dispose(); mt.dispose(); }
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
      api.current = null;
    };
  }, [model, imageUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (v: View) => { setView(v); api.current?.setView(v); };
  const toggleSpin = () => { const on = !spin; setSpin(on); api.current?.setSpin(on); };
  return (
    <div className="u3d">
      <div ref={boxRef} className="u3d-canvas" data-testid="unit-3d" data-ready={ready ? '1' : undefined} role="img" aria-label={label ?? 'Căn hộ 3D'} />
      {!ready && <p className="u3d-loading">Đang dựng căn hộ 3D…</p>}
      <div className="u3d-tools" role="group" aria-label="Góc nhìn">
        <button type="button" className={view === '3d' ? 'on' : ''} aria-pressed={view === '3d'} onClick={() => go('3d')}>🧊 Phối cảnh</button>
        <button type="button" className={view === 'top' ? 'on' : ''} aria-pressed={view === 'top'} onClick={() => go('top')}>⬇ Nhìn từ trên</button>
        <button type="button" className={spin ? 'on' : ''} aria-pressed={spin} onClick={toggleSpin}>⟳ Tự xoay</button>
      </div>
      <p className="u3d-hint">Kéo để xoay · lăn chuột / chụm 2 ngón để phóng to · chuột phải (2 ngón) để di chuyển</p>
    </div>
  );
}

/** Hộp thoại toàn màn hình xem căn 3D. */
export default function Unit3DDialog({ title, note, onClose, ...p }: Parameters<typeof Unit3DViewer>[0] & { title: string; note?: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="u3d-dialog" aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <header>
        <h2>{title}</h2>
        <button type="button" className="hr-x" onClick={onClose} aria-label="Đóng">✕</button>
      </header>
      <Unit3DViewer {...p} label={title} />
      {note && <p className="u3d-note">{note}</p>}
    </dialog>
  );
}
