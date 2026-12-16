'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import { projectHref, type PropertyDetail } from '@/shared/types';
import { baseStyle } from '@/lib/imagery';
import {
  DIRECTION_LABEL, fmtArea, fmtPrice, fmtRoadWidth, geometryBBox, LOT_FEATURE_LABEL, LEGAL_STATUS_LABEL, PROPERTY_TYPE_LABEL, recordView, SALE_STATUS_COLOR, SaleBadge, TRANSACTION_TYPE_LABEL,
} from '@/lib/property';
import { formatBytes } from '@/lib/api';
import { ContactPanel } from '@/components/AgentContact';
import { youtubeVideo } from '@/lib/markdown';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';

export default function PublicPropertyPage() {
  const { id } = useParams<{ id: string }>();
  const [p, setP] = useState<PropertyDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [photo, setPhoto] = useState(0);

  useEffect(() => {
    fetch(`${API}/properties/${encodeURIComponent(id)}`)
      .then((r) => {
        if (r.status === 404) { setMissing(true); return null; }
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })
      .then((d) => { if (d) { setP(d); recordView(d.id).then((n) => { if (n !== null) setP((c) => (c ? { ...c, viewCount: n } : c)); }); document.title = `${d.code}${d.title ? ` – ${d.title}` : ''} · ${d.projectName}`; } })
      .catch(() => setError('Không tải được thông tin sản phẩm. Vui lòng thử lại.'));
  }, [id]);

  if (missing) {
    return (
      <div className="pd-shell"><div className="pd-card">
        <h1>Không tìm thấy sản phẩm</h1>
        <p className="muted">Sản phẩm không tồn tại hoặc chưa được công bố.</p>
        <Link href="/">← Về bản đồ</Link>
      </div></div>
    );
  }
  if (error) return <div className="pd-shell"><p className="notice">{error}</p></div>;
  if (!p) return <div className="pd-shell"><p className="muted">Đang tải…</p></div>;

  const images = p.media.filter((m) => m.kind === 'image');
  const docs = p.media.filter((m) => m.kind === 'document');
  const cur = images[Math.min(photo, images.length - 1)];
  const rent = p.transactionType === 'rent';
  const attrs = Object.entries(p.attributes ?? {}).filter(([, v]) => v !== null && v !== '');

  return (
    <div className="pd-shell">
      <header className="pd-top">
        <Link href="/" className="logo" title="Về trang chủ"><img src="/logo.png" alt="CUDA Home Land" width={161} height={40} /></Link>
        <Link href={projectHref({ id: p.projectId, name: p.projectName }, { property: p.id })}>← Xem trên bản đồ</Link>
      </header>
      <main className="pd-main">
        <div className="pd-head">
          <div>
            <p className="muted small" style={{ margin: 0 }}>{p.projectName}{p.block ? ` · Khu ${p.block}` : ''}{p.parcelCode ? ` · Lô ${p.parcelCode}` : ''}</p>
            <h1>{p.title ? `${p.title}` : p.code} {p.title && <span className="muted">({p.code})</span>}</h1>
            <SaleBadge status={p.saleStatus} />
          </div>
          <div className="pd-price">
            <span>{fmtPrice(p.price, p.transactionType)}</span>
            {p.price !== null && p.areaM2 && !rent && <small>≈ {(p.price / p.areaM2 / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} triệu/m²</small>}
          </div>
        </div>

        <div className="pd-grid">
          <section>
            {cur ? <Gallery images={images} index={Math.min(photo, images.length - 1)} onChange={setPhoto} alt={p.code} />
              : <div className="pd-gallery empty">Chưa có ảnh</div>}
            {p.description && (
              <div className="pd-card">
                <h2>Mô tả</h2>
                <p style={{ whiteSpace: 'pre-line' }}>{p.description}</p>
              </div>
            )}
          </section>
          <aside>
            <div className="pd-card">
              <h2>Thông tin</h2>
              <dl className="pd-info">
                <dt>Mã sản phẩm</dt><dd>{p.code}</dd>
                {p.publishedAt && <><dt>Ngày đăng</dt><dd>{new Date(p.publishedAt).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' })}</dd></>}
                <dt>Lượt xem</dt><dd>{p.viewCount.toLocaleString('vi-VN')}</dd>
                <dt>Loại</dt><dd>{PROPERTY_TYPE_LABEL[p.propertyType]}</dd>
                <dt>Hình thức</dt><dd>{TRANSACTION_TYPE_LABEL[p.transactionType]}</dd>
                <dt>Diện tích</dt><dd>{fmtArea(p.areaM2)}</dd>
                <dt>Giá</dt><dd>{fmtPrice(p.price, p.transactionType)}</dd>
                {p.roadWidthM !== null && <><dt>Đường rộng</dt><dd>{fmtRoadWidth(p.roadWidthM)}</dd></>}
                {p.direction && <><dt>Hướng nhà</dt><dd>{DIRECTION_LABEL[p.direction]}</dd></>}
                {p.lotFeature && <><dt>Đặc điểm</dt><dd>{LOT_FEATURE_LABEL[p.lotFeature]}</dd></>}
                <dt>Pháp lý</dt><dd>{p.legalStatus ? LEGAL_STATUS_LABEL[p.legalStatus] : '—'}</dd>
                {attrs.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{String(v)}</dd></Fragment>)}
              </dl>
            </div>
            <ContactPanel contactPhone={p.contactPhone} agent={p.agent} />
            <PropertyVideo url={p.videoUrl} />
            {p.panoramas.length > 0 && (
              <div className="pd-card">
                <h2>Ảnh 360</h2>
                <div className="pd-panos">
                  {p.panoramas.map((x) => (
                    <Link key={x.id} href={projectHref({ id: p.projectId, name: p.projectName }, { pano: x.id })}>
                      <img src={x.thumbUrl} alt="" loading="lazy" />
                      <span>{x.title}</span>
                    </Link>
                  ))}
                </div>
              </div>
            )}
            <div className="pd-card">
              <h2>Vị trí</h2>
              <MiniMap p={p} />
            </div>
            {docs.length > 0 && (
              <div className="pd-card">
                <h2>Tài liệu</h2>
                <ul className="pd-docs">
                  {docs.map((d) => (
                    <li key={d.id}><a href={d.url} target="_blank" rel="noreferrer">📄 {d.caption ?? d.originalName}</a> <small className="muted">{formatBytes(d.sizeBytes)}</small></li>
                  ))}
                </ul>
              </div>
            )}
            <p className="muted small">Thông tin mang tính tham khảo; giá và tình trạng có thể thay đổi. Vui lòng liên hệ chủ đầu tư/đơn vị phân phối để xác nhận.</p>
          </aside>
        </div>
      </main>
    </div>
  );
}

type Media = PropertyDetail['media'][number];

/** Khung xem ảnh: nút ‹ › hai bên, phím mũi tên ← →, vuốt trái/phải trên điện thoại, số thứ tự ảnh, dải ảnh nhỏ bên dưới. */
function Gallery({ images, index, onChange, alt }: { images: Media[]; index: number; onChange: (i: number) => void; alt: string }) {
  const n = images.length;
  const cur = images[index];
  const go = useCallback((d: number) => onChange((index + d + n) % n), [index, n, onChange]);
  const thumbs = useRef<HTMLDivElement>(null);
  const touchX = useRef<number | null>(null);

  // Phím mũi tên (bỏ qua khi đang gõ trong ô nhập)
  useEffect(() => {
    if (n < 2) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]')) return;
      if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, n]);

  // Ảnh nhỏ đang chọn luôn nằm trong tầm nhìn của dải ảnh
  useEffect(() => {
    const el = thumbs.current?.children[index] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }, [index]);

  // Tải trước ảnh kế tiếp / trước đó để bấm chuyển không phải chờ
  useEffect(() => {
    if (n < 2) return;
    [images[(index + 1) % n], images[(index - 1 + n) % n]].forEach((m) => { new Image().src = m.url; });
  }, [images, index, n]);

  return (
    <div className="pd-gallery">
      <div className="pd-stage"
        onTouchStart={(e) => { touchX.current = e.touches[0].clientX; }}
        onTouchEnd={(e) => {
          if (touchX.current === null) return;
          const dx = e.changedTouches[0].clientX - touchX.current;
          touchX.current = null;
          if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1);
        }}>
        <img key={cur.id} src={cur.url} alt={cur.caption ?? alt} />
        {n > 1 && (
          <>
            <button type="button" className="pd-nav prev" onClick={() => go(-1)} aria-label="Ảnh trước" title="Ảnh trước (←)">‹</button>
            <button type="button" className="pd-nav next" onClick={() => go(1)} aria-label="Ảnh sau" title="Ảnh sau (→)">›</button>
            <span className="pd-count">{index + 1} / {n}</span>
          </>
        )}
      </div>
      {cur.caption && <p className="caption">{cur.caption}</p>}
      {n > 1 && (
        <div className="thumbs" ref={thumbs}>
          {images.map((m, i) => (
            <button key={m.id} className={i === index ? 'active' : ''} onClick={() => onChange(i)} aria-label={`Ảnh ${i + 1}`}>
              <img src={m.thumbUrl ?? m.url} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function MiniMap({ p }: { p: PropertyDetail }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const m = new maplibregl.Map({
      container: ref.current!, style: baseStyle('satellite'), center: p.location, zoom: 17.5, attributionControl: { compact: true },
    });
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    m.on('load', () => {
      const color = SALE_STATUS_COLOR[p.saleStatus];
      if (p.shape) {
        m.addSource('shape', { type: 'geojson', data: { type: 'Feature', geometry: p.shape as never, properties: {} } });
        m.addLayer({ id: 'shape-fill', type: 'fill', source: 'shape', paint: { 'fill-color': color, 'fill-opacity': 0.4 } });
        m.addLayer({ id: 'shape-line', type: 'line', source: 'shape', paint: { 'line-color': '#facc15', 'line-width': 2.5 } });
        const b = geometryBBox(p.shape);
        if (b) m.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 60, maxZoom: 19, duration: 0 });
      }
      new maplibregl.Marker({ color }).setLngLat(p.location).addTo(m);
    });
    return () => m.remove();
  }, [p]);
  return <div ref={ref} className="pd-map" />;
}

/** Khung xem video YouTube của sản phẩm (giữa "Liên hệ" và "Vị trí"); link không phải YouTube → không hiện. */
function PropertyVideo({ url }: { url?: string | null }) {
  const vid = url ? youtubeVideo(url) : null;
  if (!vid) return null;
  const src = `https://www.youtube-nocookie.com/embed/${vid.id}?rel=0${vid.start ? `&start=${vid.start}` : ''}`;
  return (
    <div className="pd-card pd-video">
      <h2>Video</h2>
      <div className={`md-video${vid.short ? ' short' : ''}`}>
        <div className="md-video-frame">
          <iframe src={src} title="Video sản phẩm" loading="lazy" allowFullScreen
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            referrerPolicy="strict-origin-when-cross-origin" />
        </div>
      </div>
    </div>
  );
}
