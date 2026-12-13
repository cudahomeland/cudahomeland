import type { APIRoute } from 'astro';
import { SITE_NAME } from '@/server/api';
import { allNews, xml } from '@/server/feed';

export const GET: APIRoute = async ({ site }) => {
  const news = (await allNews()).slice(0, 50);
  const items = news
    .map((n) => {
      const link = new URL(`/tin-tuc/${n.slug}`, site).href;
      return `<item><title>${xml(n.title)}</title><link>${xml(link)}</link><guid isPermaLink="true">${xml(link)}</guid>${n.publishedAt ? `<pubDate>${new Date(n.publishedAt).toUTCString()}</pubDate>` : ''}${n.summary ? `<description>${xml(n.summary)}</description>` : ''}</item>`;
    })
    .join('\n');
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>${xml(`Tin tức ${SITE_NAME}`)}</title><link>${xml(new URL('/tin-tuc', site).href)}</link><description>Tin tức các dự án</description><language>vi</language>\n${items}\n</channel></rss>\n`;
  return new Response(body, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8', 'Cache-Control': 'public, max-age=600, s-maxage=1800' } });
};
