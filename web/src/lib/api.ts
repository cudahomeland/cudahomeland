const BASE = process.env.NEXT_PUBLIC_API_URL || '/api/v1';

export class ApiError extends Error {
  /** data: nội dung JSON lỗi của máy chủ (VD danh sách lỗi từng dòng khi nhập file) */
  constructor(public status: number, message: string, public data?: unknown) {
    super(message);
  }
}

/** Gọi API (cùng domain, kèm cookie phiên). Ném ApiError với thông báo tiếng Việt từ backend. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: init.method ?? 'GET',
      credentials: 'same-origin',
      headers: init.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'Không kết nối được máy chủ API.');
  }
  // Có việc mới cho bộ xử lý trên trình duyệt (xử lý lại file, đổi trang PDF, công bố/khôi phục lớp ảnh) → chạy ngay
  if (res.ok && /\/(retry|pdf-page|approve|rollback|boundary|layer-clip)$/.test(path) && typeof window !== 'undefined') {
    window.dispatchEvent(new Event('vreg:queue-changed'));
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = data?.message;
    throw new ApiError(res.status, Array.isArray(msg) ? msg.join('; ') : msg || `Lỗi ${res.status}`, data);
  }
  return data as T;
}

/** Tải file lên (multipart). Có tiến độ % qua XMLHttpRequest. */
/** Bản vẽ tải lên được xử lý ngay trên trình duyệt (DXF → GeoJSON, PDF → ảnh, ảnh → bản hiển thị) rồi gửi kèm. */
const DRAWING_UPLOAD = /^\/admin\/projects\/[0-9a-f-]{36}\/files$/i;
/** File Kho tài liệu (POST /admin/documents/:id/files) */
const DOCUMENT_UPLOAD = /^(\/admin\/documents\/[0-9a-f-]{36})\/files$/i;
/**
 * File gốc + kết quả xử lý vượt mức này → không gửi multipart (Worker API phải đọc + phân tích cả yêu cầu, vượt giới hạn
 * CPU/bộ nhớ: PDF 78 MB bị cắt kết nối giữa chừng, trình duyệt báo "Không kết nối được máy chủ API"). Thay vào đó:
 * file gốc gửi thô (PUT …/files/raw, ghi luồng thẳng vào R2) → giữ quyền xử lý → ảnh kết quả lớn gửi thô từng cái
 * (PUT /admin/files/:id/staged/:name) → phần còn lại qua POST /admin/files/:id/artifacts.
 */
const SPLIT_UPLOAD_BYTES = 30 * 1024 * 1024;
/** Kết quả xử lý lớn hơn mức này được gửi riêng dạng thô */
const STAGE_BYTES = 4 * 1024 * 1024;
const blobBytes = (f: FormData) => [...f.values()].reduce((n, v) => n + (v instanceof Blob ? v.size : 0), 0);

/** onStatus: thông báo từng bước xử lý bản vẽ trên trình duyệt (trước khi gửi), null khi bắt đầu gửi. */
/** Tiến độ gửi: phần trăm + số byte đã gửi / tổng byte của yêu cầu (khi trình duyệt biết). */
export type ProgressFn = (pct: number, loaded?: number, total?: number) => void;

