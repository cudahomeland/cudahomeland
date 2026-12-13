'use client';

import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import type { AdminProject, AdminUser, Role } from '@/shared/types';
import { ROLES } from '@/shared/types';
import { api, ROLE_LABEL, upload } from '@/lib/api';
import { useAuth, useCan } from '../auth-context';
import { initialOf } from '@/components/AgentContact';

export default function UsersPage() {
  const me = useAuth();
  const canManage = useCan('user.manage');
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [projects, setProjects] = useState<AdminProject[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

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
      <CreateUser onCreated={load} />
      {users && (
        <table className="table">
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
                    <td><button className="btn small" onClick={() => setEditing(u.id)}>Sửa</button></td>
                  </tr>
                )
            ))}
          </tbody>
        </table>
      )}
    </>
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
        <input type="password" autoComplete="new-password" required minLength={10} value={v.password} onChange={(e) => setV({ ...v, password: e.target.value })} />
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
  const [password, setPassword] = useState('');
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
      if (password) body.password = password;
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
        <input type="password" autoComplete="new-password" placeholder="Đặt lại mật khẩu (để trống = giữ nguyên)" value={password} onChange={(e) => setPassword(e.target.value)} />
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
