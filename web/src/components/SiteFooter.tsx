'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { SocialLinksBar, useSiteSettings } from './Social';
import { phoneDigits, phoneShown } from './AgentContact';
import { projectHref } from '@/shared/types';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';

/** Chân trang chung cho các trang Tin tức, Kho tài liệu, Liên hệ. Thông tin liên hệ lấy từ Quản trị → Cài đặt. */
export function SiteFooter() {
  const settings = useSiteSettings();
  const c = settings?.contact;
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    fetch(`${API}/projects`).then((r) => (r.ok ? r.json() : [])).then((ps: { id: string; name: string }[]) => setProjects(ps.slice(0, 6))).catch(() => undefined);
  }, []);

  const company = c?.companyName || 'CUDA Home Land';
  const hasContact = c && (c.hotline || c.email || c.address || c.workingHours);

  return (
    <footer className="site-footer">
      <div className="sf-inner">
        <div className="sf-brand">
          <a href="/" className="sf-logo" title="Về trang chủ"><img src="/logo.png" alt="CUDA Home Land" width={161} height={40} /></a>
          <p className="sf-about">Bản đồ quy hoạch, thông tin dự án, tin tức và tài liệu bất động sản – minh bạch, cập nhật, dễ tra cứu.</p>
          <SocialLinksBar className="sf-social" />
        </div>

        <nav className="sf-col" aria-label="Khám phá">
          <h3>Khám phá</h3>
          <a href="/">Bản đồ dự án</a>
          <Link href="/cao-tang">Cao tầng</Link>
          <Link href="/tin-tuc">Tin tức</Link>
          <Link href="/tai-lieu">Kho tài liệu</Link>
          <Link href="/lien-he">Liên hệ</Link>
        </nav>

        {projects.length > 0 && (
          <nav className="sf-col" aria-label="Dự án">
            <h3>Dự án</h3>
            {projects.map((p) => <a key={p.id} href={projectHref(p)}>{p.name}</a>)}
          </nav>
        )}

        <div className="sf-col sf-contact">
          <h3>Liên hệ</h3>
          {c?.hotline && (
            <a href={`tel:${phoneDigits(c.hotline)}`} className="sf-hotline"><span aria-hidden>📞</span> {phoneShown(c.hotline)}</a>
          )}
          {c?.email && <a href={`mailto:${c.email}`}><span aria-hidden>✉️</span> {c.email}</a>}
          {c?.address && <p><span aria-hidden>📍</span> {c.address}</p>}
          {c?.workingHours && <p><span aria-hidden>🕘</span> {c.workingHours}</p>}
          {!hasContact && <p>Cần tư vấn dự án, bảng giá hay pháp lý? Để lại thông tin, chúng tôi sẽ gọi lại cho bạn.</p>}
          <Link href="/lien-he" className="sf-cta">Đăng ký nhận tư vấn →</Link>
        </div>
      </div>

      <div className="sf-bottom">
        <div className="sf-bottom-inner">
          <span>© {new Date().getFullYear()} {company}. Bảo lưu mọi quyền.</span>
          <span className="sf-note">Thông tin quy hoạch mang tính tham khảo, vui lòng đối chiếu văn bản của cơ quan có thẩm quyền.</span>
        </div>
      </div>
    </footer>
  );
}
