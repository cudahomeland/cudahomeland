'use client';

// Chế độ 3D (mục 10.2 đề cương): CesiumJS, không dùng dịch vụ Cesium ion.
// - Ảnh nền: cùng nguồn XYZ với bản đồ 2D (lib/imagery.ts) → đổi nhà cung cấp ở một chỗ.
// - Địa hình: NEXT_PUBLIC_TERRAIN_URL (quantized-mesh có license rõ ràng); bỏ trống = mặt đất phẳng.
// - Mô hình: GLB đặt theo toạ độ/hướng/tỉ lệ; 3D Tiles tải dần theo vị trí camera (LOD).
// - Khối công trình: dựng từ hình lô sản phẩm, tô màu theo trạng thái bán.
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { useEffect, useRef, useState } from 'react';
import type { BBox, BuildingProps, GeoJsonFeatureCollection, GeoJsonGeometry, Model3D } from '@/shared/types';
import { SALE_STATUS_LABEL } from '@/shared/types';
import { bboxToParam, priceTag, SALE_STATUS_COLOR } from '@/shared/map-core';
import { Basemap, rasterSource } from '@/lib/imagery';
import { geometryBBox } from '@/lib/property';

type CesiumModule = typeof import('cesium');
type Viewer = import('cesium').Viewer;

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';
const TERRAIN_URL = process.env.NEXT_PUBLIC_TERRAIN_URL || '';

export interface ScenePick {
  kind: 'building' | 'model' | 'property';
  title: string;
  propertyId: string | null;
  propertyCode: string | null;
  modelId?: string;
  saleStatus?: string;
  height?: number;
}

/** Ảnh quy hoạch (JPG/PNG đã căn chỉnh) phủ lên mặt đất, cắt tile từ API như bản đồ 2D */
export interface SceneOverlay {
  id: string;
  /** Mẫu URL tile …/tiles/{z}/{x}/{y} */
  tiles: string;
  /** [tây, nam, đông, bắc] */
  bounds: [number, number, number, number];
  opacity: number;
}

interface Props {
  /** null = xem tổng quan (trang chủ, chưa chọn dự án) */
  projectId: string | null;
  /** Vùng camera bay tới khi không có ranh giới dự án (vùng đang xem ở 2D) */
  homeBBox?: BBox | null;
  /** Ghim các dự án công khai (chế độ tổng quan); bấm ghim → onSelectProject */
  projects?: { id: string; name: string; location: [number, number] | null }[];
  onSelectProject?: (id: string) => void;
  /** Ảnh quy hoạch đang bật ở 2D, theo thứ tự vẽ (dưới → trên) */
  overlays?: SceneOverlay[];
  boundary?: GeoJsonGeometry | null;
  /** Mô hình cần hiển thị (chỉ vẽ mục isVisible) */
  models: Model3D[];
  /**
   * Sản phẩm rao bán hiện dạng điểm + nhãn giá (như bản đồ 2D): chuỗi bộ lọc của danh sách sản phẩm,
   * '' = mọi sản phẩm công khai trong vùng; null/undefined = không hiện.
   */
  propertyQuery?: string | null;
  /** Dựng khối từ hình lô sản phẩm đã công bố */
  showBuildings?: boolean;
  onPick?: (p: ScenePick | null) => void;
  /** Bay tới mô hình này khi giá trị đổi */
  focusModelId?: string | null;
  /** Báo hướng nhìn hiện tại (độ, 0 = Bắc, 90 = Đông) – cho vòng điều hướng */
  onHeading?: (deg: number) => void;
  /** Yêu cầu quay camera nhìn về hướng deg (giữ điểm đang nhìn ở giữa màn hình); key đổi = yêu cầu mới */
  headingRequest?: { deg: number; key: number } | null;
  className?: string;
}

/**
 * Nạp CesiumJS từ bản build sẵn của chính Cesium (/cesium/Cesium.js) thay vì để Next.js đóng gói lại:
 * bộ nén mã của Next làm hỏng một số đoạn mã Cesium ở bản production. Chỉ tải khi người dùng mở chế độ 3D.
 */
