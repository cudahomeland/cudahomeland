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
 * File gốc + kết quả xử lý vượt mức này → gửi làm hai lần (file gốc, rồi kết quả qua /admin/files/:id/artifacts).
 * Worker API đọc cả yêu cầu vào bộ nhớ (giới hạn 128 MB/Worker); một yêu cầu ~60 MB (PDF A0 20 MB + ảnh dựng)
 * làm Worker vượt bộ nhớ và trình duyệt báo "Không kết nối được máy chủ API".
 */
const SPLIT_UPLOAD_BYTES = 30 * 1024 * 1024;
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
          // 1) File gốc (máy chủ để "chờ xử lý") → 2) giữ quyền xử lý để tab nền không xử lý lại → 3) gửi kết quả
          const created = await sendForm<{ id: string; duplicateOf?: unknown }>(path, form, onProgress);
          onStatus?.('Đang gửi kết quả xử lý…');
          onProgress?.(0);
          try {
            await fetch(`${BASE}/admin/files/${created.id}/claim`, { method: 'POST', credentials: 'include' });
            const done = await sendForm<Record<string, unknown>>(`/admin/files/${created.id}/artifacts`, out, onProgress);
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

function sendForm<T>(path: string, form: FormData, onProgress?: (pct: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${BASE}${path}`);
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
    xhr.send(form);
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
