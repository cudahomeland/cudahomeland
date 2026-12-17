'use client';

import { FormEvent, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AdminUser } from '@/shared/types';
import { api } from '@/lib/api';
import PasswordInput from '@/components/PasswordInput';

/** Hộp thoại giữa màn hình (Esc hoặc Hủy để đóng). */
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="dialog" aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}

/** Người đang đăng nhập tự đổi mật khẩu của mình. */
export function OwnPasswordDialog({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await api('/auth/password', { method: 'POST', body: { currentPassword: current, newPassword: next } });
      setDone(true);
    } catch (err) { setError((err as Error).message); }
    setBusy(false);
  }

  return (
    <Dialog title="Đổi mật khẩu của tôi" onClose={onClose}>
      {done ? (
        <form onSubmit={(e) => { e.preventDefault(); onClose(); }}>
          <p className="alert ok" role="status">Đã đổi mật khẩu. Các thiết bị khác đã bị đăng xuất.</p>
          <div className="row"><button className="btn primary">Đóng</button></div>
        </form>
      ) : (
        <form onSubmit={submit}>
          <label>Mật khẩu hiện tại
            <PasswordInput autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
          </label>
          <label>Mật khẩu mới (từ 10 ký tự)
            <PasswordInput autoComplete="new-password" required minLength={10} maxLength={200} value={next} onChange={(e) => setNext(e.target.value)} />
          </label>
          {error && <p className="alert error">{error}</p>}
          <div className="row">
            <button className="btn primary" disabled={busy}>{busy ? 'Đang lưu…' : 'Đổi mật khẩu'}</button>
            <button type="button" className="btn ghost" onClick={onClose}>Hủy</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/** Super Admin đặt mật khẩu mới cho người khác (không cần mật khẩu cũ). */
export function ResetPasswordDialog({ user, onClose, onDone }: { user: AdminUser; onClose: () => void; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await api(`/admin/users/${user.id}`, { method: 'PATCH', body: { password } });
      onDone();
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }

  return (
    <Dialog title="Đổi mật khẩu người dùng" onClose={onClose}>
      <form onSubmit={submit}>
        <p><b>{user.fullName}</b> ({user.email})</p>
        <label>Mật khẩu mới (từ 10 ký tự)
          <PasswordInput autoComplete="new-password" required minLength={10} maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <p className="muted">Người này sẽ bị đăng xuất khỏi mọi thiết bị và phải đăng nhập bằng mật khẩu mới.</p>
        {error && <p className="alert error">{error}</p>}
        <div className="row">
          <button className="btn primary" disabled={busy}>{busy ? 'Đang lưu…' : 'Đổi mật khẩu'}</button>
          <button type="button" className="btn ghost" onClick={onClose}>Hủy</button>
        </div>
      </form>
    </Dialog>
  );
}
