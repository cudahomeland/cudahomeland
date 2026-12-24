'use client';

import { useEffect, useState } from 'react';
import { callOrCopy, DEFAULT_PHONE, phoneDigits, phoneShown, zaloHref } from '@/components/AgentContact';
import { useSiteSettings } from '@/components/Social';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';

/**
 * Ô "Nhận tư vấn" ở cột bên bài viết: nút Gọi hotline, Nhắn Zalo (Quản trị → Cài đặt) + mẫu ngắn để lại họ tên, SĐT.
 * Dự án điền sẵn theo bài đang đọc; thông tin gửi về mục Liên hệ trong trang quản trị (như mẫu ở trang Liên hệ).
 */
export function ConsultCard({ projects, articleTitle, message, title = 'Nhận tư vấn miễn phí', lead = 'Để lại SĐT nhận bảng giá / thông tin dự án' }: {
  projects: { id: string; name: string }[]; articleTitle: string;
  /** Lời nhắn gửi kèm (mặc định: “Nhận bảng giá / thông tin dự án – từ bài viết: …”) */
  message?: string; title?: string; lead?: string;
}) {
  const contact = useSiteSettings()?.contact;
  const hotline = contact?.hotline || DEFAULT_PHONE;
  const zalo = contact?.zalo || hotline;
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [website, setWebsite] = useState(''); // ô ẩn chống máy gửi rác
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => setProjectId(projects[0]?.id ?? ''), [projects]);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(null), 2500); return () => clearTimeout(t); }, [note]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (fullName.trim().length < 2) return setError('Vui lòng nhập họ tên.');
    if (!/^\+?[0-9]{8,15}$/.test(phone.replace(/[\s.\-()]/g, ''))) return setError('Vui lòng nhập số điện thoại đúng, VD: 0988 221 987.');
    setBusy(true); setError(null);
    try {
      const r = await fetch(`${API}/contact`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName, phone, website, email: null, projectId: projectId || null,
          message: (message ?? `Nhận bảng giá / thông tin dự án – từ bài viết: ${articleTitle}`).slice(0, 2000),
        }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) throw new Error(Array.isArray(d?.message) ? d.message.join('; ') : d?.message || 'Không gửi được. Vui lòng thử lại.');
      setSent(fullName.trim());
      setFullName(''); setPhone('');
    } catch (err) {
      setError((err as Error).message === 'Failed to fetch' ? 'Không kết nối được máy chủ. Vui lòng thử lại hoặc gọi hotline.' : (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="art-card art-consult" aria-labelledby="consult-title">
      <h3 id="consult-title">{title}</h3>
      {hotline && (
        <div className="consult-actions">
          <a className="consult-call" href={`tel:${phoneDigits(hotline)}`} onClick={(e) => callOrCopy(e, hotline, setNote)}>
            <span aria-hidden>📞</span> Gọi {phoneShown(hotline)}
          </a>
          <a className="consult-zalo" href={zaloHref(zalo)} target="_blank" rel="noopener noreferrer">
            <span aria-hidden>💬</span> Nhắn Zalo
          </a>
        </div>
      )}
      {note && <p className="consult-note" role="status">{note}</p>}
      {sent ? (
        <div className="consult-done" role="status">
          <b>✓ Đã gửi, cảm ơn {sent}!</b>
          <span>Chuyên viên CUDA Home Land sẽ gọi lại cho bạn sớm nhất.</span>
          <button type="button" className="link" onClick={() => setSent(null)}>Gửi thông tin khác</button>
        </div>
      ) : (
        <form className="consult-form" onSubmit={submit} noValidate>
          <p className="consult-lead">{lead}</p>
          {projects.length > 1 && (
            <select aria-label="Dự án quan tâm" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          )}
          {projects.length === 1 && <span className="consult-project">🏙 {projects[0].name}</span>}
          <input aria-label="Họ và tên" placeholder="Họ và tên" autoComplete="name" value={fullName} maxLength={100}
            onChange={(e) => { setFullName(e.target.value); setError(null); }} />
          <input aria-label="Số điện thoại" placeholder="Số điện thoại" type="tel" inputMode="tel" autoComplete="tel" value={phone} maxLength={20}
            onChange={(e) => { setPhone(e.target.value); setError(null); }} />
          <div className="ct-hp" aria-hidden><label>Website<input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} /></label></div>
          {error && <p className="consult-error" role="alert">{error}</p>}
          <button className="btn primary" disabled={busy}>{busy ? 'Đang gửi…' : 'Nhận thông tin'}</button>
          <small className="muted">Thông tin chỉ dùng để liên hệ tư vấn.</small>
        </form>
      )}
    </section>
  );
}