export async function upload<T>(path: string, form: FormData, onProgress?: ProgressFn,
  onStatus?: (msg: string | null, info?: import('@/processing/process').StageInfo) => void): Promise<T> {
  const file = form.get('file');
  const doc = DOCUMENT_UPLOAD.exec(path);
  if (doc && file instanceof File && file.size > SPLIT_UPLOAD_BYTES) {
    // File Kho tài liệu lớn: gửi theo từng phần 8 MB (gửi một lần bị cắt kết nối / vượt giới hạn 50 MB)
    onStatus?.('Đang tính mã kiểm tra file…');
    const sha256 = await sha256Hex(file);
    onStatus?.(null);
    return sendChunked<T>(`${doc[1]}/multipart`, file, {
      start: { name: file.name, size: file.size },
      partQuery: { name: file.name },
      complete: { name: file.name, sha256 },
    }, onProgress);
  }
  if (DRAWING_UPLOAD.test(path) && file instanceof File) {
    const { kindOf, processFileOffThread } = await import('@/processing/process');
    const kind = kindOf(file.name);
    if (kind) {
      // Tạm dừng xử lý nền (dựng tile lớp ảnh…) để tab không hết bộ nhớ khi dựng bản vẽ lớn
      const bg = await import('@/processing/processor');
      onStatus?.('Đang tạm dừng việc nền (dựng tile lớp ảnh)…');
      await bg.beginForegroundWork();
      try {
        onProgress?.(0);
        const out = await processFileOffThread(file, kind, { onProgress: onStatus }).finally(() => onStatus?.(null));
        // PDF quá nặng / dựng quá giờ: báo ngay, không gửi file gốc (có thể vài trăm MB) lên chỉ để nhận trạng thái lỗi
        const err = String(out.get('error') ?? '');
        if (kind === 'pdf' && /quá lớn để dựng|không dựng xong bản vẽ PDF/.test(err)) throw new ApiError(400, err);
        if (file.size + blobBytes(out) > SPLIT_UPLOAD_BYTES) {
          // 1) File gốc gửi từng phần (máy chủ để "chờ xử lý") → 2) giữ quyền xử lý để tab nền không xử lý lại → 3) gửi kết quả
          onStatus?.('Đang tính mã kiểm tra file…');
          const sha256 = await sha256Hex(file);
          const replaces = form.get('replacesFileId');
          onStatus?.('Đang gửi file gốc lên máy chủ…');
          const created = await sendChunked<{ id: string; duplicateOf?: unknown }>(`${path}/multipart`, file, {
            start: { name: file.name },
            partQuery: { name: file.name },
            complete: { name: file.name, sha256, replacesFileId: typeof replaces === 'string' && replaces ? replaces : undefined },
          }, onProgress);
          onStatus?.('Đang gửi kết quả xử lý (ảnh bản vẽ đã dựng)…');
          onProgress?.(0);
          try {
            await fetch(`${BASE}/admin/files/${created.id}/claim`, { method: 'POST', credentials: 'include' });
            const done = await sendArtifacts<Record<string, unknown>>(created.id, out, onProgress);
            return { ...done, duplicateOf: created.duplicateOf ?? null } as T;
          } catch (e) {
            throw new ApiError((e as ApiError).status ?? 0,
              `Đã lưu file gốc nhưng chưa gửi được kết quả xử lý (${(e as Error).message}). Trang quản trị sẽ tự xử lý lại sau ít phút.`);
          } finally {
            onStatus?.(null);
          }
        }
        out.forEach((v, k) => form.set(k, v));
        return await sendForm<T>(path, form, onProgress);
      } finally {
        bg.endForegroundWork();
      }
    }
  } else if (file instanceof File) {
    // Ảnh sản phẩm / tin tức / panorama / chân dung: thu nhỏ, xoay chiều, xoá EXIF ngay trên trình duyệt
    const { prepareUpload } = await import('@/processing/uploads');
    try {
      await prepareUpload(path, form);
    } catch (e) {
      const msg = (e as Error).message;
      throw new ApiError(400, /^Không đọc được ảnh/.test(msg) ? msg : `Không đọc được ảnh: ${msg}`);
    }
  }
  return sendForm<T>(path, form, onProgress);
}

/**
 * Mỗi phần khi tải theo phần (R2 multipart: các phần trừ phần cuối bằng nhau, ≥ 5 MiB).
 * Một yêu cầu 78 MB gửi liền vẫn bị cắt giữa chừng trên production; chia phần thì mỗi yêu cầu ngắn, lỗi mạng gửi lại phần đó.
 */
const PART_BYTES = 8 * 1024 * 1024;

/**
 * Tải một Blob theo phần: POST base[?startQuery] → {uploadId, fileId?} → PUT root/<n>?uploadId=… từng phần
 * (thử lại tối đa 3 lần khi lỗi mạng/5xx) → POST root/complete. root = base/<fileId> nếu máy chủ cấp fileId.
 */
async function sendChunked<T>(
  base: string,
  blob: Blob,
  opts: { start?: Record<string, unknown>; startQuery?: Record<string, string>; partQuery?: Record<string, string>; complete?: Record<string, unknown> },
  onProgress?: ProgressFn,
): Promise<T> {
  const sq = opts.startQuery ? `?${new URLSearchParams(opts.startQuery)}` : '';
  const s = await api<{ uploadId: string; fileId?: string }>(`${base}${sq}`, { method: 'POST', body: opts.start ?? {} });
  const root = s.fileId ? `${base}/${s.fileId}` : base;
  const n = Math.max(1, Math.ceil(blob.size / PART_BYTES));
  const parts: { part: number; etag: string }[] = [];
  for (let i = 0; i < n; i++) {
    const chunk = blob.slice(i * PART_BYTES, Math.min(blob.size, (i + 1) * PART_BYTES), blob.type);
    const qs = new URLSearchParams({ uploadId: s.uploadId, ...opts.partQuery });
    for (let attempt = 1; ; attempt++) {
      try {
        parts.push(await send<{ part: number; etag: string }>('PUT', `${root}/${i + 1}?${qs}`, chunk,
          (p, loaded) => {
            // tiến độ theo byte của cả file (không chỉ của phần đang gửi)
            const sent = Math.min(blob.size, i * PART_BYTES + (loaded ?? (p / 100) * chunk.size));
            onProgress?.(Math.min(99, Math.round((sent / Math.max(1, blob.size)) * 100)), sent, blob.size);
          }));
        break;
      } catch (e) {
        const st = (e as ApiError).status ?? 0;
        if (attempt >= 3 || (st >= 400 && st < 500)) throw e;
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
  }
  const done = await api<T>(`${root}/complete`, { method: 'POST', body: { uploadId: s.uploadId, parts, ...opts.complete } });
  onProgress?.(100, blob.size, blob.size);
  return done;
}

/** Mã SHA-256 (hex) của file – máy chủ dùng để phát hiện file trùng khi file gốc gửi dạng thô. */
async function sha256Hex(b: Blob): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()));
  return [...d].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/**
 * Gửi kết quả xử lý cho file đang chờ: ảnh lớn (ảnh trang PDF, ảnh hiển thị, hình học CAD) gửi thô từng cái,
 * phần còn lại (trạng thái, metadata, ảnh nhỏ) qua multipart kèm staged=<tên,…>.
 */
