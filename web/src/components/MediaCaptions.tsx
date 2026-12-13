'use client';

import { useEffect, useState } from 'react';
import { mediaLineText, mediaOf, weakCaption, type MediaItem } from '@/lib/markdown';

/**
 * Khung "Ảnh và video trong bài" ở trang soạn bài: xem ngay ảnh/video đã chèn
 * và gõ chú thích cho từng cái (chú thích = chữ mô tả cho Google, hiện dưới ảnh/video).
 */
export function MediaCaptions({ content, onChange, onLocate }: {
  content: string;
  onChange: (content: string) => void;
  /** Đưa con trỏ trong ô soạn bài tới dòng của ảnh/video */
  onLocate: (line: number) => void;
}) {
  const items = mediaOf(content);
  if (!items.length) return null;

  const replaceLine = (m: MediaItem, text: string | null) => {
    const lines = content.split('\n');
    if (text === null) lines.splice(m.line, 1);
    else lines[m.line] = lines[m.line].replace(lines[m.line].trim(), text);
    onChange(lines.join('\n'));
  };
  const missing = items.filter((m) => weakCaption(m.caption)).length;

  return (
    <section className="media-caps">
      <header>
        <b>🖼 Ảnh và video trong bài ({items.length})</b>
        {missing > 0
          ? <span className="media-caps-warn">⚠ {missing} mục chưa có chú thích</span>
          : <span className="media-caps-ok">✓ Đã có đủ chú thích</span>}
      </header>
      <p className="muted small">
        Chú thích hiện dưới ảnh/video và giúp Google hiểu nội dung (tăng khả năng bài xuất hiện khi tìm kiếm).
        Viết ngắn gọn, đúng nội dung, có tên dự án – VD: <i>Phối cảnh chung cư NOXH Khu đô thị Thanh Hà nhìn từ hồ điều hoà</i>.
      </p>
      <div className="media-caps-list">
        {items.map((m, k) => {
          const weak = weakCaption(m.caption);
          return (
            <div key={`${m.line}-${m.url}`} className={`media-cap${weak ? ' weak' : ''}`}>
              <div className={`media-cap-thumb${m.kind === 'video' ? ' video' : ''}`}>
                <Thumb src={m.kind === 'video' ? `https://i.ytimg.com/vi/${m.id}/hqdefault.jpg` : m.url} alt={m.caption} />
                {m.kind === 'video' && <span className="media-cap-play" aria-hidden>▶</span>}
              </div>
              <div className="media-cap-body">
                <small className="muted">
                  {k + 1}. {m.kind === 'image' ? 'Ảnh' : m.short ? 'Video YouTube Shorts' : 'Video YouTube'}
                </small>
                <input value={m.caption} maxLength={200}
                  placeholder={m.kind === 'image' ? 'Chú thích ảnh: ảnh chụp gì, ở đâu…' : 'Chú thích video: video về gì, dự án nào…'}
                  onChange={(e) => replaceLine(m, mediaLineText(m, e.target.value))}
                  aria-label={`Chú thích ${m.kind === 'image' ? 'ảnh' : 'video'} ${k + 1}`} />
                {weak && <small className="media-cap-hint">Chưa có chú thích rõ nghĩa – nên mô tả nội dung {m.kind === 'image' ? 'ảnh' : 'video'}.</small>}
                <span className="media-cap-actions">
                  <button type="button" className="link" onClick={() => onLocate(m.line)}>Tới vị trí trong bài</button>
                  {m.kind === 'video' && <a href={m.url} target="_blank" rel="noopener noreferrer">Mở trên YouTube ↗</a>}
                  <button type="button" className="link danger" onClick={() => { if (confirm('Bỏ mục này khỏi bài viết?')) replaceLine(m, null); }}>Bỏ khỏi bài</button>
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Ảnh xem trước: lỗi tải (máy chủ bận, ảnh vừa tải lên) thì thử lại tối đa 3 lần, vẫn lỗi thì báo rõ. */
function Thumb({ src, alt }: { src: string; alt: string }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => { setAttempt(0); setFailed(false); }, [src]);
  if (failed) return <span className="media-cap-broken">Không tải được ảnh<br /><button type="button" className="link" onClick={() => { setFailed(false); setAttempt((a) => a + 1); }}>Thử lại</button></span>;
  const url = attempt ? `${src}${src.includes('?') ? '&' : '?'}r=${attempt}` : src;
  return (
    <img key={url} src={url} alt={alt}
      onError={() => { if (attempt < 3) setTimeout(() => setAttempt((a) => a + 1), 1000 * (attempt + 1)); else setFailed(true); }} />
  );
}
