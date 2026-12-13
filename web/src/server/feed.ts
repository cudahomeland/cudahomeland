import { apiGet } from './api';
import type { NewsSummary, Page, PropertySummary, PublicProject } from '@/shared/types';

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