export async function sendArtifacts<T>(fileId: string, out: FormData, onProgress?: ProgressFn): Promise<T> {
  const rest = new FormData();
  const staged: string[] = [];
  const big = ['rendered', 'display', 'source'].filter((k) => { const v = out.get(k); return v instanceof Blob && v.size > STAGE_BYTES; });
  out.forEach((v, k) => { if (!big.includes(k)) rest.append(k, v); });
  // tiến độ chung cho mọi kết quả (ảnh trang PDF, ảnh hiển thị, phần còn lại) theo byte
  const total = Math.max(1, blobBytes(out));
  let done = 0;
  const part = (size: number): ProgressFn => (p, loaded) => {
    const sent = Math.min(total, done + Math.min(size, loaded ?? (p / 100) * size));
    onProgress?.(Math.min(99, Math.round((sent / total) * 100)), sent, total);
  };
  for (const k of big) {
    const blob = out.get(k) as Blob;
    if (blob.size > PART_BYTES) {
      await sendChunked(`/admin/files/${fileId}/staged/${k}/multipart`, blob, { startQuery: { type: blob.type } }, part(blob.size));
    } else {
      await send('PUT', `/admin/files/${fileId}/staged/${k}`, blob, part(blob.size));
    }
    done += blob.size;
    staged.push(k);
  }
  if (staged.length) rest.set('staged', staged.join(','));
  const r = await send<T>('POST', `/admin/files/${fileId}/artifacts`, rest, part(Math.max(1, total - done)));
  onProgress?.(100, total, total);
  return r;
}

function sendForm<T>(path: string, form: FormData, onProgress?: ProgressFn): Promise<T> {
  return send<T>('POST', path, form, onProgress);
}

function send<T>(method: 'POST' | 'PUT', path: string, body: FormData | Blob, onProgress?: ProgressFn): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, `${BASE}${path}`);
    if (body instanceof Blob) xhr.setRequestHeader('Content-Type', body.type || 'application/octet-stream');
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100), e.loaded, e.total); };
    xhr.onerror = () => reject(new ApiError(0, 'Không kết nối được máy chủ API.'));
    xhr.onload = () => {
      let data: { message?: string | string[] } | null = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* không phải JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data as T);
      const msg = xhr.status === 413 ? 'File quá lớn so với giới hạn cho phép.' : data?.message;
      reject(new ApiError(xhr.status, Array.isArray(msg) ? msg.join('; ') : msg || `Lỗi ${xhr.status}`));
    };
    xhr.send(body);
  });
}

export const FILE_STATUS_LABEL: Record<string, string> = {
  queued: 'Chờ xử lý', processing: 'Đang xử lý', ready: 'Sẵn sàng', failed: 'Lỗi xử lý', rejected: 'Bị từ chối', unsupported: 'Chưa hỗ trợ',
};
export const GEOREF_STATUS_LABEL: Record<string, string> = {
  draft: 'Nháp', review: 'Chờ duyệt', published: 'Đang công bố', superseded: 'Phiên bản cũ',
};

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const STATUS_LABEL: Record<string, string> = {
  draft: 'Nháp', review: 'Chờ duyệt', published: 'Đã công bố', archived: 'Lưu trữ',
};
export const VISIBILITY_LABEL: Record<string, string> = {
  public: 'Công khai', private: 'Riêng tư', internal: 'Nội bộ',
};
export const ROLE_LABEL: Record<string, string> = {
  SUPER_ADMIN: 'Super Admin', ADMIN: 'Quản trị', GIS_EDITOR: 'GIS Editor', SALES: 'Kinh doanh', CUSTOMER: 'Khách hàng',
};
export const NEWS_STATUS_LABEL: Record<string, string> = {
  draft: 'Nháp', published: 'Đã đăng', archived: 'Đã xoá (lưu trữ)',
};
