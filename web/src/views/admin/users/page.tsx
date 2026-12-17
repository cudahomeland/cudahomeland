'use client';

import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import type { AdminProject, AdminUser, Role } from '@/shared/types';
import { ROLES } from '@/shared/types';
import { api, ROLE_LABEL, upload } from '@/lib/api';
import { useAuth, useCan } from '../auth-context';
import { initialOf } from '@/components/AgentContact';
import PasswordInput from '@/components/PasswordInput';
import { Dialog, OwnPasswordDialog, ResetPasswordDialog } from '../password-dialogs';

export default function UsersPage() {
  const me = useAuth();
  const canManage = useCan('user.manage');
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [projects, setProjects] = useState<AdminProject[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [passwordOf, setPasswordOf] = useState<AdminUser | null>(null);
  const [deleting, setDeleting] = useState<AdminUser | null>(null);

  const load = useCallback(() => {
    api<AdminUser[]>('/admin/users').then(setUsers).catch((e) => setError(e.message));
    // Dự án + danh mục Quy hoạch (cấp quyền cho nhân viên GIS/Quản trị cập nhật bản đồ quy hoạch)
    Promise.all([api<AdminProject[]>('/admin/projects'), api<AdminProject[]>('/admin/projects?kind=planning')])
      .then(([a, b]) => setProjects([...a, ...b])).catch(() => undefined);
  }, []);
  useEffect(() => { if (canManage) load(); }, [canManage, load]);

  if (!canManage) return <p className="alert error">Chỉ Super Admin được quản lý người dùng.</p>;

  const projectName = (id: string) => projects.find((p) => p.id === id)?.code ?? id.slice(0, 8);

  return (
    <>
      <div className="page-head"><h1>Người dùng</h1></div>
      {error && <p className="alert error">{error}</p>}
      {notice && <p className="alert ok" role="status">{notice}</p>}
      <CreateUser onCreated={load} />
      {users && (
        <table className="table users">
          <thead><tr><th>Ảnh</th><th>Email</th><th>Họ tên / SĐT</th><th>Vai trò</th><th>Dự án được cấp</th><th>Trạng thái</th><th></th></tr></thead>
          <tbody>
            {users.map((u) => (
              editing === u.id
                ? <EditUser key={u.id} user={u} projects={projects} isSelf={u.id === me.id} onDone={() => { setEditing(null); load(); }} />
                : (
                  <tr key={u.id}>
                    <td><Avatar url={u.avatarUrl} name={u.fullName} /></td>
                    <td>{u.email}</td>
                    <td>{u.fullName}{u.phone && <div className="muted small">📞 {u.phone}</div>}</td>
                    <td>{ROLE_LABEL[u.role]}</td>
                    <td>{u.role === 'SUPER_ADMIN' ? <i className="muted">Toàn hệ thống</i> : u.projectIds.map(projectName).join(', ') || '—'}</td>
                    <td>{u.isActive ? <span className="badge s-published">Hoạt động</span> : <span className="badge s-archived">Đã khóa</span>}</td>
                    <td>
                      <div className="user-actions">
                        <button className="btn small" onClick={() => { setNotice(null); setEditing(u.id); }}>Sửa</button>
                        <button className="btn small" onClick={() => { setNotice(null); setPasswordOf(u); }}>Đổi mật khẩu</button>
                        {u.id !== me.id && <button className="btn small danger" onClick={() => { setNotice(null); setDeleting(u); }}>Xóa</button>}
                      </div>
                    </td>
                  </tr>
                )
            ))}
          </tbody>
        </table>
      )}
      {passwordOf && (passwordOf.id === me.id
        ? <OwnPasswordDialog onClose={() => setPasswordOf(null)} />
        : <ResetPasswordDialog user={passwordOf} onClose={() => setPasswordOf(null)}
            onDone={() => { setNotice(`Đã đổi mật khẩu cho ${passwordOf.fullName} (${passwordOf.email}). Người này phải đăng nhập lại bằng mật khẩu mới.`); setPasswordOf(null); }} />)}
      {deleting && users && (
        <DeleteUserDialog user={deleting} users={users} meId={me.id} onClose={() => setDeleting(null)}
          onDone={(msg) => { setNotice(msg); setDeleting(null); load(); }} />
      )}
    </>
  );
}

/** Xóa hẳn người dùng. Tin đăng được giữ lại: còn tin thì phải chọn người nhận. */
function DeleteUserDialog({ user, users, meId, onClose, onDone }: { user: AdminUser; users: AdminUser[]; meId: string; onClose: () => void; onDone: (msg: string) => void }) {
  const receivers = users.filter((u) => u.id !== user.id && u.isActive && u.role !== 'CUSTOMER');
  const [to, setTo] = useState(meId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const n = user.propertyCount;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await api(`/admin/users/${user.id}${n > 0 ? `?transferTo=${to}` : ''}`, { method: 'DELETE' });
      const receiver = receivers.find((u) => u.id === to);
      onDone(`Đã xóa người dùng ${user.fullName} (${user.email}).${n > 0 && receiver ? ` Đã chuyển ${n} tin đăng cho ${receiver.fullName}.` : ''}`);
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }

  return (
    <Dialog title="Xóa người dùng" onClose={onClose}>
      <form onSubmit={submit}>
        <p>Xóa hẳn <b>{user.fullName}</b> ({user.email})? Người này sẽ không đăng nhập được nữa. Không thể hoàn tác.</p>
        {n > 0 && (
          <label>Chuyển {n} tin đăng của người này cho
            <select value={to} onChange={(e) => setTo(e.target.value)}>
              {receivers.map((u) => <option key={u.id} value={u.id}>{u.fullName} – {ROLE_LABEL[u.role]}</option>)}
            </select>
            <span className="muted small">Tin vẫn hiện trên website. Người nhận thành “Nhân viên tư vấn” của các tin này.</span>
          </label>
        )}
        {error && <p className="alert error">{error}</p>}
        <div className="row">
          <button className="btn danger" disabled={busy}>{busy ? 'Đang xóa…' : 'Xóa người dùng'}</button>
          <button type="button" className="btn ghost" onClick={onClose}>Hủy</button>
        </div>
      </form>
    </Dialog>
  );
}

function CreateUser({ onCreated }: { onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const empty = { email: '', fullName: '', phone: '', role: 'SALES' as Role, password: '' };
  const [v, setV] = useState(empty);
  const [photo, setPhoto] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const u = await api<AdminUser>('/admin/users', { method: 'POST', body: { ...v, phone: v.phone.trim() || null } });
      if (photo) await uploadAvatar(u.id, photo);
      setV(empty); setPhoto(null);
      setOpen(false);
      onCreated();
    } catch (err) { setError((err as Error).message); }
  }

  if (!open) return <p><button className="btn primary" onClick={() => setOpen(true)}>+ Thêm người dùng</button></p>;
  return (
    <form className="card form-grid" onSubmit={submit}>
      <div className="full row" style={{ alignItems: 'center', gap: 14 }}>
        <PhotoPicker current={null} file={photo} name={v.fullName} onPick={setPhoto} />
        <span className="muted small">Ảnh chân dung, họ tên và số điện thoại hiện ở ô “Nhân viên tư vấn” trên tin đăng do người này đăng.</span>
      </div>
      <label>Email *<input type="email" required value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></label>
      <label>Họ tên *<input required minLength={2} value={v.fullName} onChange={(e) => setV({ ...v, fullName: e.target.value })} /></label>
      <label>Số điện thoại<input type="tel" inputMode="tel" placeholder="vd: 0988 221 987" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} /></label>
      <label>Vai trò
        <select value={v.role} onChange={(e) => setV({ ...v, role: e.target.value as Role })}>
          {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
        </select>
      </label>
      <label>Mật khẩu ban đầu * (≥ 10 ký tự)
        <PasswordInput autoComplete="new-password" required minLength={10} value={v.password} onChange={(e) => setV({ ...v, password: e.target.value })} />
      </label>
      {error && <p className="alert error full">{error}</p>}
      <div className="full row">
        <button className="btn primary">Tạo</button>
        <button type="button" className="btn ghost" onClick={() => setOpen(false)}>Hủy</button>
      </div>
    </form>
  );
}

