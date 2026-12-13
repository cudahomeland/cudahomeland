'use client';

/**
 * Vòng điều hướng: 4 hướng Bắc/Đông/Nam/Tây quay theo bản đồ (Bắc luôn chỉ đúng phía Bắc thật),
 * bấm một hướng → quay bản đồ nhìn về hướng đó; nút giữa chuyển 2D ↔ 3D; nút nhỏ 360 bên cạnh.
 */
interface Props {
  /** Hướng nhìn hiện tại (độ, 0 = Bắc ở trên) */
  bearing: number;
  mode: '2d' | '3d' | '360';
  onFace: (deg: number) => void;
  onMode: (m: '2d' | '3d' | '360') => void;
  panoDisabled?: boolean;
  panoTitle?: string;
  modeTitle?: string;
}

const DIRS = [
  { deg: 0, label: 'Bắc', cls: 'n' },
  { deg: 90, label: 'Đông', cls: 'e' },
  { deg: 180, label: 'Nam', cls: 's' },
  { deg: 270, label: 'Tây', cls: 'w' },
] as const;

export default function NavDial({ bearing, mode, onFace, onMode, panoDisabled, panoTitle, modeTitle }: Props) {
  const b = Number.isFinite(bearing) ? bearing : 0;
  const is3d = mode === '3d';
  return (
    <div className="navdial" role="group" aria-label="Điều hướng bản đồ">
      <div className="navdial-ring" style={{ transform: `rotate(${-b}deg)` }}>
        <span className="navdial-needle" aria-hidden />
        {DIRS.map((d) => (
          <button key={d.cls} type="button" className={`navdial-dir ${d.cls}`} disabled={mode === '360'}
            onClick={() => onFace(d.deg)} title={`Quay bản đồ nhìn về hướng ${d.label}`} aria-label={`Nhìn về hướng ${d.label}`}>
            <span style={{ transform: `rotate(${b}deg)` }}>{d.label}</span>
          </button>
        ))}
      </div>
      <button type="button" className={`navdial-mode${is3d ? ' on' : ''}`} onClick={() => onMode(mode === '2d' ? '3d' : '2d')}
        title={mode === '2d' ? (modeTitle ?? 'Đang xem 2D – bấm để xem 3D') : 'Bấm để về bản đồ 2D'}
        aria-label={mode === '2d' ? 'Chuyển sang 3D' : 'Chuyển sang 2D'}>
        <b>{mode === '3d' ? '3D' : mode === '360' ? '360' : '2D'}</b>
        <small>{mode === '2d' ? '→ 3D' : '→ 2D'}</small>
      </button>
      <button type="button" className="navdial-pano" aria-pressed={mode === '360'} disabled={panoDisabled}
        title={panoTitle ?? 'Xem ảnh 360'} onClick={() => onMode(mode === '360' ? '2d' : '360')}>360°</button>
    </div>
  );
}
