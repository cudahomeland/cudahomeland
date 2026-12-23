'use client';

import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type {
  AdminMapLayer, AdminProject, AdminProperty, GeoJsonGeometry, ImportResult, Page, Parcel, SaleStatus,
} from '@/shared/types';
import { PROPERTY_TYPE_OPTIONS, SALE_STATUSES, WORKFLOW_STATUSES } from '@/shared/types';
import PropertyAdminMap from '@/components/PropertyAdminMap';
import { api, STATUS_LABEL, upload, VISIBILITY_LABEL } from '@/lib/api';
import {
  fmtArea, fmtPrice, PROPERTY_TYPE_LABEL, qs, SALE_STATUS_COLOR, SALE_STATUS_LABEL, SaleBadge,
} from '@/lib/property';
import { useCan } from '../../../auth-context';

const API = process.env.NEXT_PUBLIC_API_URL || '/api/v1';
const PAGE = 50;

type BulkResult = { done: number; skipped: { id: string; code: string; reason: string }[] };

export default function ProjectPropertiesPage() {
  const { id } = useParams<{ id: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const tab = search.get('tab') === 'parcels' ? 'parcels' : 'products';
  const [project, setProject] = useState<AdminProject | null>(null);
  const [boundary, setBoundary] = useState<GeoJsonGeometry | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<AdminProject>(`/admin/projects/${id}`).then(setProject).catch((e) => setError(e.message));
    api<{ boundary: GeoJsonGeometry | null }>(`/admin/projects/${id}/boundary`).then((b) => setBoundary(b.boundary)).catch(() => undefined);
  }, [id]);

  if (error) return <><p className="alert error">{error}</p><Link href="/admin/projects">← Danh sách dự án</Link></>;
  if (!project) return <p className="muted">Đang tải…</p>;

  const setTab = (t: string) => router.replace(`/admin/projects/${id}/properties${t === 'parcels' ? '?tab=parcels' : ''}`);

  return (
    <div className="props-admin">
      <div className="page-head">
        <h1>Sản phẩm · {project.name}</h1>
        <Link href={`/admin/projects/${id}`}>← Về dự án</Link>
      </div>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'products'} onClick={() => setTab('products')}>Sản phẩm</button>
        <button role="tab" aria-selected={tab === 'parcels'} onClick={() => setTab('parcels')}>Lô đất</button>
      </div>
      <section className="card">
        <PropertyAdminMap
          projectId={id} boundary={boundary} reloadKey={reloadKey} className="tall"
          onProperty={(pid) => router.push(`/admin/properties/${pid}`)}
        />
        <div className="legend">
          {SALE_STATUSES.map((s) => <span key={s}><i style={{ background: SALE_STATUS_COLOR[s] }} />{SALE_STATUS_LABEL[s]}</span>)}
          <span>· Viền trắng = đã công bố, viền tối = chưa công bố · Ô xám = lô đất</span>
        </div>
      </section>
      {tab === 'products'
        ? <ProductsTab projectId={id} onChanged={() => setReloadKey((k) => k + 1)} />
        : <ParcelsTab projectId={id} onChanged={() => setReloadKey((k) => k + 1)} />}
    </div>
  );
}

// ---------------- Sản phẩm ----------------

