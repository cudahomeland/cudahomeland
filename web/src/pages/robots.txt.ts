import type { APIRoute } from 'astro';

// Cho phép mọi công cụ tìm kiếm và trợ lý AI (GEO) đọc nội dung công khai; chặn khu quản trị và API.
export const GET: APIRoute = ({ site }) => {
  const body = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /admin',
    'Disallow: /api/',
    'Allow: /api/v1/news-images/',
    'Allow: /api/v1/media/',
    'Allow: /api/v1/documents/',
    '',
    '# Trợ lý AI / công cụ tạo câu trả lời: được phép đọc nội dung công khai',
    ...['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-User', 'Claude-SearchBot', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended', 'CCBot', 'Bingbot']
      .flatMap((b) => [`User-agent: ${b}`, 'Allow: /', 'Disallow: /admin', 'Disallow: /api/', '']),
    `Sitemap: ${new URL('/sitemap.xml', site).href}`,
    '',
  ].join('\n');
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } });
};
