import type { APIRoute } from 'astro';
import { allDocuments, allNews, allProjects, allProperties, xml } from '@/server/feed';
import { catKey, documentHref, highriseHref, newsCatHref, projectHref, propertyHref, type HighriseBuilding, type NewsCategories } from '@/shared/types';
import { apiGet } from '@/server/api';

export const GET: APIRoute = async ({ site }) => {
  const base = site!;
  const [news, props, projects, docs, hr, cats] = await Promise.all([allNews(), allProperties(), allProjects(), allDocuments(), apiGet<{ buildings: HighriseBuilding[] }>('/highrise'), apiGet<NewsCategories>('/news-categories')]);
  const u = (path: string, lastmod?: string | null, priority = '0.6', freq = 'weekly') =>
    `<url><loc>${xml(new URL(path, base).href)}</loc>${lastmod ? `<lastmod>${lastmod.slice(0, 10)}</lastmod>` : ''}<changefreq>${freq}</changefreq><priority>${priority}</priority></url>`;
  const urls = [
    u('/', null, '1.0', 'daily'),
    u('/tin-tuc', news[0]?.publishedAt, '0.8', 'daily'),
    ...(cats?.groups ?? []).map((g) => u(newsCatHref(catKey(g)), null, '0.7', 'daily')),
    u('/cao-tang', null, '0.8'),
    ...(hr?.buildings ?? []).map((b) => u(highriseHref(b), null, '0.7')),
    u('/tai-lieu', null, '0.6'),
    u('/lien-he', null, '0.5', 'monthly'),
    ...projects.filter((p) => p.code).map((p) => u(projectHref(p), null, '0.9', 'daily')),
    ...news.map((n) => u(`/tin-tuc/${n.slug}`, n.publishedAt, '0.7', 'monthly')),
    ...props.map((p) => u(propertyHref(p), null, '0.7')),
    ...docs.map((d) => u(documentHref(d), d.updatedAt, '0.6', 'monthly')),
  ];
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
  return new Response(body, { headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=600, s-maxage=3600' } });
};
