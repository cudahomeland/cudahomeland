import { apiGet } from './api';
import type { DocumentSummary, NewsSummary, Page, PropertySummary, PublicProject } from '@/shared/types';

/** Lấy hết các trang của một danh sách có phân trang (giới hạn an toàn). */
async function all<T>(path: string, max = 5000): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0; offset < max; offset += 100) {
    const p = await apiGet<Page<T>>(`${path}${path.includes('?') ? '&' : '?'}limit=100&offset=${offset}`);
    if (!p) break;
    out.push(...p.items);
    if (p.items.length < 100 || out.length >= p.total) break;
  }
  return out;
}

export const allNews = () => all<NewsSummary>('/news');
export const allProperties = () => all<PropertySummary>('/properties');
export const allProjects = async () => (await apiGet<PublicProject[]>('/projects?limit=2000')) ?? [];

export const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Mọi tài liệu công khai (API trả tối đa 50 mục mỗi trang). */
export async function allDocuments(max = 2000): Promise<DocumentSummary[]> {
  const out: DocumentSummary[] = [];
  for (let offset = 0; offset < max; offset += 50) {
    const p = await apiGet<Page<DocumentSummary>>(`/documents?limit=50&offset=${offset}`);
    if (!p) break;
    out.push(...p.items);
    if (p.items.length < 50 || out.length >= p.total) break;
  }
  return out;
}
