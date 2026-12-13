// Provider adapter cho bản đồ nền (mục 3 & Prompt 03 của đề cương).
// Không hardcode API key. Nhà cung cấp chính thức cấu hình qua biến môi trường.
import type { ExpressionSpecification, LayerSpecification, Map as MlMap, StyleSpecification } from 'maplibre-gl';

export type Basemap = 'satellite' | 'streets';

// Các nguồn dưới đây chỉ dùng trong giai đoạn PHÁT TRIỂN. Trước go-live phải thay bằng
// nhà cung cấp có license hiển thị công khai (xem docs/imagery.md).
const DEV = {
  satellite: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Ảnh: Esri, Maxar, Earthstar Geographics (chỉ dùng phát triển)',
  },
  // Không dùng tile.openstreetmap.org: DNS một số nhà mạng Việt Nam trả "không tồn tại" cho tên miền này
  // (chuyển sang Bản đồ thì trắng + lỗi AJAXError); máy chủ OSM cũng không cho website dùng làm bản đồ nền chính.
  // Bản đồ 2D dùng vector OpenFreeMap (streetLayers bên dưới); ô ảnh raster này chỉ dùng cho chế độ 3D (Cesium).
  streets: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Bản đồ: Esri, HERE, Garmin, © OpenStreetMap contributors (chỉ dùng phát triển)',
  },
};

/**
 * Chữ trên ảnh vệ tinh (tên đường, địa danh, trường học, bệnh viện…) và phông chữ: OpenFreeMap –
 * miễn phí, không cần khoá, được dùng cho website thương mại (ghi nguồn OpenFreeMap, OpenMapTiles, OpenStreetMap).
 */
const LABEL_TILES = process.env.NEXT_PUBLIC_LABEL_TILES_URL || 'https://tiles.openfreemap.org/planet';
const GLYPHS = process.env.NEXT_PUBLIC_MAP_GLYPHS_URL || 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
const LABEL_ATTRIBUTION = '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © OpenMapTiles © OpenStreetMap';

/** Phông có đủ dấu tiếng Việt trên máy chủ phông OpenFreeMap */
export const LABEL_FONT = ['Noto Sans Bold'];
const LABEL_FONT_REGULAR = ['Noto Sans Regular'];

const name: ExpressionSpecification = ['coalesce', ['get', 'name:vi'], ['get', 'name']];
const halo = { 'text-halo-color': 'rgba(0,0,0,0.75)', 'text-halo-width': 1.4 };

/** Lớp chữ vẽ đè lên ảnh vệ tinh (chỉ hiện ở chế độ Vệ tinh; bản đồ đường đã có sẵn chữ). */
function labelLayers(visible: boolean): LayerSpecification[] {
  const visibility = visible ? 'visible' : 'none';
  return [
    {
      id: 'base-label-road', type: 'symbol', source: 'base-labels', 'source-layer': 'transportation_name', minzoom: 13,
      layout: {
        visibility, 'symbol-placement': 'line', 'text-field': name, 'text-font': LABEL_FONT_REGULAR,
        'text-size': ['interpolate', ['linear'], ['zoom'], 13, 11, 18, 14], 'text-max-angle': 30,
      },
      paint: { 'text-color': '#ffffff', ...halo },
    },
    {
      id: 'base-label-poi', type: 'symbol', source: 'base-labels', 'source-layer': 'poi', minzoom: 15,
      filter: ['in', ['get', 'class'], ['literal', ['school', 'college', 'hospital', 'town_hall', 'police', 'bank', 'shop', 'grocery', 'park', 'place_of_worship', 'stadium', 'bus', 'railway', 'fuel']]],
      layout: {
        visibility, 'text-field': name, 'text-font': LABEL_FONT_REGULAR, 'text-size': 12,
        'text-max-width': 9, 'text-padding': 4,
      },
      paint: {
        'text-color': ['match', ['get', 'class'], ['school', 'college'], '#fde68a', 'hospital', '#fca5a5', ['park'], '#bbf7d0', '#e0f2fe'],
        ...halo,
      },
    },
    {
      id: 'base-label-place', type: 'symbol', source: 'base-labels', 'source-layer': 'place',
      filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'village', 'suburb', 'quarter', 'neighbourhood', 'hamlet']]],
      layout: {
        visibility, 'text-field': name, 'text-font': LABEL_FONT,
        'text-size': ['match', ['get', 'class'], ['city'], 16, ['town'], 14, 12], 'text-max-width': 8,
      },
      paint: { 'text-color': '#ffffff', ...halo },
    },
  ];
}

