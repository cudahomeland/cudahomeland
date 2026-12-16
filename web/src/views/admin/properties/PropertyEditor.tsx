'use client';

import { FormEvent, useEffect, useMemo, useState } from 'react';
import type { AdminPropertyDetail, GeoJsonGeometry } from '@/shared/types';
import { DIRECTIONS, DIRECTION_LABEL, LEGAL_STATUS_OPTIONS, LOT_FEATURES, LOT_FEATURE_LABEL, type LotFeature, PROPERTY_TYPE_OPTIONS, SALE_STATUSES, TRANSACTION_TYPES } from '@/shared/types';
import type { LegalStatus, PropertyType } from '@/shared/types';
import { parseLooseNumber, parsePriceVnd } from '@/shared/map-core';
import PropertyAdminMap from '@/components/PropertyAdminMap';
import { VISIBILITY_LABEL } from '@/lib/api';
import {
  fmtPrice, LEGAL_STATUS_LABEL, PROPERTY_TYPE_LABEL, SALE_STATUS_LABEL, TRANSACTION_TYPE_LABEL,
} from '@/lib/property';
import { youtubeVideo } from '@/lib/markdown';


interface Values {
  code: string; title: string; propertyType: string; transactionType: string; areaM2: string; price: string;
  pricePublic: boolean; roadWidthM: string; direction: string; lotFeature: string; saleStatus: string; legalStatus: string; description: string; videoUrl: string; visibility: string;
  location: [number, number] | null; parcelId: string | null; parcelCode: string | null; note: string;
}

function toValues(p?: AdminPropertyDetail): Values {
  return {
    code: p?.code ?? '', title: p?.title ?? '', propertyType: p?.propertyType ?? 'villa', transactionType: p?.transactionType ?? 'sale',
    areaM2: p?.areaM2 != null ? String(p.areaM2).replace('.', ',') : '', price: p?.price != null ? String(p.price) : '',
    pricePublic: p?.pricePublic ?? true,
    roadWidthM: p?.roadWidthM != null ? String(p.roadWidthM).replace(".", ",") : "", direction: p?.direction ?? "", lotFeature: p?.lotFeature ?? "",
    saleStatus: p?.saleStatus ?? 'available', legalStatus: p?.legalStatus ?? '',
    description: p?.description ?? '', videoUrl: p?.videoUrl ?? '', visibility: p?.visibility ?? 'public', location: p?.location ?? null,
    parcelId: p?.parcelId ?? null, parcelCode: p?.parcelCode ?? null, note: '',
  };
}

/** Chuyển form → body API. Khi sửa: chỉ gửi trường đã đổi (để Kinh doanh chỉ đổi trạng thái bán vẫn hợp lệ). */
function toBody(v: Values, initial: Values, creating: boolean): Record<string, unknown> {
  const full = fullBody(v);
  if (creating) {
    if (!full.code) full.code = null; // để trống → hệ thống tự sinh mã
    if (!v.location && !v.parcelId) throw new Error('Bấm lên bản đồ để chọn vị trí, hoặc bấm vào một lô để gắn sản phẩm với lô.');
    return Object.fromEntries(Object.entries(full).filter(([, x]) => x !== null));
  }
  const before = fullBody(initial);
  const body: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(full)) if (JSON.stringify(x) !== JSON.stringify(before[k])) body[k] = x;
  if (v.note.trim()) body.note = v.note.trim();
  return body;
}

function fullBody(v: Values): Record<string, unknown> {
  const area = v.areaM2.trim() ? parseLooseNumber(v.areaM2) : null;
  if (Number.isNaN(area)) throw new Error(`Diện tích "${v.areaM2}" không hợp lệ`);
  const road = v.roadWidthM.trim() ? parseLooseNumber(v.roadWidthM.trim().replace(/s*m$/i, "")) : null;
  if (road !== null && (Number.isNaN(road) || road <= 0 || road > 500)) throw new Error(`Đường rộng "${v.roadWidthM}" không hợp lệ (số mét, ví dụ: 13,5)`);
  if (v.videoUrl.trim() && !youtubeVideo(v.videoUrl.trim())) {
    throw new Error('Không nhận ra link video YouTube. Mở video trên YouTube, bấm Chia sẻ → Sao chép rồi dán vào ô "Video YouTube".');
  }
  const price = parsePriceVnd(v.price);
  if (Number.isNaN(price)) throw new Error(`Giá "${v.price}" không hợp lệ (ví dụ: 3,5 tỷ · 850 triệu · 3500000000)`);
  const full: Record<string, unknown> = {
    code: v.code.trim(), title: v.title.trim() || null, propertyType: v.propertyType, transactionType: v.transactionType,
    areaM2: area, price, pricePublic: v.pricePublic,
    roadWidthM: road, direction: v.direction || null, lotFeature: v.lotFeature || null, saleStatus: v.saleStatus, legalStatus: v.legalStatus || null,
    description: v.description.trim() || null, videoUrl: v.videoUrl.trim() || null, visibility: v.visibility,
    parcelId: v.parcelId,
  };
  if (v.location) full.location = v.location;
  return full;
}

