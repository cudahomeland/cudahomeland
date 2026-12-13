'use client';

import { useEffect, useState } from 'react';
import type { PropertyDetail } from '@/shared/types';
import { formatDistance, formatPriceVnd, nearestCityCenter } from '@/shared/map-core';
import { DIRECTION_LABEL, fmtArea, fmtPrice, fmtRoadWidth, LOT_FEATURE_LABEL, LEGAL_STATUS_LABEL, PROPERTY_TYPE_LABEL, fmtViews, recordView, SaleBadge, TRANSACTION_TYPE_LABEL } from '@/lib/property';
import { AgentBox, callOrCopy, DEFAULT_PHONE, phoneDigits, phoneShown } from './AgentContact';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';

interface Props {
  id: string;
  onClose: () => void;
  onPanorama?: (id: string) => void;
}

/** Thẻ thông tin sản phẩm trượt ra cạnh bản đồ khi bấm vào một sản phẩm (kèm hiệu ứng bay 3D của bản đồ). */
export default function PropertyCard({ id, onClose, onPanorama }: Props) {
  const [p, setP] = useState<PropertyDetail | null>(null);
  const [error, setError] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [showPhone, setShowPhone] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setP(null); setError(false); setNote(null); setShowPhone(false);
    fetch(`${API}/properties/${encodeURIComponent(id)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: PropertyDetail) => {
        if (cancelled) return;
        setP(d);
        // Mỗi lần mở thẻ thông tin = 1 lượt xem
        recordView(d.id).then((n) => { if (!cancelled && n !== null) setP((cur) => (cur && cur.id === d.id ? { ...cur, viewCount: n } : cur)); });
      })
      .catch(() => !cancelled && setError(true));
    return () => { cancelled = true; };
  }, [id]);

  // Trượt vào sau một nhịp (để CSS transition chạy); Esc để đóng
  useEffect(() => {
    const t = requestAnimationFrame(() => setShown(true));
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => { cancelAnimationFrame(t); window.removeEventListener('keydown', onKey); };
  }, [onClose]);

  /** Điện thoại: gọi luôn (tel:). Máy tính: không có ứng dụng gọi → hiện số và sao chép, không mở hộp chọn ứng dụng của Windows. */
  // Số gọi: số của nhân viên đăng tin → số riêng của tin (dữ liệu cũ / nhập CSV) → hotline website
  const phone = p?.agent?.phone || p?.contactPhone || DEFAULT_PHONE;
  function contact(e: React.MouseEvent) {
    callOrCopy(e, phone, (m) => { setShowPhone(true); setNote(m); });
  }
  const agent = p?.agent ?? null;

  async function share() {
    if (!p) return;
    const url = `${window.location.origin}/?project=${p.projectId}&property=${p.id}`;
    const title = `${p.code}${p.title ? ` – ${p.title}` : ''} · ${p.projectName}`;
    try {
      if (navigator.share) { await navigator.share({ title, url }); return; }
      await navigator.clipboard.writeText(url);
      setNote('Đã sao chép liên kết');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setNote(url);
    }
  }

  const images = p?.media.filter((m) => m.kind === 'image') ?? [];
  const sale = p?.transactionType === 'sale';
  const ppm2 = p && sale && p.price && p.areaM2 ? p.price / p.areaM2 : null;
  const landmark = p ? nearestCityCenter(p.location) : null;
  const lot: [string, string][] = p ? ([
    p.roadWidthM !== null ? ['Đường rộng', fmtRoadWidth(p.roadWidthM)] : null,
    p.direction ? ['Hướng nhà', DIRECTION_LABEL[p.direction]] : null,
    p.lotFeature ? ['Đặc điểm', LOT_FEATURE_LABEL[p.lotFeature]] : null,
  ].filter(Boolean) as [string, string][]) : [];
  const attrs = p ? lot.concat(Object.entries(p.attributes).filter(([, v]) => v !== null && v !== '' && typeof v !== 'object').map(([k, v]) => [k, String(v)] as [string, string])).slice(0, 8) : [];

  return (
    <aside className={`pcard${shown ? ' in' : ''}`} role="dialog" aria-label="Thông tin sản phẩm">
      <button className="pcard-close" onClick={onClose} aria-label="Đóng">×</button>
      {error && <p className="pcard-pad muted">Không tải được thông tin sản phẩm (có thể đã ngừng công bố).</p>}
      {!p && !error && (
        <div className="pcard-pad">
          <div className="sk sk-title" /><div className="sk sk-line" /><div className="sk sk-img" /><div className="sk sk-line" />
        </div>
      )}
      {p && (
        <>
          <header className="pcard-pad pcard-head">
            <h2>{p.code}</h2>
            <SaleBadge status={p.saleStatus} />
          </header>
          <p className="pcard-sub">{[p.title, p.block && `Dãy ${p.block}`, p.projectName].filter(Boolean).join(' · ')}</p>

          {images.length > 0 && (
            <div className="pcard-photos">
              {images.map((m) => (
                <a key={m.id} href={m.url} target="_blank" rel="noreferrer" title={m.caption ?? undefined}>
                  <img src={m.thumbUrl ?? m.url} alt={m.caption ?? p.code} loading="lazy" />
                </a>
              ))}
            </div>
          )}

          <div className="pcard-pad pcard-body">
            <div className="chips">
              <span>{TRANSACTION_TYPE_LABEL[p.transactionType]}</span>
              {p.areaM2 !== null && <span>{fmtArea(p.areaM2)}</span>}
              <span>{PROPERTY_TYPE_LABEL[p.propertyType]}</span>
              {p.legalStatus && <span>{LEGAL_STATUS_LABEL[p.legalStatus]}</span>}
            </div>
            {attrs.length > 0 && (
              <dl className="pcard-attrs">
                {attrs.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{String(v)}</dd></div>)}
              </dl>
            )}
            {landmark && (
              <p className="small muted">📍 {landmark.name} ~{formatDistance(landmark.distanceM)} (đường chim bay)</p>
            )}

            <div className="pcard-price">{fmtPrice(p.price, p.transactionType)}</div>
            <p className="small muted">
              {[ppm2 ? `${formatPriceVnd(ppm2)}/m²` : null,
                p.publishedAt ? `Ngày đăng ${new Date(p.publishedAt).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}` : null,
                `👁 ${fmtViews(p.viewCount)}`,
              ].filter(Boolean).join(' · ')}
            </p>

            <div className="pcard-actions">
              <a className="btn primary" href={`/properties/${p.id}`}>Xem chi tiết</a>
              {phone && (
                <a className="btn contact" href={`tel:${phoneDigits(phone)}`} onClick={contact} title={`Gọi ${phoneShown(phone)}`}>
                  {showPhone ? `📞 ${phoneShown(phone)}` : 'Liên hệ'}
                </a>
              )}
              <button className="btn" onClick={share}>Chia sẻ</button>
            </div>
            {p.panoramas.length > 0 && onPanorama && (
              <button className="btn small pcard-360" onClick={() => onPanorama(p.panoramas[0].id)}>🌐 Xem ảnh 360 ({p.panoramas.length})</button>
            )}
            {note && <p className="small pcard-note">{note}</p>}

            {agent && <AgentBox agent={agent} onNote={setNote} />}
          </div>
        </>
      )}
    </aside>
  );
}