const LABEL_LAYER_IDS = ['base-label-road', 'base-label-poi', 'base-label-place'];

/**
 * Bản đồ đường phố dạng vector từ OpenFreeMap (cùng nguồn ô với lớp chữ): miễn phí, được dùng thương mại,
 * máy chủ Cloudflare gần người xem, nét ở mọi mức zoom, chữ tiếng Việt. Lược đồ dữ liệu: OpenMapTiles.
 * Đặt NEXT_PUBLIC_STREET_TILE_URL để dùng nguồn ô ảnh (raster) có license thay thế.
 */
const STREET_VECTOR = !process.env.NEXT_PUBLIC_STREET_TILE_URL;
const ROAD_COLOR: ExpressionSpecification = ['match', ['get', 'class'],
  ['motorway'], '#f9b26b', ['trunk'], '#fbc98a', ['primary'], '#fde3a7', ['secondary', 'tertiary'], '#fff6d5', '#ffffff'];
const ROAD_WIDTH = (k: number): ExpressionSpecification => ['interpolate', ['exponential', 1.5], ['zoom'],
  8, ['match', ['get', 'class'], ['motorway', 'trunk'], 1.2 * k, ['primary'], 0.8 * k, 0.2 * k],
  13, ['match', ['get', 'class'], ['motorway', 'trunk'], 3 * k, ['primary', 'secondary'], 2.4 * k, ['tertiary'], 1.8 * k, 1 * k],
  18, ['match', ['get', 'class'], ['motorway', 'trunk'], 22 * k, ['primary', 'secondary'], 18 * k, ['tertiary'], 14 * k, ['minor'], 10 * k, 5 * k]];
const ROADS: ExpressionSpecification = ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'track']]];
const darkHalo = { 'text-halo-color': '#ffffff', 'text-halo-width': 1.4 };

