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
  streets: {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '© OpenStreetMap contributors (chỉ dùng phát triển)',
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

/** Đổi lớp nền Vệ tinh ↔ Bản đồ (kèm lớp chữ trên ảnh vệ tinh). */
export function applyBasemap(m: MlMap, basemap: Basemap) {
  m.setLayoutProperty('base-satellite', 'visibility', basemap === 'satellite' ? 'visible' : 'none');
  m.setLayoutProperty('base-streets', 'visibility', basemap === 'streets' ? 'visible' : 'none');
  for (const id of LABEL_LAYER_IDS) if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', basemap === 'satellite' ? 'visible' : 'none');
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
      'base-streets': {
        type: 'raster', tileSize: process.env.NEXT_PUBLIC_STREET_TILE_URL ? STREET_TILE_SIZE : 256, maxzoom: 19,
        tiles: [process.env.NEXT_PUBLIC_STREET_TILE_URL || DEV.streets.url],
        attribution: process.env.NEXT_PUBLIC_STREET_ATTRIBUTION || DEV.streets.attribution,
      },
      'base-labels': { type: 'vector', url: LABEL_TILES, attribution: LABEL_ATTRIBUTION },
    },
    layers: [
      { id: 'base-satellite', type: 'raster', source: 'base-satellite', layout: { visibility: initial === 'satellite' ? 'visible' : 'none' } },
      { id: 'base-streets', type: 'raster', source: 'base-streets', layout: { visibility: initial === 'streets' ? 'visible' : 'none' } },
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
