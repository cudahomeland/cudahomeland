'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import type { GeorefJob, MapFile } from '@/shared/types';
import type { StageInfo } from '@/processing/process';
import { api, FILE_STATUS_LABEL, formatBytes, GEOREF_STATUS_LABEL, upload } from '@/lib/api';
import { useCan } from '../../auth-context';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';
const ACCEPT = '.dxf,.dwg,.pdf,.jpg,.jpeg,.png';
const FILE_BADGE: Record<string, string> = { ready: 'published', queued: 'review', processing: 'review', failed: 'archived', rejected: 'archived', unsupported: 'archived' };
const JOB_BADGE: Record<string, string> = { draft: 'draft', review: 'review', published: 'published', superseded: 'archived' };

/** Mục "Bản vẽ CAD/PDF/JPG": tải lên, trạng thái xử lý, lịch sử căn chỉnh (mục 5.1). */
export default function FilesSection({ projectId }: { projectId: string }) {
  const router = useRouter();
  const canManage = useCan('layer.manage');
  const canPublish = useCan('layer.publish');
  const [files, setFiles] = useState<MapFile[] | null>(null);
  const [jobs, setJobs] = useState<Record<string, GeorefJob[]>>({});
  const [open, setOpen] = useState<string | null>(null);
  /** File PDF đang mở bảng chọn trang */
  const [pagesOf, setPagesOf] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  /** Bước xử lý bản vẽ trên trình duyệt trước khi gửi (dựng PDF, đọc DXF…) */
  const [stage, setStageText] = useState<string | null>(null);
  /** Thông số bước xử lý trên máy: byte đã đọc, thời gian dự kiến (kèm lúc bắt đầu bước) */
  const [stageInfo, setStageInfo] = useState<(StageInfo & { since: number }) | null>(null);
  const setStage = useCallback((msg: string | null, info?: StageInfo) => {
    setStageText(msg);
    setStageInfo((old) => (info ? { ...info, since: old && old.etaSec === info.etaSec && info.etaSec ? old.since : Date.now() } : null));
  }, []);
  /** Đang tải: tên, cỡ file, lúc bắt đầu, byte đã gửi / tổng của bước hiện tại, tốc độ */
  const [job, setJob] = useState<{ name: string; size: number; started: number } | null>(null);
  const [bytes, setBytes] = useState<{ loaded: number; total: number } | null>(null);
  const [speed, setSpeed] = useState<number | null>(null);
  const samples = useRef<{ t: number; b: number }[]>([]);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!job) return;
    const t = setInterval(() => tick((x) => x + 1), 1000);
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => { clearInterval(t); window.removeEventListener('beforeunload', warn); };
  }, [job]);
  // mỗi bước mới (xử lý → gửi file gốc → gửi kết quả) tính lại tốc độ từ đầu
  useEffect(() => { samples.current = []; setSpeed(null); setBytes(null); }, [stage]);
  const onProgress = useCallback((pct: number, loaded?: number, total?: number) => {
    setProgress(pct);
    if (loaded == null || !total) return;
    setBytes({ loaded, total });
    const now = Date.now();
    const s = samples.current.filter((x) => now - x.t < 4000);
    s.push({ t: now, b: loaded });
    samples.current = s;
    if (s.length > 1 && now - s[0].t > 500) setSpeed(Math.max(0, (loaded - s[0].b) / ((now - s[0].t) / 1000)));
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const replaceRef = useRef<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try { setFiles(await api<MapFile[]>(`/admin/projects/${projectId}/files`)); } catch (e) { setError((e as Error).message); }
  }, [projectId]);
  useEffect(() => { load(); }, [load]);

  // Tự cập nhật khi còn file đang chờ/đang xử lý
  const busy = files?.some((f) => f.status === 'queued' || f.status === 'processing');
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [busy, load]);

  const loadJobs = useCallback(async (fileId: string) => {
    try {
      const list = await api<GeorefJob[]>(`/admin/files/${fileId}/georeference`);
      setJobs((x) => ({ ...x, [fileId]: list }));
    } catch (e) { setError((e as Error).message); }
  }, []);

  async function run(fn: () => Promise<unknown>, ok: string) {
    setError(null); setNotice(null);
    try { await fn(); setNotice(ok); await load(); if (open) await loadJobs(open); } catch (e) { setError((e as Error).message); }
  }

  async function onFile(file: File) {
    setError(null); setNotice(null);
    const form = new FormData();
    form.append('file', file);
    if (replaceRef.current) form.append('replacesFileId', replaceRef.current);
    setProgress(0);
    setJob({ name: file.name, size: file.size, started: Date.now() });
    try {
      const r = await upload<MapFile & { duplicateOf: { name: string } | null }>(`/admin/projects/${projectId}/files`, form, onProgress, setStage);
      setNotice(`Đã tải lên "${r.originalName}"${r.version > 1 ? ` (phiên bản ${r.version})` : ''}. Hệ thống đang xử lý…`
        + (r.duplicateOf ? ` Lưu ý: nội dung trùng với file "${r.duplicateOf.name}".` : ''));
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress(null);
      setStage(null);
      setJob(null);
      replaceRef.current = null;
    }
  }

  function pick(replaces: string | null) {
    replaceRef.current = replaces;
    inputRef.current?.click();
  }

  async function startGeoref(f: MapFile) {
    setError(null);
    try {
      // Tiếp tục phiên nháp đang có, nếu không thì tạo mới (sao chép điểm từ phiên gần nhất)
      const list = await api<GeorefJob[]>(`/admin/files/${f.id}/georeference`);
      const draft = list.find((j) => j.status === 'draft' || j.status === 'review');
      const job = draft ?? await api<GeorefJob>(`/admin/files/${f.id}/georeference`, {
        method: 'POST', body: list[0] ? { copyFromJobId: list[0].id } : {},
      });
      router.push(`/admin/georeference/${job.id}`);
    } catch (e) { setError((e as Error).message); }
  }

  function choosePage(f: MapFile, page: number) {
    if (page === (f.metadata.page ?? 1)) { setPagesOf(null); return; }
    if (!confirm(`Dùng trang ${page} của "${f.originalName}" làm bản vẽ để căn chỉnh?`)) return;
    setPagesOf(null);
    run(() => api(`/admin/files/${f.id}/pdf-page`, { method: 'POST', body: { page } }), `Đang chuyển trang ${page} thành ảnh… (khoảng vài giây)`);
  }

  function toggle(id: string) {
    const next = open === id ? null : id;
    setOpen(next);
    if (next) loadJobs(next);
  }

  function remove(f: MapFile) {
    if (!confirm(`Xoá vĩnh viễn bản vẽ "${f.originalName}" (phiên bản ${f.version})?\n\n`
      + 'File gốc, các lần căn chỉnh và lớp cũ/chưa công bố tạo từ bản vẽ này sẽ bị xoá, không khôi phục được.\n'
      + 'Lớp đang hiện trên bản đồ không bị ảnh hưởng (bản vẽ đang dùng cho lớp đã công bố sẽ không xoá được).')) return;
    if (open === f.id) setOpen(null);
    run(() => api(`/admin/files/${f.id}`, { method: 'DELETE' }), `Đã xoá bản vẽ "${f.originalName}".`);
  }

  return (
    <section className="card">
      <div className="page-head">
        <h2>Bản vẽ CAD/PDF/JPG & căn chỉnh</h2>
        {canManage && (
          <button className="btn small primary" disabled={progress !== null} onClick={() => pick(null)}>
            {progress !== null ? 'Đang tải bản vẽ…' : '+ Tải bản vẽ (DXF, DWG, PDF, JPG, PNG)'}
          </button>
        )}
        <input ref={inputRef} type="file" accept={ACCEPT} hidden
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} />
      </div>
      <p className="muted small">
        File gốc được lưu nguyên vẹn (không ghi đè). Sau khi xử lý xong, bấm <b>Căn chỉnh</b> để đặt các cặp điểm khống chế giữa bản vẽ và bản đồ vệ tinh.
        Lớp chỉ được công bố sau khi người có quyền duyệt. File DWG chưa đọc trực tiếp được: mở bản vẽ trong AutoCAD → Save As → DXF rồi tải file DXF lên.
        PDF: trang có bản đồ được chuyển thành ảnh nét cao (300 dpi) rồi căn chỉnh như ảnh JPG/PNG. Hồ sơ nhiều trang: bấm <b>Chọn trang</b> để chọn trang có bản đồ.
      </p>
      {job && progress !== null && (() => {
        // đang gửi: % theo byte đã gửi; đang đọc file: % theo byte đã đọc;
        // đang dựng bản vẽ: % ước tính theo thời gian dự kiến (không vượt 95% tới khi xong)
        const sending = !!bytes;
        const reading = !sending && stageInfo?.total ? stageInfo : null;
        const ran = stageInfo ? (Date.now() - stageInfo.since) / 1000 : 0;
        const eta = !sending && stageInfo?.etaSec ? stageInfo.etaSec : null;
        const pct = sending ? Math.round((bytes.loaded / bytes.total) * 100)
          : reading ? Math.round(((reading.done ?? 0) / reading.total!) * 100)
          : eta ? Math.min(95, Math.round((ran / eta) * 100)) : null;
        const left = sending && speed && speed > 1000 ? (bytes.total - bytes.loaded) / speed : null;
        /** bước dựng: còn bao lâu theo dự kiến (âm = đã lâu hơn dự kiến) */
        const renderLeft = eta != null ? eta - ran : null;
        return (
          <div className="upload-panel busy drawing-upload" role="status" aria-live="polite">
            <div className="upload-head">
              <b>{stage ?? 'Đang gửi bản vẽ lên máy chủ…'}</b>
              {pct !== null && <span className="upload-pct">{pct}%</span>}
            </div>
            <div className="upload-bar"><i style={{ width: `${pct ?? 100}%`, opacity: pct === null ? 0.35 : 1 }} /></div>
            <div className="upload-stats muted small">
              <span>{job.name} · {formatBytes(job.size)}</span>
              {sending && <span>Đã gửi {formatBytes(bytes.loaded)} / {formatBytes(bytes.total)}</span>}
              {sending && speed != null && <span>{formatBytes(speed)}/s</span>}
              {reading && <span>Đã đọc {formatBytes(reading.done ?? 0)} / {formatBytes(reading.total!)}</span>}
              {eta != null && <span>Dự kiến dựng xong trong khoảng {fmtClock(eta)}</span>}
              {left != null && <span>còn khoảng {fmtClock(left)}</span>}
              {renderLeft != null && (renderLeft > 0 ? <span>còn khoảng {fmtClock(renderLeft)}</span>
                : <span>lâu hơn dự kiến – tự dừng nếu quá {fmtClock(stageInfo?.limitSec ?? 600)}</span>)}
              <span>Đã chạy {fmtClock((Date.now() - job.started) / 1000)}</span>
            </div>
            <p className="muted small" style={{ margin: '6px 0 0' }}>
              {sending ? 'Giữ tab này mở cho tới khi tải xong.' : 'Máy bạn đang xử lý bản vẽ (chưa gửi lên mạng) – bản vẽ lớn có thể mất vài phút, đồng hồ còn chạy là vẫn đang làm. Giữ tab này mở.'}
            </p>
          </div>
        );
      })()}
      {error && <p className="alert error">{error}</p>}
      {notice && <p className="alert ok">{notice}</p>}

      {files === null ? <p className="muted">Đang tải…</p> : files.length === 0 ? <p className="muted">Chưa có bản vẽ nào.</p> : (
        <table className="table compact">
          <thead><tr><th>Bản vẽ</th><th>Loại</th><th>Trạng thái</th><th>Thông tin</th><th>Tải lên</th><th>Thao tác</th></tr></thead>
          <tbody>
            {files.map((f) => (
              <Fragment key={f.id}>
                <tr>
                  <td>
                    <b>{f.originalName}</b>
                    <div className="muted small">Phiên bản {f.version} · {formatBytes(f.sizeBytes)} · SHA-256 {f.checksum.slice(0, 12)}…</div>
                  </td>
                  <td>{f.fileType.toUpperCase()}</td>
                  <td>
                    <span className={`badge s-${FILE_BADGE[f.status]}`}>{FILE_STATUS_LABEL[f.status]}</span>
                    {f.error && <div className="small" style={{ color: '#b91c1c', maxWidth: 260 }}>{f.error}</div>}
                  </td>
                  <td className="small">
                    {f.fileType === 'pdf' && f.metadata.pages && <>Trang {f.metadata.page ?? 1}/{f.metadata.pages} · </>}
                    {f.metadata.kind === 'image' && f.metadata.width && <>{f.metadata.width}×{f.metadata.height} px</>}
                    {f.metadata.kind === 'cad' && f.metadata.layers && <>{f.metadata.featureCount} đối tượng · {f.metadata.layers.length} layer{f.metadata.units ? ` · đơn vị ${f.metadata.units}` : ''}</>}
                    {f.metadata.warnings?.map((w, i) => <div key={i} className="muted">⚠ {w}</div>)}
                  </td>
                  <td className="small">{new Date(f.createdAt).toLocaleString('vi-VN')}<div className="muted">{f.uploadedByEmail}</div></td>
                  <td className="actions">
                    {f.status === 'ready' && canManage && f.fileType === 'pdf' && (f.metadata.pages ?? 1) > 1 && (
                      <button className="btn small" onClick={() => setPagesOf(pagesOf === f.id ? null : f.id)}>{pagesOf === f.id ? 'Đóng chọn trang' : 'Chọn trang'}</button>
                    )}
                    {f.status === 'ready' && canManage && <button className="btn small primary" onClick={() => startGeoref(f)}>Căn chỉnh</button>}
                    {f.status === 'ready' && <button className="btn small" onClick={() => toggle(f.id)}>{open === f.id ? 'Ẩn lịch sử' : 'Lịch sử'}</button>}
                    {canManage && (f.status === 'failed' || f.status === 'unsupported') && (
                      <button className="btn small" onClick={() => run(() => api(`/admin/files/${f.id}/retry`, { method: 'POST' }), 'Đã đưa vào hàng đợi xử lý lại.')}>Xử lý lại</button>
                    )}
                    {canManage && <button className="btn small" onClick={() => pick(f.id)} title="Tải phiên bản mới, giữ nguyên bản cũ">Phiên bản mới</button>}
                    {canManage && f.status !== 'rejected' && <a className="btn small" href={`${API}/admin/files/${f.id}/download`}>Tải gốc</a>}
                    {canManage && f.status !== 'processing' && <button className="btn small danger" onClick={() => remove(f)} title="Xoá bản vẽ không dùng nữa">Xoá</button>}
                  </td>
                </tr>
                {pagesOf === f.id && (
                  <tr className="editing"><td colSpan={6}>
                    <p className="small" style={{ marginTop: 0 }}>
                      Bấm vào trang có <b>bản đồ / sơ đồ</b> để dùng làm bản vẽ căn chỉnh. Trang đang dùng có viền màu xanh.
                      {(f.metadata.pageThumbs ?? 0) < (f.metadata.pages ?? 0) && <> (Chỉ hiện {f.metadata.pageThumbs} trang đầu.)</>}
                    </p>
                    <div className="pdf-pages">
                      {Array.from({ length: f.metadata.pageThumbs ?? 0 }, (_, i) => i + 1).map((n) => (
                        <button key={n} type="button" className={n === (f.metadata.page ?? 1) ? 'current' : ''} onClick={() => choosePage(f, n)} title={`Trang ${n}`}>
                          <img src={`${API}/admin/files/${f.id}/pages/${n}`} alt={`Trang ${n}`} loading="lazy" />
                          <span>Trang {n}</span>
                        </button>
                      ))}
                    </div>
                  </td></tr>
                )}
                {open === f.id && (
                  <tr className="editing"><td colSpan={6}>
                    {!jobs[f.id] ? <span className="muted">Đang tải…</span> : jobs[f.id].length === 0 ? <span className="muted">Chưa có lần căn chỉnh nào.</span> : (
                      <table className="table compact">
                        <thead><tr><th>Lần</th><th>Trạng thái</th><th>Sai số (RMSE)</th><th>Điểm</th><th>Người tạo / duyệt</th><th>Cập nhật</th><th></th></tr></thead>
                        <tbody>
                          {jobs[f.id].map((j) => (
                            <tr key={j.id}>
                              <td>#{j.version}</td>
                              <td><span className={`badge s-${JOB_BADGE[j.status]}`}>{GEOREF_STATUS_LABEL[j.status]}</span></td>
                              <td>{j.result?.rmseM != null ? `${j.result.rmseM} m` : '—'}</td>
                              <td>{j.controlPoints.filter((p) => p.enabled).length}</td>
                              <td className="small">{j.createdByEmail ?? '—'}{j.reviewedByEmail && <div className="muted">duyệt: {j.reviewedByEmail}</div>}</td>
                              <td className="small">{new Date(j.updatedAt).toLocaleString('vi-VN')}</td>
                              <td className="actions">
                                <Link className="btn small" href={`/admin/georeference/${j.id}`}>Mở</Link>
                                {canPublish && j.status === 'superseded' && (
                                  <button className="btn small" onClick={() => confirm(`Khôi phục lần căn chỉnh #${j.version}? Phiên bản đang công bố sẽ được lưu trữ.`)
                                    && run(() => api(`/admin/georeference/${j.id}/rollback`, { method: 'POST' }), `Đã khôi phục lần căn chỉnh #${j.version}.`)}>Khôi phục</button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** Giây → "45 giây", "3 phút 05 giây", "1 giờ 02 phút" */
function fmtClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} giây`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} phút ${String(s % 60).padStart(2, '0')} giây`;
  return `${Math.floor(m / 60)} giờ ${String(m % 60).padStart(2, '0')} phút`;
}
