import { useEffect, type ReactNode } from 'react';
import { ParamsContext, ServerUrlContext } from '@/shims/router';

/** Bọc một trang React cũ: cung cấp URL/tham số cho shim next/navigation, gỡ khối nội dung SSR khi giao diện đã chạy. */
export function Root({ url, params, children }: { url: string; params?: Record<string, string>; children: ReactNode }) {
  useEffect(() => {
    document.getElementById('ssr')?.remove();
  }, []);
  return (
    <ServerUrlContext.Provider value={url}>
      <ParamsContext.Provider value={params ?? {}}>{children}</ParamsContext.Provider>
    </ServerUrlContext.Provider>
  );
}
