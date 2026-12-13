'use client';

import { useEffect, useState } from 'react';
import type { AdminProperty, Page, WorkflowStatus } from '@/shared/types';
import { api, STATUS_LABEL, VISIBILITY_LABEL } from '@/lib/api';
import { useCan } from '../../../auth-context';

export function StatusBadges({ status, visibility }: { status: WorkflowStatus; visibility: string }) {
  return (
    <span className="row wrap" style={{ gap: 4 }}>
      <span className={`badge s-${status}`}>{STATUS_LABEL[status] ?? status}</span>
      <span className={`badge v-${visibility}`}>{VISIBILITY_LABEL[visibility] ?? visibility}</span>
    </span>
  );
}

const ACTION_LABEL: Record<string, string> = {
  submit: 'Gửi duyệt', publish: 'Công bố', unpublish: 'Gỡ công bố', archive: 'Lưu trữ', restore: 'Khôi phục',
};

/** Nút quy trình nháp → chờ duyệt → công bố (ẩn nút người dùng không có quyền). */
export function WorkflowButtons({ base, status, onDone, onError }: {
  /** vd. /admin/models-3d/<id> */
  base: string;
  status: WorkflowStatus;
  onDone: () => void;
  onError: (m: string) => void;
}) {
  const manage = useCan('scene.manage');
  const publish = useCan('scene.publish');
  const [busy, setBusy] = useState(false);
  const actions: string[] = [];
  if (status === 'draft' && manage) actions.push('submit');
  if ((status === 'draft' || status === 'review') && publish) actions.push('publish');
  if (status === 'published' && publish) actions.push('unpublish');
  if (status !== 'archived' && (status === 'published' ? publish : manage || publish)) actions.push('archive');
  if (status === 'archived' && publish) actions.push('restore');
  if (!actions.length) return null;

  async function run(a: string) {
    if (a === 'archive' && !confirm('Lưu trữ mục này? Mục sẽ bị ẩn khỏi trang công khai (có thể khôi phục).')) return;
    setBusy(true);
    try {
      await api(`${base}/${a}`, { method: 'POST' });
      onDone();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="row wrap">
      {actions.map((a) => (
        <button key={a} className={`btn small ${a === 'publish' ? 'primary' : a === 'archive' ? 'danger' : ''}`} disabled={busy} onClick={() => run(a)}>
          {ACTION_LABEL[a]}
        </button>
      ))}
    </span>
  );
}

/** Chọn sản phẩm theo mã (tìm trong dự án). value = id sản phẩm. */
export function PropertyPicker({ projectId, value, code, onChange, disabled }: {
  projectId: string;
  value: string | null;
  code: string | null;
  onChange: (id: string | null, code: string | null) => void;
  disabled?: boolean;
}) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<AdminProperty[]>([]);
  useEffect(() => {
    if (q.trim().length < 1) { setHits([]); return; }
    const t = setTimeout(() => {
      api<Page<AdminProperty>>(`/admin/projects/${projectId}/properties?q=${encodeURIComponent(q.trim())}&limit=8`)
        .then((r) => setHits(r.items)).catch(() => setHits([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q, projectId]);

  if (value) {
    return (
      <span className="row">
        <span className="badge">{code ?? 'đã gắn'}</span>
        {!disabled && <button type="button" className="btn small ghost" onClick={() => onChange(null, null)}>Bỏ gắn</button>}
      </span>
    );
  }
  return (
    <span style={{ position: 'relative', display: 'block' }}>
      <input placeholder="Gõ mã sản phẩm để gắn…" value={q} onChange={(e) => setQ(e.target.value)} disabled={disabled} />
      {hits.length > 0 && (
        <span className="picker-hits">
          {hits.map((h) => (
            <button type="button" key={h.id} onClick={() => { onChange(h.id, h.code); setQ(''); setHits([]); }}>
              <b>{h.code}</b> {h.title ? `– ${h.title}` : ''}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

export function num(v: string, def = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

/** Bỏ các trường để trống khỏi form gửi lên (API kiểm tra định dạng từng trường nếu có mặt). */
export function stripEmpty(fd: FormData): FormData {
  const out = new FormData();
  fd.forEach((v, k) => { if (typeof v !== 'string' || v.trim() !== '') out.append(k, v); });
  return out;
}
