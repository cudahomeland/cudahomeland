// Tòa chung cư 3D trên bản đồ (lớp tuỳ biến MapLibre + three.js): mặt đứng lưới cửa kính, khối đế thương mại,
// tầng kỹ thuật trên mái; tầng đang xem cắt ngang (tô cam), các tầng phía trên thành khối kính mờ.
import * as THREE from 'three';
import { MercatorCoordinate, type CustomLayerInterface, type CustomRenderMethodInput, type Map as MlMap } from 'maplibre-gl';

import type { ImagePlacement } from '@/shared/types';

/** Trục ảnh trong hệ mét (x đông, y bắc): ux = chiều ngang ảnh, uy = chiều lên của ảnh; góc xoay theo chiều kim đồng hồ. */
export function placementAxes(rotationDeg: number) {
  const t = (rotationDeg * Math.PI) / 180;
  return { ux: [Math.cos(t), -Math.sin(t)] as Pt, uy: [Math.sin(t), Math.cos(t)] as Pt };
}

/** 4 góc ảnh (lng/lat) theo thứ tự trái-trên, phải-trên, phải-dưới, trái-dưới (đúng thứ tự nguồn ảnh MapLibre). */
export function placementCorners(p: ImagePlacement, aspect: number): Pt[] {
  const L = new Local([p.lng, p.lat]);
  const { ux, uy } = placementAxes(p.rotation);
  const w = p.width / 2; const h = (p.width * aspect) / 2;
  return ([[-1, 1], [1, 1], [1, -1], [-1, -1]] as Pt[]).map(([a, b]) => L.toLngLat([ux[0] * w * a + uy[0] * h * b, ux[1] * w * a + uy[1] * h * b]));
}

/** Điểm trên ảnh đã đặt vị trí (x, y tỉ lệ 0..1 từ góc trên trái ảnh) → lng/lat. */
export function placementPoint(p: ImagePlacement, aspect: number, [fx, fy]: [number, number]): Pt {
  const L = new Local([p.lng, p.lat]);
  const { ux, uy } = placementAxes(p.rotation);
  const a = (fx - 0.5) * p.width; const b = (0.5 - fy) * p.width * aspect;
  return L.toLngLat([ux[0] * a + uy[0] * b, ux[1] * a + uy[1] * b]);
}

export type FloorPlan = { url: string; placement: ImagePlacement; aspect: number };

export type Tower = { id: string; footprint: unknown; floors: number; podiumFloors: number; floorHeight: number };
type Pt = [number, number];

/** Các vòng ngoài (lng/lat) của Polygon / MultiPolygon, bỏ điểm đóng vòng. */
function outerRings(g: unknown): Pt[][] {
  const geom = g as { type?: string; coordinates?: unknown } | null;
  if (!geom?.coordinates) return [];
  const polys = geom.type === 'Polygon' ? [geom.coordinates as Pt[][]] : geom.type === 'MultiPolygon' ? (geom.coordinates as Pt[][][]) : [];
  return polys.map((p) => {
    const r = p[0] ?? [];
    const n = r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r.length - 1 : r.length;
    return r.slice(0, n);
  }).filter((r) => r.length >= 3);
}

const signedArea = (r: Pt[]) => r.reduce((s, [x, y], i) => { const [x2, y2] = r[(i + 1) % r.length]; return s + x * y2 - x2 * y; }, 0) / 2;
const ccw = (r: Pt[]) => (signedArea(r) < 0 ? [...r].reverse() : r);

/** Đổi lng/lat ↔ mét quanh một gốc (dùng toạ độ Mercator của chính MapLibre để khớp tuyệt đối). */
export class Local {
  readonly o: MercatorCoordinate;
  readonly s: number;
  constructor(lngLat: Pt) { this.o = MercatorCoordinate.fromLngLat(lngLat, 0); this.s = this.o.meterInMercatorCoordinateUnits(); }
  toM([lng, lat]: Pt): Pt { const m = MercatorCoordinate.fromLngLat([lng, lat], 0); return [(m.x - this.o.x) / this.s, -(m.y - this.o.y) / this.s]; }
  toLngLat([x, y]: Pt): Pt { const p = new MercatorCoordinate(this.o.x + x * this.s, this.o.y - y * this.s, 0).toLngLat(); return [p.lng, p.lat]; }
}