export interface EditorPerms {
  /** Sửa thông tin chính (mã, giá, vị trí…) */
  core: boolean;
  /** Đổi trạng thái bán */
  sale: boolean;
  /** Lý do không sửa được thông tin chính (hiển thị cho người dùng) */
  coreReason?: string;
}

interface Props {
  projectId: string;
  boundary: GeoJsonGeometry | null;
  initial?: AdminPropertyDetail;
  perms: EditorPerms;
  onSubmit: (body: Record<string, unknown>) => Promise<void>;
  submitLabel: string;
}

export default function PropertyEditor({ projectId, boundary, initial, perms, onSubmit, submitLabel }: Props) {
  const creating = !initial;
  const start = useMemo(() => toValues(initial), [initial]);
  const [v, setV] = useState<Values>(start);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setV(start), [start]);

  const set = <K extends keyof Values>(k: K, x: Values[K]) => setV((s) => ({ ...s, [k]: x }));
  const input = (k: keyof Values) => ({
    value: v[k] as string, disabled: !perms.core,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => set(k, e.target.value as never),
  });

  const pricePreview = (() => {
    const p = parsePriceVnd(v.price);
    return Number.isNaN(p) ? 'không đọc được' : fmtPrice(p, v.transactionType);
  })();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    let body: Record<string, unknown>;
    try { body = toBody(v, start, creating); } catch (err) { setError((err as Error).message); return; }
    if (!creating && Object.keys(body).filter((k) => k !== 'note').length === 0) { setError('Chưa có thay đổi nào.'); return; }
    setBusy(true);
    try { await onSubmit(body); set('note', ''); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="prop-edit">
      <section className="card">
        {perms.coreReason && <p className="alert" style={{ background: '#fffbeb', color: '#92400e', marginBottom: 12 }}>{perms.coreReason}</p>}
        <div className="form-grid">
          <label>Mã sản phẩm<input {...input('code')} required={!creating} maxLength={100} placeholder={creating ? 'Để trống – hệ thống tự sinh (ví dụ CH-0001)' : ''} /></label>
          <label>Tên hiển thị<input {...input('title')} maxLength={255} placeholder="ví dụ: Liền kề góc A-01" /></label>
          <label>Loại
            <select {...input('propertyType')}>
              {/* Sản phẩm cũ thuộc loại đã bỏ (Đất nền, Văn phòng): vẫn hiện loại hiện tại để không bị đổi ngầm */}
              {(([...PROPERTY_TYPE_OPTIONS] as PropertyType[]).includes(v.propertyType as PropertyType) ? [] : [v.propertyType as PropertyType])
                .concat(PROPERTY_TYPE_OPTIONS).map((t) => <option key={t} value={t}>{PROPERTY_TYPE_LABEL[t]}</option>)}
            </select>
          </label>
          <label>Hình thức
            <select {...input('transactionType')}>{TRANSACTION_TYPES.map((t) => <option key={t} value={t}>{TRANSACTION_TYPE_LABEL[t]}</option>)}</select>
          </label>
          <label>Diện tích (m²) <span className="muted" style={{ fontWeight: 400 }}>bỏ trống khi gắn lô → lấy diện tích lô</span>
            <input {...input('areaM2')} inputMode="decimal" placeholder="ví dụ: 90,5" />
          </label>
          <label>Giá (VND{v.transactionType === 'rent' ? '/tháng' : ''}) <span className="muted" style={{ fontWeight: 400 }}>{v.price.trim() ? `= ${pricePreview}` : 'trống = Liên hệ'}</span>
            <input {...input('price')} placeholder="ví dụ: 3,5 tỷ hoặc 850 triệu" />
          </label>
          <label className="inline full"><input type="checkbox" checked={v.pricePublic} disabled={!perms.core}
            onChange={(e) => set('pricePublic', e.target.checked)} /> Hiện giá trên trang công khai (bỏ chọn → khách thấy “Liên hệ”)</label>
          <label>Đường rộng (m)
            <input {...input("roadWidthM")} inputMode="decimal" placeholder="ví dụ: 13,5" />
          </label>
          <label>Hướng nhà
            <select {...input("direction")}>
              <option value="">— Chưa rõ —</option>
              {DIRECTIONS.map((d) => <option key={d} value={d}>{DIRECTION_LABEL[d]}</option>)}
            </select>
          </label>
          <label>Đặc điểm
            <select {...input("lotFeature")}>
              <option value="">— Chưa rõ —</option>
              {LOT_FEATURES.map((d) => <option key={d} value={d}>{LOT_FEATURE_LABEL[d]}</option>)}
              {v.lotFeature && !(LOT_FEATURES as readonly string[]).includes(v.lotFeature) && (
                <option value={v.lotFeature}>{LOT_FEATURE_LABEL[v.lotFeature as LotFeature] ?? v.lotFeature} (cũ)</option>
              )}
            </select>
          </label>
          <label>Trạng thái bán
            <select value={v.saleStatus} disabled={!perms.sale} onChange={(e) => set('saleStatus', e.target.value)}>
              {SALE_STATUSES.map((s) => <option key={s} value={s}>{SALE_STATUS_LABEL[s]}</option>)}
            </select>
          </label>
          <label>Pháp lý
            <select {...input('legalStatus')}>
              <option value="">— Chưa rõ —</option>
              {/* Sản phẩm cũ có giá trị đã bỏ (Đang làm sổ, Đã phê duyệt đầu tư): vẫn hiện giá trị hiện tại */}
              {(!v.legalStatus || ([...LEGAL_STATUS_OPTIONS] as LegalStatus[]).includes(v.legalStatus as LegalStatus) ? [] : [v.legalStatus as LegalStatus])
                .concat(LEGAL_STATUS_OPTIONS).map((s) => <option key={s} value={s}>{LEGAL_STATUS_LABEL[s]}</option>)}
            </select>
          </label>
          <label>Hiển thị
            <select {...input('visibility')}>{Object.entries(VISIBILITY_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </label>
          <label className="full">Mô tả<textarea {...input('description')} rows={4} maxLength={5000} /></label>
          <label className="full">Video YouTube <span className="muted" style={{ fontWeight: 400 }}>(không bắt buộc – dán link video, trang sản phẩm sẽ hiện khung xem video)</span>
            <input {...input('videoUrl')} type="url" inputMode="url" maxLength={500} placeholder="https://www.youtube.com/watch?v=… hoặc https://youtu.be/…" />
            {v.videoUrl.trim() && (youtubeVideo(v.videoUrl.trim())
              ? <span className="muted" style={{ fontWeight: 400 }}>✓ Đã nhận ra video YouTube</span>
              : <span style={{ fontWeight: 400, color: "#b91c1c" }}>Không nhận ra link video YouTube</span>)}
          </label>
          {!creating && (
            <label className="full">Ghi chú cho lần sửa này <span className="muted" style={{ fontWeight: 400 }}>(lưu vào lịch sử, ví dụ: số phiếu cọc)</span>
              <input value={v.note} maxLength={500} onChange={(e) => set('note', e.target.value)} disabled={!perms.core && !perms.sale} />
            </label>
          )}
        </div>
        {error && <p className="alert error" style={{ marginTop: 12 }}>{error}</p>}
        {(perms.core || perms.sale) && (
          <p style={{ marginBottom: 0 }}><button className="btn primary" disabled={busy}>{busy ? 'Đang lưu…' : submitLabel}</button></p>
        )}
      </section>
      <section className="card">
        <h2>Vị trí</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          {perms.core ? 'Bấm vào một lô (ô xám) để gắn sản phẩm với lô, hoặc bấm chỗ trống để đặt điểm. Kéo ghim vàng để chỉnh.' : 'Vị trí sản phẩm.'}
        </p>
        <PropertyAdminMap
          projectId={projectId} boundary={boundary} picking={perms.core} value={v.location}
          selectedId={initial?.id}
          onPick={perms.core ? (at) => set('location', at) : undefined}
          onParcel={(p) => setV((s) => ({ ...s, parcelId: p.id, parcelCode: p.parcelCode, location: p.at }))}
        />
        <p className="muted mono" style={{ marginBottom: 0 }}>
          {v.location ? `Kinh độ ${v.location[0]} · Vĩ độ ${v.location[1]}` : 'Chưa chọn vị trí'}
        </p>
      </section>
    </form>
  );
}
