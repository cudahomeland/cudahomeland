// Khu quản trị: một ứng dụng React (SPA) dùng lại nguyên các trang quản trị cũ.
// Định tuyến phía trình duyệt theo bảng ROUTES; mỗi trang tách gói riêng (nạp khi cần).
import { lazy, Suspense, useEffect, useState, type ComponentType, type LazyExoticComponent, useRef } from 'react';
import AdminLayout from '@/views/admin/layout';
import { ParamsContext, ServerUrlContext, usePathname } from '@/shims/router';
import { startFileProcessor } from '@/processing/processor';

type Route = { pattern: string; page: LazyExoticComponent<ComponentType> };
const r = (pattern: string, load: () => Promise<{ default: ComponentType }>): Route => ({ pattern, page: lazy(load) });

const ROUTES: Route[] = [
  r('/admin', () => import('@/views/admin/page')),
  r('/admin/login', () => import('@/views/admin/login/page')),
  r('/admin/audit', () => import('@/views/admin/audit/page')),
  r('/admin/contacts', () => import('@/views/admin/contacts/page')),
  r('/admin/documents', () => import('@/views/admin/documents/page')),
  r('/admin/documents/:id', () => import('@/views/admin/documents/[id]/page')),
  r('/admin/georeference/:id', () => import('@/views/admin/georeference/[id]/page')),
  r('/admin/highrise', () => import('@/views/admin/highrise/page')),
  r('/admin/highrise/:id', () => import('@/views/admin/highrise/[id]/page')),
  r('/admin/news', () => import('@/views/admin/news/page')),
  r('/admin/news/:id', () => import('@/views/admin/news/[id]/page')),
  r('/admin/planning', () => import('@/views/admin/planning/page')),
  r('/admin/planning/:id', () => import('@/views/admin/planning/[id]/page')),
  r('/admin/projects', () => import('@/views/admin/projects/page')),
  r('/admin/projects/new', () => import('@/views/admin/projects/new/page')),
  r('/admin/projects/:id', () => import('@/views/admin/projects/[id]/page')),
  r('/admin/projects/:id/properties', () => import('@/views/admin/projects/[id]/properties/page')),
  r('/admin/projects/:id/properties/new', () => import('@/views/admin/projects/[id]/properties/new/page')),
  r('/admin/projects/:id/scene', () => import('@/views/admin/projects/[id]/scene/page')),
  r('/admin/properties', () => import('@/views/admin/properties/page')),
  r('/admin/properties/:id', () => import('@/views/admin/properties/[id]/page')),
  r('/admin/settings', () => import('@/views/admin/settings/page')),
  r('/admin/users', () => import('@/views/admin/users/page')),
];

function match(path: string): { route: Route; params: Record<string, string> } | null {
  const segs = path.replace(/\/+$/, '').split('/');
  for (const route of ROUTES) {
    const ps = route.pattern.split('/');
    if (ps.length !== segs.length) continue;
    const params: Record<string, string> = {};
    if (ps.every((p, i) => (p.startsWith(':') ? ((params[p.slice(1)] = decodeURIComponent(segs[i])), segs[i] !== '') : p === segs[i]))) {
      return { route, params };
    }
  }
  return null;
}

function Screen() {
  const pathname = usePathname();
  const m = match(pathname || '/admin');
  // ".../new" vừa lưu xong đổi địa chỉ thành ".../<id>" (replaceState): giữ nguyên trang đang mở – đang tải file
  // dở mà vẽ lại từ đầu thì mất tiến trình và thông báo
  const keyRef = useRef(pathname);
  const prev = keyRef.current;
  if (prev !== pathname) {
    const stay = prev.endsWith('/new') && pathname.startsWith(prev.slice(0, -3)) && !pathname.slice(prev.length - 3).includes('/');
    if (!stay) keyRef.current = pathname;
  }
  useEffect(() => {
    document.getElementById('ssr')?.remove();
  }, []);
  if (!m) {
    return <div className="admin-shell"><div className="card narrow"><h1>Không tìm thấy trang</h1><p><a href="/admin">← Trang quản trị</a></p></div></div>;
  }
  const Page = m.route.page;
  return (
    <ParamsContext.Provider value={m.params}>
      <AdminLayout>
        <Suspense fallback={<p className="muted center">Đang tải…</p>}>
          <Page key={keyRef.current} />
        </Suspense>
      </AdminLayout>
    </ParamsContext.Provider>
  );
}

export default function AdminApp({ url }: { url: string }) {
  const [, force] = useState(0);
  useEffect(() => {
    // Xử lý bản vẽ (DXF/PDF/ảnh) ngay trên trình duyệt của người quản trị – thay cho tiến trình nền trên máy chủ cũ
    const stop = startFileProcessor(() => force((n) => n + 1));
    return stop;
  }, []);
  return (
    <ServerUrlContext.Provider value={url}>
      <Screen />
    </ServerUrlContext.Provider>
  );
}
