'use client';

import { useState } from 'react';
import type { PropertyAgent } from '@/shared/types';

/** Hotline mặc định của website – dùng khi sản phẩm không có số liên hệ riêng */
export const DEFAULT_PHONE = process.env.NEXT_PUBLIC_CONTACT_PHONE || '';
export const phoneDigits = (raw: string) => raw.replace(/[^\d+]/g, '');
/** 0988221987 → 0988 221 987 (dễ đọc) */
export const phoneShown = (raw: string) => {
  const d = phoneDigits(raw);
  return /^0\d{9}$/.test(d) ? d.replace(/^(\d{4})(\d{3})(\d{3})$/, '$1 $2 $3') : raw;
};

/** Zalo: số điện thoại → https://zalo.me/<số>; đường dẫn zalo.me giữ nguyên. */
export const zaloHref = (z: string) => (/^https:\/\//.test(z) ? z : `https://zalo.me/${phoneDigits(z).replace(/^\+84/, '0')}`);

/**
 * Bấm số điện thoại: điện thoại thì gọi luôn (tel:); máy tính không có ứng dụng gọi → không mở hộp chọn ứng dụng
 * của Windows mà sao chép số và báo lại.
 */
export function callOrCopy(e: React.MouseEvent, num: string, onCopied: (msg: string) => void) {
  if (window.matchMedia('(pointer: coarse)').matches) return;
  e.preventDefault();
  navigator.clipboard?.writeText(phoneDigits(num)).then(() => onCopied(`Đã sao chép số ${phoneShown(num)}`), () => undefined);
}

/** Ô "Nhân viên tư vấn": ảnh chân dung, họ tên, số điện thoại của người đăng tin. */
export function AgentBox({ agent, onNote }: { agent: PropertyAgent; onNote: (msg: string) => void }) {
  return (
    <section className="pcard-agent" aria-label="Nhân viên tư vấn">
      {agent.avatarUrl
        ? <img className="pcard-agent-photo" src={agent.avatarUrl} alt={agent.name} />
        : <span className="pcard-agent-photo empty" aria-hidden>{initialOf(agent.name)}</span>}
      <div className="pcard-agent-info">
        <small>Nhân viên tư vấn</small>
        <b>{agent.name}</b>
        {agent.phone && (
          <a href={`tel:${phoneDigits(agent.phone)}`} title={`Gọi ${phoneShown(agent.phone)}`} onClick={(e) => callOrCopy(e, agent.phone!, onNote)}>
            📞 {phoneShown(agent.phone)}
          </a>
        )}
      </div>
    </section>
  );
}

/** Khối "Liên hệ" ở trang chi tiết sản phẩm: nút gọi (số nhân viên đăng tin → số riêng của tin → hotline) + nhân viên tư vấn. */
export function ContactPanel({ contactPhone, agent }: { contactPhone: string | null; agent: PropertyAgent | null }) {
  const [note, setNote] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const phone = agent?.phone || contactPhone || DEFAULT_PHONE;
  if (!phone && !agent) return null;
  return (
    <div className="pd-card pd-contact">
      <h2>Liên hệ</h2>
      {phone && (
        <a className="btn contact pd-call" href={`tel:${phoneDigits(phone)}`}
          onClick={(e) => callOrCopy(e, phone, (m) => { setShown(true); setNote(m); })}>
          📞 {shown ? phoneShown(phone) : `Gọi ngay ${phoneShown(phone)}`}
        </a>
      )}
      {agent && <AgentBox agent={agent} onNote={setNote} />}
      {note && <p className="small pcard-note">{note}</p>}
    </div>
  );
}

/** Chữ cái đại diện khi chưa có ảnh: chữ đầu của tên (từ cuối cùng bắt đầu bằng chữ cái): "Đỗ Thị Hồng" → "H". */
export function initialOf(name: string): string {
  const word = name.trim().split(/\s+/).filter((w) => /^\p{L}/u.test(w)).pop();
  return word ? word[0].toUpperCase() : '?';
}
