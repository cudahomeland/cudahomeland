const BASE = process.env.NEXT_PUBLIC_API_URL || '/api/v1';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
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
    throw new ApiError(res.status, Array.isArray(msg) ? msg.join('; ') : msg || `Lỗi ${res.status}`);
  }
  return data as T;
}

/** Tải file lên (multipart). Có tiến độ % qua XMLHttpRequest. */
/** Bản vẽ tải lên được xử lý ngay trên trình duyệt (DXF → GeoJSON, PDF → ảnh, ảnh → bản hiển thị) rồi gửi kèm. */
const DRAWING_UPLOAD = /^\/admin\/projects\/[0-9a-f-]{36}\/files$/i;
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
export async function upload<T>(path: string, form: FormData, onProgress?: (pct: number) => void, onStatus?: (msg: string | null) => void): Promise<T> {
  const file = form.get('file');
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
        if (file.size + blobBytes(out) > SPLIT_UPLOAD_BYTES) {
          // 1) File gốc gửi thô (máy chủ để "chờ xử lý") → 2) giữ quyền xử lý để tab nền không xử lý lại → 3) gửi kết quả
          onStatus?.('Đang tính mã kiểm tra file…');
          const qs = new URLSearchParams({ name: file.name, sha256: await sha256Hex(file) });
          const replaces = form.get('replacesFileId');
          if (typeof replaces === 'string' && replaces) qs.set('replacesFileId', replaces);
          onStatus?.(null);
          const created = await send<{ id: string; duplicateOf?: unknown }>('PUT', `${path}/raw?${qs}`, file, onProgress);
          onStatus?.('Đang gửi kết quả xử lý…');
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
      throw new ApiError(400, `Không đọc được ảnh: ${(e as Error).message}`);
    }
  }
  return sendForm<T>(path, form, onProgress);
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
export async function sendArtifacts<T>(fileId: string, out: FormData, onProgress?: (pct: number) => void): Promise<T> {
  const rest = new FormData();
  const staged: string[] = [];
  const big = ['rendered', 'display', 'source'].filter((k) => { const v = out.get(k); return v instanceof Blob && v.size > STAGE_BYTES; });
  out.forEach((v, k) => { if (!big.includes(k)) rest.append(k, v); });
  for (const k of big) {
    await send('PUT', `/admin/files/${fileId}/staged/${k}`, out.get(k) as Blob, onProgress);
    staged.push(k);
  }
  if (staged.length) rest.set('staged', staged.join(','));
  return send<T>('POST', `/admin/files/${fileId}/artifacts`, rest, onProgress);
}

function sendForm<T>(path: string, form: FormData, onProgress?: (pct: number) => void): Promise<T> {
  return send<T>('POST', path, form, onProgress);
}

function send<T>(method: 'POST' | 'PUT', path: string, body: FormData | Blob, onProgress?: (pct: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, `${BASE}${path}`);
    if (body instanceof Blob) xhr.setRequestHeader('Content-Type', body.type || 'application/octet-stream');
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100)); };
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
