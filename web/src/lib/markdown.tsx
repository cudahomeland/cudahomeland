import { Fragment, type ReactNode } from 'react';

/**
 * Hiển thị nội dung bài viết (Markdown đơn giản) thành phần tử React – KHÔNG chèn HTML thô, nên không chạy được mã độc.
 * Hỗ trợ:
 *   ## Tiêu đề lớn   ### Tiêu đề nhỏ
 *   **đậm**   *nghiêng*   [chữ](https://liên-kết)
 *   - danh sách   1. danh sách đánh số   > trích dẫn
 *   ![chú thích](địa-chỉ-ảnh)   (ảnh nằm riêng một dòng)
 * Xuống dòng = xuống dòng; dòng trống = đoạn mới.
 */

/** Tên miền của chính website (cũ và mới): link tuyệt đối tới đây được đổi thành đường dẫn nội bộ. */
const OWN_HOST = /^(www\.)?cudahomeland\.(vn|com)$/i;

/** Link tuyệt đối về chính website → đường dẫn "/…" (link nội bộ, không đi vòng qua chuyển hướng tên miền cũ; bỏ tham số utm_*). */
function ownPath(u: string): string | null {
  try {
    const x = new URL(u);
    if (!OWN_HOST.test(x.hostname)) return null;
    for (const k of [...x.searchParams.keys()]) if (/^utm_/i.test(k)) x.searchParams.delete(k);
    return x.pathname + x.search + x.hash;
  } catch {
    return null;
  }
}

/** Chỉ cho phép liên kết http(s) hoặc đường dẫn nội bộ "/…" (chặn javascript:, data:, //host…). */
export function safeUrl(raw: string): string | null {
  const u = raw.trim();
  if (/^https?:\/\/[^\s]+$/i.test(u)) return ownPath(u) ?? u;
  if (/^\/(?!\/)[^\s]*$/.test(u)) return u;
  return null;
}

const INLINE = /\*\*(.+?)\*\*|\*(.+?)\*|\[([^\]]+)\]\(([^)\s]+)\)/;

function inline(text: string, key = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  let n = 0;
  while (rest) {
    const m = INLINE.exec(rest);
    if (!m) { out.push(rest); break; }
    if (m.index > 0) out.push(rest.slice(0, m.index));
    const k = `${key}-${n++}`;
    if (m[1] !== undefined) out.push(<strong key={k}>{inline(m[1], k)}</strong>);
    else if (m[2] !== undefined) out.push(<em key={k}>{inline(m[2], k)}</em>);
    else {
      const href = safeUrl(m[4]);
      const label = inline(m[3], k);
      if (!href) out.push(<Fragment key={k}>{label}</Fragment>);
      else if (href.startsWith('/')) out.push(<a key={k} href={href}>{label}</a>);
      else out.push(<a key={k} href={href} target="_blank" rel="noopener noreferrer nofollow">{label}</a>);
    }
    rest = rest.slice(m.index + m[0].length);
  }
  return out;
}

/** Các dòng trong một đoạn: giữ xuống dòng như người viết gõ. */
function lines(ls: string[], key: string): ReactNode[] {
  return ls.flatMap((l, i) => (i ? [<br key={`${key}-br${i}`} />, ...inline(l, `${key}-${i}`)] : inline(l, `${key}-${i}`)));
}

const IMAGE_LINE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/;

/**
 * Nhận ra đường link video YouTube (youtube.com/watch?v=…, youtu.be/…, /shorts/…, /live/…, /embed/…).
 * Trả về mã video (11 ký tự) + giây bắt đầu, hoặc null nếu không phải video YouTube.
 */
export function youtubeVideo(raw: string): { id: string; start: number; short: boolean } | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  let id: string | null = null;
  let short = false;
  if (host === 'youtu.be') id = u.pathname.split('/')[1] ?? null;
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0] === 'watch') id = u.searchParams.get('v');
    else if (['shorts', 'live', 'embed', 'v'].includes(parts[0])) { id = parts[1] ?? null; short = parts[0] === 'shorts'; }
  }
  if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  const t = u.searchParams.get('t') ?? u.searchParams.get('start') ?? '';
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(t);
  const start = m ? (Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) : 0;
  return { id, start, short };
}

/** Ảnh hoặc video nằm riêng một dòng trong bài (dùng cho khung "Ảnh và video trong bài" ở trang soạn bài). */
export type MediaItem =
  | { line: number; kind: 'image'; url: string; caption: string }
  | { line: number; kind: 'video'; url: string; caption: string; id: string; short: boolean };

export function mediaOf(source: string): MediaItem[] {
  const out: MediaItem[] = [];
  source.split('\n').forEach((raw, line) => {
    const t = raw.trim();
    const vid = videoLine(t);
    if (vid) {
      const md = /^\[([^\]]*)\]\(([^)\s]+)\)$/.exec(t);
      out.push({ line, kind: 'video', url: md ? md[2] : t, caption: vid.caption, id: vid.id, short: vid.short });
      return;
    }
    const img = IMAGE_LINE.exec(t);
    if (img && safeUrl(img[2])) out.push({ line, kind: 'image', url: img[2], caption: img[1] });
  });
  return out;
}