const centerOf = (rings: Pt[][]): Pt => {
  const all = rings.flat();
  const xs = all.map((p) => p[0]); const ys = all.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
};

/** Hình chữ nhật bao nhỏ nhất (xoay theo cạnh tòa), nới thêm `margin` mét → dùng vẽ lô đất / thảm cỏ quanh tòa. */
function orientedRect(pts: Pt[], margin: number): Pt[] {
  let best: { a: number; area: number; b: number[] } | null = null;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i]; const [x2, y2] = pts[(i + 1) % pts.length];
    const a = Math.atan2(y2 - y1, x2 - x1);
    const c = Math.cos(-a); const s = Math.sin(-a);
    const rx = pts.map(([x, y]) => x * c - y * s); const ry = pts.map(([x, y]) => x * s + y * c);
    const b = [Math.min(...rx), Math.min(...ry), Math.max(...rx), Math.max(...ry)];
    const area = (b[2] - b[0]) * (b[3] - b[1]);
    if (!best || area < best.area) best = { a, area, b };
  }
  const { a, b } = best!;
  const c = Math.cos(a); const s = Math.sin(a);
  const [x0, y0, x1, y1] = [b[0] - margin, b[1] - margin, b[2] + margin, b[3] + margin];
  return ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as Pt[]).map(([x, y]) => [x * c - y * s, x * s + y * c]);
}

/** Lô đất quanh các tòa (nền tối + thảm cỏ) dạng GeoJSON cho lớp fill phẳng. */
export function siteFeatures(towers: Tower[]) {
  const features: object[] = [];
  for (const t of towers) {
    for (const ring of outerRings(t.footprint)) {
      const L = new Local(centerOf([ring]));
      const m = ring.map((p) => L.toM(p));
      for (const [kind, margin] of [['pave', 14], ['lawn', 8], ['walk', 2.5]] as const) {
        const r = orientedRect(m, margin).map((p) => L.toLngLat(p));
        features.push({ type: 'Feature', properties: { kind }, geometry: { type: 'Polygon', coordinates: [[...r, r[0]]] } });
      }
    }
  }
  return { type: 'FeatureCollection', features };
}

// ---------------------------------------------------------------- Vật liệu (vẽ bằng canvas, không cần tải ảnh)

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Một ô mặt đứng = một cửa sổ × một tầng: khung bê tông sáng, kính xanh xám có ánh phản chiếu, dải sàn. */
const facadeTexture = () => canvasTexture(256, 256, (g) => {
  g.fillStyle = '#ece7dc'; g.fillRect(0, 0, 256, 256);
  g.fillStyle = '#cfc6b5'; g.fillRect(0, 232, 256, 24); // dải sàn
  const gl = g.createLinearGradient(0, 30, 0, 222);
  gl.addColorStop(0, '#6f86a0'); gl.addColorStop(0.55, '#3d4f64'); gl.addColorStop(1, '#2a3646');
  g.fillStyle = gl; g.fillRect(22, 30, 212, 192);
  g.fillStyle = 'rgba(255,255,255,0.16)';
  g.beginPath(); g.moveTo(22, 120); g.lineTo(120, 30); g.lineTo(170, 30); g.lineTo(22, 170); g.closePath(); g.fill();
  g.fillStyle = '#d9d2c4'; g.fillRect(124, 30, 8, 192); // đố kính
  g.fillStyle = 'rgba(255,255,255,0.55)'; g.fillRect(22, 176, 212, 4); // lan can
});

/** Khối đế thương mại: mặt kính vàng ấm, khung đồng. */
const podiumTexture = () => canvasTexture(256, 256, (g) => {
  g.fillStyle = '#5c4520'; g.fillRect(0, 0, 256, 256);
  const gl = g.createLinearGradient(0, 24, 0, 240);
  gl.addColorStop(0, '#ffe3a1'); gl.addColorStop(1, '#e09b2f');
  g.fillStyle = gl; g.fillRect(8, 26, 240, 214);
  g.fillStyle = '#6e5426'; for (const x of [70, 128, 186]) g.fillRect(x, 26, 6, 214);
  g.fillStyle = '#3a2d17'; g.fillRect(0, 0, 256, 20);
  g.fillStyle = 'rgba(255,255,255,0.22)'; g.fillRect(8, 26, 240, 30);
});

