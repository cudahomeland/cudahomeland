'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DOCUMENT_CATEGORIES, docsListHref, type AdminDocument, type AdminProject, type DocumentCategory, type DocumentFile } from '@/shared/types';
import { api, formatBytes, NEWS_STATUS_LABEL, upload } from '@/lib/api';
import { fmtNewsDate } from '@/lib/markdown';
import { FileBadge, fmtSize, VIEWABLE } from '@/components/Documents';
import { ProjectPicker } from '@/components/ProjectPicker';
import { useCan } from '../../auth-context';

type Form = { title: string; description: string; category: DocumentCategory; projectIds: string[] };

const EMPTY: Form = { title: '', description: '', category: 'so-do', projectIds: [] };
const fromDoc = (d: AdminDocument): Form => ({ title: d.title, description: d.description ?? '', category: d.category, projectIds: d.projects.map((p) => p.id) });
const body = (v: Form) => ({ title: v.title.trim(), description: v.description.trim() || null, category: v.category, projectIds: v.projectIds });
const ACCEPT = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.jpg,.jpeg,.png,.webp,.dwg,.dxf,.zip';
const MAX_MB = 500; // file trên 30 MB tự gửi theo từng phần 8 MB
const MAX_FILES = 50;
const IMAGE = /^(jpe?g|png|webp)$/;

