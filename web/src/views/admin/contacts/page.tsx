'use client';

import { useCallback, useEffect, useState } from 'react';
import { CONTACT_STATUS_LABEL, type ContactMessage, type ContactPage, type ContactStatus } from '@/shared/types';
import { api } from '@/lib/api';
import { qs } from '@/lib/property';
import { phoneDigits, phoneShown } from '@/components/AgentContact';
import { useCan } from '../auth-context';

const PAGE = 30;
const fmt = (iso: string) => new Date(iso).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });

/** Hộp thư Liên hệ: khách để lại thông tin ở trang /lien-he. */
export default function AdminContactsPage() {
  const can = useCan('contacts.manage');
  const [status, setStatus] = useState<'' | ContactStatus>('');
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<ContactPage | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<ContactPage>(`/admin/contacts${qs({ status, q, limit: PAGE, offset })}`));
      setError(null);
    } catch (e) { setError((e as Error).message); }
  }, [status, q, offset]);
  useEffect(() => {
    const t = setTimeout(load, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, q]);

  const patch = async (m: ContactMessage, body: { status?: ContactStatus; note?: string | null }) => {
    try {
      const u = await api<ContactMessage>(`/admin/contacts/${m.id}`, { method: 'PATCH', body });
      setData((d) => d && ({
        ...d, items: d.items.map((x) => (x.id === u.id ? u : x)),
        newCount: d.newCount + (m.status === 'new' && u.status !== 'new' ? -1 : m.status !== 'new' && u.status === 'new' ? 1 : 0),
      }));
    } catch (e) { setError((e as Error).message); }
  };

  if (!can) return <p className="alert error">Tài khoản của bạn không có quyền xem mục Liên hệ.</p>;
  const items = data?.items ?? [];

  return (
    <div className="props-admin">
      <div className="page-head">
        <h1>Liên hệ {data && data.newCount > 0 && <span className="badge s-draft" style={{ fontSize: 14, verticalAlign: 'middle' }}>{data.newCount} chưa xử lý</span>}</h1>
        <div className="row"><a className="btn ghost" href="/lien-he" target="_blank" rel="noopener">Xem trang Liên hệ ↗</a></div>
      </div>

      <section className="card">
        <div className="prop-filters news">
          <input placeholder="Tìm theo tên, số điện thoại, email, nội dung…" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} aria-label="Tìm kiếm" />
          <select value={status} onChange={(e) => { setStatus(e.target.value as ContactStatus | ''); setOffset(0); }} aria-label="Trạng thái">
            <option value="">Chưa xử lý + Đã liên hệ lại</option>
            <option value="new">Chưa xử lý</option>
            <option value="done">Đã liên hệ lại</option>
            <option value="spam">Rác</option>
          </select>
        </div>
        {error && <p className="alert error">{error}</p>}

        {!data ? <p className="muted">Đang tải…</p> : items.length === 0 ? (
          <p className="muted">Chưa có liên hệ nào{q || status ? ' phù hợp bộ lọc' : '. Khi khách gửi thông tin ở trang Liên hệ, tin nhắn sẽ hiện ở đây'}.</p>
        ) : (
          <div className="ct-admin-list">
            {items.map((m) => (
              <article key={m.id} className={`ct-msg s-${m.status}${open === m.id ? ' open' : ''}`}>
                <button type="button" className="ct-msg-head" onClick={() => setOpen(open === m.id ? null : m.id)} aria-expanded={open === m.id}>
                  <span className={`badge s-${m.status === 'new' ? 'draft' : m.status === 'done' ? 'published' : 'archived'}`}>{CONTACT_STATUS_LABEL[m.status]}</span>
                  <b>{m.fullName}</b>
                  <span className="ct-msg-phone">{phoneShown(m.phone)}</span>
                  {m.projectName && <span className="news-tag">{m.projectName}</span>}
                  <span className="ct-msg-snippet muted">{m.message ?? ''}</span>
                  <small className="muted ct-msg-time">{fmt(m.createdAt)}</small>
                </button>
                {open === m.id && <ContactDetail m={m} onPatch={(b) => patch(m, b)} />}
              </article>
            ))}
          </div>
        )}
        {data && data.total > PAGE && (
          <div className="pager">
            <button className="btn small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>← Trước</button>
            <span>{offset + 1}–{Math.min(offset + PAGE, data.total)} / {data.total}</span>
            <button className="btn small" disabled={offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>Sau →</button>
          </div>
        )}
      </section>
    </div>
  );
}