// ---------------------------------------------------------------- Dựng hình

const MODULE = 3.2; // bề rộng một ô cửa (m)

/** Tường bao quanh vòng `r` từ cao độ z0 → z1; UV lặp mỗi tầng / mỗi ô cửa (ô cửa chia đều theo từng cạnh). */
function walls(rings: Pt[][], z0: number, z1: number, fh: number) {
  const pos: number[] = []; const nrm: number[] = []; const uv: number[] = []; const idx: number[] = [];
  for (const r of rings) {
    for (let i = 0; i < r.length; i++) {
      const [ax, ay] = r[i]; const [bx, by] = r[(i + 1) % r.length];
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 0.05) continue;
      const nx = (by - ay) / len; const ny = -(bx - ax) / len;
      const u = Math.max(1, Math.round(len / MODULE));
      const k = pos.length / 3;
      pos.push(ax, ay, z0, bx, by, z0, bx, by, z1, ax, ay, z1);
      for (let j = 0; j < 4; j++) nrm.push(nx, ny, 0);
      uv.push(0, z0 / fh, u, z0 / fh, u, z1 / fh, 0, z1 / fh);
      idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

function cap(rings: Pt[][], z: number) {
  const gs = rings.map((r) => { const g = new THREE.ShapeGeometry(new THREE.Shape(r.map(([x, y]) => new THREE.Vector2(x, y)))); g.translate(0, 0, z); return g; });
  return gs.length === 1 ? gs[0] : mergeSimple(gs);
}

function mergeSimple(gs: THREE.BufferGeometry[]) {
  const pos: number[] = []; const nrm: number[] = []; const idx: number[] = [];
  for (const g of gs) {
    const base = pos.length / 3;
    pos.push(...(g.getAttribute('position').array as Float32Array));
    nrm.push(...(g.getAttribute('normal').array as Float32Array));
    const ix = g.getIndex();
    if (ix) for (const i of Array.from(ix.array)) idx.push(base + i);
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  out.setIndex(idx);
  return out;
}

/** Đường viền mỗi tầng + cạnh đứng cho phần kính mờ phía trên tầng đang xem. */
function ghostLines(rings: Pt[][], z0: number, z1: number, fh: number) {
  const p: number[] = [];
  for (const r of rings) {
    for (let z = z0; z <= z1 + 0.01; z += fh) for (let i = 0; i < r.length; i++) { const a = r[i]; const b = r[(i + 1) % r.length]; p.push(a[0], a[1], z, b[0], b[1], z); }
    for (const a of r) p.push(a[0], a[1], z0, a[0], a[1], z1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  return g;
}

/** Mặt sàn tầng cắt phủ ảnh mặt bằng: UV lấy theo vị trí ảnh đã đặt trong quản trị (phần ngoài ranh tòa tự bị cắt bỏ). */
function planCap(rings: Pt[][], z: number, L: Local, p: FloorPlan) {
  const g = cap(rings, z);
  const [cx, cy] = L.toM([p.placement.lng, p.placement.lat]);
  const { ux, uy } = placementAxes(p.placement.rotation);
  const W = p.placement.width; const H = W * p.aspect;
  const pos = g.getAttribute('position');
  const uv: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    const dx = pos.getX(i) - cx; const dy = pos.getY(i) - cy;
    uv.push(0.5 + (dx * ux[0] + dy * ux[1]) / W, 0.5 + (dx * uy[0] + dy * uy[1]) / H);
  }
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return g;
}

const scaleAbout = (r: Pt[], c: Pt, k: number): Pt[] => r.map(([x, y]) => [c[0] + (x - c[0]) * k, c[1] + (y - c[1]) * k]);

type Mats = ReturnType<typeof makeMaterials>;
function makeMaterials() {
  const facade = facadeTexture();
  const podium = podiumTexture();
  return {
    facade: new THREE.MeshLambertMaterial({ map: facade }),
    facadeHover: new THREE.MeshLambertMaterial({ map: facade, color: '#fff1c2', emissive: '#6b5310', emissiveIntensity: 0.35 }),
    slice: new THREE.MeshLambertMaterial({ map: facade, color: '#ffb84d', emissive: '#f0a530', emissiveIntensity: 0.9 }),
    podium: new THREE.MeshLambertMaterial({ map: podium, emissive: '#7a4a0c', emissiveIntensity: 0.3 }),
    roof: new THREE.MeshLambertMaterial({ color: '#d8d2c6' }),
    parapet: new THREE.MeshLambertMaterial({ color: '#efeae0' }),
    tech: new THREE.MeshLambertMaterial({ color: '#c3bcae' }),
    slab: new THREE.MeshLambertMaterial({ color: '#fbf6ec', emissive: '#f0a530', emissiveIntensity: 0.12 }),
    ghost: new THREE.MeshBasicMaterial({ color: '#e8f0f8', transparent: true, opacity: 0.14, depthWrite: false, side: THREE.DoubleSide }),
    ghostLine: new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.5, depthWrite: false }),
  };
}

function buildTower(t: Tower, L: Local, m: Mats, floor: number | null, hover: boolean, plan?: { tex: THREE.Texture; p: FloorPlan; mat: THREE.Material }) {
  const grp = new THREE.Group();
  const rings = outerRings(t.footprint).map((r) => ccw(r.map((p) => L.toM(p))));
  if (!rings.length) return grp;
  const fh = t.floorHeight; const N = t.floors; const P = Math.min(t.podiumFloors, N);
  const cut = floor && floor >= 1 && floor <= N ? floor : null;
  const solid = cut ? cut - 1 : N; // số tầng đặc phía dưới
  const add = (g: THREE.BufferGeometry, mat: THREE.Material, line = false) => {
    const o = line ? new THREE.LineSegments(g, mat) : new THREE.Mesh(g, mat);
    o.frustumCulled = false;
    o.userData.towerId = t.id;
    grp.add(o);
  };
  if (P > 0 && Math.min(P, solid) > 0) add(walls(rings, 0, Math.min(P, solid) * fh, fh), m.podium);
  if (solid > P) add(walls(rings, P * fh, solid * fh, fh), hover ? m.facadeHover : m.facade);
  if (cut) {
    add(walls(rings, (cut - 1) * fh, cut * fh, fh), m.slice);
    if (plan) add(planCap(rings, cut * fh + 0.03, L, plan.p), plan.mat);
    else add(cap(rings, cut * fh + 0.02), m.slab);
    if (cut < N) {
      add(walls(rings, cut * fh, N * fh, fh), m.ghost);
      add(cap(rings, N * fh), m.ghost);
      add(ghostLines(rings, cut * fh, N * fh, fh), m.ghostLine, true);
    }
  } else {
    const top = N * fh;
    add(cap(rings, top), m.roof);
    add(walls(rings, top, top + 1.1, fh), m.parapet);
    // tầng kỹ thuật / thang máy trên mái
    const tech = rings.map((r) => scaleAbout(r, centerOf([r]), 0.28));
    add(walls(tech, top, top + 3.6, fh), m.tech);
    add(cap(tech, top + 3.6), m.roof);
  }
  return grp;
}

// ---------------------------------------------------------------- Lớp bản đồ

export class HighriseLayer implements CustomLayerInterface {
  readonly id = 'hr-3d';
  readonly type = 'custom' as const;
  readonly renderingMode = '3d' as const;
  private map?: MlMap;
  private renderer?: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();
  private root = new THREE.Group();
  private local: Local | null = null;
  private mats?: Mats;
  private hoverGrp = new THREE.Group();
  private hoverKey = '';
  private hoverMat = new THREE.MeshBasicMaterial({ color: '#38bdf8', transparent: true, opacity: 0.7, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  private labels: { el: HTMLElement; lngLat: Pt; z: number }[] = [];
  /** Ranh các căn cần đánh dấu trên mặt sàn tầng cắt: svg chứa mỗi căn một <g> (lớp viền tối + viền sáng). */
  private marks: { svg: SVGSVGElement; z: number; rings: Pt[][] } | null = null;
  private state: { towers: Tower[]; sel: string | null; floor: number | null; hover: string | null; plan: FloorPlan | null } = { towers: [], sel: null, floor: null, hover: null, plan: null };
  private planTex: { url: string; tex: THREE.Texture | null; mat: THREE.Material | null } | null = null;

  onAdd(map: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.map = map;
    this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
    this.renderer.autoClear = false;
    this.mats = makeMaterials();
    this.scene.add(new THREE.HemisphereLight('#ffffff', '#8c8878', 1.25));
    const sun = new THREE.DirectionalLight('#fff3dc', 2.4); sun.position.set(-120, -150, 170); this.scene.add(sun);
    const fill = new THREE.DirectionalLight('#dfe8ff', 0.45); fill.position.set(150, 60, 80); this.scene.add(fill);
    this.scene.add(this.root);
    this.scene.add(this.hoverGrp);
    this.rebuild();
  }

  onRemove() {
    this.clear();
    this.loadPlan(null);
    if (this.mats) for (const mat of Object.values(this.mats)) { (mat as THREE.MeshLambertMaterial).map?.dispose(); mat.dispose(); }
    this.renderer?.dispose();
  }

  update(towers: Tower[], sel: string | null, floor: number | null, plan: FloorPlan | null = null) {
    this.state = { ...this.state, towers, sel, floor, plan };
    this.loadPlan(plan?.url ?? null);
    this.rebuild();
  }

  /** Tải ảnh mặt bằng làm texture (giữ ảnh đang dùng, ảnh cũ thì huỷ). */
  private loadPlan(url: string | null) {
    if (this.planTex?.url === url) return;
    if (this.planTex) { this.planTex.tex?.dispose(); this.planTex.mat?.dispose(); }
    this.planTex = url ? { url, tex: null, mat: null } : null;
    if (!url) return;
    const slot = this.planTex!;
    new THREE.TextureLoader().load(url, (tex) => {
      if (this.planTex !== slot) { tex.dispose(); return; }
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      slot.tex = tex;
      slot.mat = new THREE.MeshBasicMaterial({ map: tex, transparent: false });
      this.rebuild();
    });
  }
  /** Nhãn HTML neo trên đỉnh tòa: vị trí tính lại mỗi khung hình theo góc nhìn 3D. */
  setLabels(labels: { el: HTMLElement; lngLat: Pt; z: number }[]) { this.labels = labels; this.map?.triggerRepaint(); }
  /** Ghim HTML (căn đang xem) neo tại một điểm trên mặt sàn tầng cắt; null = bỏ ghim. */
  setMarks(marks: { svg: SVGSVGElement; z: number; rings: Pt[][] } | null) { this.marks = marks?.rings.length ? marks : null; this.map?.triggerRepaint(); }
  /** Bấm / rê chuột: tia từ điểm màn hình (px CSS) → tòa và tầng trúng (theo cao độ điểm chạm). */
  pick(px: number, py: number): { id: string; floor: number } | null {
    if (!this.map || !this.root.children.length) return null;
    const cv = this.map.getCanvas();
    const x = (px / cv.clientWidth) * 2 - 1; const y = 1 - (py / cv.clientHeight) * 2;
    const inv = this.camera.projectionMatrix.clone().invert();
    const a = new THREE.Vector4(x, y, -1, 1).applyMatrix4(inv); const b = new THREE.Vector4(x, y, 1, 1).applyMatrix4(inv);
    const o = new THREE.Vector3(a.x / a.w, a.y / a.w, a.z / a.w); const e = new THREE.Vector3(b.x / b.w, b.y / b.w, b.z / b.w);
    const ray = new THREE.Raycaster(o, e.sub(o).normalize());
    const meshes: THREE.Object3D[] = [];
    this.root.traverse((m) => { if ((m as THREE.Mesh).isMesh) meshes.push(m); });
    const hit = ray.intersectObjects(meshes, false)[0];
    const id = hit?.object.userData.towerId as string | undefined;
    const t = id ? this.state.towers.find((x) => x.id === id) : undefined;
    if (!hit || !t) return null;
    return { id: t.id, floor: Math.min(t.floors, Math.max(1, Math.ceil((hit.point.z - 0.05) / t.floorHeight))) };
  }

  /** Dải sáng quanh tầng đang trỏ chuột trên tòa đang chọn. */
  setHoverFloor(id: string | null, floor: number | null) {
    const key = id && floor ? `${id}|${floor}` : '';
    if (key === this.hoverKey) return;
    this.hoverKey = key;
    this.hoverGrp.traverse((o) => { if ((o as THREE.Mesh).geometry) (o as THREE.Mesh).geometry.dispose(); });
    this.hoverGrp.clear();
    const t = id ? this.state.towers.find((x) => x.id === id) : undefined;
    if (t && floor && this.local) {
      const rings = outerRings(t.footprint).map((r) => ccw(r.map((p) => this.local!.toM(p))));
      const m = new THREE.Mesh(walls(rings, (floor - 1) * t.floorHeight, floor * t.floorHeight, t.floorHeight), this.hoverMat);
      m.frustumCulled = false;
      m.renderOrder = 5;
      this.hoverGrp.add(m);
    }
    this.map?.triggerRepaint();
  }

  setHover(id: string | null) { if (id === this.state.hover) return; this.state.hover = id; this.rebuild(); }

  private clear() {
    this.root.traverse((o) => { if ((o as THREE.Mesh).geometry) (o as THREE.Mesh).geometry.dispose(); });
    this.root.clear();
  }

  private rebuild() {
    if (!this.mats) return;
    this.clear();
    const { towers, sel, floor, hover, plan } = this.state;
    const pt = plan && this.planTex?.tex && this.planTex.mat ? { tex: this.planTex.tex, p: plan, mat: this.planTex.mat } : undefined;
    const withShape = towers.filter((t) => outerRings(t.footprint).length);
    if (!withShape.length) { this.map?.triggerRepaint(); return; }
    if (!this.local) this.local = new Local(centerOf(outerRings(withShape[0].footprint)));
    for (const t of withShape) this.root.add(buildTower(t, this.local, this.mats, t.id === sel ? floor : null, t.id === hover && t.id !== sel, t.id === sel ? pt : undefined));
    this.map?.triggerRepaint();
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput) {
    if (!this.renderer || !this.local || !this.root.children.length) return;
    const { o, s } = this.local;
    // mainMatrix (lớp tuỳ biến, phép chiếu Mercator): toạ độ Mercator 0..1 → clip space
    const mvp = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]);
    const l = new THREE.Matrix4().makeTranslation(o.x, o.y, o.z).scale(new THREE.Vector3(s, -s, s));
    this.camera.projectionMatrix = mvp.multiply(l);
    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);
    this.placeLabels();
  }

  private placeLabels() {
    const all = this.labels;
    if (!this.local || !this.map || (!all.length && !this.marks)) return;
    const cv = this.map.getCanvas();
    const w = cv.clientWidth; const h = cv.clientHeight;
    const v = new THREE.Vector4();
    const mk = this.marks;
    if (mk) {
      // ranh từng căn: chiếu từng góc lên màn hình (cùng cao độ mặt sàn tầng cắt)
      const groups = mk.svg.querySelectorAll('g');
      mk.rings.forEach((ring, i) => {
        const out: string[] = [];
        for (const p of ring) {
          const [x, y] = this.local!.toM(p);
          v.set(x, y, mk.z, 1).applyMatrix4(this.camera.projectionMatrix);
          if (v.w <= 0) { out.length = 0; break; }
          out.push(`${(((v.x / v.w + 1) / 2) * w).toFixed(1)},${(((1 - v.y / v.w) / 2) * h).toFixed(1)}`);
        }
        // cả viền sáng lẫn lớp viền tối bên dưới
        groups[i]?.querySelectorAll('polygon').forEach((el) => el.setAttribute('points', out.join(' ')));
      });
    }
    for (const lb of all) {
      const [x, y] = this.local.toM(lb.lngLat);
      v.set(x, y, lb.z, 1).applyMatrix4(this.camera.projectionMatrix);
      if (v.w <= 0) { lb.el.style.visibility = 'hidden'; continue; }
      const px = ((v.x / v.w + 1) / 2) * w; const py = ((1 - v.y / v.w) / 2) * h;
      lb.el.style.visibility = 'visible';
      lb.el.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px) translate(-50%, -100%)`;
    }
  }
}
