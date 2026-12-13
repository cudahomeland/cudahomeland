'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import type { ContactInfo } from '@/shared/types';
import { NewsTop } from '@/components/News';
import { SiteFooter } from '@/components/SiteFooter';
import { SocialLinksBar, useSiteSettings } from '@/components/Social';
import { callOrCopy, phoneDigits, phoneShown } from '@/components/AgentContact';
import { mapsEmbedSrc } from '@/lib/maps';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';

type Form = { fullName: string; phone: string; email: string; projectId: string; message: string; website: string };
const EMPTY: Form = { fullName: '', phone: '', email: '', projectId: '', message: '', website: '' };

export default function ContactPage() {
  return <Suspense fallback={null}><Contact /></Suspense>;
}

/** Zalo: số điện thoại → https://zalo.me/<số>; đường dẫn zalo.me giữ nguyên. */
const zaloHref = (z: string) => (/^https:\/\//.test(z) ? z : `https://zalo.me/${phoneDigits(z).replace(/^\+84/, '0')}`);

/** Trang Liên hệ: thông tin công ty (Quản trị → Cài đặt) + mẫu để lại thông tin nhận tư vấn. */
function Contact() {
  const search = useSearchParams();
  const settings = useSiteSettings();
  const info: ContactInfo | null = settings?.contact ?? null;
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [v, setV] = useState<Form>({ ...EMPTY, projectId: search.get('du-an') ?? '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    fetch(`${API}/projects`).then((r) => (r.ok ? r.json() : [])).then((ps: { id: string; name: string }[]) => setProjects(ps)).catch(() => undefined);
  }, []);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(null), 2500); return () => clearTimeout(t); }, [note]);

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    setV((x) => ({ ...x, [k]: e.target.value })); setError(null);
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (v.fullName.trim().length < 2) return setError('Vui lòng nhập họ tên.');
    if (!/^\+?[0-9]{8,15}$/.test(v.phone.replace(/[\s.\-()]/g, ''))) return setError('Vui lòng nhập số điện thoại đúng, VD: 0988 221 987.');
    setBusy(true); setError(null);
    try {
      const r = await fetch(`${API}/contact`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...v, projectId: v.projectId || null, email: v.email || null, message: v.message || null }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) throw new Error(Array.isArray(d?.message) ? d.message.join('; ') : d?.message || 'Không gửi được. Vui lòng thử lại.');
      setSent(v.fullName.trim());
      setV({ ...EMPTY });
    } catch (err) {
      setError((err as Error).message === 'Failed to fetch' ? 'Không kết nối được máy chủ. Vui lòng thử lại hoặc gọi hotline.' : (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const hasInfo = info && (['hotline', 'zalo', 'email', 'address', 'workingHours'] as const).some((k) => info[k]);
  const mapSrc = mapsEmbedSrc(info?.mapUrl);
  const directions = info?.mapUrl || (info?.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(info.address)}` : null);

  return (
    <div className="pd-shell">
      <NewsTop />
      <header className="ct-hero">
        <div className="ct-hero-inner">
          <h1>Liên hệ {info?.companyName || 'CUDA Home Land'}</h1>
          <p>Bạn cần tư vấn dự án, bảng giá hay pháp lý? Gọi ngay hotline hoặc để lại thông tin – chuyên viên sẽ gọi lại cho bạn sớm nhất.</p>
        </div>
      </header>

      <main className="ct-layout">
        <section className="ct-info" aria-label="Thông tin liên hệ">
          {info?.hotline && (
            <a className="ct-item ct-hotline" href={`tel:${phoneDigits(info.hotline)}`} onClick={(e) => callOrCopy(e, info.hotline!, setNote)}>
              <span className="ct-icon">📞</span>
              <span><small>Hotline tư vấn</small><b>{phoneShown(info.hotline)}</b></span>
            </a>
          )}
          {info?.zalo && (
            <a className="ct-item" href={zaloHref(info.zalo)} target="_blank" rel="noopener noreferrer">
              <span className="ct-icon zalo">Zalo</span>
              <span><small>Nhắn tin Zalo</small><b>{/^https:/.test(info.zalo) ? 'Mở Zalo' : phoneShown(info.zalo)}</b></span>
            </a>
          )}
          {info?.email && (
            <a className="ct-item" href={`mailto:${info.email}`}>
              <span className="ct-icon">✉️</span>
              <span><small>Email</small><b>{info.email}</b></span>
            </a>
          )}
          {info?.address && (
            <div className="ct-item">
              <span className="ct-icon">📍</span>
              <span>
                <small>Văn phòng</small><b>{info.address}</b>
                <a className="ct-map" href={directions!} target="_blank" rel="noopener noreferrer">Chỉ đường trên Google Maps ↗</a>
              </span>
            </div>
          )}
          {info?.workingHours && (
            <div className="ct-item">
              <span className="ct-icon">🕘</span>
              <span><small>Giờ làm việc</small><b>{info.workingHours}</b></span>
            </div>
          )}
          {settings && !hasInfo && (
            <div className="ct-item"><span className="ct-icon">💬</span><span><b>Để lại thông tin bên cạnh</b><small>Chúng tôi sẽ gọi lại cho bạn sớm nhất.</small></span></div>
          )}
          <div className="ct-follow">
            <SocialLinksBar />
          </div>
          {note && <p className="ct-note">{note}</p>}
        </section>

        <section className="ct-form-card">
          {sent ? (
            <div className="ct-sent">
              <div className="ct-sent-icon">✓</div>
              <h2>Cảm ơn {sent}!</h2>
              <p>Chúng tôi đã nhận được thông tin. Chuyên viên tư vấn sẽ liên hệ lại với bạn{info?.workingHours ? ` trong giờ làm việc (${info.workingHours})` : ' sớm nhất'}.</p>
              <button className="btn" onClick={() => setSent(null)}>Gửi yêu cầu khác</button>
            </div>
          ) : (
            <form onSubmit={submit} noValidate>
              <h2>Đăng ký nhận tư vấn</h2>
              <p className="muted small">Thông tin của bạn chỉ dùng để liên hệ tư vấn, không chia sẻ cho bên khác.</p>
              <div className="ct-row">
                <label><span>Họ và tên <span className="req">*</span></span>
                  <input value={v.fullName} onChange={set('fullName')} maxLength={100} autoComplete="name" placeholder="Nguyễn Văn A" />
                </label>
                <label><span>Số điện thoại <span className="req">*</span></span>
                  <input value={v.phone} onChange={set('phone')} maxLength={20} inputMode="tel" autoComplete="tel" placeholder="0988 221 987" />
                </label>
              </div>
              <div className="ct-row">
                <label>Email
                  <input value={v.email} onChange={set('email')} maxLength={200} type="email" autoComplete="email" placeholder="cudahomeland@gmail.com" />
                </label>
                <label>Dự án quan tâm
                  <select value={v.projectId} onChange={set('projectId')}>
                    <option value="">— Chưa chọn / tư vấn chung —</option>
                    {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
              </div>
              <label>Nội dung cần tư vấn
                <textarea value={v.message} onChange={set('message')} maxLength={2000} rows={5}
                  placeholder="VD: Tôi quan tâm căn hộ 2 phòng ngủ, muốn biết giá và thủ tục mua bán…" />
              </label>
              {/* Ô ẩn chống máy gửi rác – người dùng không nhìn thấy */}
              <div className="ct-hp" aria-hidden>
                <label>Website<input tabIndex={-1} autoComplete="off" value={v.website} onChange={set('website')} /></label>
              </div>
              {error && <p className="alert error">{error}</p>}
              <button className="btn primary ct-submit" disabled={busy}>{busy ? 'Đang gửi…' : 'Gửi thông tin'}</button>
            </form>
          )}
        </section>
        {mapSrc && (
          <section className="ct-mapbox" aria-label="Bản đồ vị trí văn phòng">
            <div className="ct-mapbox-head">
              <h2>Văn phòng {info?.companyName || 'CUDA Home Land'}</h2>
              {info?.address && <p>📍 {info.address}</p>}
            </div>
            <iframe src={mapSrc} title={`Bản đồ vị trí ${info?.companyName || 'CUDA Home Land'}`} referrerPolicy="no-referrer-when-downgrade" allowFullScreen />
            <a href={info!.mapUrl!} target="_blank" rel="noopener noreferrer">📍 Mở trên Google Maps · Chỉ đường ↗</a>
          </section>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
