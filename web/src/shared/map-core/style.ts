import type { MapLayerConfig } from '../types';

/**
 * Dựng source/layer cho MapLibre từ cấu hình lớp. Trả object thuần (không phụ thuộc thư viện bản đồ)
 * để test được và dùng chung giữa bản đồ công khai và bản đồ xem trước trong quản trị.
 */

export const DEFAULT_COLOR = '#23883f';
export type Spec = Record<string, unknown>;

export const sourceIdOf = (layerId: string) => `src-${layerId}`;

const POLY = ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false];
const LINE_OR_POLY = ['match', ['geometry-type'], ['LineString', 'MultiLineString', 'Polygon', 'MultiPolygon'], true, false];
const POINT = ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false];

/** Thứ tự vẽ: sortOrder nhỏ nằm dưới. Trả từ dưới lên trên. */
export function sortForRender<T extends Pick<MapLayerConfig, 'sortOrder' | 'title'>>(layers: T[]): T[] {
  return [...layers].sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title));
}

export function buildWmsTileUrl(layer: MapLayerConfig): string {
  const s = layer.source;
  const version = s.wmsVersion ?? '1.3.0';
  const size = s.tileSize ?? 256;
  const params = new URLSearchParams({
    SERVICE: 'WMS',
    REQUEST: 'GetMap',
    VERSION: version,
    LAYERS: s.wmsLayers ?? '',
    STYLES: '',
    FORMAT: s.wmsFormat ?? 'image/png',
    TRANSPARENT: 'true',
    WIDTH: String(size),
    HEIGHT: String(size),
    [version === '1.3.0' ? 'CRS' : 'SRS']: 'EPSG:3857',
  });
  const sep = (s.url ?? '').includes('?') ? '&' : '?';
  // {bbox-epsg-3857} do MapLibre thay khi tải tile; không được URL-encode.
  return `${s.url}${sep}${params.toString()}&BBOX={bbox-epsg-3857}`;
}

export function sourceSpec(layer: MapLayerConfig): Spec {
  const s = layer.source;
  const common: Spec = {};
  if (s.attribution) common.attribution = s.attribution;
  if (s.minzoom !== undefined) common.minzoom = s.minzoom;
  if (s.maxzoom !== undefined) common.maxzoom = s.maxzoom;

  switch (layer.layerType) {
    case 'geojson':
      return { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, ...(s.attribution ? { attribution: s.attribution } : {}) };
    case 'raster_xyz':
      return { type: 'raster', tiles: [s.url], tileSize: s.tileSize ?? 256, ...common };
    case 'wms':
      return { type: 'raster', tiles: [buildWmsTileUrl(layer)], tileSize: s.tileSize ?? 256, ...common };
    case 'vector_tiles':
      return { type: 'vector', tiles: [s.url], ...common };
    case 'image': {
      // Ảnh đã căn chỉnh lưu trong hệ thống → dùng tile (giữ độ nét ảnh gốc khi phóng to); ảnh ngoài → một ảnh duy nhất
      const tiles = imageTileUrl(s.url);
      if (tiles && s.coordinates?.length === 4) {
        const xs = s.coordinates.map((c) => c[0]);
        const ys = s.coordinates.map((c) => c[1]);
        // maxzoom = mức tile cao nhất đã dựng (MapLibre tự phóng to tile ở mức cao hơn)
        return { type: 'raster', tiles: [tiles], tileSize: 256, maxzoom: s.maxzoom ?? 22, ...(s.minzoom != null ? { minzoom: s.minzoom } : {}),
          bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
      }
      return { type: 'image', url: s.url, coordinates: s.coordinates };
    }
  }
}

/** URL tile của ảnh đã căn chỉnh do hệ thống phục vụ (/api/v1/layers/<id>/image → …/tiles/{z}/{x}/{y}). */
export function imageTileUrl(url: string | undefined): string | null {
  const m = url?.match(/^(.*\/api\/v1\/layers\/[0-9a-f-]{36})\/image(\?[^#]*)?$/i);
  return m ? `${m[1]}/tiles/{z}/{x}/{y}${m[2] ?? ''}` : null;
}

const isRaster = (t: MapLayerConfig['layerType']) => t === 'raster_xyz' || t === 'wms' || t === 'image';

function vectorParts(layer: MapLayerConfig, visible: boolean): Spec[] {
  const color = layer.style.color ?? DEFAULT_COLOR;
  const op = layer.opacity;
  const source = sourceIdOf(layer.id);
  const layout = { visibility: visible ? 'visible' : 'none' };
  const srcLayer = layer.layerType === 'vector_tiles' ? { 'source-layer': layer.source.sourceLayer } : {};
  return [
    { id: `lyr-${layer.id}-fill`, type: 'fill', source, ...srcLayer, filter: POLY, layout,
      paint: { 'fill-color': color, 'fill-opacity': (layer.style.fillOpacity ?? 0.3) * op } },
    { id: `lyr-${layer.id}-line`, type: 'line', source, ...srcLayer, filter: LINE_OR_POLY, layout,
      paint: { 'line-color': color, 'line-width': layer.style.lineWidth ?? 2, 'line-opacity': op } },
    { id: `lyr-${layer.id}-circle`, type: 'circle', source, ...srcLayer, filter: POINT, layout,
      paint: {
        'circle-color': color, 'circle-radius': layer.style.circleRadius ?? 6, 'circle-opacity': op,
        'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5, 'circle-stroke-opacity': op,
      } },
  ];
}

/** Các layer MapLibre của một lớp, theo thứ tự vẽ (dưới → trên). */
export function layerSpecs(layer: MapLayerConfig, visible = layer.isVisible): Spec[] {
  if (isRaster(layer.layerType)) {
    return [{
      id: `lyr-${layer.id}-raster`, type: 'raster', source: sourceIdOf(layer.id),
      layout: { visibility: visible ? 'visible' : 'none' },
      paint: { 'raster-opacity': layer.opacity, 'raster-fade-duration': 120 },
    }];
  }
  return vectorParts(layer, visible);
}

export function layerIdsOf(layer: Pick<MapLayerConfig, 'id' | 'layerType'>): string[] {
  return isRaster(layer.layerType)
    ? [`lyr-${layer.id}-raster`]
    : ['fill', 'line', 'circle'].map((k) => `lyr-${layer.id}-${k}`);
}

/** Các thay đổi paint cần áp khi người dùng kéo thanh độ trong suốt. */
export function opacityUpdates(layer: MapLayerConfig, opacity: number): [string, string, number][] {
  const op = Math.min(Math.max(opacity, 0), 1);
  if (isRaster(layer.layerType)) {
    return [[`lyr-${layer.id}-raster`, 'raster-opacity', op]];
  }
  return [
    [`lyr-${layer.id}-fill`, 'fill-opacity', (layer.style.fillOpacity ?? 0.3) * op],
    [`lyr-${layer.id}-line`, 'line-opacity', op],
    [`lyr-${layer.id}-circle`, 'circle-opacity', op],
    [`lyr-${layer.id}-circle`, 'circle-stroke-opacity', op],
  ];
}

/** Lấy id lớp từ id layer MapLibre ("lyr-<uuid>-fill" → "<uuid>"). */
export function layerIdFromMapLayer(mapLayerId: string): string | null {
  const m = /^lyr-(.+)-(fill|line|circle|raster)$/.exec(mapLayerId);
  return m ? m[1] : null;
}