function streetLayers(visible: boolean): LayerSpecification[] {
  const visibility = visible ? 'visible' : 'none';
  const src = { source: 'base-labels' } as const;
  return [
    { id: 'street-bg', type: 'background', layout: { visibility }, paint: { 'background-color': '#f3f1ec' } },
    { id: 'street-landcover', type: 'fill', ...src, 'source-layer': 'landcover', layout: { visibility },
      paint: { 'fill-color': ['match', ['get', 'class'], ['wood', 'forest'], '#d3e7c7', ['grass', 'scrub'], '#e0eecf', ['farmland'], '#eef0d5', ['sand'], '#f5ecd1', '#e6edd9'], 'fill-opacity': 0.8 } },
    { id: 'street-landuse', type: 'fill', ...src, 'source-layer': 'landuse', layout: { visibility },
      paint: { 'fill-color': ['match', ['get', 'class'], ['residential', 'suburb', 'neighbourhood'], '#ece8e1', ['commercial', 'retail'], '#f4e3e1', ['industrial'], '#ebe2ec',
        ['school', 'college', 'university', 'kindergarten'], '#f5edc9', ['hospital'], '#f7dfdf', ['cemetery'], '#dfe8d6', ['stadium', 'pitch', 'playground'], '#d8ecd0', '#ece8e1'], 'fill-opacity': 0.9 } },
    { id: 'street-park', type: 'fill', ...src, 'source-layer': 'park', layout: { visibility }, paint: { 'fill-color': '#d4ebc6' } },
    { id: 'street-water', type: 'fill', ...src, 'source-layer': 'water', layout: { visibility }, paint: { 'fill-color': '#a8d3ef' } },
    { id: 'street-waterway', type: 'line', ...src, 'source-layer': 'waterway', layout: { visibility },
      paint: { 'line-color': '#a8d3ef', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.6, 18, ['match', ['get', 'class'], ['river'], 8, 3]] } },
    { id: 'street-building', type: 'fill', ...src, 'source-layer': 'building', minzoom: 14, layout: { visibility },
      paint: { 'fill-color': '#dfd9cf', 'fill-outline-color': '#cbc3b6', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0, 15, 1] } },
    { id: 'street-path', type: 'line', ...src, 'source-layer': 'transportation', minzoom: 14,
      filter: ['in', ['get', 'class'], ['literal', ['path', 'pedestrian']]], layout: { visibility, 'line-cap': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 14, 0.6, 18, 3], 'line-dasharray': [2, 1] } },
    { id: 'street-road-casing', type: 'line', ...src, 'source-layer': 'transportation', filter: ROADS,
      layout: { visibility, 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['match', ['get', 'class'], ['motorway', 'trunk'], '#e0954f', '#cfc8bb'], 'line-width': ROAD_WIDTH(1.25),
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 11, ['match', ['get', 'class'], ['motorway', 'trunk', 'primary'], 1, 0], 13, 1] } },
    { id: 'street-road', type: 'line', ...src, 'source-layer': 'transportation', filter: ROADS,
      layout: { visibility, 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ROAD_COLOR, 'line-width': ROAD_WIDTH(1) } },
    { id: 'street-rail', type: 'line', ...src, 'source-layer': 'transportation', filter: ['==', ['get', 'class'], 'rail'], layout: { visibility },
      paint: { 'line-color': '#b5b0a7', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.8, 18, 3], 'line-dasharray': [3, 2] } },
    { id: 'street-boundary', type: 'line', ...src, 'source-layer': 'boundary', filter: ['all', ['<=', ['get', 'admin_level'], 6], ['!=', ['get', 'maritime'], 1]],
      layout: { visibility }, paint: { 'line-color': '#b9a6c4', 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.6, 14, 1.6], 'line-dasharray': [3, 2] } },
    { id: 'street-label-water', type: 'symbol', ...src, 'source-layer': 'water_name',
      layout: { visibility, 'text-field': name, 'text-font': LABEL_FONT_REGULAR, 'text-size': 12, 'text-max-width': 8 },
      paint: { 'text-color': '#4a80a8', ...darkHalo } },
    { id: 'street-label-road', type: 'symbol', ...src, 'source-layer': 'transportation_name', minzoom: 13,
      layout: { visibility, 'symbol-placement': 'line', 'text-field': name, 'text-font': LABEL_FONT_REGULAR,
        'text-size': ['interpolate', ['linear'], ['zoom'], 13, 10, 18, 13], 'text-max-angle': 30 },
      paint: { 'text-color': '#555048', ...darkHalo } },
    { id: 'street-label-poi', type: 'symbol', ...src, 'source-layer': 'poi', minzoom: 15,
      filter: ['in', ['get', 'class'], ['literal', ['school', 'college', 'hospital', 'town_hall', 'police', 'bank', 'shop', 'grocery', 'park', 'place_of_worship', 'stadium', 'bus', 'railway', 'fuel']]],
      layout: { visibility, 'text-field': name, 'text-font': LABEL_FONT_REGULAR, 'text-size': 11, 'text-max-width': 9, 'text-padding': 4 },
      paint: { 'text-color': ['match', ['get', 'class'], ['school', 'college'], '#8a6d1d', 'hospital', '#b03a3a', ['park'], '#3d7a35', '#5b6270'], ...darkHalo } },
    { id: 'street-label-place', type: 'symbol', ...src, 'source-layer': 'place',
      filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'village', 'suburb', 'quarter', 'neighbourhood', 'hamlet']]],
      layout: { visibility, 'text-field': name, 'text-font': LABEL_FONT,
        'text-size': ['match', ['get', 'class'], ['city'], 16, ['town'], 14, 12], 'text-max-width': 8 },
      paint: { 'text-color': '#333333', ...darkHalo } },
  ];
}
const STREET_LAYER_IDS = streetLayers(false).map((l) => l.id);

