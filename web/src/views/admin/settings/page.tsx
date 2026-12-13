'use client';

import { useEffect, useState } from 'react';
import { CONTACT_FIELDS, SOCIAL_NETWORKS, type ContactField, type SiteSettings, type SocialNetwork } from '@/shared/types';
import { api } from '@/lib/api';
import { SOCIAL_LABEL, SocialIcon } from '@/components/Social';

type Form = { social: Record<SocialNetwork, string>; contact: Record<ContactField, string> };
const EXAMPLE: Record<SocialNetwork, string> = {
  facebook: 'https://www.facebook.com/tentrang',
  tiktok: 'https://www.tiktok.com/@tenkenh',
  youtube: 'https://www.youtube.com/@tenkenh',
};
const CONTACT: Record<ContactField, { label: string; placeholder: string; max: number }> = {
  companyName: { label: 'Tên công ty', placeholder: 'VD: Công ty CP Bất động sản CUDA Home Land', max: 150 },
  hotline: { label: 'Hotline', placeholder: 'VD: 0988 221 987', max: 20 },
  zalo: { label: 'Zalo', placeholder: 'Số Zalo (VD: 0988 221 987) hoặc link https://zalo.me/…', max: 200 },
  email: { label: 'Email', placeholder: 'VD: lienhe@cudahomeland.vn', max: 200 },
  address: { label: 'Địa chỉ văn phòng', placeholder: 'VD: Số 1 đường ABC, xã Bình Minh, Hà Nội', max: 300 },
  workingHours: { label: 'Giờ làm việc', placeholder: 'VD: 8:00 – 17:30, Thứ 2 – Chủ nhật', max: 150 },
  mapUrl: { label: 'Bản đồ vị trí (Google Maps)', placeholder: 'Trong Google Maps bấm "Chia sẻ" → "Sao chép đường liên kết" rồi dán vào đây', max: 2000 },
};
const toForm = (s: SiteSettings): Form => ({
  social: Object.fromEntries(SOCIAL_NETWORKS.map((n) => [n, s.social[n] ?? ''])) as Form['social'],
  contact: Object.fromEntries(CONTACT_FIELDS.map((f) => [f, s.contact[f] ?? ''])) as Form['contact'],
});

/** Quản trị → Cài đặt: thông tin liên hệ (trang Liên hệ) và đường dẫn các kênh mạng xã hội. */
export default function SettingsPage() {
  const [v, setV] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    api<SiteSettings>('/admin/site-settings').then((s) => setV(toForm(s))).catch((e) => setError(e.message));
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!v) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const s = await api<SiteSettings>('/admin/site-settings', { method: 'PATCH', body: v });
      setV(toForm(s));
      setNotice('Đã lưu. Trang Liên hệ và các nút mạng xã hội đã được cập nhật.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const setSocial = (n: SocialNetwork, val: string) => { setV((x) => x && ({ ...x, social: { ...x.social, [n]: val } })); setNotice(null); };
  const setContact = (f: ContactField, val: string) => { setV((x) => x && ({ ...x, contact: { ...x.contact, [f]: val } })); setNotice(null); };

  return (
    <div className="card narrow" style={{ maxWidth: 680 }}>
      <h1>Cài đặt</h1>
      {error && <p className="alert error">{error}</p>}
      {notice && <p className="alert ok">{notice}</p>}
      {v && (
        <form onSubmit={save} className="social-form">
          <h2 style={{ fontSize: 17, margin: '4px 0 0' }}>Thông tin liên hệ</h2>
          <p className="muted small" style={{ margin: 0 }}>
            Hiện ở trang <a href="/lien-he" target="_blank" rel="noopener">Liên hệ ↗</a>. Ô nào để trống thì không hiện.
          </p>
          {CONTACT_FIELDS.map((f) => (
            <label key={f}>
              {CONTACT[f].label}
              <input type={f === 'email' ? 'email' : 'text'} inputMode={f === 'hotline' ? 'tel' : undefined} value={v.contact[f]}
                placeholder={CONTACT[f].placeholder} maxLength={CONTACT[f].max} onChange={(e) => setContact(f, e.target.value)} />
            </label>
          ))}

          <h2 style={{ fontSize: 17, margin: '14px 0 0' }}>Kênh mạng xã hội</h2>
          <p className="muted small" style={{ margin: 0 }}>
            Dán đường dẫn trang của bạn. Nút của kênh hiện ở đầu trang Bản đồ, Tin tức, Kho tài liệu và Liên hệ; để trống thì nút đó không hiện.
          </p>
          {SOCIAL_NETWORKS.map((n) => (
            <label key={n}>
              <span className="social-label"><span className={`social-btn ${n}`}><SocialIcon net={n} size={16} /></span>{SOCIAL_LABEL[n]}</span>
              <input type="text" inputMode="url" value={v.social[n]} placeholder={EXAMPLE[n]} maxLength={500} onChange={(e) => setSocial(n, e.target.value)} />
              {v.social[n].trim() && <a href={/^https?:\/\//i.test(v.social[n].trim()) ? v.social[n].trim() : `https://${v.social[n].trim()}`} target="_blank" rel="noopener noreferrer" className="small">Mở thử ↗</a>}
            </label>
          ))}
          <div><button className="btn primary" disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu'}</button></div>
        </form>
      )}
    </div>
  );
}
