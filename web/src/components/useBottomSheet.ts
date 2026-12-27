// Bottom sheet kiểu Google Maps cho danh sách bên trái trên điện thoại.
// Ba nấc: thu nhỏ (chỉ thanh kéo + tiêu đề), nửa màn hình, toàn màn hình.
// - Vuốt trên thanh kéo: luôn đổi chiều cao.
// - Vuốt trên nội dung: chưa ở nấc toàn màn hình → vuốt lên/xuống đổi nấc;
//   ở nấc toàn màn hình → cuộn nội dung bình thường, cuộn tới đầu rồi kéo xuống thì thu lại.
// Chiều cao đặt vào biến CSS --sheet-h trên phần tử chứa (để bản đồ và các nút dịch theo).
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

export type SheetSnap = 'peek' | 'half' | 'full';
const PEEK = 88; // px: thanh kéo + dòng tiêu đề
const ORDER: SheetSnap[] = ['peek', 'half', 'full'];

export type SheetOptions = {
  /** biến CSS nhận chiều cao (mặc định --sheet-h) */
  varName?: string;
  /** chiều cao nấc thu nhỏ (px) */
  peek?: number;
  /** tỉ lệ chiều cao nấc nửa / toàn màn hình so với phần chứa (mặc định 0.45 / gần hết) */
  half?: number;
  full?: number;
  initial?: SheetSnap;
  /** phần tử cuộn bên trong (mặc định chính sheet) */
  scroller?: RefObject<HTMLElement | null>;
};

export function useBottomSheet(enabled: boolean, container: RefObject<HTMLElement | null>, sheet: RefObject<HTMLElement | null>, opts: SheetOptions = {}) {
  const VAR = opts.varName ?? '--sheet-h';
  const PK = opts.peek ?? PEEK;
  const HALF = opts.half ?? 0.45;
  const FULL = opts.full;
  const scroller = opts.scroller ?? sheet;
  const [snap, setSnap] = useState<SheetSnap>(opts.initial ?? 'half');
  const snapRef = useRef(snap);
  snapRef.current = snap;

  const heightOf = useCallback((s: SheetSnap) => {
    const H = container.current?.clientHeight ?? window.innerHeight;
    if (s === 'peek') return PK;
    if (s === 'half') return Math.round(H * HALF);
    return FULL ? Math.round(H * FULL) : H - 8; // toàn màn hình: chừa một vệt bản đồ ở trên
  }, [container, PK, HALF, FULL]);

  const apply = useCallback((h: number) => {
    container.current?.style.setProperty(VAR, `${Math.round(h)}px`);
  }, [container, VAR]);

  // Đặt chiều cao theo nấc (và khi đổi kích thước màn hình)
  useEffect(() => {
    if (!enabled) { container.current?.style.removeProperty(VAR); return; }
    apply(heightOf(snap));
    const on = () => apply(heightOf(snapRef.current));
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, [enabled, snap, apply, heightOf, container, VAR]);
  // gỡ biến khi sheet biến mất (VD đóng khung căn)
  useEffect(() => () => { container.current?.style.removeProperty(VAR); }, [container, VAR]); // eslint-disable-line react-hooks/exhaustive-deps

  // Kéo bằng cảm ứng / chuột
  useEffect(() => {
    const el = sheet.current;
    if (!enabled || !el) return;
    let startY = 0, startH = 0, lastY = 0, lastT = 0, vel = 0;
    let mode: 'none' | 'pending' | 'drag' | 'scroll' = 'none';
    let fromHandle = false;

    const begin = (y: number, target: EventTarget | null) => {
      startY = lastY = y; lastT = performance.now(); vel = 0;
      startH = el.getBoundingClientRect().height;
      fromHandle = !!(target as HTMLElement | null)?.closest?.('.sheet-handle');
      mode = fromHandle ? 'drag' : 'pending';
      if (fromHandle) el.classList.add('dragging');
    };
    const move = (y: number, ev: Event) => {
      if (mode === 'none' || mode === 'scroll') return;
      const dy = y - startY; // > 0: kéo xuống
      if (mode === 'pending') {
        if (Math.abs(dy) < 6) return;
        const full = snapRef.current === 'full';
        // Ở nấc toàn màn hình: chỉ kéo sheet khi nội dung đã ở đầu và vuốt xuống; còn lại để cuộn
        if (full && ((scroller.current?.scrollTop ?? 0) > 0 || dy < 0)) { mode = 'scroll'; return; }
        mode = 'drag';
        el.classList.add('dragging');
      }
      if (ev.cancelable) ev.preventDefault();
      const now = performance.now();
      vel = (y - lastY) / Math.max(1, now - lastT); // px/ms, > 0 là xuống
      lastY = y; lastT = now;
      const h = Math.max(PK, Math.min(heightOf('full'), startH - dy));
      apply(h);
    };
    const end = () => {
      if (mode === 'drag') {
        el.classList.remove('dragging');
        el.dataset.dragged = fromHandle && Math.abs(lastY - startY) > 6 ? '1' : '';
        const h = el.getBoundingClientRect().height;
        let next: SheetSnap;
        // Giữ tay đứng yên > 100 ms trước khi nhấc → không tính là vuốt nhanh
        if (performance.now() - lastT > 100) vel = 0;
        if (Math.abs(vel) > 0.5) {
          // Vuốt nhanh → sang nấc kế tiếp theo hướng vuốt
          const i = ORDER.indexOf(snapRef.current);
          next = ORDER[Math.max(0, Math.min(2, i + (vel > 0 ? -1 : 1)))];
        } else {
          next = ORDER.reduce((a, b) => (Math.abs(heightOf(b) - h) < Math.abs(heightOf(a) - h) ? b : a));
        }
        if (next !== 'full' && scroller.current) scroller.current.scrollTop = 0;
        apply(heightOf(next));
        setSnap(next);
      }
      mode = 'none';
    };

    const ts = (e: TouchEvent) => begin(e.touches[0].clientY, e.target);
    const tm = (e: TouchEvent) => move(e.touches[0].clientY, e);
    const te = () => end();
    // Chuột: chỉ kéo bằng thanh kéo (để còn bôi chọn chữ trong danh sách)
    const md = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.sheet-handle')) return;
      begin(e.clientY, e.target);
      const mm = (ev: MouseEvent) => move(ev.clientY, ev);
      const mu = () => { end(); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); };
      window.addEventListener('mousemove', mm);
      window.addEventListener('mouseup', mu);
    };
    el.addEventListener('touchstart', ts, { passive: true });
    el.addEventListener('touchmove', tm, { passive: false });
    el.addEventListener('touchend', te);
    el.addEventListener('touchcancel', te);
    el.addEventListener('mousedown', md);
    return () => {
      el.removeEventListener('touchstart', ts);
      el.removeEventListener('touchmove', tm);
      el.removeEventListener('touchend', te);
      el.removeEventListener('touchcancel', te);
      el.removeEventListener('mousedown', md);
    };
  }, [enabled, sheet, apply, heightOf, PK, scroller]);

  // Bấm thanh kéo: thu nhỏ → nửa → toàn màn hình → nửa
  const toggle = useCallback(() => {
    const el = sheet.current;
    if (el?.dataset.dragged) { el.dataset.dragged = ''; return; } // vừa kéo xong, không tính là bấm
    setSnap((s) => (s === 'peek' ? 'half' : s === 'full' ? 'half' : 'full'));
  }, [sheet]);
  return { snap, setSnap, toggle };
}
