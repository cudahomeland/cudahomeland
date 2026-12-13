'use client';

import { useEffect, useRef, useState } from 'react';
import type { PlanningCategory } from '@/shared/types';
import type { LayerLoadStatus, LayerUiState } from './MapView';

interface Props {
  categories: PlanningCategory[];
  state: Record<string, LayerUiState>;
  statuses: Record<string, LayerLoadStatus>;
  onChange: (id: string, s: LayerUiState) => void;
}

/** Nút "Quy hoạch" trên bản đồ trang chủ: khách chọn lớp quy hoạch (giao thông, vùng…) để hiện trên nền bản đồ. */
export default function PlanningMenu({ categories, state, statuses, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const layers = categories.flatMap((c) => c.layers);
  const onCount = layers.filter((l) => state[l.id]?.visible).length;

  // Bấm ra ngoài thì đóng
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  if (!layers.length) return null;

  return (
    <div className="planning-menu" ref={box}>
      <button className="map-tool" aria-expanded={open} aria-pressed={onCount > 0} onClick={() => setOpen((x) => !x)}>
        🗺 Quy hoạch{onCount > 0 && ` (${onCount})`}
      </button>
      {open && (
        <div className="planning-panel" role="group" aria-label="Lớp bản đồ quy hoạch">
          <div className="planning-panel-head">
            <b>Bản đồ quy hoạch</b>
            {onCount > 0 && (
              <button className="link small" onClick={() => layers.forEach((l) => state[l.id]?.visible && onChange(l.id, { ...state[l.id], visible: false }))}>
                Tắt tất cả
              </button>
            )}
          </div>
          {categories.map((c) => (
            <section key={c.id}>
              <h4>{c.name}</h4>
              {c.layers.map((l) => {
                const s = state[l.id] ?? { visible: false, opacity: l.opacity };
                const st = statuses[l.id];
                return (
                  <div key={l.id} className="planning-layer">
                    <label>
                      <input type="checkbox" checked={s.visible} onChange={(e) => onChange(l.id, { ...s, visible: e.target.checked })} />
                      <i style={{ background: l.layerType === 'image' ? '#94a3b8' : (l.style.color ?? l.legend[0]?.color ?? '#e11d48') }} />
                      <span>{l.title}</span>
                      {s.visible && st === 'loading' && <small className="muted">đang tải…</small>}
                      {s.visible && st === 'truncated' && <small className="muted" title="Phóng to để thấy đủ">phóng to để xem đủ</small>}
                      {s.visible && st === 'error' && <small className="muted">lỗi tải</small>}
                    </label>
                    {s.visible && (
                      <input type="range" min={0.1} max={1} step={0.05} value={s.opacity} aria-label={`Độ đậm ${l.title}`}
                        onChange={(e) => onChange(l.id, { ...s, opacity: Number(e.target.value) })} />
                    )}
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
