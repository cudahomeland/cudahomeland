'use client';

import { useEffect, useMemo, useState } from 'react';
import type { BBox, Page, PropertySummary } from '@/shared/types';
import { DIRECTIONS, LOT_FEATURES, PROPERTY_TYPE_OPTIONS, SALE_STATUSES, propertyHref } from '@/shared/types';
import { bboxToParam, parsePriceVnd } from '@/shared/map-core';
import {
  DIRECTION_LABEL, fmtArea, fmtPrice, LOT_FEATURE_LABEL, PROPERTY_TYPE_LABEL, qs, SALE_STATUS_COLOR, SALE_STATUS_LABEL, SaleBadge,
} from '@/lib/property';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';
const PAGE = 20;

interface Props {
  /** Khung bản đồ đang xem: danh sách gồm sản phẩm của mọi dự án trong vùng này (không phân theo dự án) */
  bbox: BBox | null;
  selectedId?: string | null;
  /** Bộ lọc (query string, không có bbox) để bản đồ dùng chung */
  onQueryChange: (q: string) => void;
  onSelect: (p: PropertySummary) => void;
  truncated?: boolean;
}

/** Thanh bên: lọc + danh sách sản phẩm công khai trong khung bản đồ đang xem. */
export default function PropertyPanel({ bbox, selectedId, onQueryChange, onSelect, truncated }: Props) {
  const [f, setF] = useState({ type: '', direction: '', transaction: '', lotFeature: '', minPrice: '', maxPrice: '', sort: 'code' });
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<Page<PropertySummary> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const price = (s: string) => {
    const n = parsePriceVnd(s);
    return n === null || Number.isNaN(n) ? undefined : n;
  };
  const badPrice = [f.minPrice, f.maxPrice].some((s) => s.trim() && price(s) === undefined);

  const filterQs = useMemo(() => qs({
    type: f.type, direction: f.direction, transaction: f.transaction, lotFeature: f.lotFeature,
    minPrice: price(f.minPrice), maxPrice: price(f.maxPrice),
  }).slice(1), [f]); // eslint-disable-line react-hooks/exhaustive-deps
  const bboxQs = bbox ? bboxToParam(bbox) : '';

  useEffect(() => { onQueryChange(filterQs); }, [filterQs, onQueryChange]);
  useEffect(() => { setOffset(0); }, [filterQs, f.sort, bboxQs]);

  useEffect(() => {
    if (!bboxQs) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      fetch(`${API}/properties?bbox=${bboxQs}${filterQs ? `&${filterQs}` : ''}&sort=${f.sort}&limit=${PAGE}&offset=${offset}`, { signal: ctrl.signal })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((d: Page<PropertySummary>) => { setData(d); setError(null); })
        .catch((e) => { if (e.name !== 'AbortError') setError('Không tải được danh sách sản phẩm.'); });
    }, 250);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [filterQs, f.sort, offset, bboxQs]);

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const active = Object.entries(f).some(([k, v]) => k !== 'sort' && v);

  return (
    <>
      <h3>Sản phẩm trong vùng nhìn {data && `(${data.total})`}</h3>
      <div className="legend">
        {SALE_STATUSES.map((s) => <span key={s}><i style={{ background: SALE_STATUS_COLOR[s] }} />{SALE_STATUS_LABEL[s]}</span>)}
      </div>
      <div className="prop-filters-side">
        <select value={f.type} onChange={set('type')} aria-label="Loại sản phẩm">
          <option value="">Mọi loại</option>
          {PROPERTY_TYPE_OPTIONS.map((t) => <option key={t} value={t}>{PROPERTY_TYPE_LABEL[t]}</option>)}
        </select>
        <select value={f.direction} onChange={set('direction')} aria-label="Hướng nhà">
          <option value="">Hướng nhà</option>
          {DIRECTIONS.map((d) => <option key={d} value={d}>{DIRECTION_LABEL[d]}</option>)}
        </select>
        <select value={f.transaction} onChange={set('transaction')} aria-label="Hình thức">
          <option value="">Bán & cho thuê</option>
          <option value="sale">Bán</option>
          <option value="rent">Cho thuê</option>
        </select>
        <select value={f.lotFeature} onChange={set('lotFeature')} aria-label="Đặc điểm">
          <option value="">Đặc điểm</option>
          {LOT_FEATURES.map((d) => <option key={d} value={d}>{LOT_FEATURE_LABEL[d]}</option>)}
        </select>
        <input value={f.minPrice} onChange={set('minPrice')} placeholder="Giá từ (vd 3 tỷ)" aria-label="Giá từ" />
        <input value={f.maxPrice} onChange={set('maxPrice')} placeholder="Giá đến (vd 10 tỷ)" aria-label="Giá đến" />
        <select className="full" value={f.sort} onChange={set('sort')} aria-label="Sắp xếp">
          <option value="code">Sắp xếp theo mã</option>
          <option value="price_asc">Giá thấp → cao</option>
          <option value="price_desc">Giá cao → thấp</option>
          <option value="area_asc">Diện tích nhỏ → lớn</option>
          <option value="area_desc">Diện tích lớn → nhỏ</option>
        </select>
      </div>
      {badPrice && <p className="notice">Giá chưa đúng định dạng — ví dụ: 3,5 tỷ · 850 triệu.</p>}
      {active && <p className="small"><button className="link" onClick={() => setF({ type: '', direction: '', transaction: '', lotFeature: '', minPrice: '', maxPrice: '', sort: f.sort })}>Xoá bộ lọc</button></p>}
      {truncated && <p className="notice">Vùng này có quá nhiều sản phẩm — phóng to bản đồ để thấy hết.</p>}
      {error && <p className="notice">{error}</p>}
      {data && data.items.length === 0 && <p className="muted small">Không có sản phẩm phù hợp.</p>}
      {data?.items.map((p) => (
        <div key={p.id} role="button" tabIndex={0} className={`prop-card${p.id === selectedId ? ' active' : ''}`} onClick={() => onSelect(p)}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(p); } }}>
          {p.coverUrl ? <img src={p.coverUrl} alt="" loading="lazy" /> : <span className="ph" />}
          <span>
            <span className="line"><strong>{p.code}</strong><SaleBadge status={p.saleStatus} /></span>
            <small>{[PROPERTY_TYPE_LABEL[p.propertyType], fmtArea(p.areaM2)].join(' · ')}</small>
            <span className="line"><span className="price">{fmtPrice(p.price, p.transactionType)}</span>
              <a href={propertyHref(p)} onClick={(e) => e.stopPropagation()} className="small">Chi tiết</a></span>
          </span>
        </div>
      ))}
      {data && data.total > PAGE && (
        <div className="pager small">
          <button className="btn small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>← Trước</button>
          <span>{offset + 1}–{Math.min(offset + PAGE, data.total)} / {data.total}</span>
          <button className="btn small" disabled={offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>Sau →</button>
        </div>
      )}
    </>
  );
}
