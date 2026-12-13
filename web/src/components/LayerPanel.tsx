'use client';

import type { MapLayerConfig } from '@/shared/types';
import type { LayerLoadStatus, LayerUiState } from './MapView';

const STATUS_TEXT: Record<LayerLoadStatus, string> = {
  loading: 'Đang tải…',
  ok: '',
  truncated: 'Quá nhiều đối tượng – phóng to để xem đủ',
  error: 'Lỗi tải dữ liệu',
};

const BADGE_TEXT: Record<string, string> = {
  draft: 'Nháp', review: 'Chờ duyệt', published: 'Đã công bố', archived: 'Lưu trữ',
};

const TYPE_TEXT: Record<string, string> = {
  geojson: 'Vector', raster_xyz: 'Raster', wms: 'WMS', vector_tiles: 'Vector tiles', image: 'Ảnh quy hoạch',
};

interface Props {
  layers: MapLayerConfig[];
  /** Thứ tự từ dưới lên (giống bản đồ). Panel hiển thị ngược lại: lớp trên cùng ở đầu danh sách. */
  order: string[];
  state: Record<string, LayerUiState>;
  statuses?: Record<string, LayerLoadStatus>;
  badges?: Record<string, string>;
  onChange: (id: string, s: LayerUiState) => void;
  onReorder: (order: string[]) => void;
  onZoomTo: (layer: MapLayerConfig) => void;
}

/** Cây lớp: bật/tắt, độ trong suốt, thứ tự, chú giải, zoom tới lớp, trạng thái tải (mục 10.1). */
export default function LayerPanel({ layers, order, state, statuses = {}, badges = {}, onChange, onReorder, onZoomTo }: Props) {
  const byId = new Map(layers.map((l) => [l.id, l]));
  const topFirst = [...order].reverse().map((id) => byId.get(id)).filter(Boolean) as MapLayerConfig[];

  function move(id: string, dir: 'up' | 'down') {
    const i = order.indexOf(id);
    const j = dir === 'up' ? i + 1 : i - 1; // "lên" = vẽ trên = chỉ số lớn hơn
    if (i < 0 || j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    onReorder(next);
  }

  if (!layers.length) return <p className="muted small">Dự án chưa có lớp bản đồ.</p>;

  return (
    <ul className="layer-list">
      {topFirst.map((l, idx) => {
        const st = state[l.id] ?? { visible: l.isVisible, opacity: l.opacity };
        const status = statuses[l.id];
        const legend = l.legend.length ? l.legend : [{ label: l.title, color: l.style.color ?? '#23883f' }];
        return (
          <li key={l.id} className={st.visible ? '' : 'off'}>
            <div className="layer-head">
              <label className="layer-toggle">
                <input type="checkbox" checked={st.visible} onChange={(e) => onChange(l.id, { ...st, visible: e.target.checked })} />
                <span>{l.title}</span>
              </label>
              <div className="layer-actions">
                <button title="Đưa lên trên" disabled={idx === 0} onClick={() => move(l.id, 'up')}>▲</button>
                <button title="Đưa xuống dưới" disabled={idx === topFirst.length - 1} onClick={() => move(l.id, 'down')}>▼</button>
                <button title="Zoom tới lớp" disabled={!l.bbox} onClick={() => onZoomTo(l)}>⤢</button>
              </div>
            </div>
            <div className="layer-meta">
              <span className="tag">{TYPE_TEXT[l.layerType] ?? l.layerType}</span>
              {badges[l.id] && <span className={`badge s-${badges[l.id]}`}>{BADGE_TEXT[badges[l.id]] ?? badges[l.id]}</span>}
              {status && status !== 'ok' && <span className={`layer-status ${status}`}>{STATUS_TEXT[status]}</span>}
            </div>
            <label className="opacity">
              <span>Độ đậm {Math.round(st.opacity * 100)}%</span>
              <input type="range" min={0} max={1} step={0.05} value={st.opacity}
                onChange={(e) => onChange(l.id, { ...st, opacity: Number(e.target.value) })} />
            </label>
            <ul className="legend">
              {legend.map((g, i) => (
                <li key={i}><span className="swatch" style={{ background: g.color }} />{g.label}</li>
              ))}
            </ul>
            {l.source.attribution && <p className="attr">Nguồn: {l.source.attribution}</p>}
          </li>
        );
      })}
    </ul>
  );
}
