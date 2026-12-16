import type { APIRoute } from 'astro';
import { apiGet, clip, fmtPrice, SITE_DESCRIPTION, SITE_NAME, SITE_TAGLINE } from '@/server/api';
import { allNews, allProjects } from '@/server/feed';
import type { Page, PropertySummary, SiteSettings } from '@/shared/types';
import { PROPERTY_TYPE_LABEL, SALE_STATUS_LABEL, projectHref, propertyHref } from '@/shared/types';

// llms.txt (https://llmstxt.org): bản tóm tắt Markdown để trợ lý AI hiểu nhanh website và trích dẫn đúng nguồn.
export const GET: APIRoute = async ({ site }) => {
  const abs = (p: string) => new URL(p, site).href;
  const [projects, news, props, settings] = await Promise.all([
    allProjects(),
    allNews(),
    apiGet<Page<PropertySummary>>('/properties?limit=100'),
    apiGet<SiteSettings>('/site-settings'),
  ]);
  const c = settings?.contact;
  const lines = [
    `# ${SITE_NAME}`,
    '',
    `> ${SITE_TAGLINE}. ${SITE_DESCRIPTION}`,
    '',
    'Nội dung bằng tiếng Việt. Giá tính bằng VNĐ; diện tích m²; toạ độ WGS84 (kinh độ, vĩ độ).',
    c?.hotline || c?.email || c?.address
      ? `Liên hệ: ${[c?.companyName, c?.hotline && `hotline ${c.hotline}`, c?.email, c?.address].filter(Boolean).join(' · ')}`
      : '',
    '',
    '## Trang chính',
    `- [Bản đồ dự án](${abs('/')}): bản đồ GIS tương tác các dự án, quy hoạch, lô đất, ảnh 360° và 3D`,
    `- [Tin tức](${abs('/tin-tuc')}): tin dự án, tiến độ, chính sách bán hàng`,
    `- [Kho tài liệu](${abs('/tai-lieu')}): sơ đồ, bản vẽ, hợp đồng, biểu mẫu`,
    `- [Liên hệ](${abs('/lien-he')})`,
    '',
    '## Dự án',
    ...projects.map((p) => `- [${p.name}](${abs(projectHref(p))})${[p.projectType, p.province].filter(Boolean).length ? `: ${[p.projectType, p.province].filter(Boolean).join(', ')}` : ''}${p.description ? ` – ${clip(p.description, 200)}` : ''}`),
    '',
    '## Sản phẩm đang chào bán (mới nhất)',
    ...(props?.items ?? []).map(
      (p) => `- [${p.title || `${PROPERTY_TYPE_LABEL[p.propertyType]} ${p.code}`}](${abs(propertyHref(p))}): ${PROPERTY_TYPE_LABEL[p.propertyType]}${p.areaM2 ? `, ${p.areaM2} m²` : ''}, ${fmtPrice(p.price)}, ${SALE_STATUS_LABEL[p.saleStatus]}`,
    ),
    '',
    '## Tin tức',
    ...news.slice(0, 50).map((n) => `- [${n.title}](${abs(`/tin-tuc/${n.slug}`)})${n.summary ? `: ${clip(n.summary, 180)}` : ''}`),
    '',
    '## Tuỳ chọn',
    `- [Sitemap](${abs('/sitemap.xml')})`,
    `- [RSS tin tức](${abs('/rss.xml')})`,
    '',
  ];
  return new Response(lines.join('\n'), { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=600, s-maxage=3600' } });
};