/** Đổi lớp nền Vệ tinh ↔ Bản đồ (kèm lớp chữ trên ảnh vệ tinh). */
export function applyBasemap(m: MlMap, basemap: Basemap) {
  const show = (on: boolean) => (on ? 'visible' : 'none');
  m.setLayoutProperty('base-satellite', 'visibility', show(basemap === 'satellite'));
  for (const id of ['base-streets', ...STREET_LAYER_IDS]) if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', show(basemap === 'streets'));
  for (const id of LABEL_LAYER_IDS) if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', show(basemap === 'satellite'));
}

/** Kích thước ô ảnh (px). Esri Static Basemap Tiles (ArcGIS Location Platform) dùng ô 512 px; đa số nguồn khác 256 px. */
const tileSize = (v: string | undefined): 256 | 512 => (v === '512' ? 512 : 256);
const SATELLITE_TILE_SIZE = tileSize(process.env.NEXT_PUBLIC_SATELLITE_TILE_SIZE);
const STREET_TILE_SIZE = tileSize(process.env.NEXT_PUBLIC_STREET_TILE_SIZE);

/** Style gốc: hai lớp nền (vệ tinh mặc định, bản đồ đường phố) bật/tắt bằng visibility. */
// Next.js chỉ nhúng biến khi viết đầy đủ process.env.TEN_BIEN (không destructure).
export function baseStyle(initial: Basemap = 'satellite'): StyleSpecification {
  return {
    version: 8,
    glyphs: GLYPHS,
    sources: {
      'base-satellite': {
        type: 'raster', tileSize: process.env.NEXT_PUBLIC_SATELLITE_TILE_URL ? SATELLITE_TILE_SIZE : 256, maxzoom: 19,
        tiles: [process.env.NEXT_PUBLIC_SATELLITE_TILE_URL || DEV.satellite.url],
        attribution: process.env.NEXT_PUBLIC_SATELLITE_ATTRIBUTION || DEV.satellite.attribution,
      },
      ...(STREET_VECTOR ? {} : {
        'base-streets': {
          type: 'raster' as const, tileSize: STREET_TILE_SIZE, maxzoom: 19,
          tiles: [process.env.NEXT_PUBLIC_STREET_TILE_URL as string],
          attribution: process.env.NEXT_PUBLIC_STREET_ATTRIBUTION || DEV.streets.attribution,
        },
      }),
      'base-labels': { type: 'vector', url: LABEL_TILES, attribution: LABEL_ATTRIBUTION },
    },
    layers: [
      { id: 'base-satellite', type: 'raster', source: 'base-satellite', layout: { visibility: initial === 'satellite' ? 'visible' : 'none' } },
      ...(STREET_VECTOR
        ? streetLayers(initial === 'streets')
        : [{ id: 'base-streets', type: 'raster', source: 'base-streets', layout: { visibility: initial === 'streets' ? 'visible' : 'none' } } as LayerSpecification]),
      ...labelLayers(initial === 'satellite'),
    ],
  };
}

/** URL ô ảnh XYZ + ghi công cho từng lớp nền – dùng chung cho chế độ 3D (CesiumJS). */
export function rasterSource(kind: Basemap): { url: string; attribution: string; tileSize: 256 | 512 } {
  return kind === 'satellite'
    ? { url: process.env.NEXT_PUBLIC_SATELLITE_TILE_URL || DEV.satellite.url,
        attribution: process.env.NEXT_PUBLIC_SATELLITE_ATTRIBUTION || DEV.satellite.attribution,
        tileSize: process.env.NEXT_PUBLIC_SATELLITE_TILE_URL ? SATELLITE_TILE_SIZE : 256 }
    : { url: process.env.NEXT_PUBLIC_STREET_TILE_URL || DEV.streets.url,
        attribution: process.env.NEXT_PUBLIC_STREET_ATTRIBUTION || DEV.streets.attribution,
        tileSize: process.env.NEXT_PUBLIC_STREET_TILE_URL ? STREET_TILE_SIZE : 256 };
}