function ProductsTab({ projectId, onChanged }: { projectId: string; onChanged: () => void }) {
  const router = useRouter();
  const canManage = useCan('property.manage');
  const canStatus = useCan('property.status');
  const canPublish = useCan('property.publish');
  // Quản trị xoá mọi tin; người đăng tin (Kinh doanh…) xoá tin của mình – máy chủ bỏ qua tin không được xoá, kèm lý do
  const canDelete = useCan('property.delete') || canManage;
  const [f, setF] = useState({ q: '', type: '', saleStatus: '', status: '', visibility: '', sort: 'code' });
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<Page<AdminProperty> | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [bulkSale, setBulkSale] = useState<SaleStatus>('reserved');

  const load = useCallback(async () => {
    try {
      setData(await api<Page<AdminProperty>>(`/admin/projects/${projectId}/properties${qs({ ...f, limit: PAGE, offset })}`));
    } catch (e) { setError((e as Error).message); }
  }, [projectId, f, offset]);
  useEffect(() => { load(); }, [load]);

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setF((x) => ({ ...x, [k]: e.target.value }));
    setOffset(0);
    setSelected(new Set());
  };

  async function bulk(action: string, label: string, ask?: string) {
    if (!selected.size) return;
    if (!confirm(ask ?? `${label} ${selected.size} sản phẩm đã chọn?`)) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const r = await api<BulkResult>(`/admin/projects/${projectId}/properties/bulk`, {
        method: 'POST', body: { ids: [...selected], action, saleStatus: action === 'saleStatus' ? bulkSale : undefined },
      });
      const skipped = r.skipped.length
        ? ` Bỏ qua ${r.skipped.length}: ${r.skipped.slice(0, 5).map((s) => `${s.code} (${s.reason})`).join('; ')}${r.skipped.length > 5 ? '…' : ''}`
        : '';
      setNotice(`${label}: xong ${r.done} sản phẩm.${skipped}`);
      setSelected(new Set());
      await load();
      onChanged();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const items = data?.items ?? [];
  const allChecked = items.length > 0 && items.every((p) => selected.has(p.id));
  const toggle = (pid: string) => setSelected((s) => { const n = new Set(s); if (n.has(pid)) n.delete(pid); else n.add(pid); return n; });

  return (
    <>
      <section className="card">
        <div className="page-head" style={{ marginBottom: 0 }}>
          <h2 style={{ margin: 0 }}>Danh sách sản phẩm {data && <span className="muted">({data.total})</span>}</h2>
          {canManage && <Link className="btn primary" href={`/admin/projects/${projectId}/properties/new`}>+ Thêm sản phẩm</Link>}
        </div>
        <div className="prop-filters">
          <input placeholder="Tìm mã, tên, mã lô…" value={f.q} onChange={set('q')} aria-label="Tìm kiếm" />
          <select value={f.type} onChange={set('type')} aria-label="Loại">
            <option value="">Mọi loại</option>
            {PROPERTY_TYPE_OPTIONS.map((t) => <option key={t} value={t}>{PROPERTY_TYPE_LABEL[t]}</option>)}
          </select>
          <select value={f.saleStatus} onChange={set('saleStatus')} aria-label="Trạng thái bán">
            <option value="">Mọi trạng thái bán</option>
            {SALE_STATUSES.map((s) => <option key={s} value={s}>{SALE_STATUS_LABEL[s]}</option>)}
          </select>
          <select value={f.status} onChange={set('status')} aria-label="Quy trình">
            <option value="">Chưa lưu trữ</option>
            {WORKFLOW_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
          <select value={f.visibility} onChange={set('visibility')} aria-label="Hiển thị">
            <option value="">Mọi chế độ hiển thị</option>
            {Object.entries(VISIBILITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select value={f.sort} onChange={set('sort')} aria-label="Sắp xếp">
            <option value="code">Theo mã</option>
            <option value="price_asc">Giá tăng dần</option>
            <option value="price_desc">Giá giảm dần</option>
            <option value="area_asc">Diện tích nhỏ → lớn</option>
            <option value="area_desc">Diện tích lớn → nhỏ</option>
            <option value="updated">Mới cập nhật</option>
          </select>
        </div>
        {error && <p className="alert error">{error}</p>}
        {notice && <p className="alert ok">{notice}</p>}
        {selected.size > 0 && (
          <div className="bulk-bar">
            <b>Đã chọn {selected.size}</b>
            {(canStatus || canPublish || canManage) && (
              <>
                <select value={bulkSale} onChange={(e) => setBulkSale(e.target.value as SaleStatus)} aria-label="Trạng thái bán mới">
                  {SALE_STATUSES.map((s) => <option key={s} value={s}>{SALE_STATUS_LABEL[s]}</option>)}
                </select>
                <button className="btn small" disabled={busy} onClick={() => bulk('saleStatus', `Đổi trạng thái thành "${SALE_STATUS_LABEL[bulkSale]}"`)}>Đổi trạng thái bán</button>
              </>
            )}
            {canManage && <button className="btn small" disabled={busy} onClick={() => bulk('submit', 'Gửi duyệt')}>Gửi duyệt</button>}
            {canPublish && <button className="btn small" disabled={busy} onClick={() => bulk('publish', 'Công bố')}>Công bố</button>}
            {canPublish && <button className="btn small" disabled={busy} onClick={() => bulk('unpublish', 'Gỡ công bố')}>Gỡ công bố</button>}
            {(canManage || canPublish) && <button className="btn small danger" disabled={busy} onClick={() => bulk('archive', 'Lưu trữ')}>Lưu trữ</button>}
            {canPublish && f.status === 'archived' && <button className="btn small" disabled={busy} onClick={() => bulk('restore', 'Khôi phục')}>Khôi phục</button>}
            {canDelete && <button className="btn small danger" disabled={busy} onClick={() => bulk('delete', 'Xoá', `Xoá hẳn ${selected.size} sản phẩm đã chọn?

Ảnh, tài liệu và lịch sử thay đổi của các sản phẩm này cũng bị xoá, KHÔNG khôi phục được. Nếu chỉ muốn ẩn đi, hãy dùng "Lưu trữ".`)}>Xoá</button>}
            <button className="btn small ghost" onClick={() => setSelected(new Set())}>Bỏ chọn</button>
          </div>
        )}
        {!data ? <p className="muted">Đang tải…</p> : items.length === 0 ? <p className="muted">Không có sản phẩm phù hợp.</p> : (
          <table className="table compact">
            <thead>
              <tr>
                <th><input type="checkbox" checked={allChecked} aria-label="Chọn tất cả trang này"
                  onChange={() => setSelected(allChecked ? new Set() : new Set(items.map((p) => p.id)))} /></th>
                <th>Mã</th><th>Loại</th><th className="num">Diện tích</th><th className="num">Giá</th>
                <th>Trạng thái bán</th><th>Quy trình</th><th>Hiển thị</th><th>Lô</th>
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.id} className="clickable" onClick={() => router.push(`/admin/properties/${p.id}`)}>
                  <td onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p.id)} aria-label={`Chọn ${p.code}`} />
                  </td>
                  <td><b>{p.code}</b>{p.title && <div className="muted" style={{ fontSize: 12 }}>{p.title}</div>}</td>
                  <td>{PROPERTY_TYPE_LABEL[p.propertyType]}{p.transactionType === 'rent' && ' · thuê'}</td>
                  <td className="num">{fmtArea(p.areaM2)}</td>
                  <td className="num">{fmtPrice(p.price, p.transactionType)}{!p.pricePublic && p.price !== null && <div className="muted" style={{ fontSize: 11 }}>ẩn giá</div>}</td>
                  <td><SaleBadge status={p.saleStatus} /></td>
                  <td><span className={`badge s-${p.status}`}>{STATUS_LABEL[p.status]}</span></td>
                  <td><span className={`badge v-${p.visibility}`}>{VISIBILITY_LABEL[p.visibility]}</span></td>
                  <td>{p.parcelCode ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data && data.total > PAGE && (
          <div className="pager">
            <button className="btn small" disabled={offset === 0} onClick={() => { setOffset(Math.max(0, offset - PAGE)); setSelected(new Set()); }}>← Trước</button>
            <span>{offset + 1}–{Math.min(offset + PAGE, data.total)} / {data.total}</span>
            <button className="btn small" disabled={offset + PAGE >= data.total} onClick={() => { setOffset(offset + PAGE); setSelected(new Set()); }}>Sau →</button>
          </div>
        )}
      </section>
      {canManage && <CsvImport projectId={projectId} onDone={() => { load(); onChanged(); }} />}
    </>
  );
}

function ImportReport({ r }: { r: ImportResult }) {
  return (
    <div className="import-result">
      <div className="counts">
        <span className="badge">Tổng {r.total} dòng</span>
        <span className="badge s-published">Thêm mới {r.created}</span>
        <span className="badge v-internal">Cập nhật {r.updated}</span>
        <span className="badge">Không đổi {r.unchanged}</span>
        {r.errors.length > 0 && <span className="badge s-archived">{r.errors.length} lỗi</span>}
        {r.warnings.length > 0 && <span className="badge s-review">{r.warnings.length} cảnh báo</span>}
      </div>
      {r.errors.length > 0 && (
        <div className="issues">
          <table className="table compact">
            <thead><tr><th>Dòng</th><th>Cột</th><th>Lỗi</th></tr></thead>
            <tbody>{r.errors.map((e, i) => <tr key={i}><td>{e.row || '—'}</td><td>{e.field ?? ''}</td><td>{e.message}</td></tr>)}</tbody>
          </table>
        </div>
      )}
      {r.warnings.length > 0 && (
        <details>
          <summary className="muted">Xem {r.warnings.length} cảnh báo</summary>
          <ul className="muted">{r.warnings.map((w, i) => <li key={i}>{w.row ? `Dòng ${w.row}: ` : ''}{w.message}</li>)}</ul>
        </details>
      )}
      {r.preview.length > 0 && (
        <details open={r.dryRun && r.errors.length === 0}>
          <summary className="muted">Xem trước {r.preview.length} dòng đầu</summary>
          <div className="issues">
            <table className="table compact">
              <thead><tr>{Object.keys(r.preview[0]).map((k) => <th key={k}>{k}</th>)}</tr></thead>
              <tbody>
                {r.preview.map((row, i) => (
                  <tr key={i}>{Object.keys(r.preview[0]).map((k) => <td key={k}>{fmtCell(row[k])}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}

function fmtCell(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number') return v.toLocaleString('vi-VN');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function CsvImport({ projectId, onDone }: { projectId: string; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function run(dryRun: boolean) {
    if (!file) return;
    setBusy(true); setError(null); setNotice(null);
    const form = new FormData();
    form.append('file', file);
    form.append('dryRun', String(dryRun));
    try {
      const r = await upload<ImportResult>(`/admin/projects/${projectId}/properties/import`, form);
      setResult(r);
      if (!dryRun && r.errors.length === 0) {
        setNotice(`Đã nhập: thêm ${r.created}, cập nhật ${r.updated}. Sản phẩm mới ở trạng thái Nháp — cần gửi duyệt và công bố.`);
        setFile(null);
        onDone();
      }
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <section className="card">
      <h2>Nhập hàng loạt từ file CSV</h2>
      <p className="muted">
        Tải <a href={`${API}/admin/properties/import-template`}>file mẫu CSV</a>, điền bằng Excel rồi lưu dạng
        “CSV UTF-8”. Sản phẩm trùng mã sẽ được cập nhật. Hệ thống luôn <b>kiểm tra trước</b>; chỉ ghi khi không còn lỗi nào.
      </p>
      <div className="row wrap">
        <input type="file" accept=".csv,.txt,text/csv" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setResult(null); setNotice(null); }} />
        <button className="btn" disabled={!file || busy} onClick={() => run(true)}>Kiểm tra file</button>
        <button className="btn primary" disabled={!file || busy || !result?.dryRun || result.errors.length > 0} onClick={() => run(false)}
          title={!result?.dryRun ? 'Hãy kiểm tra file trước' : undefined}>Nhập thật</button>
        {busy && <span className="muted">Đang xử lý…</span>}
      </div>
      {error && <p className="alert error" style={{ marginTop: 8 }}>{error}</p>}
      {notice && <p className="alert ok" style={{ marginTop: 8 }}>{notice}</p>}
      {result && <ImportReport r={result} />}
    </section>
  );
}

// ---------------- Lô đất ----------------

function ParcelsTab({ projectId, onChanged }: { projectId: string; onChanged: () => void }) {
  const canManage = useCan('layer.manage'); // nhập / lưu trữ ranh giới lô = dữ liệu GIS
  const [parcels, setParcels] = useState<Parcel[] | null>(null);
  const [layers, setLayers] = useState<AdminMapLayer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [q, setQ] = useState('');

  const load = useCallback(() => {
    api<Parcel[]>(`/admin/projects/${projectId}/parcels`).then(setParcels).catch((e) => setError(e.message));
  }, [projectId]);
  useEffect(() => {
    load();
    api<AdminMapLayer[]>(`/admin/projects/${projectId}/layers`)
      .then((ls) => setLayers(ls.filter((l) => l.layerType === 'geojson' && l.status !== 'archived'))).catch(() => undefined);
  }, [load, projectId]);

  async function archive(p: Parcel) {
    if (!confirm(`Xoá lô ${p.parcelCode}? (lưu trữ, không xoá vĩnh viễn)`)) return;
    setError(null); setNotice(null);
    try {
      await api(`/admin/parcels/${p.id}`, { method: 'DELETE' });
      setNotice(`Đã xoá lô ${p.parcelCode}.`);
      load(); onChanged();
    } catch (e) { setError((e as Error).message); }
  }

  const shown = (parcels ?? []).filter((p) => !q || p.parcelCode.toLowerCase().includes(q.toLowerCase()) || (p.block ?? '').toLowerCase().includes(q.toLowerCase()));

  return (
    <>
      {canManage && <ParcelImport projectId={projectId} layers={layers} onDone={() => { load(); onChanged(); }} />}
      <section className="card">
        <div className="page-head" style={{ marginBottom: 8 }}>
          <h2 style={{ margin: 0 }}>Lô đất {parcels && <span className="muted">({parcels.length})</span>}</h2>
          <input placeholder="Tìm mã lô / khu…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Tìm lô" />
        </div>
        {error && <p className="alert error">{error}</p>}
        {notice && <p className="alert ok">{notice}</p>}
        {!parcels ? <p className="muted">Đang tải…</p> : shown.length === 0 ? <p className="muted">Chưa có lô đất. Nhập từ GeoJSON hoặc từ lớp bản vẽ CAD đã căn chỉnh.</p> : (
          <table className="table compact">
            <thead><tr><th>Mã lô</th><th>Khu</th><th className="num">Diện tích</th><th>Mục đích</th><th className="num">Sản phẩm</th><th>Cập nhật</th>{canManage && <th />}</tr></thead>
            <tbody>
              {shown.slice(0, 500).map((p) => (
                <tr key={p.id}>
                  <td><b>{p.parcelCode}</b></td>
                  <td>{p.block ?? '—'}</td>
                  <td className="num">{fmtArea(p.areaM2)}</td>
                  <td>{p.landUse ?? '—'}</td>
                  <td className="num">{p.propertyCount}</td>
                  <td>{new Date(p.updatedAt).toLocaleDateString('vi-VN')}</td>
                  {canManage && <td><button className="btn small danger" disabled={p.propertyCount > 0}
                    title={p.propertyCount > 0 ? 'Lô đang gắn sản phẩm' : undefined} onClick={() => archive(p)}>Xoá</button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {shown.length > 500 && <p className="muted">Hiển thị 500 lô đầu — dùng ô tìm kiếm để lọc.</p>}
      </section>
    </>
  );
}

function ParcelImport({ projectId, layers, onDone }: { projectId: string; layers: AdminMapLayer[]; onDone: () => void }) {
  const [source, setSource] = useState<'file' | 'layer'>('file');
  const [file, setFile] = useState<File | null>(null);
  const [layerId, setLayerId] = useState('');
  const [codeField, setCodeField] = useState('');
  const [cadLayers, setCadLayers] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function run(dryRun: boolean) {
    setBusy(true); setError(null); setNotice(null);
    try {
      const body: Record<string, unknown> = { dryRun, codeField: codeField.trim() || undefined };
      if (source === 'file') {
        if (!file) throw new Error('Chọn file GeoJSON.');
        if (file.size > 30 * 1024 * 1024) throw new Error('File quá lớn (tối đa 30 MB).');
        try { body.geojson = JSON.parse(await file.text()); } catch { throw new Error('File không phải GeoJSON hợp lệ.'); }
      } else {
        if (!layerId) throw new Error('Chọn lớp bản đồ.');
        body.layerId = layerId;
        const names = cadLayers.split(',').map((s) => s.trim()).filter(Boolean);
        if (names.length) body.cadLayers = names;
      }
      const r = await api<ImportResult>(`/admin/projects/${projectId}/parcels/import`, { method: 'POST', body });
      setResult(r);
      if (!dryRun && r.errors.length === 0) {
        setNotice(`Đã nhập lô: thêm ${r.created}, cập nhật ${r.updated}.`);
        onDone();
      }
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const reset = () => { setResult(null); setNotice(null); };
  const ready = source === 'file' ? !!file : !!layerId;

  return (
    <section className="card">
      <h2>Nhập lô đất</h2>
      <div className="row wrap" style={{ marginBottom: 10 }}>
        <label className="inline"><input type="radio" checked={source === 'file'} onChange={() => { setSource('file'); reset(); }} /> Từ file GeoJSON (WGS84)</label>
        <label className="inline"><input type="radio" checked={source === 'layer'} onChange={() => { setSource('layer'); reset(); }} /> Từ lớp bản vẽ CAD đã căn chỉnh</label>
      </div>
      <div className="form-grid">
        {source === 'file' ? (
          <label>File GeoJSON
            <input type="file" accept=".geojson,.json,application/geo+json,application/json" onChange={(e) => { setFile(e.target.files?.[0] ?? null); reset(); }} />
          </label>
        ) : (
          <label>Lớp bản đồ
            <select value={layerId} onChange={(e) => { setLayerId(e.target.value); reset(); }}>
              <option value="">— Chọn lớp —</option>
              {layers.map((l) => <option key={l.id} value={l.id}>{l.title}</option>)}
            </select>
          </label>
        )}
        <label>Thuộc tính chứa mã lô <span className="muted" style={{ fontWeight: 400 }}>
          {source === 'file' ? '(bỏ trống: tự nhận "parcel_code", "ma_lo", "code"…)' : '(bỏ trống: lấy chữ TEXT nằm trong lô)'}</span>
          <input value={codeField} onChange={(e) => { setCodeField(e.target.value); reset(); }} placeholder="ví dụ: ma_lo" />
        </label>
        {source === 'layer' && (
          <label className="full">Chỉ lấy các layer CAD <span className="muted" style={{ fontWeight: 400 }}>(cách nhau dấu phẩy; bỏ trống = mọi polygon)</span>
            <input value={cadLayers} onChange={(e) => { setCadLayers(e.target.value); reset(); }} placeholder="ví dụ: RANH_LO, LO_DAT" />
          </label>
        )}
      </div>
      <div className="row wrap" style={{ marginTop: 12 }}>
        <button className="btn" disabled={!ready || busy} onClick={() => run(true)}>Kiểm tra</button>
        <button className="btn primary" disabled={!ready || busy || !result?.dryRun || result.errors.length > 0} onClick={() => run(false)}>Nhập thật</button>
        {busy && <span className="muted">Đang xử lý…</span>}
      </div>
      {error && <p className="alert error" style={{ marginTop: 8 }}>{error}</p>}
      {notice && <p className="alert ok" style={{ marginTop: 8 }}>{notice}</p>}
      {result && <ImportReport r={result} />}
    </section>
  );
}
