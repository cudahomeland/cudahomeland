import type { BBox, GeoJsonGeometry, SaleStatus } from '@/shared/types';
import {
  DIRECTION_LABEL, LOT_FEATURE_LABEL, LEGAL_STATUS_LABEL, PROPERTY_TYPE_LABEL, SALE_STATUS_LABEL, TRANSACTION_TYPE_LABEL,
} from '@/shared/types';
import { formatPriceVnd, SALE_STATUS_COLOR } from '@/shared/map-core';
import { STATUS_LABEL, VISIBILITY_LABEL } from './api';

export { formatPriceVnd, SALE_STATUS_COLOR };
export { DIRECTION_LABEL, LOT_FEATURE_LABEL, LEGAL_STATUS_LABEL, PROPERTY_TYPE_LABEL, SALE_STATUS_LABEL, TRANSACTION_TYPE_LABEL };

export function fmtArea(n: number | null | undefined): string {
  return n === null || n === undefined ? '—' : `${n.toLocaleString('vi-VN', { maximumFractionDigits: 2 })} m²`;
}

/** Độ rộng đường trước lô, ví dụ "13,5 m". */
export function fmtRoadWidth(n: number | null | undefined): string {
  return n === null || n === undefined ? "—" : `${n.toLocaleString("vi-VN", { maximumFractionDigits: 2 })} m`;
}

/** Giá kèm đơn vị theo hình thức (thuê: /tháng). */
export function fmtPrice(price: number | null, transaction?: string): string {
  return formatPriceVnd(price, transaction === 'rent');
}

export function SaleBadge({ status }: { status: SaleStatus }) {
  return (
    <span className="badge sale" style={{ background: SALE_STATUS_COLOR[status], color: '#fff' }}>
      {SALE_STATUS_LABEL[status] ?? status}
    </span>
  );
}

export const HISTORY_FIELD_LABEL: Record<string, string> = {
  code: 'Mã', property_type: 'Loại', transaction_type: 'Hình thức', area_m2: 'Diện tích', price: 'Giá', price_public: 'Hiện giá',
  road_width_m: 'Đường rộng', direction: 'Hướng nhà', lot_feature: 'Đặc điểm', contact_phone: 'Liên hệ',
  sale_status: 'Trạng thái bán', legal_status: 'Pháp lý', visibility: 'Hiển thị', status: 'Quy trình', parcel_id: 'Lô',
};

/** Hiển thị giá trị trong lịch sử thay đổi bằng nhãn tiếng Việt. */
export function historyValue(field: string, v: string | null): string {
  if (v === null || v === '') return '—';
  const maps: Record<string, Record<string, string>> = {
    property_type: PROPERTY_TYPE_LABEL, transaction_type: TRANSACTION_TYPE_LABEL, sale_status: SALE_STATUS_LABEL,
    legal_status: LEGAL_STATUS_LABEL, visibility: VISIBILITY_LABEL, status: STATUS_LABEL,
    direction: DIRECTION_LABEL, lot_feature: LOT_FEATURE_LABEL,
    price_public: { true: 'Có', false: 'Không' },
  };
  if (maps[field]) return maps[field][v] ?? v;
  if (field === 'price') return formatPriceVnd(Number(v));
  if (field === 'area_m2') return fmtArea(Number(v));
  if (field === 'road_width_m') return fmtRoadWidth(Number(v));
  if (field === 'parcel_id') return 'đã đổi';
  return v;
}

/** bbox bao quanh một hình học GeoJSON (đủ cho Polygon/MultiPolygon/Point). */
export function geometryBBox(g: GeoJsonGeometry | null | undefined): BBox | null {
  if (!g) return null;
  const xs: number[] = [];
  const ys: number[] = [];
  const walk = (c: unknown) => {
    if (Array.isArray(c) && typeof c[0] === 'number') { xs.push(c[0] as number); ys.push(c[1] as number); }
    else if (Array.isArray(c)) c.forEach(walk);
  };
  walk(g.coordinates);
  return xs.length ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] : null;
}

/** Ghép bộ lọc thành query string (bỏ giá trị rỗng). */
export function qs(params: Record<string, string | number | undefined | null>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : '';
}

/** Ghi nhận một lượt xem sản phẩm; trả về số lượt xem mới (null nếu lỗi – không ảnh hưởng việc xem). */
export function recordView(id: string): Promise<number | null> {
  const api = process.env.NEXT_PUBLIC_API_URL || '/api/v1';
  return fetch(`${api}/properties/${encodeURIComponent(id)}/view`, { method: 'POST', keepalive: true })
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { viewCount: number } | null) => d?.viewCount ?? null)
    .catch(() => null);
}

/** "1.234 lượt xem" */
export const fmtViews = (n: number) => `${n.toLocaleString('vi-VN')} lượt xem`;
