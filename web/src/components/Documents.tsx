'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { DOCUMENT_CATEGORIES, type DocumentFile, type DocumentSummary } from '@/shared/types';
import { fmtNewsDate } from '@/lib/markdown';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';

/** Định dạng có thể mở xem ngay trên trình duyệt */
export const VIEWABLE = new Set(['pdf', 'jpg', 'jpeg', 'png', 'webp']);

/** 1536000 → "1,5 MB" */
export function fmtSize(bytes: number | null): string {
  if (bytes === null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024).toLocaleString('vi-VN')} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} MB`;
}

/** Nhãn màu theo loại file: PDF đỏ, Word xanh dương, Excel xanh lá, PowerPoint cam, ảnh tím, CAD/ZIP xám. */
export function FileBadge({ ext }: { ext: string | null }) {
  const e = (ext ?? '?').toLowerCase();
  const kind = e === 'pdf' ? 'pdf' : /^docx?$/.test(e) ? 'word' : /^xlsx?$/.test(e) ? 'excel' : /^pptx?$/.test(e) ? 'ppt'
    : /^(jpe?g|png|webp)$/.test(e) ? 'img' : 'other';
  return <span className={`file-badge fb-${kind}`} aria-hidden>{e.toUpperCase()}</span>;
}

const IMAGE = /^(jpe?g|png|webp)$/;

/** Một tài liệu trong danh sách công khai: biểu tượng, tên, mô tả, nút Xem / Tải về. Tài liệu nhiều file: Xem mở bộ xem, Tải về nhận cả bộ .zip */
export function DocumentRow({ d }: { d: DocumentSummary }) {
  const [open, setOpen] = useState(false);
  const many = d.files.length > 1;
  const viewable = many ? d.files.some((f) => VIEWABLE.has(f.ext)) : !!d.fileExt && VIEWABLE.has(d.fileExt);
  const total = d.files.reduce((n, f) => n + f.size, 0);
  const cover = many ? d.files.find((f) => IMAGE.test(f.ext)) : undefined;
  return (
    <div className="doc-row">
      {cover ? (
        <button type="button" className="doc-cover" onClick={() => setOpen(true)} title="Xem bộ tài liệu">
          <img src={`${cover.url}&inline=1`} alt="" loading="lazy" />
          <span>{d.files.length} file</span>
        </button>
      ) : <FileBadge ext={d.fileExt} />}
      <div className="doc-info">
        <h3>{d.title}</h3>
        {d.description && <p>{d.description}</p>}
        <div className="doc-meta">
          {d.projects.length ? d.projects.map((p) => (
            <Link key={p.id} href={`/tai-lieu?du-an=${p.id}`} className="news-tag">{p.name}</Link>
          )) : <span className="news-tag">Tài liệu chung</span>}
          <span className="doc-cat">{DOCUMENT_CATEGORIES[d.category]}</span>
          <small className="muted">
            {many ? <><b className="doc-count">{d.files.length} file</b> · {fmtSize(total)}</> : fmtSize(d.fileSize)} · {fmtNewsDate(d.publishedAt)} · ⬇ {d.downloadCount.toLocaleString('vi-VN')} lượt tải
          </small>
        </div>
      </div>
      {d.fileUrl && (
        <div className="doc-actions">
          {viewable && (many
            ? <button type="button" className="btn small" onClick={() => setOpen(true)}>Xem</button>
            : <a className="btn small" href={`${d.fileUrl}&inline=1`} target="_blank" rel="noreferrer">Xem</a>)}
          {many && d.bundleUrl
            ? <a className="btn small primary" href={d.bundleUrl} download title={`Tải cả ${d.files.length} file trong một file .zip`}>Tải về (.zip)</a>
            : <a className="btn small primary" href={d.fileUrl} download={d.fileName ?? undefined}>Tải về</a>}
        </div>
      )}
      {open && <DocumentViewer d={d} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** Bộ xem tài liệu nhiều file: ảnh / PDF xem ngay, lật qua lại bằng nút hoặc phím ← →, Esc để đóng. */
function DocumentViewer({ d, onClose }: { d: DocumentSummary; onClose: () => void }) {
  const [i, setI] = useState(() => Math.max(0, d.files.findIndex((f) => VIEWABLE.has(f.ext))));
  const n = d.files.length;
  const go = useCallback((k: number) => setI((x) => (x + k + n) % n), [n]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
    };
    window.addEventListener('keydown', key);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', key); document.body.style.overflow = overflow; };
  }, [go, onClose]);
  useEffect(() => {
    document.querySelector(`.dv-strip [data-i="${i}"]`)?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }, [i]);
  const f: DocumentFile = d.files[i];
  return (
    <div className="dv" role="dialog" aria-modal="true" aria-label={d.title} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dv-top">
        <div className="dv-title">
          <b>{d.title}</b>
          <small>{i + 1}/{n} · {f.name} · {fmtSize(f.size)}</small>
        </div>
        <div className="dv-actions">
          <a className="btn small" href={f.url} download={f.name}>Tải file này</a>
          {d.bundleUrl && <a className="btn small primary" href={d.bundleUrl} download>Tải cả bộ (.zip)</a>}
          <button type="button" className="dv-close" onClick={onClose} aria-label="Đóng">✕</button>
        </div>
      </div>
      <div className="dv-stage" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        {n > 1 && <button type="button" className="dv-nav prev" onClick={() => go(-1)} aria-label="File trước">‹</button>}
        {IMAGE.test(f.ext) ? <img key={f.id} src={`${f.url}&inline=1`} alt={f.name} />
          : f.ext === 'pdf' ? <iframe key={f.id} src={`${f.url}&inline=1`} title={f.name} />
          : (
            <div className="dv-nopreview">
              <FileBadge ext={f.ext} />
              <p>File {f.ext.toUpperCase()} không xem trước được trên trình duyệt.</p>
              <a className="btn primary" href={f.url} download={f.name}>Tải file này</a>
            </div>
          )}
        {n > 1 && <button type="button" className="dv-nav next" onClick={() => go(1)} aria-label="File sau">›</button>}
      </div>
      {n > 1 && (
        <div className="dv-strip">
          {d.files.map((x, k) => (
            <button key={x.id} type="button" data-i={k} className={k === i ? 'on' : ''} onClick={() => setI(k)} title={x.name}>
              {IMAGE.test(x.ext) ? <img src={`${x.url}&inline=1`} alt="" loading="lazy" /> : <FileBadge ext={x.ext} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Dòng "Tài liệu dự án (N)" ở cột trái trang bản đồ khi chọn dự án. Không có tài liệu thì không hiện. */
export function ProjectDocumentsLink({ projectId }: { projectId: string }) {
  const [total, setTotal] = useState(0);
  useEffect(() => {
    let alive = true;
    setTotal(0);
    fetch(`${API}/documents?projectId=${encodeURIComponent(projectId)}&limit=1`)
      .then((r) => (r.ok ? r.json() : null))
      .then((p) => { if (alive && p) setTotal(p.total); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [projectId]);
  if (!total) return null;
  return (
    <Link href={`/tai-lieu?du-an=${projectId}`} className="side-docs">
      📁 Tài liệu dự án <small>{total}</small>
    </Link>
  );
}
