import type { APIRoute } from 'astro';
import { allNews, allProperties, xml } from '@/server/feed';
import { propertyHref } from '@/shared/types';

export const GET: APIRoute = async ({ site }) => {
  const base = site!;
  const [news, props] = await Promise.all([allNews(), allProperties()]);
  const u = (path: string, lastmod?: string | null, priority = '0.6', freq = 'weekly') =>
    `<url><loc>${xml(new URL(path, base).href)}</loc>${lastmod ? `<lastmod>${lastmod.slice(0, 10)}</lastmod>` : ''}<changefreq>${freq}</changefreq><priority>${priority}</priority></url>`;
  const urls = [
    u('/', null, '1.0', 'daily'),
    u('/tin-tuc', news[0]?.publishedAt, '0.8', 'daily'),
    u('/tai-lieu', null, '0.6'),
    u('/lien-he', null, '0.5', 'monthly'),
    // Dự án mở trên trang chủ qua ?project= (canonical là "/") nên không liệt kê riêng – tránh URL trùng lặp
    ...news.map((n) => u(`/tin-tuc/${n.slug}`, n.publishedAt, '0.7', 'monthly')),
    ...props.map((p) => u(propertyHref(p), null, '0.7')),
  ];
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
  return new Response(body, { headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=600, s-maxage=3600' } });
};
