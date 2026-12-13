import { lazy, Suspense, useEffect, useState, type ComponentType } from 'react';

/** Thay cho next/dynamic (ssr: false): chỉ nạp component trên trình duyệt. */
export default function dynamic<P extends object>(loader: () => Promise<{ default: ComponentType<P> } | ComponentType<P>>, opts?: { loading?: () => import("react").ReactElement | null; ssr?: boolean }) {
  const Lazy = lazy(async () => {
    const m = await loader();
    return 'default' in (m as object) ? (m as { default: ComponentType<P> }) : { default: m as ComponentType<P> };
  });
  return function Dynamic(props: P) {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const fallback = opts?.loading ? opts.loading() : null;
    if (!mounted) return fallback;
    return <Suspense fallback={fallback}><Lazy {...props} /></Suspense>;
  };
}
