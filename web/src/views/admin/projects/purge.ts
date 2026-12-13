import type { AdminProject } from '@/shared/types';
import { api } from '@/lib/api';

interface PurgeResult {
  code: string; name: string;
  properties: number; parcels: number; layers: number; files: number; media: number; models: number; panoramas: number;
}

/**
 * Xoá vĩnh viễn một dự án: hỏi người dùng gõ lại mã dự án để xác nhận.
 * Trả về thông báo kết quả, hoặc null nếu người dùng huỷ. Lỗi API được ném ra cho nơi gọi hiển thị.
 */
export async function purgeProject(p: Pick<AdminProject, 'id' | 'code' | 'name'>): Promise<string | null> {
  const typed = window.prompt(
    `XOÁ VĨNH VIỄN dự án "${p.name}"?\n\n`
    + 'Toàn bộ lớp bản đồ, bản vẽ, lô đất, sản phẩm, ảnh, mô hình 3D, ảnh 360 và file đã tải lên của dự án sẽ bị xoá '
    + 'và KHÔNG khôi phục được. Nhật ký hệ thống vẫn giữ lại bản ghi việc xoá.\n\n'
    + `Gõ đúng mã dự án ${p.code} để xác nhận:`,
  );
  if (typed === null) return null;
  if (typed.trim() !== p.code) throw new Error(`Mã xác nhận không khớp (cần gõ ${p.code}). Chưa xoá gì.`);
  const r = await api<PurgeResult>(`/admin/projects/${p.id}/purge`, { method: 'POST', body: { confirmCode: typed.trim() } });
  const parts = [
    [r.properties, 'sản phẩm'], [r.parcels, 'lô đất'], [r.layers, 'lớp bản đồ'], [r.files, 'file bản vẽ'],
    [r.media, 'ảnh/tài liệu'], [r.models, 'mô hình 3D'], [r.panoramas, 'ảnh 360'],
  ].filter(([n]) => (n as number) > 0).map(([n, l]) => `${n} ${l}`);
  return `Đã xoá vĩnh viễn dự án "${r.name}" (${r.code})${parts.length ? ` cùng ${parts.join(', ')}` : ''}.`;
}
