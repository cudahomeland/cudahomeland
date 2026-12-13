'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { AdminNews, AdminProject } from '@/shared/types';
import { api, NEWS_STATUS_LABEL, upload } from '@/lib/api';
import { cleanCaption, fmtNewsDate, Markdown, weakCaption, youtubeVideo } from '@/lib/markdown';
import { MediaCaptions } from '@/components/MediaCaptions';
import { ProjectPicker } from '@/components/ProjectPicker';
import { useCan } from '../../auth-context';

type Form = { title: string; summary: string; content: string; projectIds: string[]; coverImageId: string | null; coverUrl: string | null; featured: boolean };
type Uploaded = { id: string; url: string; thumbUrl: string; width: number; height: number };

const EMPTY: Form = { title: '', summary: '', content: '', projectIds: [], coverImageId: null, coverUrl: null, featured: false };
const fromPost = (n: AdminNews): Form => ({
  title: n.title, summary: n.summary ?? '', content: n.content, projectIds: n.projects.map((p) => p.id), coverImageId: n.coverImageId, coverUrl: n.coverUrl,
  featured: n.featured,
});
const body = (v: Form) => ({
  title: v.title.trim(), summary: v.summary.trim() || null, content: v.content, projectIds: v.projectIds, coverImageId: v.coverImageId,
  featured: v.featured,
});