/** Chú thích an toàn để đặt trong [ ]: bỏ ngoặc vuông, xuống dòng; tối đa 200 ký tự. */
export const cleanCaption = (s: string) => s.replace(/[[\]\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').slice(0, 200);

/** Viết lại dòng của ảnh/video với chú thích mới. */
export function mediaLineText(m: MediaItem, caption: string): string {
  const c = cleanCaption(caption);
  if (m.kind === 'image') return `![${c}](${m.url})`;
  return c.trim() ? `[${c}](${m.url})` : m.url;
}

/** Chú thích trống hoặc vô nghĩa (mã số, tên file máy ảnh) → nhắc người viết sửa. */
export function weakCaption(c: string): boolean {
  const t = c.trim();
  return t.length < 4 || /^[0-9a-f-]{16,}$/i.test(t) || /^(img|dsc|pxl|screenshot|photo|image|z)[-_ ]?\d+/i.test(t);
}

/** Một dòng chỉ có link YouTube (dán thẳng, hoặc dạng [chữ](link)) → nhúng video. */
function videoLine(t: string) {
  const md = /^\[([^\]]*)\]\(([^)\s]+)\)$/.exec(t);
  const url = md ? md[2] : t;
  if (!/^https?:\/\/\S+$/i.test(url)) return null;
  const v = youtubeVideo(url);
  return v ? { ...v, caption: md?.[1] ?? '' } : null;
}
const UL = /^[-*+]\s+(.*)$/;
const OL = /^\d+[.)]\s+(.*)$/;

/** Chữ thuần của tiêu đề (bỏ **, *, [](…)) – dùng cho mục lục. */
const plain = (s: string) => s.replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1').replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1').trim();

/** Các tiêu đề ## / ### trong bài theo thứ tự, id "muc-1", "muc-2"… khớp với <Markdown anchors />. */
export function headingsOf(source: string): { id: string; text: string; level: 2 | 3 }[] {
  return source.replace(/\r\n?/g, '\n').split('\n')
    .map((l) => /^(#{1,3})\s+(.*)$/.exec(l.trim()))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m, k) => ({ id: `muc-${k + 1}`, text: plain(m[2]), level: m[1].length === 3 ? 3 : 2 }));
}

export function Markdown({ source, className = 'md', anchors = false }: { source: string; className?: string; anchors?: boolean }) {
  const src = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let b = 0;
  let hn = 0;
  const isBlockStart = (l: string) => /^#{1,3}\s/.test(l) || UL.test(l) || OL.test(l) || l.startsWith('>') || IMAGE_LINE.test(l.trim()) || !!videoLine(l.trim());

  while (i < src.length) {
    const line = src[i];
    const t = line.trim();
    const key = `b${b++}`;
    if (!t) { i++; continue; }

    const h = /^(#{1,3})\s+(.*)$/.exec(t);
    if (h) {
      const content = inline(h[2], key);
      const id = anchors ? `muc-${++hn}` : undefined;
      blocks.push(h[1].length === 3 ? <h3 key={key} id={id}>{content}</h3> : <h2 key={key} id={id}>{content}</h2>);
      i++; continue;
    }

    const vid = videoLine(t);
    if (vid) {
      const src = `https://www.youtube-nocookie.com/embed/${vid.id}?rel=0${vid.start ? `&start=${vid.start}` : ''}`;
      blocks.push(
        <figure key={key} className={`md-video${vid.short ? ' short' : ''}`}>
          <div className="md-video-frame">
            <iframe src={src} title={vid.caption || 'Video YouTube'} loading="lazy" allowFullScreen
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              referrerPolicy="strict-origin-when-cross-origin" />
          </div>
          {vid.caption && <figcaption>{vid.caption}</figcaption>}
        </figure>,
      );
      i++; continue;
    }

    const img = IMAGE_LINE.exec(t);
    if (img) {
      const url = safeUrl(img[2]);
      if (url) {
        blocks.push(
          <figure key={key}>
            <img src={url} alt={img[1]} loading="lazy" />
            {img[1] && <figcaption>{img[1]}</figcaption>}
          </figure>,
        );
      }
      i++; continue;
    }

    if (UL.test(t) || OL.test(t)) {
      const ordered = !UL.test(t);
      const re = ordered ? OL : UL;
      const items: ReactNode[] = [];
      while (i < src.length && re.test(src[i].trim())) {
        items.push(<li key={`${key}-${items.length}`}>{inline(re.exec(src[i].trim())![1], `${key}-${items.length}`)}</li>);
        i++;
      }
      blocks.push(ordered ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>);
      continue;
    }

    if (t.startsWith('>')) {
      const ls: string[] = [];
      while (i < src.length && src[i].trim().startsWith('>')) { ls.push(src[i].trim().replace(/^>\s?/, '')); i++; }
      blocks.push(<blockquote key={key}>{lines(ls, key)}</blockquote>);
      continue;
    }

    const ls: string[] = [];
    while (i < src.length && src[i].trim() && (ls.length === 0 || !isBlockStart(src[i].trim()))) { ls.push(src[i].trim()); i++; }
    blocks.push(<p key={key}>{lines(ls, key)}</p>);
  }

  return <div className={className}>{blocks}</div>;
}

/** Ngày giờ hiển thị kiểu Việt Nam (giờ Hà Nội). */
export function fmtNewsDate(iso: string | null, withTime = false): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString('vi-VN', {
    day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  });
}