/** Thêm / sửa một tài liệu. "new" = tài liệu mới: lần lưu đầu (hoặc chọn file) tạo tài liệu rồi chuyển sang chế độ sửa. */
export default function DocumentEditorPage() {
  const params = useParams<{ id: string }>();
  const canPublish = useCan('documents.publish');
  const [docId, setDocId] = useState<string | null>(params.id === 'new' ? null : params.id);
  const [doc, setDoc] = useState<AdminDocument | null>(null);
  const [v, setV] = useState<Form>(EMPTY);
  const [dirty, setDirty] = useState(false);
  const [projects, setProjects] = useState<AdminProject[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  /** Đang tải lên file thứ mấy / tổng số file */
  const [step, setStep] = useState<{ i: number; n: number } | null>(null);
  /** File đang gửi: tên, cỡ, lúc bắt đầu; byte đã gửi / tổng; tốc độ (byte/giây, trung bình 4 giây gần nhất) */
  const [xfer, setXfer] = useState<{ name: string; size: number; started: number } | null>(null);
  const [sent, setSent] = useState<{ loaded: number; total: number } | null>(null);
  const [speed, setSpeed] = useState<number | null>(null);
  const [prep, setPrep] = useState<string | null>(null);
  const samples = useRef<{ t: number; b: number }[]>([]);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!xfer) return;
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [xfer]);
  const onProgress = useCallback((pct: number, loaded?: number, total?: number) => {
    setProgress(pct);
    if (loaded == null || !total) return;
    setSent({ loaded, total });
    const now = Date.now();
    const q = samples.current.filter((x) => now - x.t < 4000);
    q.push({ t: now, b: loaded });
    samples.current = q;
    if (q.length > 1 && now - q[0].t > 500) setSpeed(Math.max(0, (loaded - q[0].b) / ((now - q[0].t) / 1000)));
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const createdId = useRef<string | null>(null);

  useEffect(() => {
    api<AdminProject[]>('/admin/projects')
      .then((ps) => setProjects(ps.filter((p) => p.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name, 'vi'))))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    // vừa tạo xong (địa chỉ đổi new → id): đã có dữ liệu, không tải lại kẻo đè kết quả tải file đang chạy
    if (params.id === 'new' || params.id === createdId.current) return;
    api<AdminDocument>(`/admin/documents/${params.id}`)
      .then((d) => { setDoc(d); setV(fromDoc(d)); })
      .catch((e) => setError((e as Error).message));
  }, [params.id]);

  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const set = (k: 'title' | 'description' | 'category') => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    setV((x) => ({ ...x, [k]: e.target.value }));
    setDirty(true);
    setNotice(null);
  };

  async function save(form = v): Promise<AdminDocument> {
    if (form.title.trim().length < 3) throw new Error('Tên tài liệu cần ít nhất 3 ký tự.');
    const d = docId
      ? await api<AdminDocument>(`/admin/documents/${docId}`, { method: 'PATCH', body: body(form) })
      : await api<AdminDocument>('/admin/documents', { method: 'POST', body: body(form) });
    if (!docId) {
      createdId.current = d.id;
      setDocId(d.id);
      window.history.replaceState(null, '', `/admin/documents/${d.id}`);
    }
    setDoc(d);
    setDirty(false);
    return d;
  }

  async function run(label: string, fn: () => Promise<string | void>) {
    setBusy(label); setError(null); setNotice(null);
    try {
      const msg = await fn();
      if (msg) setNotice(msg);
    } catch (e) { setError((e as Error).message); } finally { setBusy(null); setProgress(null); setStep(null); }
  }

  const saveDraft = () => run('save', async () => { await save(); return 'Đã lưu.'; });
  const publish = () => run('publish', async () => {
    if (!doc?.fileUrl) throw new Error('Hãy tải file lên trước khi đăng.');
    const d = await save();
    setDoc(await api<AdminDocument>(`/admin/documents/${d.id}/publish`, { method: 'POST' }));
    return 'Đã đăng tài liệu lên Kho tài liệu.';
  });
  const action = (path: 'unpublish' | 'archive' | 'restore', confirmText: string | null, msg: string) => run(path, async () => {
    if (confirmText && !confirm(confirmText)) return;
    if (dirty) await save();
    setDoc(await api<AdminDocument>(`/admin/documents/${docId}/${path}`, { method: 'POST' }));
    return msg;
  });

  /**
   * Chọn một hoặc nhiều file: tài liệu mới chưa có tên thì lấy tên file đầu tiên làm tên tài liệu, lưu rồi tải
   * lần lượt từng file lên (file lỗi bỏ qua, báo lại sau cùng).
   */
  const onFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!picked.length) return;
    run('file', async () => {
      const have = doc?.files.length ?? 0;
      if (have + picked.length > MAX_FILES) throw new Error(`Một tài liệu tối đa ${MAX_FILES} file – đang có ${have}, bạn chọn thêm ${picked.length}.`);
      const failed: string[] = [];
      const files = picked.filter((file) => {
        if (file.size > MAX_MB * 1024 * 1024) { failed.push(`${file.name} (lớn hơn ${MAX_MB} MB)`); return false; }
        return true;
      });
      let form = v;
      if (!form.title.trim() && files.length) {
        form = { ...form, title: files[0].name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 255) };
        if (form.title.length < 3) form = { ...form, title: `Tài liệu ${form.title}`.trim() };
        setV(form);
      }
      const id = files.length ? (docId && !dirty ? docId : (await save(form)).id) : null;
      let ok = 0;
      for (const [i, file] of files.entries()) {
        setStep({ i: i + 1, n: files.length });
        setProgress(0);
        setXfer({ name: file.name, size: file.size, started: Date.now() });
        setSent(null); setSpeed(null); samples.current = [];
        const fd = new FormData();
        fd.append('file', file);
        try {
          setDoc(await upload<AdminDocument>(`/admin/documents/${id}/files`, fd, onProgress, setPrep));
          ok++;
        } catch (err) {
          failed.push(`${file.name} (${(err as Error).message})`);
        } finally {
          setXfer(null); setSent(null); setSpeed(null); setPrep(null);
        }
      }
      if (failed.length) {
        throw new Error(`Đã tải lên ${ok}/${picked.length} file. Không tải được: ${failed.join('; ')}`);
      }
      return ok > 1 ? `Đã tải lên ${ok} file.` : 'Đã tải file lên.';
    });
  };

  const removeFile = (f: DocumentFile, index: number) => run('remove', async () => {
    if (!docId) return;
    const last = (doc?.files.length ?? 0) === 1;
    if (last && doc?.status === 'published') throw new Error('Tài liệu đang đăng cần ít nhất một file – hãy thêm file khác trước khi bỏ file này.');
    if (!confirm(`Bỏ file "${f.name}" khỏi tài liệu?${index === 0 && !last ? ' File kế tiếp sẽ thành file đầu tiên.' : ''}`)) return;
    setDoc(await api<AdminDocument>(`/admin/documents/${docId}/files/${f.id}`, { method: 'DELETE' }));
    return `Đã bỏ file "${f.name}".`;
  });

  if (error && !doc && docId) return <p className="alert error">{error}</p>;
  if (docId && !doc && !error) return <p className="muted">Đang tải…</p>;

  const status = doc?.status ?? 'draft';
  const readOnly = status === 'archived';

  return (
    <div className="news-editor">
      <div className="page-head">
        <div>
          <Link href="/admin/documents" className="small">← Tất cả tài liệu</Link>
          <h1>{docId ? 'Sửa tài liệu' : 'Thêm tài liệu'} {doc && <span className={`badge s-${status}`}>{NEWS_STATUS_LABEL[status]}</span>}</h1>
        </div>
        <div className="row wrap">
          {status === 'published' && <a className="btn ghost" href={doc?.projects[0] ? docsListHref(doc.projects[0]) : '/tai-lieu?du-an=chung'} target="_blank" rel="noreferrer">Xem trên web ↗</a>}
          {!readOnly && <button className="btn" disabled={!!busy} onClick={saveDraft}>{busy === 'save' ? 'Đang lưu…' : status === 'published' ? 'Lưu thay đổi' : 'Lưu nháp'}</button>}
          {canPublish && status === 'draft' && <button className="btn primary" disabled={!!busy || !doc?.fileUrl} title={doc?.fileUrl ? '' : 'Cần tải file lên trước'} onClick={publish}>{busy === 'publish' ? 'Đang đăng…' : 'Đăng tài liệu'}</button>}
          {canPublish && status === 'published' && <button className="btn" disabled={!!busy} onClick={() => action('unpublish', 'Gỡ tài liệu khỏi Kho tài liệu? Tài liệu chuyển về Nháp.', 'Đã gỡ, tài liệu đang ở trạng thái Nháp.')}>Gỡ xuống</button>}
          {canPublish && docId && status !== 'archived' && <button className="btn danger" disabled={!!busy} onClick={() => action('archive', 'Xoá tài liệu này? Tài liệu được chuyển vào lưu trữ và có thể khôi phục sau.', 'Đã xoá tài liệu (lưu trữ).')}>Xoá</button>}
          {canPublish && status === 'archived' && <button className="btn" disabled={!!busy} onClick={() => action('restore', null, 'Đã khôi phục tài liệu về Nháp.')}>Khôi phục</button>}
        </div>
      </div>
      {error && <p className="alert error" style={{ marginBottom: 12 }}>{error}</p>}
      {notice && <p className="alert ok" style={{ marginBottom: 12 }}>{notice}</p>}
      {doc && (
        <p className="muted small" style={{ marginTop: 0 }}>
          {doc.authorName && <>Người tạo: {doc.authorName} · </>}Cập nhật {fmtNewsDate(doc.updatedAt, true)}
          {doc.publishedAt && <> · Đăng {fmtNewsDate(doc.publishedAt, true)}</>} · {doc.downloadCount.toLocaleString('vi-VN')} lượt tải
        </p>
      )}

      <fieldset disabled={readOnly} className="doc-edit-grid">
        <section className="card news-meta">
          <label>Tên tài liệu *
            <input value={v.title} onChange={set('title')} maxLength={255} placeholder="VD: Quyết định phê duyệt quy hoạch 1/500" />
          </label>
          <ProjectPicker projects={projects} extra={doc?.projects} value={v.projectIds} noneLabel="Tài liệu chung"
            onChange={(projectIds) => { setV((x) => ({ ...x, projectIds })); setDirty(true); setNotice(null); }} />
          <label>Loại tài liệu
            <select value={v.category} onChange={set('category')}>
              {(Object.keys(DOCUMENT_CATEGORIES) as DocumentCategory[]).map((k) => <option key={k} value={k}>{DOCUMENT_CATEGORIES[k]}</option>)}
            </select>
          </label>
          <label>Mô tả <span className="muted small">(không bắt buộc, tối đa 2.000 ký tự)</span>
            <textarea rows={4} value={v.description} onChange={set('description')} maxLength={2000} placeholder="Nội dung chính, số hiệu văn bản, ngày ban hành…" />
          </label>
        </section>

        <section className="card news-meta">
          <div className="label">File tài liệu * {!!doc?.files.length && <span className="muted small">({doc.files.length} file)</span>}</div>
          {doc?.files.length ? (
            <ol className="doc-files">
              {doc.files.map((f, i) => (
                <li key={f.id} className="doc-file">
                  {IMAGE.test(f.ext)
                    ? <img className="doc-thumb" src={`${f.url}&inline=1`} alt="" loading="lazy" />
                    : <FileBadge ext={f.ext} />}
                  <div className="doc-file-info">
                    <b>{f.name}</b>
                    <div className="muted small">{fmtSize(f.size)}{i === 0 && doc.fileVersion > 1 && <> · phiên bản {doc.fileVersion}</>}</div>
                    <div className="row" style={{ marginTop: 6 }}>
                      {VIEWABLE.has(f.ext) && <a className="btn small" href={`${f.url}&inline=1`} target="_blank" rel="noreferrer">Xem</a>}
                      <a className="btn small" href={f.url} download>Tải về</a>
                      <button type="button" className="btn small ghost" disabled={!!busy} onClick={() => removeFile(f, i)} title="Bỏ file này khỏi tài liệu">✕ Bỏ</button>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted small" style={{ margin: 0 }}>Chưa có file.</p>
          )}
          <div>
            <button type="button" className="btn" disabled={!!busy} onClick={() => fileInput.current?.click()}>
              {busy === 'file'
                ? `Đang tải lên${step && step.n > 1 ? ` ${step.i}/${step.n}` : ''}… ${progress ?? 0}%`
                : doc?.files.length ? '+ Thêm file' : 'Chọn file để tải lên'}
            </button>
            <input ref={fileInput} type="file" accept={ACCEPT} multiple hidden onChange={onFiles} />
          </div>
          {xfer && (() => {
            const pct = sent ? Math.round((sent.loaded / sent.total) * 100) : null;
            const left = sent && speed && speed > 1000 ? (sent.total - sent.loaded) / speed : null;
            return (
              <div className="upload-panel busy doc-upload" role="status" aria-live="polite">
                <div className="upload-head">
                  <b>{prep ?? `Đang gửi file${step && step.n > 1 ? ` ${step.i}/${step.n}` : ''} lên máy chủ…`}</b>
                  {pct !== null && <span className="upload-pct">{pct}%</span>}
                </div>
                <div className="upload-bar"><i style={{ width: `${pct ?? 100}%`, opacity: pct === null ? 0.35 : 1 }} /></div>
                <div className="upload-stats muted small">
                  <span>{xfer.name} · {formatBytes(xfer.size)}</span>
                  {sent && <span>Đã gửi {formatBytes(sent.loaded)} / {formatBytes(sent.total)}</span>}
                  {sent && speed != null && <span>{formatBytes(speed)}/s</span>}
                  {left != null && <span>còn khoảng {fmtClock(left)}</span>}
                  <span>Đã chạy {fmtClock((Date.now() - xfer.started) / 1000)}</span>
                </div>
                <p className="muted small" style={{ margin: '6px 0 0' }}>Giữ tab này mở cho tới khi tải xong.</p>
              </div>
            );
          })()}
          <p className="muted small" style={{ margin: 0 }}>
            Chọn được <b>nhiều file cùng lúc</b> (giữ Ctrl hoặc Shift khi chọn, hoặc Ctrl+A để chọn hết) – tất cả gộp vào tài liệu này,
            tối đa {MAX_FILES} file. Nhận PDF, Word, Excel, PowerPoint, ảnh JPG/PNG/WebP, bản vẽ DWG/DXF, file nén ZIP – mỗi file tối đa {MAX_MB} MB.
            Người xem bấm <b>Tải về</b> sẽ nhận cả bộ trong một file .zip.
          </p>
        </section>
      </fieldset>
      {readOnly && <p className="muted">Tài liệu đã bị xoá (lưu trữ). Bấm <b>Khôi phục</b> để sửa tiếp.</p>}
      {status === 'draft' && <p className="muted small">Tài liệu ở trạng thái <b>Nháp</b> – chỉ hiện trên web sau khi bấm <b>Đăng tài liệu</b>.</p>}
      {dirty && <p className="muted small">• Có thay đổi chưa lưu.</p>}
    </div>
  );
}

function fmtClock(sec: number): string {
  const x = Math.max(0, Math.round(sec));
  if (x < 60) return `${x} giây`;
  const m = Math.floor(x / 60);
  if (m < 60) return `${m} phút ${String(x % 60).padStart(2, '0')} giây`;
  return `${Math.floor(m / 60)} giờ ${String(m % 60).padStart(2, '0')} phút`;
}