function EditUser({ user, projects, isSelf, onDone }: { user: AdminUser; projects: AdminProject[]; isSelf: boolean; onDone: () => void }) {
  const [role, setRole] = useState<Role>(user.role);
  const [fullName, setFullName] = useState(user.fullName);
  const [phone, setPhone] = useState(user.phone ?? '');
  const [photo, setPhoto] = useState<File | null>(null);
  const [dropPhoto, setDropPhoto] = useState(false);
  const [isActive, setIsActive] = useState(user.isActive);
  const [selected, setSelected] = useState<string[]>(user.projectIds);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setError(null);
    try {
      const body: Record<string, unknown> = {};
      if (fullName !== user.fullName) body.fullName = fullName;
      if (phone.trim() !== (user.phone ?? '')) body.phone = phone.trim() || null;
      if (role !== user.role) body.role = role;
      if (isActive !== user.isActive) body.isActive = isActive;
      if (Object.keys(body).length) await api(`/admin/users/${user.id}`, { method: 'PATCH', body });
      const changedProjects = [...selected].sort().join() !== [...user.projectIds].sort().join();
      if (photo) await uploadAvatar(user.id, photo);
      else if (dropPhoto && user.avatarUrl) await api(`/admin/users/${user.id}/avatar`, { method: 'DELETE' });
      if (changedProjects) await api(`/admin/users/${user.id}/projects`, { method: 'PUT', body: { projectIds: selected } });
      onDone();
    } catch (e) { setError((e as Error).message); }
  }

  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <tr className="editing">
      <td>
        <PhotoPicker current={dropPhoto ? null : user.avatarUrl} file={photo} name={fullName} onPick={(f) => { setPhoto(f); setDropPhoto(false); }} />
        {(photo || (user.avatarUrl && !dropPhoto)) && (
          <button type="button" className="link small" onClick={() => { setPhoto(null); setDropPhoto(true); }}>Bỏ ảnh</button>
        )}
      </td>
      <td>{user.email}</td>
      <td>
        <input value={fullName} onChange={(e) => setFullName(e.target.value)} aria-label="Họ tên" style={{ minWidth: 170 }} />
        <input type="tel" inputMode="tel" placeholder="Số điện thoại" value={phone} onChange={(e) => setPhone(e.target.value)} aria-label="Số điện thoại" style={{ marginTop: 6, minWidth: 170 }} />
      </td>
      <td>
        <select value={role} disabled={isSelf} onChange={(e) => setRole(e.target.value as Role)}>
          {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
        </select>
      </td>
      <td>
        {role === 'SUPER_ADMIN' ? <i className="muted">Toàn hệ thống</i> : (
          <div className="checks">
            {projects.map((p) => (
              <label key={p.id} title={p.name}><input type="checkbox" checked={selected.includes(p.id)} onChange={() => toggle(p.id)} /> {p.kind === 'planning' ? `🗺 ${p.name}` : p.code}</label>
            ))}
          </div>
        )}
        {error && <p className="alert error">{error}</p>}
      </td>
      <td>
        <label className="inline"><input type="checkbox" checked={isActive} disabled={isSelf} onChange={(e) => setIsActive(e.target.checked)} /> Hoạt động</label>
      </td>
      <td className="row">
        <button className="btn small primary" onClick={save}>Lưu</button>
        <button className="btn small ghost" onClick={onDone}>Hủy</button>
      </td>
    </tr>
  );
}