/** Nội dung gửi đi khi chia sẻ một tin liên hệ (không kèm ghi chú nội bộ). */
function contactShareText(m: ContactMessage): string {
  return [
    `Khách liên hệ: ${m.fullName}`,
    `SĐT: ${phoneShown(m.phone)}`,
    m.email ? `Email: ${m.email}` : '',
    `Dự án quan tâm: ${m.projectName ?? 'Tư vấn chung'}`,
    m.message ? `Nội dung: ${m.message}` : '',
    `Gửi lúc: ${fmt(m.createdAt)}`,
  ].filter(Boolean).join('\n');
}

/** Chia sẻ tin liên hệ: điện thoại / trình duyệt có bảng chia sẻ → mở bảng đó (Zalo, Messenger…); luôn có nút sao chép. */
function ShareContact({ m }: { m: ContactMessage }) {
  const [canShare, setCanShare] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => setCanShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function'), []);
  const text = contactShareText(m);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); } catch {
      const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove();
    }
    setCopied(true); setTimeout(() => setCopied(false), 2000);
  };
  const share = async () => {
    try { await navigator.share({ title: `Liên hệ: ${m.fullName}`, text }); } catch (e) { if ((e as Error).name !== 'AbortError') await copy(); }
  };
  return (
    <>
      {canShare && <button type="button" className="btn small" onClick={share}>📤 Chia sẻ</button>}
      <button type="button" className="btn small" onClick={copy} aria-live="polite">{copied ? '✓ Đã sao chép' : '📋 Sao chép thông tin'}</button>
    </>
  );
}

function ContactDetail({ m, onPatch }: { m: ContactMessage; onPatch: (b: { status?: ContactStatus; note?: string | null }) => Promise<void> }) {
  const [note, setNote] = useState(m.note ?? '');
  const [saving, setSaving] = useState(false);
  const zalo = `https://zalo.me/${phoneDigits(m.phone).replace(/^\+84/, '0')}`;
  const run = async (b: { status?: ContactStatus; note?: string | null }) => { setSaving(true); await onPatch(b); setSaving(false); };
  return (
    <div className="ct-msg-body">
      <dl>
        <dt>Số điện thoại</dt>
        <dd>
          <b>{phoneShown(m.phone)}</b>{' '}
          <a href={`tel:${phoneDigits(m.phone)}`}>📞 Gọi</a> · <a href={zalo} target="_blank" rel="noopener noreferrer">Zalo</a> ·{' '}
          <button type="button" className="link" onClick={() => navigator.clipboard?.writeText(phoneDigits(m.phone))}>Sao chép</button>
        </dd>
        {m.email && <><dt>Email</dt><dd><a href={`mailto:${m.email}`}>{m.email}</a></dd></>}
        <dt>Dự án quan tâm</dt><dd>{m.projectName ?? <span className="muted">Tư vấn chung</span>}</dd>
        <dt>Gửi lúc</dt><dd>{fmt(m.createdAt)}</dd>
        {m.handledAt && <><dt>Xử lý</dt><dd>{m.handledByName ?? '—'} · {fmt(m.handledAt)}</dd></>}
      </dl>
      <div className="ct-msg-text">{m.message ?? <span className="muted">(Khách không ghi nội dung)</span>}</div>
      <label className="ct-msg-note">Ghi chú nội bộ (khách không thấy)
        <textarea rows={2} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} placeholder="VD: Đã gọi, hẹn xem nhà thứ 7…" />
      </label>
      <div className="row">
        <ShareContact m={m} />
        {note !== (m.note ?? '') && <button className="btn small" disabled={saving} onClick={() => run({ note: note || null })}>Lưu ghi chú</button>}
        {m.status !== 'done' && <button className="btn small primary" disabled={saving} onClick={() => run({ status: 'done', ...(note !== (m.note ?? '') ? { note: note || null } : {}) })}>✓ Đã liên hệ lại</button>}
        {m.status !== 'new' && <button className="btn small" disabled={saving} onClick={() => run({ status: 'new' })}>Đánh dấu chưa xử lý</button>}
        {m.status !== 'spam' && <button className="btn small ghost" disabled={saving} onClick={() => run({ status: 'spam' })}>Chuyển vào Rác</button>}
      </div>
    </div>
  );
}
