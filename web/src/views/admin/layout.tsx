'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { AuthUser } from '@/shared/types';
import { api, ApiError, ROLE_LABEL } from '@/lib/api';
import { AuthContext } from './auth-context';
import { OwnPasswordDialog } from './password-dialogs';

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [changingPassword, setChangingPassword] = useState(false);
  const isLogin = pathname === '/admin/login';

  useEffect(() => {
    if (isLogin) return;
    api<AuthUser>('/auth/me')
      .then(setUser)
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) router.replace(`/admin/login?next=${encodeURIComponent(pathname)}`);
        else setError(e.message);
      });
  }, [isLogin, pathname, router]);

  if (isLogin) return <div className="admin-shell">{children}</div>;
  if (error) return <div className="admin-shell"><p className="alert error">{error}</p></div>;
  if (!user) return <div className="admin-shell"><p className="muted center">Đang tải…</p></div>;

  if (!user.permissions.includes('admin.access')) {
    return (
      <div className="admin-shell">
        <div className="card narrow">
          <h1>Không có quyền truy cập</h1>
          <p>Tài khoản <b>{user.email}</b> ({ROLE_LABEL[user.role]}) không được vào khu quản trị.</p>
          <p><Link href="/">← Về bản đồ</Link> · <button className="link" onClick={logout}>Đăng xuất</button></p>
        </div>
      </div>
    );
  }

  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    router.replace('/admin/login');
  }

  const nav = [
    { href: '/admin/projects', label: 'Dự án', show: true },
    { href: '/admin/properties', label: 'Sản phẩm', show: true },
    { href: '/admin/highrise', label: 'Cao tầng', show: true },
    { href: '/admin/news', label: 'Tin tức', show: user.permissions.includes('news.manage') },
    { href: '/admin/documents', label: 'Kho tài liệu', show: user.permissions.includes('documents.manage') },
    { href: '/admin/planning', label: 'Quy hoạch', show: user.permissions.includes('layer.manage') },
    { href: '/admin/users', label: 'Người dùng', show: user.permissions.includes('user.manage') },
    { href: '/admin/audit', label: 'Nhật ký', show: user.permissions.includes('audit.read') },
    { href: '/admin/contacts', label: 'Liên hệ', show: user.permissions.includes('contacts.manage') },
    { href: '/admin/settings', label: 'Cài đặt', show: user.permissions.includes('settings.manage') },
  ];

  return (
    <AuthContext.Provider value={user}>
      <div className="admin">
        <header className="admin-top">
          <Link href="/admin/projects" className="logo"><img src="/logo.png" alt="CUDA Home Land" width={141} height={35} /><span>Quản trị</span></Link>
          <nav>
            {nav.filter((n) => n.show).map((n) => (
              <Link key={n.href} href={n.href} className={pathname.startsWith(n.href) ? 'active' : ''}>{n.label}</Link>
            ))}
            <Link href="/">Bản đồ</Link>
          </nav>
          <span className="who">{user.fullName} · {ROLE_LABEL[user.role]}<br /><button type="button" className="link" onClick={() => setChangingPassword(true)}>Đổi mật khẩu</button></span>
          <button className="btn ghost" onClick={logout}>Đăng xuất</button>
        </header>
        <main className="admin-main">{children}</main>
        {changingPassword && <OwnPasswordDialog onClose={() => setChangingPassword(false)} />}
      </div>
    </AuthContext.Provider>
  );
}