function uploadAvatar(id: string, file: File) {
  const form = new FormData();
  form.append('file', file);
  return upload<AdminUser>(`/admin/users/${id}/avatar`, form);
}

const initials = initialOf;

/** Ảnh chân dung tròn; chưa có ảnh thì hiện chữ cái đầu của tên. */
function Avatar({ url, name, size = 40 }: { url: string | null; name: string; size?: number }) {
  return url
    ? <img className="avatar" src={url} alt={name} width={size} height={size} />
    : <span className="avatar avatar-empty" style={{ width: size, height: size, fontSize: size * 0.42 }}>{initials(name)}</span>;
}

/** Chọn ảnh chân dung (xem trước ngay; tải lên khi bấm Tạo/Lưu). */
function PhotoPicker({ current, file, name, onPick }: { current: string | null; file: File | null; name: string; onPick: (f: File | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!file) { setPreview(null); return; }
    const u = URL.createObjectURL(file);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return (
    <button type="button" className="avatar-pick" onClick={() => input.current?.click()} title="Chọn ảnh chân dung (JPG, PNG, WebP)">
      <Avatar url={preview ?? current} name={name || '?'} size={64} />
      <span className="small">{preview ?? current ? 'Đổi ảnh' : '+ Ảnh chân dung'}</span>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onPick(f); }} />
    </button>
  );
}
