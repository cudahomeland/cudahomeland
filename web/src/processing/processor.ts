// Bộ xử lý nền trong khu quản trị: khi có file "chờ xử lý" (xử lý lại, đổi trang PDF, tải lên bị gián đoạn)
// hoặc lớp ảnh chưa có tile (vừa công bố, khôi phục, đổi ranh giới dự án), tab quản trị đang mở sẽ tự xử lý.
import { kindOf, processFileOffThread, type FileKind } from './process';
import { buildLayerTiles, loadTileSource, type TileJob } from './tiles';

/**
 * Dựng tile trong Web Worker: vẽ + nén WebP hàng nghìn ô trên luồng chính làm trang quản trị đơ
 * (Chrome báo "Trang không phản hồi"), nhất là khi đang xử lý bản vẽ tải lên cùng lúc.
 * Trình duyệt không có OffscreenCanvas/Worker module → dựng trên luồng chính như trước.
 */
/**
 * Việc nặng ở luồng trước (xử lý bản vẽ vừa chọn tải lên): tạm dừng mọi xử lý nền trong tab.
 * Dựng PDF CAD lớn (~1,5 GB) cùng lúc dựng tile (giải mã ảnh lớn) làm tab Chrome hết bộ nhớ ("Out of Memory").
 */
let foreground = 0;
let stopTiles: (() => void) | null = null;
class Paused extends Error {}

export async function beginForegroundWork(): Promise<void> {
  foreground++;
  stopTiles?.();
  // Chờ lượt xử lý nền đang chạy kết thúc (dựng tile dừng ngay; xử lý file đang dở thì chờ xong)
  while (running) await new Promise((r) => setTimeout(r, 200));
}

export function endForegroundWork(): void {
  foreground = Math.max(0, foreground - 1);
  if (!foreground && typeof window !== 'undefined') window.dispatchEvent(new Event('vreg:queue-changed'));
}

async function buildTilesOffThread(job: TileJob, onProgress: (m: string) => void): Promise<number> {
  const src = await loadTileSource(job, onProgress);
  if (foreground) throw new Paused();
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return buildLayerTiles(job, onProgress, src);
  const w = new Worker(new URL('./tiles.worker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<number>((ok, fail) => {
      stopTiles = () => { w.terminate(); fail(new Paused()); };
      w.onmessage = (e: MessageEvent<{ type: string; n?: number; m?: string }>) => {
        if (e.data.type === 'progress') onProgress(e.data.m ?? '');
        else if (e.data.type === 'done') ok(e.data.n ?? 0);
        else fail(new Error(e.data.m || 'Lỗi dựng tile'));
      };
      w.onerror = (e) => fail(new Error(e.message || 'Không chạy được luồng dựng tile'));
      w.postMessage({ job, src });
    });
  } finally {
    stopTiles = null;
    w.terminate();
  }
}

const POLL_MS = 15_000;

interface QueuedFile {
  id: string;
  fileType: FileKind;
  originalName: string;
  metadata: Record<string, unknown>;
  pdfPage: number;
}