/** Viết / sửa một bài tin tức. "new" = bài mới: lần lưu đầu tạo bài rồi chuyển sang chế độ sửa. */
export default function NewsEditorPage() {
  const params = useParams<{ id: string }>();
  const canPublish = useCan('news.publish');
  const [postId, setPostId] = useState<string | null>(params.id === 'new' ? null : params.id);
  const [post, setPost] = useState<AdminNews | null>(null);
  const [v, setV] = useState<Form>(EMPTY);
  const [dirty, setDirty] = useState(false);
  const [projects, setProjects] = useState<AdminProject[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const area = useRef<HTMLTextAreaElement>(null);
  const imgInput = useRef<HTMLInputElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api<AdminProject[]>('/admin/projects')
      .then((ps) => setProjects(ps.filter((p) => p.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name, 'vi'))))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (params.id === 'new') return;
    api<AdminNews>(`/admin/news/${params.id}`)
      .then((n) => { setPost(n); setV(fromPost(n)); })
      .catch((e) => setError((e as Error).message));
  }, [params.id]);

  // Rời trang khi còn thay đổi chưa lưu → trình duyệt hỏi lại
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const set = (k: 'title' | 'summary' | 'content') => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    setV((x) => ({ ...x, [k]: e.target.value }));
    setDirty(true);
    setNotice(null);
  };

  /** Lưu (tạo mới nếu chưa có). Trả về bài sau khi lưu. */
  async function save(): Promise<AdminNews> {
    if (v.title.trim().length < 5) throw new Error('Tiêu đề cần ít nhất 5 ký tự.');
    const n = postId
      ? await api<AdminNews>(`/admin/news/${postId}`, { method: 'PATCH', body: body(v) })
      : await api<AdminNews>('/admin/news', { method: 'POST', body: body(v) });
    if (!postId) {
      setPostId(n.id);
      // Đổi địa chỉ sang /admin/news/<id> mà không tải lại trang (giữ nguyên nội dung đang soạn)
      window.history.replaceState(null, '', `/admin/news/${n.id}`);
    }
    setPost(n);
    setDirty(false);
    return n;
  }

  async function run(label: string, fn: () => Promise<string | void>) {
    setBusy(label); setError(null); setNotice(null);
    try {
      const msg = await fn();
      if (msg) setNotice(msg);
    } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  }

  const saveDraft = () => run('save', async () => { await save(); return 'Đã lưu.'; });
  const publish = () => run('publish', async () => {
    if (!v.content.trim()) throw new Error('Bài viết chưa có nội dung.');
    const n = await save();
    setPost(await api<AdminNews>(`/admin/news/${n.id}/publish`, { method: 'POST' }));
    return 'Đã đăng bài lên trang Tin tức.';
  });
  const action = (path: 'unpublish' | 'archive' | 'restore', confirmText: string | null, msg: string) => run(path, async () => {
    if (confirmText && !confirm(confirmText)) return;
    if (dirty) await save();
    setPost(await api<AdminNews>(`/admin/news/${postId}/${path}`, { method: 'POST' }));
    return msg;
  });

  /** Tải ảnh lên (bài mới thì lưu trước để có chỗ chứa ảnh). */
  async function uploadImage(file: File): Promise<Uploaded & { postId: string }> {
    const id = postId ?? (await save()).id;
    const fd = new FormData();
    fd.append('file', file);
    return { ...(await upload<Uploaded>(`/admin/news/${id}/images`, fd)), postId: id };
  }

  const onInsertImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    run('image', async () => {
      const img = await uploadImage(file);
      const name = file.name.replace(/\.[^.]+$/, '');
      const typed = prompt('Chú thích cho ảnh (mô tả ảnh chụp gì, ở dự án nào – giúp Google tìm thấy bài).\nCó thể để trống và gõ sau ở khung "Ảnh và video trong bài".',
        weakCaption(name) ? '' : cleanCaption(name));
      const caption = cleanCaption(typed ?? '').trim();
      insert(`\n![${caption}](${img.url})\n`, '');
      return caption
        ? 'Đã chèn ảnh kèm chú thích. Xem và sửa ở khung "Ảnh và video trong bài" bên dưới ô soạn bài.'
        : 'Đã chèn ảnh. Hãy gõ chú thích cho ảnh ở khung "Ảnh và video trong bài" bên dưới ô soạn bài.';
    });
  };

  const onCover = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    run('cover', async () => {
      const img = await uploadImage(file);
      // Lưu ngay ảnh bìa (các thay đổi khác đang soạn vẫn giữ nguyên, chờ bấm Lưu)
      setPost(await api<AdminNews>(`/admin/news/${img.postId}`, { method: 'PATCH', body: { coverImageId: img.id } }));
      setV((x) => ({ ...x, coverImageId: img.id, coverUrl: img.thumbUrl }));
      return 'Đã đặt ảnh bìa.';
    });
  };

  /** Chèn định dạng quanh đoạn đang chọn trong ô soạn thảo. */
  function insert(before: string, after: string, placeholder = '') {
    const el = area.current;
    const start = el?.selectionStart ?? v.content.length;
    const end = el?.selectionEnd ?? v.content.length;
    const sel = v.content.slice(start, end) || placeholder;
    const content = v.content.slice(0, start) + before + sel + after + v.content.slice(end);
    setV((x) => ({ ...x, content }));
    setDirty(true);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(start + before.length, start + before.length + sel.length);
    });
  }
  /** Thêm tiền tố vào đầu mỗi dòng đang chọn (tiêu đề, danh sách, trích dẫn). */
  function prefixLines(prefix: (i: number) => string) {
    const el = area.current;
    const s = el?.selectionStart ?? 0;
    const e = el?.selectionEnd ?? 0;
    const lineStart = v.content.lastIndexOf('\n', s - 1) + 1;
    const nl = v.content.indexOf('\n', e);
    const lineEnd = nl === -1 ? v.content.length : nl;
    const block = v.content.slice(lineStart, lineEnd).split('\n').map((l, i) => prefix(i) + l.replace(/^(#{1,3}\s|[-*]\s|\d+\.\s|>\s?)/, '')).join('\n');
    setV((x) => ({ ...x, content: x.content.slice(0, lineStart) + block + x.content.slice(lineEnd) }));
    setDirty(true);
    requestAnimationFrame(() => el?.focus());
  }
  const link = () => {
    const url = prompt('Địa chỉ liên kết (bắt đầu bằng https://):', 'https://');
    if (url && /^https?:\/\/\S+$/i.test(url.trim())) insert('[', `](${url.trim()})`, 'chữ hiển thị');
    else if (url) setError('Liên kết phải bắt đầu bằng http:// hoặc https://');
  };
  /** Chèn video YouTube: link nằm riêng một dòng → trang bài viết hiện khung xem video. */
  const video = () => {
    const url = prompt('Dán đường link video YouTube (VD: https://www.youtube.com/watch?v=… hoặc https://youtu.be/…):', '');
    if (!url?.trim()) return;
    if (!youtubeVideo(url.trim())) { setError('Không nhận ra link video YouTube. Hãy mở video trên YouTube, bấm Chia sẻ → Sao chép rồi dán vào đây.'); return; }
    const el = area.current;
    const at = el?.selectionEnd ?? v.content.length;
    const before = v.content.slice(0, at);
    const NL = '\n';
    const pre = before && !before.endsWith(NL + NL) ? (before.endsWith(NL) ? NL : NL + NL) : '';
    const after = v.content.slice(at);
    const post = after.startsWith(NL + NL) ? '' : after.startsWith(NL) ? NL : NL + NL;
    const text = pre + url.trim() + post;
    setV((x) => ({ ...x, content: before + text + after }));
    setDirty(true); setError(null);
    requestAnimationFrame(() => { if (el) { el.focus(); el.setSelectionRange(at + text.length, at + text.length); } });
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    if (e.key === 'b') { e.preventDefault(); insert('**', '**', 'chữ đậm'); }
    if (e.key === 'i') { e.preventDefault(); insert('*', '*', 'chữ nghiêng'); }
    if (e.key === 's') { e.preventDefault(); saveDraft(); }
  };

  if (error && !post && postId) return <p className="alert error">{error}</p>;
  if (postId && !post && !error) return <p className="muted">Đang tải…</p>;

  const status = post?.status ?? 'draft';
  const readOnly = status === 'archived';
  const projectNames = v.projectIds.map((id) => projects.find((p) => p.id === id)?.name ?? post?.projects.find((p) => p.id === id)?.name).filter(Boolean);

  return (
    <div className="news-editor">
      <div className="page-head">
        <div>
          <Link href="/admin/news" className="small">← Tất cả bài viết</Link>
          <h1>{postId ? 'Sửa bài viết' : 'Viết bài mới'} {post && <span className={`badge s-${status}`}>{NEWS_STATUS_LABEL[status]}</span>}</h1>
        </div>
        <div className="row wrap">
          {status === 'published' && post && <a className="btn ghost" href={`/tin-tuc/${post.slug}`} target="_blank" rel="noreferrer">Xem trên web ↗</a>}
          {!readOnly && <button className="btn" disabled={!!busy} onClick={saveDraft}>{busy === 'save' ? 'Đang lưu…' : status === 'published' ? 'Lưu thay đổi' : 'Lưu nháp'}</button>}
          {canPublish && status === 'draft' && <button className="btn primary" disabled={!!busy} onClick={publish}>{busy === 'publish' ? 'Đang đăng…' : 'Đăng bài'}</button>}
          {canPublish && status === 'published' && <button className="btn" disabled={!!busy} onClick={() => action('unpublish', 'Gỡ bài khỏi trang Tin tức? Bài chuyển về Nháp.', 'Đã gỡ bài, bài đang ở trạng thái Nháp.')}>Gỡ bài</button>}
          {canPublish && postId && status !== 'archived' && <button className="btn danger" disabled={!!busy} onClick={() => action('archive', 'Xoá bài viết này? Bài được chuyển vào lưu trữ và có thể khôi phục sau.', 'Đã xoá bài (lưu trữ).')}>Xoá</button>}
          {canPublish && status === 'archived' && <button className="btn" disabled={!!busy} onClick={() => action('restore', null, 'Đã khôi phục bài về Nháp.')}>Khôi phục</button>}
        </div>
      </div>
      {error && <p className="alert error" style={{ marginBottom: 12 }}>{error}</p>}
      {notice && <p className="alert ok" style={{ marginBottom: 12 }}>{notice}</p>}
      {post && (
        <p className="muted small" style={{ marginTop: 0 }}>
          {post.authorName && <>Người viết: {post.authorName} · </>}Cập nhật {fmtNewsDate(post.updatedAt, true)}
          {post.publishedAt && <> · Đăng {fmtNewsDate(post.publishedAt, true)}</>} · {post.viewCount.toLocaleString('vi-VN')} lượt xem
        </p>
      )}

      <fieldset disabled={readOnly} className="news-grid">
        <section className="card news-meta">
          <label>Tiêu đề *
            <input value={v.title} onChange={set('title')} maxLength={255} placeholder="VD: Mở bán đợt 2 phân khu Mỹ Hưng" />
          </label>
          <ProjectPicker projects={projects} extra={post?.projects} value={v.projectIds} noneLabel="Tin chung"
            onChange={(projectIds) => { setV((x) => ({ ...x, projectIds })); setDirty(true); setNotice(null); }} />
          <label className="news-featured-check">
            <input type="checkbox" checked={v.featured} onChange={(e) => { const featured = e.target.checked; setV((x) => ({ ...x, featured })); setDirty(true); setNotice(null); }} />
            <span>⭐ Tin nổi bật <small className="muted">– hiện ở khối Tin nổi bật đầu trang Tin tức</small></span>
          </label>
          <label>Tóm tắt <span className="muted small">(hiện ở danh sách tin, tối đa 600 ký tự)</span>
            <textarea rows={3} value={v.summary} onChange={set('summary')} maxLength={600} placeholder="Một hai câu giới thiệu nội dung bài…" />
          </label>
          <div>
            <div className="label">Ảnh bìa</div>
            <div className="news-cover">
              {v.coverUrl ? <img src={v.coverUrl} alt="Ảnh bìa" /> : <span className="muted small">Chưa có ảnh bìa</span>}
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <button type="button" className="btn small" disabled={!!busy} onClick={() => coverInput.current?.click()}>
                {busy === 'cover' ? 'Đang tải…' : v.coverUrl ? 'Đổi ảnh bìa' : 'Chọn ảnh bìa'}
              </button>
              {v.coverImageId && <button type="button" className="btn small ghost" onClick={() => { setV((x) => ({ ...x, coverImageId: null, coverUrl: null })); setDirty(true); }}>Bỏ ảnh bìa</button>}
            </div>
            <input ref={coverInput} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={onCover} />
          </div>
        </section>

        <section className="card news-body">
          <div className="tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'write'} onClick={() => setTab('write')}>Soạn bài</button>
            <button type="button" role="tab" aria-selected={tab === 'preview'} onClick={() => setTab('preview')}>Xem trước</button>
          </div>
          {tab === 'write' ? (
            <>
              <div className="md-toolbar">
                <button type="button" title="Đậm (Ctrl+B)" onClick={() => insert('**', '**', 'chữ đậm')}><b>B</b></button>
                <button type="button" title="Nghiêng (Ctrl+I)" onClick={() => insert('*', '*', 'chữ nghiêng')}><i>I</i></button>
                <button type="button" title="Tiêu đề mục" onClick={() => prefixLines(() => '## ')}>Tiêu đề</button>
                <button type="button" title="Tiêu đề nhỏ" onClick={() => prefixLines(() => '### ')}>Tiêu đề nhỏ</button>
                <button type="button" title="Danh sách gạch đầu dòng" onClick={() => prefixLines(() => '- ')}>• Danh sách</button>
                <button type="button" title="Danh sách đánh số" onClick={() => prefixLines((i) => `${i + 1}. `)}>1. Đánh số</button>
                <button type="button" title="Trích dẫn" onClick={() => prefixLines(() => '> ')}>❝ Trích dẫn</button>
                <button type="button" title="Chèn liên kết" onClick={link}>🔗 Liên kết</button>
                <button type="button" title="Chèn ảnh vào vị trí con trỏ" disabled={!!busy} onClick={() => imgInput.current?.click()}>
                  {busy === 'image' ? 'Đang tải ảnh…' : '🖼 Chèn ảnh'}
                </button>
                <button type="button" title="Chèn video YouTube" onClick={video}>▶ Video YouTube</button>
                <input ref={imgInput} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={onInsertImage} />
              </div>
              <textarea ref={area} className="md-input" value={v.content} onChange={set('content')} onKeyDown={onKey}
                placeholder={'Viết nội dung bài ở đây…\n\n## Tiêu đề mục\nĐoạn văn. **Chữ đậm**, *chữ nghiêng*.\n\n- Ý thứ nhất\n- Ý thứ hai'} />
              <p className="muted small" style={{ margin: '6px 0 0' }}>
                Dòng trống = sang đoạn mới. Bôi đen chữ rồi bấm nút để định dạng. Ctrl+S để lưu nhanh. Ảnh tối đa 15 MB (JPG, PNG, WebP). Video YouTube: dán link vào một dòng riêng.
              </p>
              <MediaCaptions content={v.content}
                onChange={(content) => { setV((x) => ({ ...x, content })); setDirty(true); setNotice(null); }}
                onLocate={(line) => {
                  const el = area.current;
                  if (!el) return;
                  const lines = v.content.split('\n');
                  const start = lines.slice(0, line).reduce((s, l) => s + l.length + 1, 0);
                  el.focus();
                  el.setSelectionRange(start, start + (lines[line]?.length ?? 0));
                  // cuộn ô soạn bài tới dòng đó (ước lượng theo chiều cao dòng)
                  const lh = parseFloat(getComputedStyle(el).lineHeight) || 24;
                  el.scrollTop = Math.max(0, line * lh - el.clientHeight / 3);
                  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
                }} />
            </>
          ) : (
            <article className="news-article preview">
              {v.coverUrl && <img className="news-hero" src={v.coverUrl} alt="" />}
              {projectNames.map((name) => <span key={name} className="news-tag" style={{ marginRight: 6 }}>{name}</span>)}
              <h1>{v.title || <span className="muted">(Chưa có tiêu đề)</span>}</h1>
              {v.summary && <p className="news-lead">{v.summary}</p>}
              {v.content.trim() ? <Markdown source={v.content} /> : <p className="muted">(Chưa có nội dung)</p>}
            </article>
          )}
        </section>
      </fieldset>
      {readOnly && <p className="muted">Bài đã bị xoá (lưu trữ). Bấm <b>Khôi phục</b> để sửa tiếp.</p>}
      {!postId && <p className="muted small">Bài mới được lưu ở trạng thái <b>Nháp</b> – chỉ hiện trên web sau khi bấm <b>Đăng bài</b>.</p>}
      {dirty && <p className="muted small">• Có thay đổi chưa lưu.</p>}
    </div>
  );
}