let cesiumLoading: Promise<CesiumModule> | null = null;
function loadCesium(): Promise<CesiumModule> {
  const w = window as unknown as { Cesium?: CesiumModule; CESIUM_BASE_URL?: string };
  w.CESIUM_BASE_URL = '/cesium';
  if (w.Cesium) return Promise.resolve(w.Cesium);
  cesiumLoading ??= new Promise<CesiumModule>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/cesium/Cesium.js';
    s.async = true;
    s.onload = () => (w.Cesium ? resolve(w.Cesium) : reject(new Error('Thư viện 3D không hợp lệ')));
    s.onerror = () => { cesiumLoading = null; reject(new Error('Không tải được thư viện 3D')); };
    document.head.appendChild(s);
  });
  return cesiumLoading;
}

export function hasWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

const rad = (d: number) => (d * Math.PI) / 180;

interface Placed {
  key: string;
  prim: import('cesium').Model | import('cesium').Cesium3DTileset;
}

export default function Scene3D(p: Props) {
  const el = useRef<HTMLDivElement>(null);
  const cesium = useRef<CesiumModule | null>(null);
  const viewer = useRef<Viewer | null>(null);
  const placed = useRef(new Map<string, Placed>());
  const overlayLayers = useRef(new Map<string, { key: string; layer: import('cesium').ImageryLayer }>());
  const cb = useRef(p);
  cb.current = p;
  const [ready, setReady] = useState(false);
  const [noWebGL, setNoWebGL] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [loading, setLoading] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [basemap, setBasemap] = useState<Basemap>('satellite');
  const [buildingNote, setBuildingNote] = useState<string | null>(null);

  // Khởi tạo một lần
  useEffect(() => {
    if (!hasWebGL()) { setNoWebGL(true); return; }
    let disposed = false;
    (async () => {
      try {
        const C = await loadCesium();
        if (disposed) return;
        cesium.current = C;
        const terrainProvider = TERRAIN_URL
          ? await C.CesiumTerrainProvider.fromUrl(TERRAIN_URL, { requestVertexNormals: true })
          : new C.EllipsoidTerrainProvider();
        if (disposed) return;
        const v = new C.Viewer(el.current!, {
          baseLayer: imageryLayer(C, 'satellite'),
          terrainProvider,
          animation: false, timeline: false, baseLayerPicker: false, geocoder: false, homeButton: false,
          sceneModePicker: false, navigationHelpButton: false, fullscreenButton: false, infoBox: false,
          selectionIndicator: false, requestRenderMode: true, maximumRenderTimeChange: Infinity,
          // Vẽ theo đúng độ phân giải màn hình (Windows phóng 125–150%, màn hình Retina) → chữ và ảnh nét, không bị nhoè
          useBrowserRecommendedResolution: false,
        });
        v.scene.globe.depthTestAgainstTerrain = !!TERRAIN_URL;
        v.scene.screenSpaceCameraController.minimumZoomDistance = 15;
        v.scene.screenSpaceCameraController.maximumZoomDistance = 3_000_000;
        viewer.current = v;
        // requestRenderMode: vẽ lại khi ô ảnh nền/địa hình tải xong (nếu không cảnh có thể đứng ở khung trống)
        v.scene.globe.tileLoadProgressEvent.addEventListener(() => v.scene.requestRender());

        const handler = new C.ScreenSpaceEventHandler(v.scene.canvas);
        handler.setInputAction((e: { position: import('cesium').Cartesian2 }) => {
          const hit = v.scene.pick(e.position);
          const pid = hit?.id instanceof C.Entity ? hit.id.properties?.projectId?.getValue(C.JulianDate.now()) : undefined;
          if (pid) { cb.current.onSelectProject?.(pid as string); return; }
          const prop = hit?.id instanceof C.Entity ? hit.id.properties?.saleProperty?.getValue(C.JulianDate.now()) : undefined;
          if (prop) {
            cb.current.onPick?.(prop as ScenePick);
            // Bay tới sản phẩm (giữ hướng nhìn hiện tại, nghiêng ~40°) như khi bấm sản phẩm ở 2D
            const at = (hit.id as import('cesium').Entity).position?.getValue(C.JulianDate.now());
            if (at) {
              const range = 650;
              const h = v.camera.heading;
              // Thẻ sản phẩm che nửa dưới (điện thoại) / cạnh phải (máy tính) → nhìn vào một điểm lệch trên mặt đất
              // (lùi về phía camera / sang phải) để sản phẩm nằm ở phần màn hình không bị che
              const narrow = window.matchMedia('(max-width: 720px)').matches;
              const d = range * (narrow ? 0.3 : 0.35);
              const [e, n] = narrow ? [-Math.sin(h) * d, -Math.cos(h) * d] : [Math.cos(h) * d, -Math.sin(h) * d];
              const aim = C.Matrix4.multiplyByPoint(C.Transforms.eastNorthUpToFixedFrame(at), new C.Cartesian3(e, n, 0), new C.Cartesian3());
              v.camera.flyToBoundingSphere(new C.BoundingSphere(aim, 30), {
                offset: new C.HeadingPitchRange(h, rad(-45), range), duration: 1.2,
              });
            }
            return;
          }
          cb.current.onPick?.(pickAt(C, v, e.position));
        }, C.ScreenSpaceEventType.LEFT_CLICK);
        // Báo hướng nhìn cho vòng điều hướng
        v.camera.percentageChanged = 0.001;
        const report = () => cb.current.onHeading?.((((v.camera.heading * 180) / Math.PI) % 360 + 360) % 360);
        v.camera.changed.addEventListener(report);
        v.camera.moveEnd.addEventListener(report);
        report();
        setReady(true);
      } catch (e) {
        setInitError(`Không khởi tạo được chế độ 3D: ${(e as Error).message}`);
      }
    })();
    return () => {
      disposed = true;
      placed.current.clear();
      overlayLayers.current.clear();
      if (viewer.current && !viewer.current.isDestroyed()) viewer.current.destroy();
      viewer.current = null;
    };
  }, []);

  // Quay camera về hướng được chọn trên vòng điều hướng: xoay quanh điểm mặt đất ở giữa màn hình
  useEffect(() => {
    const C = cesium.current;
    const v = viewer.current;
    const req = p.headingRequest;
    if (!ready || !C || !v || !req) return;
    const cv = v.scene.canvas;
    const mid = new C.Cartesian2(cv.clientWidth / 2, cv.clientHeight / 2);
    // Ưu tiên giao với mặt đất (mặt elipxoit) – pickPosition có thể sai khi cảnh chưa tải xong độ sâu
    const target = v.camera.pickEllipsoid(mid, v.scene.globe.ellipsoid)
      ?? (v.scene.pickPositionSupported ? v.scene.pickPosition(mid) : undefined);
    const range = target ? C.Cartesian3.distance(v.camera.positionWC, target) : Infinity;
    v.camera.cancelFlight();
    if (target && range > 1 && range < 2_000_000) {
      v.camera.flyToBoundingSphere(new C.BoundingSphere(target, 0), {
        offset: new C.HeadingPitchRange(rad(req.deg), v.camera.pitch, range), duration: 0.8,
      });
    } else {
      v.camera.flyTo({ destination: v.camera.positionWC.clone(), orientation: { heading: rad(req.deg), pitch: v.camera.pitch, roll: 0 }, duration: 0.8 });
    }
  }, [ready, p.headingRequest]);

  // Ranh giới dự án + bay tới dự án
  useEffect(() => {
    const C = cesium.current;
    const v = viewer.current;
    if (!ready || !C || !v) return;
    v.entities.removeAll();
    for (const ring of rings(p.boundary)) {
      v.entities.add({
        polyline: {
          positions: C.Cartesian3.fromDegreesArray(ring.flat()), width: 3, clampToGround: true,
          material: C.Color.fromCssColorString('#f97316'),
        },
      });
    }
    flyHome(C, v, p.boundary, false, p.homeBBox);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, p.boundary]);

  // Ghim dự án (tổng quan)
  const pinsKey = JSON.stringify(p.projects?.map((x) => [x.id, x.location]) ?? []);
  useEffect(() => {
    const C = cesium.current;
    const v = viewer.current;
    if (!ready || !C || !v || !p.projects?.length) return;
    const ds = new C.CustomDataSource('projects');
    for (const pr of p.projects) {
      if (!pr.location) continue;
      ds.entities.add({
        position: C.Cartesian3.fromDegrees(pr.location[0], pr.location[1]),
        properties: { projectId: pr.id } as never,
        point: {
          pixelSize: 14, color: C.Color.fromCssColorString('#f59e0b'), outlineColor: C.Color.WHITE, outlineWidth: 2,
          heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          // Vẽ chữ cỡ gấp đôi rồi thu nhỏ 1/2 → chữ sắc nét
          text: pr.name, font: '600 28px sans-serif', scale: 0.5, fillColor: C.Color.WHITE, outlineColor: C.Color.BLACK, outlineWidth: 5,
          style: C.LabelStyle.FILL_AND_OUTLINE, pixelOffset: new C.Cartesian2(0, -18),
          heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
    }
    v.dataSources.add(ds);
    v.scene.requestRender();
    return () => { if (!v.isDestroyed()) { v.dataSources.remove(ds, true); v.scene.requestRender(); } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, pinsKey]);

  // Ảnh quy hoạch phủ lên mặt đất (giữ thứ tự và độ đậm như ở 2D)
  const overlayKey = JSON.stringify(p.overlays ?? []);
  useEffect(() => {
    const C = cesium.current;
    const v = viewer.current;
    if (!ready || !C || !v) return;
    const want = p.overlays ?? [];
    const keep = new Set(want.map((o) => o.id));
    for (const [id, x] of overlayLayers.current) {
      if (!keep.has(id)) { v.imageryLayers.remove(x.layer, true); overlayLayers.current.delete(id); }
    }
    for (const o of want) {
      const key = o.tiles + o.bounds.join(',');
      let x = overlayLayers.current.get(o.id);
      if (x && x.key !== key) { v.imageryLayers.remove(x.layer, true); x = undefined; }
      if (!x) {
        const [w, s, e, n] = o.bounds;
        const provider = new C.UrlTemplateImageryProvider({
          url: o.tiles, maximumLevel: 21, rectangle: C.Rectangle.fromDegrees(w, s, e, n),
        });
        // Ô nằm ngoài ảnh: API trả 204 (không có nội dung) → bỏ qua, không thử lại / không ghi lỗi ra console
        provider.errorEvent.addEventListener(() => undefined);
        x = { key, layer: new C.ImageryLayer(provider) };
        v.imageryLayers.add(x.layer);
        overlayLayers.current.set(o.id, x);
      }
      x.layer.alpha = o.opacity;
      v.imageryLayers.raiseToTop(x.layer);
    }
    v.scene.requestRender();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, overlayKey]);

  // Sản phẩm rao bán: điểm màu theo trạng thái bán + nhãn giá (giống 2D), trong vùng dự án / vùng đang xem
  const propBBox = geometryBBox(p.boundary) ?? p.homeBBox ?? null;
  const propKey = p.propertyQuery === null || p.propertyQuery === undefined || !propBBox
    ? '' : `${bboxToParam(pad(propBBox))}${p.propertyQuery ? `&${p.propertyQuery}` : ''}`;
  useEffect(() => {
    const C = cesium.current;
    const v = viewer.current;
    if (!ready || !C || !v || !propKey) return;
    let cancelled = false;
    const ds = new C.CustomDataSource('properties');
    v.dataSources.add(ds);
    setLoading((n) => n + 1);
    fetch(`${API}/properties/map?bbox=${propKey}`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((fc: GeoJsonFeatureCollection) => {
        if (cancelled) return;
        for (const f of fc.features) addProperty(C, ds, f);
        v.scene.requestRender();
        // Ảnh nhãn giá nạp bất đồng bộ → vẽ lại vài lần để nhãn hiện ngay, không phải đợi người dùng xoay bản đồ
        for (const ms of [150, 500, 1200]) setTimeout(() => !cancelled && !v.isDestroyed() && v.scene.requestRender(), ms);
      })
      .catch(() => undefined)
      .finally(() => setLoading((n) => n - 1));
    return () => {
      cancelled = true;
      if (!v.isDestroyed()) { v.dataSources.remove(ds, true); v.scene.requestRender(); }
    };
  }, [ready, propKey]);

  // Khối công trình
  useEffect(() => {
    const C = cesium.current;
    const v = viewer.current;
    if (!ready || !C || !v) return;
    let cancelled = false;
    const ds = new C.CustomDataSource('buildings');
    v.dataSources.add(ds);
    setBuildingNote(null);
    if (p.showBuildings && p.projectId) {
      setLoading((n) => n + 1);
      fetch(`${API}/projects/${p.projectId}/buildings`, { credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((fc: { features: { geometry: GeoJsonGeometry; properties: BuildingProps }[]; truncated?: boolean }) => {
          if (cancelled) return;
          for (const f of fc.features) addBuilding(C, ds, f.geometry, f.properties);
          if (fc.truncated) setBuildingNote('Dự án có quá nhiều sản phẩm – chỉ dựng khối một phần.');
          v.scene.requestRender();
        })
        .catch((e) => !cancelled && setBuildingNote(`Không tải được khối công trình (${e.message}).`))
        .finally(() => setLoading((n) => n - 1));
    }
    return () => {
      cancelled = true;
      if (!v.isDestroyed()) { v.dataSources.remove(ds, true); v.scene.requestRender(); }
    };
  }, [ready, p.projectId, p.showBuildings]);

  // Mô hình: chỉ tải lại khi file/URL đổi; đổi vị trí/hướng/tỉ lệ thì cập nhật ma trận ngay (xem trước khi chỉnh)
  useEffect(() => {
    const C = cesium.current;
    const v = viewer.current;
    if (!ready || !C || !v) return;
    const want = new Map(p.models.filter((m) => m.isVisible).map((m) => [m.id, m]));
    for (const [id, pl] of placed.current) {
      const m = want.get(id);
      if (!m || pl.key !== m.url) {
        v.scene.primitives.remove(pl.prim);
        placed.current.delete(id);
      }
    }
    for (const m of want.values()) {
      const pl = placed.current.get(m.id);
      if (pl) { applyTransform(C, pl.prim, m); continue; }
      void place(C, v, m);
    }
    v.scene.requestRender();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, p.models]);

  async function place(C: CesiumModule, v: Viewer, m: Model3D) {
    const key = m.url;
    // Giữ chỗ để không tải trùng khi effect chạy lại trong lúc đang tải
    placed.current.set(m.id, { key, prim: null as never });
    setLoading((n) => n + 1);
    setErrors(({ [m.id]: _drop, ...rest }) => rest);
    try {
      let prim: Placed['prim'];
      if (m.modelType === 'tiles3d') {
        prim = await C.Cesium3DTileset.fromUrl(m.url, { maximumScreenSpaceError: 16 });
      } else {
        if (m.longitude === null || m.latitude === null) throw new Error('Chưa đặt vị trí');
        prim = await C.Model.fromGltfAsync({
          url: m.url, id: { kind: 'model', model: m },
          scene: v.scene, heightReference: TERRAIN_URL ? C.HeightReference.RELATIVE_TO_GROUND : C.HeightReference.NONE,
        });
      }
      if (v.isDestroyed() || placed.current.get(m.id)?.key !== key) { prim.destroy(); return; }
      (prim as unknown as { vregModel: Model3D }).vregModel = m;
      applyTransform(C, prim, cb.current.models.find((x) => x.id === m.id) ?? m);
      v.scene.primitives.add(prim);
      placed.current.set(m.id, { key, prim });
      if (prim instanceof C.Model) prim.readyEvent.addEventListener(() => v.scene.requestRender());
      v.scene.requestRender();
    } catch (e) {
      placed.current.delete(m.id);
      setErrors((x) => ({ ...x, [m.id]: `${m.title}: ${(e as Error).message || 'không tải được'}` }));
    } finally {
      setLoading((n) => n - 1);
    }
  }

  // Bay tới mô hình được chọn
  useEffect(() => {
    const C = cesium.current;
    const v = viewer.current;
    if (!ready || !C || !v || !p.focusModelId) return;
    const m = p.models.find((x) => x.id === p.focusModelId);
    const prim = placed.current.get(p.focusModelId)?.prim;
    if (prim instanceof C.Cesium3DTileset) {
      void v.flyTo(prim, { duration: 1.2 });
    } else if (m && m.longitude !== null && m.latitude !== null) {
      const center = C.Cartesian3.fromDegrees(m.longitude, m.latitude, m.height);
      v.camera.flyToBoundingSphere(new C.BoundingSphere(center, 60), {
        offset: new C.HeadingPitchRange(0, rad(-30), 220), duration: 1.2,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, p.focusModelId]);

  function switchBasemap(b: Basemap) {
    const C = cesium.current;
    const v = viewer.current;
    setBasemap(b);
    if (!C || !v) return;
    // Chỉ thay lớp nền (vị trí 0), giữ nguyên ảnh quy hoạch phía trên
    const base = v.imageryLayers.get(0);
    if (base) v.imageryLayers.remove(base, true);
    v.imageryLayers.add(imageryLayer(C, b), 0);
    v.scene.requestRender();
  }

  function view(top: boolean) {
    const C = cesium.current;
    const v = viewer.current;
    if (C && v) flyHome(C, v, p.boundary, top, p.homeBBox);
  }

  if (noWebGL) {
    return (
      <div className={`scene3d fallback ${p.className ?? ''}`}>
        <div>
          <b>Thiết bị/trình duyệt không hỗ trợ WebGL nên không xem được 3D.</b>
          <p className="muted">Hãy bật tăng tốc phần cứng hoặc dùng Chrome/Edge/Firefox/Safari bản mới. Bản đồ 2D vẫn dùng bình thường.</p>
        </div>
      </div>
    );
  }

  const errorList = Object.values(errors);
  return (
    <div className={`scene3d ${p.className ?? ''}`}>
      <div ref={el} className="scene3d-canvas" />
      <div className="scene3d-tools">
        <button className="btn small" onClick={() => view(false)}>{p.projectId ? 'Xem toàn dự án' : 'Về vùng ban đầu'}</button>
        <button className="btn small" onClick={() => view(true)}>Nhìn từ trên</button>
        <button className="btn small" aria-pressed={basemap === 'satellite'} onClick={() => switchBasemap(basemap === 'satellite' ? 'streets' : 'satellite')}>
          {basemap === 'satellite' ? 'Bản đồ đường' : 'Ảnh vệ tinh'}
        </button>
      </div>
      {(!ready || loading > 0) && !initError && <div className="scene3d-status">Đang tải dữ liệu 3D…</div>}
      {(initError || errorList.length > 0 || buildingNote) && (
        <div className="scene3d-errors">
          {initError && <div>{initError}</div>}
          {errorList.map((e) => <div key={e}>Lỗi mô hình – {e}</div>)}
          {buildingNote && <div>{buildingNote}</div>}
        </div>
      )}
      <div className="scene3d-help">Kéo: xoay quanh · Chuột phải/cuộn: thu phóng · Ctrl + kéo: nghiêng</div>
    </div>
  );
}

function imageryLayer(C: CesiumModule, b: Basemap) {
  const src = rasterSource(b);
  return new C.ImageryLayer(new C.UrlTemplateImageryProvider({
    url: src.url, maximumLevel: 19, credit: src.attribution, tileWidth: src.tileSize, tileHeight: src.tileSize,
  }));
}

function rings(g: GeoJsonGeometry | null | undefined): number[][][] {
  if (!g) return [];
  if (g.type === 'Polygon') return (g.coordinates as number[][][]).slice(0, 1);
  if (g.type === 'MultiPolygon') return (g.coordinates as number[][][][]).map((p) => p[0]);
  return [];
}

function flyHome(C: CesiumModule, v: Viewer, boundary: GeoJsonGeometry | null | undefined, top: boolean, home?: BBox | null) {
  const b = geometryBBox(boundary) ?? home ?? [105.83, 21.02, 105.84, 21.03];
  const center = C.Cartesian3.fromDegrees((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, 0);
  const corner = C.Cartesian3.fromDegrees(b[0], b[1], 0);
  const radius = Math.max(150, C.Cartesian3.distance(center, corner));
  v.camera.flyToBoundingSphere(new C.BoundingSphere(center, radius), {
    offset: new C.HeadingPitchRange(0, top ? rad(-90) : rad(radius > 30000 ? -60 : -35), radius * (top ? 2.6 : 2.2)),
    duration: 1.5,
  });
}

function applyTransform(C: CesiumModule, prim: Placed['prim'], m: Model3D) {
  if (prim instanceof C.Model) {
    if (m.longitude === null || m.latitude === null) return;
    const origin = C.Cartesian3.fromDegrees(m.longitude, m.latitude, m.height);
    const hpr = new C.HeadingPitchRoll(rad(m.heading), rad(m.pitch), rad(m.roll));
    prim.modelMatrix = C.Transforms.headingPitchRollToFixedFrame(origin, hpr);
    prim.scale = m.scale;
  } else if (prim instanceof C.Cesium3DTileset) {
    // 3D Tiles đã có toạ độ riêng: chỉ cho chỉnh độ cao (bù chênh lệch mặt đất)
    const carto = C.Cartographic.fromCartesian(prim.boundingSphere.center);
    const surface = C.Cartesian3.fromRadians(carto.longitude, carto.latitude, 0);
    const lifted = C.Cartesian3.fromRadians(carto.longitude, carto.latitude, m.height);
    prim.modelMatrix = C.Matrix4.fromTranslation(C.Cartesian3.subtract(lifted, surface, new C.Cartesian3()));
  }
}

function addBuilding(C: CesiumModule, ds: import('cesium').CustomDataSource, g: GeoJsonGeometry, b: BuildingProps) {
  const polys = g.type === 'Polygon' ? [g.coordinates as number[][][]] : g.type === 'MultiPolygon' ? (g.coordinates as number[][][][]) : [];
  const color = C.Color.fromCssColorString(SALE_STATUS_COLOR[b.saleStatus as keyof typeof SALE_STATUS_COLOR] ?? '#94a3b8');
  polys.forEach((poly, i) => {
    ds.entities.add({
      id: `b:${b.id}:${i}`,
      properties: { building: b } as never,
      polygon: {
        hierarchy: new C.PolygonHierarchy(
          C.Cartesian3.fromDegreesArray(poly[0].flat()),
          poly.slice(1).map((h) => new C.PolygonHierarchy(C.Cartesian3.fromDegreesArray(h.flat()))),
        ),
        height: 0,
        heightReference: C.HeightReference.RELATIVE_TO_GROUND,
        extrudedHeight: Math.max(0.3, b.height),
        extrudedHeightReference: C.HeightReference.RELATIVE_TO_GROUND,
        material: color.withAlpha(b.height > 0 ? 0.85 : 0.55),
        outline: true,
        outlineColor: C.Color.WHITE.withAlpha(0.6),
      },
    });
  });
}

/** Nới vùng tải sản phẩm ra một chút để không hụt các sản phẩm sát mép */
function pad(b: BBox): BBox {
  const dx = Math.max(0.002, (b[2] - b[0]) * 0.15);
  const dy = Math.max(0.002, (b[3] - b[1]) * 0.15);
  return [b[0] - dx, b[1] - dy, b[2] + dx, b[3] + dy];
}

function addProperty(C: CesiumModule, ds: import('cesium').CustomDataSource, f: GeoJsonFeatureCollection['features'][number]) {
  if (f.geometry?.type !== 'Point') return;
  const [lng, lat] = f.geometry.coordinates as number[];
  const pr = (f.properties ?? {}) as { id: string; code: string; saleStatus: string; price: number | null; transactionType: string };
  const color = C.Color.fromCssColorString(SALE_STATUS_COLOR[pr.saleStatus as keyof typeof SALE_STATUS_COLOR] ?? '#94a3b8');
  const tag = priceTag(pr.price, { rent: pr.transactionType === 'rent', saleStatus: pr.saleStatus });
  const pick: ScenePick = {
    kind: 'property', title: `${pr.code} · ${tag}`, propertyId: pr.id, propertyCode: pr.code,
    saleStatus: SALE_STATUS_LABEL[pr.saleStatus as keyof typeof SALE_STATUS_LABEL] ?? pr.saleStatus,
  };
  const ground = C.HeightReference.CLAMP_TO_GROUND;
  const position = C.Cartesian3.fromDegrees(lng, lat);
  ds.entities.add({
    id: `p:${pr.id}`,
    position,
    properties: { saleProperty: pick } as never,
    point: {
      pixelSize: 10, color, outlineColor: C.Color.WHITE, outlineWidth: 2,
      heightReference: ground, disableDepthTestDistance: Number.POSITIVE_INFINITY,
    },
  });
  // Nhãn giá bo tròn góc như 2D (Cesium không bo được nền nhãn → vẽ sẵn thành ảnh).
  // Để ở thực thể riêng: một thực thể vừa có điểm vừa có ảnh thì Cesium chỉ vẽ một trong hai.
  // Chỉ hiện khi camera đủ gần (như 2D bắt đầu hiện giá) để nhìn xa không bị chồng chữ.
  ds.entities.add({
    id: `p:${pr.id}:price`,
    position,
    properties: { saleProperty: pick } as never,
    billboard: {
      image: pillImage(tag, SALE_STATUS_COLOR[pr.saleStatus as keyof typeof SALE_STATUS_COLOR] ?? '#94a3b8'),
      verticalOrigin: C.VerticalOrigin.BOTTOM, pixelOffset: new C.Cartesian2(0, -9), heightReference: ground,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
      distanceDisplayCondition: new C.DistanceDisplayCondition(0, 6000),
      // Ảnh vẽ ở cỡ gấp đôi rồi thu nhỏ → chữ sắc nét
      scaleByDistance: new C.NearFarScalar(300, 0.5, 6000, 0.4),
    },
  });
}

/** Nhãn giá nền màu, bo tròn góc, viền trắng (vẽ cỡ gấp đôi), lưu lại theo nội dung + màu để dùng chung */
const pillCache = new Map<string, string>();
function pillImage(text: string, color: string): string {
  const key = `${color}|${text}`;
  const hit = pillCache.get(key);
  if (hit) return hit;
  const font = '700 26px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  ctx.font = font;
  const h = 44;
  const w = Math.ceil(ctx.measureText(text).width) + 32;
  c.width = w + 4; c.height = h + 4;
  ctx.font = font;
  ctx.beginPath();
  ctx.roundRect(2, 2, w, h, 13); // bán kính bo góc giống nhãn giá ở 2D
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 2 + w / 2, 2 + h / 2 + 1);
  // Trả về data URL: các nhãn giống nhau dùng chung một ảnh trong bộ nhớ đồ hoạ
  const url = c.toDataURL();
  pillCache.set(key, url);
  return url;
}

function pickAt(C: CesiumModule, v: Viewer, pos: import('cesium').Cartesian2): ScenePick | null {
  const picked = v.scene.pick(pos);
  if (!picked) return null;
  // Khối công trình (Entity)
  if (picked.id instanceof C.Entity && picked.id.properties?.building) {
    const b = picked.id.properties.building.getValue(C.JulianDate.now()) as BuildingProps;
    return { kind: 'building', title: b.code, propertyId: b.id, propertyCode: b.code, saleStatus: b.saleStatus, height: b.height };
  }
  // Mô hình GLB: id do ta gán khi tạo
  if (picked.id && typeof picked.id === 'object' && (picked.id as { kind?: string }).kind === 'model') {
    const m = (picked.id as { model: Model3D }).model;
    return { kind: 'model', title: m.title, propertyId: m.propertyId, propertyCode: m.propertyCode, modelId: m.id };
  }
  // Feature trong 3D Tiles: đọc thuộc tính property_id / code nếu nhà cung cấp mô hình có gắn
  if (picked instanceof C.Cesium3DTileFeature) {
    const m = (picked.tileset as unknown as { vregModel?: Model3D }).vregModel;
    const pid = (picked.getProperty('property_id') as string | undefined) ?? null;
    const code = (picked.getProperty('code') as string | undefined) ?? null;
    return {
      kind: 'model', title: code ?? m?.title ?? 'Mô hình 3D',
      propertyId: pid ?? m?.propertyId ?? null, propertyCode: code ?? m?.propertyCode ?? null, modelId: m?.id,
    };
  }
  return null;
}