let toast: HTMLDivElement | null = null;
function status(msg: string | null) {
  if (typeof document === 'undefined') return;
  if (!msg) { toast?.remove(); toast = null; return; }
  if (!toast) {
    toast = document.createElement('div');
    toast.setAttribute('role', 'status');
    toast.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:9999;max-width:360px;padding:10px 14px;border-radius:10px;'
      + 'background:#134d24;color:#fff;font:13px/1.4 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.25)';
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
}

const get = async <T,>(url: string): Promise<T | null> => {
  const r = await fetch(url, { credentials: 'same-origin' });
  if (r.status === 401 || r.status === 403) throw Object.assign(new Error('forbidden'), { stop: true });
  return r.ok ? ((await r.json()) as T) : null;
};

/** Xử lý một file đang chờ: nhận khoá → tải file gốc → xử lý → gửi kết quả. */
export async function processQueued(f: QueuedFile): Promise<void> {
  const claim = await fetch(`/api/v1/admin/files/${f.id}/claim`, { method: 'POST', credentials: 'same-origin' });
  if (!claim.ok) return; // tab khác đang xử lý
  const label = (m: string) => status(`Đang xử lý "${f.originalName}": ${m}`);
  label('tải file gốc…');
  const orig = await fetch(`/api/v1/admin/files/${f.id}/original`, { credentials: 'same-origin' });
  const kind = f.fileType ?? kindOf(f.originalName);
  let form: FormData;
  if (!orig.ok || !kind) {
    form = new FormData();
    form.set('status', 'failed');
    form.set('error', 'Không tải được file gốc để xử lý');
  } else {
    const thumbs = Number((f.metadata as { pageThumbs?: number })?.pageThumbs ?? 0);
    form = await processFileOffThread(await orig.blob(), kind, { pdfPage: f.pdfPage || 1, pdfThumbsDone: thumbs > 0 ? thumbs : undefined, onProgress: label });
  }
  label('gửi kết quả…');
  const { sendArtifacts } = await import('@/lib/api');
  await sendArtifacts(f.id, form).catch((e) => console.warn('Gửi kết quả xử lý lỗi', f.id, e));
  window.dispatchEvent(new CustomEvent('vreg:file-processed', { detail: { id: f.id } }));
}

let running = false;
async function tick(): Promise<boolean> {
  if (running || foreground) return true;
  running = true;
  try {
    const files = (await get<QueuedFile[]>('/api/v1/admin/files/queue')) ?? [];
    for (const f of files) {
      if (foreground) return true;
      try { await processQueued(f); } catch (e) { console.warn('Xử lý file lỗi', f.id, e); }
    }
    const layers = (await get<TileJob[]>('/api/v1/admin/layers/tile-queue')) ?? [];
    for (const l of layers) {
      if (foreground) break;
      try {
        const n = await buildTilesOffThread(l, (m) => status(`Lớp ảnh quy hoạch: ${m}`));
        status(`Đã dựng xong ${n} tile cho lớp ảnh`);
        window.dispatchEvent(new CustomEvent('vreg:tiles-built', { detail: { layerId: l.layerId } }));
      } catch (e) {
        if (e instanceof Paused) break; // tiếp tục ở lượt sau, khi bản vẽ tải lên đã xử lý xong
        console.warn('Dựng tile lỗi', l.layerId, e);
        status(`Không dựng được tile: ${(e as Error).message}`);
        await new Promise((r) => setTimeout(r, 4000));
      }
    }
    status(null);
    return true;
  } catch (e) {
    status(null);
    // Chưa đăng nhập / không có quyền xử lý bản vẽ → kiểm tra thưa hơn (đăng nhập xong trong cùng tab vẫn chạy tiếp)
    return !(e as { stop?: boolean }).stop;
  } finally {
    running = false;
  }
}

/** Bắt đầu theo dõi hàng đợi (gọi khi mở khu quản trị). Trả hàm dừng. */
export function startFileProcessor(onChange?: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const loop = async () => {
    const keep = await tick();
    onChange?.();
    if (!stopped) timer = setTimeout(loop, keep ? POLL_MS : POLL_MS * 4);
  };
  timer = setTimeout(loop, 1500);
  const kick = () => { if (!running) { clearTimeout(timer); timer = setTimeout(loop, 300); } };
  window.addEventListener('vreg:queue-changed', kick);
  return () => { stopped = true; clearTimeout(timer); window.removeEventListener('vreg:queue-changed', kick); };
}

/** Báo có việc mới (sau khi xử lý lại, đổi trang PDF, duyệt căn chỉnh…) để xử lý ngay thay vì chờ lượt quét. */
export const notifyQueueChanged = () => window.dispatchEvent(new Event('vreg:queue-changed'));
