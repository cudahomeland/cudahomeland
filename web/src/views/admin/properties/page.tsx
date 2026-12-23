'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type { AdminProject, AdminProperty, Page, SaleStatus } from '@/shared/types';
import { PROPERTY_TYPE_OPTIONS, SALE_STATUSES, WORKFLOW_STATUSES } from '@/shared/types';
import { api, STATUS_LABEL, VISIBILITY_LABEL } from '@/lib/api';
import { fmtArea, fmtPrice, PROPERTY_TYPE_LABEL, qs, SALE_STATUS_LABEL, SaleBadge } from '@/lib/property';
import { useCan } from '../auth-context';

const PAGE = 50;
const EMPTY_FILTER = { q: '', projectId: '', type: '', saleStatus: '', status: '', visibility: '', sort: 'updated' };

type BulkResult = { done: number; skipped: { id: string; code: string | null; reason: string }[] };

const fmtDate = (iso: string | null) => (iso
  ? new Date(iso).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' })
  : '—');

/** Danh mục sản phẩm chung: mọi sản phẩm của các dự án được cấp, quản lý như danh sách tin rao. */
export default function AllPropertiesPage() {
  const router = useRouter();
  const canManage = useCan('property.manage');
  const canStatus = useCan('property.status');
  const canPublish = useCan('property.publish');
  // Quản trị xoá mọi tin; người đăng tin (Kinh doanh…) xoá tin của mình – máy chủ bỏ qua tin không được xoá, kèm lý do
  const canDelete = useCan('property.delete') || canManage;
  const [projects, setProjects] = useState<AdminProject[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [f, setF] = useState(EMPTY_FILTER);
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<Page<AdminProperty> | null>(null);
  const [selected, setSelected] = useState<Map<string, AdminProperty>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [bulkSale, setBulkSale] = useState<SaleStatus>('reserved');
  const [newProject, setNewProject] = useState('');

  useEffect(() => {
    api<AdminProject[]>('/admin/projects')
      .then((ps) => setProjects(ps.filter((p) => p.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name, 'vi'))))
      .catch(() => undefined)
      .finally(() => setProjectsLoaded(true));
  }, []);

  const load = useCallback(async () => {
    try {
      setData(await api<Page<AdminProperty>>(`/admin/properties${qs({ ...f, limit: PAGE, offset })}`));
      setError(null);
    } catch (e) { setError((e as Error).message); }
  }, [f, offset]);
  useEffect(() => {
    const t = setTimeout(load, f.q ? 250 : 0); // gõ tìm kiếm: chờ người dùng gõ xong
    return () => clearTimeout(t);
  }, [load, f.q]);

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setF((x) => ({ ...x, [k]: e.target.value }));
    setOffset(0);
    setSelected(new Map());
  };
  const filtered = Object.entries(f).some(([k, v]) => k !== 'sort' && v);

  /** Thao tác hàng loạt: gom theo dự án rồi gọi API từng dự án (quyền vẫn kiểm tra theo từng sản phẩm). */
  async function bulk(action: string, label: string, ask?: string) {
    if (!selected.size) return;
    if (!confirm(ask ?? `${label} ${selected.size} sản phẩm đã chọn?`)) return;
    setBusy(true); setError(null); setNotice(null);
    const groups = new Map<string, string[]>();
    for (const p of selected.values()) groups.set(p.projectId, [...(groups.get(p.projectId) ?? []), p.id]);
    let done = 0;
    const skipped: BulkResult['skipped'] = [];
    try {
      for (const [projectId, ids] of groups) {
        const r = await api<BulkResult>(`/admin/projects/${projectId}/properties/bulk`, {
          method: 'POST', body: { ids, action, saleStatus: action === 'saleStatus' ? bulkSale : undefined },
        });
        done += r.done;
        skipped.push(...r.skipped);
      }
      const skippedText = skipped.length
        ? ` Bỏ qua ${skipped.length}: ${skipped.slice(0, 5).map((s) => `${s.code ?? '?'} (${s.reason})`).join('; ')}${skipped.length > 5 ? '…' : ''}`
        : '';
      setNotice(`${label}: xong ${done} sản phẩm.${skippedText}`);
      setSelected(new Map());
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); await load(); }
  }

  const items = data?.items ?? [];
  const allChecked = items.length > 0 && items.every((p) => selected.has(p.id));
  const toggle = (p: AdminProperty) => setSelected((s) => { const n = new Map(s); if (n.has(p.id)) n.delete(p.id); else n.set(p.id, p); return n; });
  const toggleAll = () => setSelected((s) => {
    const n = new Map(s);
    for (const p of items) if (allChecked) n.delete(p.id); else n.set(p.id, p);
    return n;
  });

  return (
    <div className="props-admin">
      <div className="page-head">
        <h1>Sản phẩm {data && <span className="muted" style={{ fontWeight: 400 }}>({data.total})</span>}</h1>
        {canManage && projects.length > 0 && (
          <div className="row">
            <select value={newProject} onChange={(e) => setNewProject(e.target.value)} aria-label="Dự án cho sản phẩm mới">
              <option value="">— Chọn dự án —</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <button className="btn primary" disabled={!newProject} title={newProject ? '' : 'Chọn dự án trước'}
              onClick={() => router.push(`/admin/projects/${newProject}/properties/new`)}>+ Thêm sản phẩm</button>
          </div>
        )}
        {canManage && projectsLoaded && projects.length === 0 && (
          <span className="muted small">Bạn chưa được cấp dự án nào – nhờ Quản trị cấp dự án (mục Người dùng → Sửa) để đăng sản phẩm.</span>
        )}
      </div>

      <section className="card">
        <div className="prop-filters all">
          <input placeholder="Tìm mã, tên, mã lô…" value={f.q} onChange={set('q')} aria-label="Tìm kiếm" />
          <select value={f.projectId} onChange={set('projectId')} aria-label="Dự án">
            <option value="">Mọi dự án</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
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
            <option value="updated">Mới cập nhật</option>
            <option value="code">Theo mã</option>
            <option value="price_asc">Giá tăng dần</option>
            <option value="price_desc">Giá giảm dần</option>
            <option value="area_asc">Diện tích nhỏ → lớn</option>
            <option value="area_desc">Diện tích lớn → nhỏ</option>
            <option value="views">Nhiều lượt xem nhất</option>
          </select>
        </div>
        {filtered && <p className="small" style={{ marginTop: 0 }}><button className="link" onClick={() => { setF({ ...EMPTY_FILTER, sort: f.sort }); setOffset(0); setSelected(new Map()); }}>Xoá bộ lọc</button></p>}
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
            <button className="btn small ghost" onClick={() => setSelected(new Map())}>Bỏ chọn</button>
          </div>
        )}

        {!data ? <p className="muted">Đang tải…</p> : items.length === 0 ? <p className="muted">Không có sản phẩm phù hợp.</p> : (
          <table className="table compact listing">
            <thead>
              <tr>
                <th><input type="checkbox" checked={allChecked} onChange={toggleAll} aria-label="Chọn tất cả trang này" /></th>
                <th>Ảnh</th><th>Sản phẩm</th><th>Dự án</th><th>Loại</th><th className="num">Diện tích</th><th className="num">Giá</th>
                <th>Trạng thái bán</th><th>Quy trình</th><th className="num">Lượt xem</th><th>Ngày đăng</th><th>Cập nhật</th>
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.id} className="clickable" onClick={() => router.push(`/admin/properties/${p.id}`)}>
                  <td onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p)} aria-label={`Chọn ${p.code}`} />
                  </td>
                  <td>{p.coverUrl ? <img className="listing-thumb" src={p.coverUrl} alt="" loading="lazy" /> : <span className="listing-thumb empty" />}</td>
                  <td><b>{p.code}</b>{p.title && <div className="muted" style={{ fontSize: 12 }}>{p.title}</div>}</td>
                  <td>{p.projectName}<div className="muted" style={{ fontSize: 11 }}>{p.projectCode}</div></td>
                  <td>{PROPERTY_TYPE_LABEL[p.propertyType]}{p.transactionType === 'rent' && ' · thuê'}</td>
                  <td className="num">{fmtArea(p.areaM2)}</td>
                  <td className="num">{fmtPrice(p.price, p.transactionType)}{!p.pricePublic && p.price !== null && <div className="muted" style={{ fontSize: 11 }}>ẩn giá</div>}</td>
                  <td><SaleBadge status={p.saleStatus} /></td>
                  <td>
                    <span className={`badge s-${p.status}`}>{STATUS_LABEL[p.status]}</span>
                    <div><span className={`badge v-${p.visibility}`}>{VISIBILITY_LABEL[p.visibility]}</span></div>
                  </td>
                  <td className="num">{p.viewCount.toLocaleString('vi-VN')}</td>
                  <td>{fmtDate(p.publishedAt)}</td>
                  <td>{fmtDate(p.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data && data.total > PAGE && (
          <div className="pager">
            <button className="btn small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>← Trước</button>
            <span>{offset + 1}–{Math.min(offset + PAGE, data.total)} / {data.total}</span>
            <button className="btn small" disabled={offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>Sau →</button>
          </div>
        )}
      </section>
    </div>
  );
}
