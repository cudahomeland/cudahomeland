import type { LayerSource, LayerStyle, LayerType, LegendItem } from '../types';
import { LAYER_TYPES } from '../types';

export interface CleanLayerConfig {
  source: LayerSource;
  style: LayerStyle;
  legend: LegendItem[];
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function num(v: unknown, min: number, max: number, integer = false): number | undefined | null {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) return null;
  return n;
}

/** Văn bản hiển thị (attribution, nhãn chú giải) không được chứa thẻ HTML. */
function plainText(v: unknown, max: number): string | undefined | null {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || v.length > max || /[<>]/.test(v)) return null;
  return v.trim();
}

/** Chỉ chấp nhận https (http chỉ cho máy local khi phát triển). */
export function checkTileUrl(url: string): string | null {
  if (url.length > 2000 || /[\s"'<>\\]/.test(url)) return 'URL chứa ký tự không hợp lệ';
  let u: URL;
  try {
    // Tạm thay placeholder để URL parser chấp nhận
    u = new URL(url.replace(/\{[^}]+\}/g, '0'));
  } catch {
    return 'URL không hợp lệ';
  }
  if (u.protocol === 'https:') return null;
  if (u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname)) return null;
  return 'URL phải dùng https://';
}

/**
 * Kiểm tra và làm sạch cấu hình lớp. Chỉ giữ các khoá đã biết (whitelist).
 * Dùng chung cho API (nguồn quyết định) và form quản trị (báo lỗi sớm).
 */
export function validateLayerConfig(
  layerType: string,
  rawSource: unknown,
  rawStyle: unknown,
  rawLegend: unknown,
): { errors: string[]; value: CleanLayerConfig } {
  const errors: string[] = [];
  const src = isObj(rawSource) ? rawSource : {};
  const sty = isObj(rawStyle) ? rawStyle : {};
  const source: LayerSource = {};
  const style: LayerStyle = {};
  const legend: LegendItem[] = [];

  if (!(LAYER_TYPES as readonly string[]).includes(layerType)) {
    errors.push('Loại lớp không hợp lệ');
    return { errors, value: { source, style, legend } };
  }
  const type = layerType as LayerType;
  if (rawSource !== undefined && rawSource !== null && !isObj(rawSource)) errors.push('Cấu hình nguồn phải là object');
  if (rawStyle !== undefined && rawStyle !== null && !isObj(rawStyle)) errors.push('Kiểu hiển thị phải là object');

  // --- Nguồn ---
  if (type === 'geojson') {
    if (src.url) errors.push('Lớp GeoJSON lấy dữ liệu từ hệ thống, không dùng URL ngoài');
  } else if (type === 'image') {
    // Lớp ảnh do hệ thống tạo khi công bố căn chỉnh: URL nội bộ + 4 góc WGS84.
    if (typeof src.url !== 'string' || !/^\/api\/v1\/layers\/[0-9a-f-]{36}\/image$/.test(src.url)) errors.push('URL ảnh không hợp lệ');
    else source.url = src.url;
    const c = src.coordinates;
    const okCoords = Array.isArray(c) && c.length === 4 && c.every((p) => Array.isArray(p) && p.length === 2
      && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 85);
    if (!okCoords) errors.push('Toạ độ 4 góc ảnh không hợp lệ');
    else source.coordinates = (c as [number, number][]).map(([x, y]) => [x, y]);
  } else {
    if (typeof src.url !== 'string' || !src.url) errors.push('Thiếu URL nguồn');
    else {
      const e = checkTileUrl(src.url);
      if (e) errors.push(e);
      else source.url = src.url;
      if ((type === 'raster_xyz' || type === 'vector_tiles') && !(/\{z\}/.test(src.url) && /\{x\}/.test(src.url) && /\{-?y\}/.test(src.url))) {
        errors.push('URL tile phải có {z}, {x} và {y}');
      }
    }
  }

  const attribution = plainText(src.attribution, 300);
  if (attribution === null) errors.push('Attribution không hợp lệ (tối đa 300 ký tự, không chứa < >)');
  else if (attribution) source.attribution = attribution;

  if (type !== 'geojson' && type !== 'image') {
    const minzoom = num(src.minzoom, 0, 24, true);
    const maxzoom = num(src.maxzoom, 0, 24, true);
    if (minzoom === null || maxzoom === null) errors.push('minzoom/maxzoom phải là số nguyên 0–24');
    else {
      if (minzoom !== undefined) source.minzoom = minzoom;
      if (maxzoom !== undefined) source.maxzoom = maxzoom;
      if (minzoom !== undefined && maxzoom !== undefined && minzoom > maxzoom) errors.push('minzoom phải ≤ maxzoom');
    }
  }

  if (type === 'raster_xyz' || type === 'wms') {
    const ts = num(src.tileSize, 256, 512, true);
    if (ts === null || (ts !== undefined && ts !== 256 && ts !== 512)) errors.push('tileSize chỉ nhận 256 hoặc 512');
    else if (ts !== undefined) source.tileSize = ts;
  }

  if (type === 'wms') {
    if (typeof src.wmsLayers !== 'string' || !/^[\w:.,\- ]{1,200}$/.test(src.wmsLayers)) errors.push('Thiếu hoặc sai tên lớp WMS (LAYERS)');
    else source.wmsLayers = src.wmsLayers;
    const ver = src.wmsVersion ?? '1.3.0';
    if (ver !== '1.1.1' && ver !== '1.3.0') errors.push('Phiên bản WMS chỉ nhận 1.1.1 hoặc 1.3.0');
    else source.wmsVersion = ver;
    const fmt = src.wmsFormat ?? 'image/png';
    if (fmt !== 'image/png' && fmt !== 'image/jpeg') errors.push('Định dạng WMS chỉ nhận image/png hoặc image/jpeg');
    else source.wmsFormat = fmt;
  }

  if (type === 'vector_tiles') {
    if (typeof src.sourceLayer !== 'string' || !/^[\w\-.]{1,100}$/.test(src.sourceLayer)) errors.push('Thiếu hoặc sai tên source-layer');
    else source.sourceLayer = src.sourceLayer;
  }

  // --- Kiểu hiển thị ---
  if (sty.color !== undefined) {
    if (typeof sty.color !== 'string' || !HEX.test(sty.color)) errors.push('Màu phải có dạng #rrggbb');
    else style.color = sty.color.toLowerCase();
  }
  const checks: [keyof LayerStyle, number, number][] = [['fillOpacity', 0, 1], ['lineWidth', 0, 20], ['circleRadius', 1, 30]];
  for (const [k, min, max] of checks) {
    const v = num(sty[k], min, max);
    if (v === null) errors.push(`${k} phải trong khoảng ${min}–${max}`);
    else if (v !== undefined) (style as Record<string, number>)[k] = v;
  }

  // --- Chú giải ---
  if (rawLegend !== undefined && rawLegend !== null) {
    if (!Array.isArray(rawLegend) || rawLegend.length > 20) errors.push('Chú giải phải là danh sách tối đa 20 mục');
    else {
      for (const item of rawLegend) {
        const label = isObj(item) ? plainText(item.label, 80) : null;
        const color = isObj(item) ? item.color : null;
        if (!label || typeof color !== 'string' || !HEX.test(color)) {
          errors.push('Mỗi mục chú giải cần nhãn (≤ 80 ký tự) và màu #rrggbb');
          break;
        }
        legend.push({ label, color: color.toLowerCase() });
      }
    }
  }

  return { errors, value: { source, style, legend } };
}
