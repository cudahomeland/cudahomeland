'use client';

import { FormEvent, useState } from 'react';
import type { AdminProject } from '@/shared/types';
import { VISIBILITIES, WORKFLOW_STATUSES } from '@/shared/types';
import { STATUS_LABEL, VISIBILITY_LABEL } from '@/lib/api';

export interface ProjectFormValues {
  code: string; name: string; province: string; projectType: string; description: string;
  status: string; visibility: string; lng: string; lat: string; sortOrder: string;
}

export function toFormValues(p?: AdminProject): ProjectFormValues {
  return {
    code: p?.code ?? '', name: p?.name ?? '', province: p?.province ?? '', projectType: p?.projectType ?? '',
    description: p?.description ?? '', status: p?.status ?? 'draft', visibility: p?.visibility ?? 'private',
    lng: p?.location ? String(p.location[0]) : '', lat: p?.location ? String(p.location[1]) : '',
    sortOrder: p?.sortOrder != null ? String(p.sortOrder) : '',
  };
}

/** Chuyển giá trị form thành body API (bỏ trường trống, đổi toạ độ sang số). */
export function toBody(v: ProjectFormValues) {
  const body: Record<string, unknown> = {
    code: v.code.trim().toUpperCase(), name: v.name.trim(), status: v.status, visibility: v.visibility,
  };
  for (const k of ['province', 'projectType', 'description'] as const) if (v[k].trim()) body[k] = v[k].trim();
  if (v.lng.trim() || v.lat.trim()) { body.lng = Number(v.lng); body.lat = Number(v.lat); }
  body.sortOrder = v.sortOrder.trim() ? Number(v.sortOrder) : null;
  return body;
}

export function ProjectForm({ initial, readOnly, submitLabel, onSubmit }: {
  initial: ProjectFormValues;
  readOnly?: boolean;
  submitLabel: string;
  onSubmit: (v: ProjectFormValues) => Promise<void>;
}) {
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const set = (k: keyof ProjectFormValues) => (e: { target: { value: string } }) => { setV({ ...v, [k]: e.target.value }); setSaved(false); };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try { await onSubmit(v); setSaved(true); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <form className="card form-grid" onSubmit={submit}>
      <fieldset disabled={readOnly || busy}>
        <label>Mã dự án *<input required value={v.code} onChange={set('code')} placeholder="VD: HN-ECOPARK-01" /></label>
        <label>Tên dự án *<input required minLength={2} value={v.name} onChange={set('name')} /></label>
        <label>Tỉnh/thành<input value={v.province} onChange={set('province')} /></label>
        <label>Loại dự án<input value={v.projectType} onChange={set('projectType')} placeholder="Khu đô thị, Căn hộ, Đất nền…" /></label>
        <label>Trạng thái
          <select value={v.status} onChange={set('status')}>
            {WORKFLOW_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
        </label>
        <label>Hiển thị
          <select value={v.visibility} onChange={set('visibility')}>
            {VISIBILITIES.map((x) => <option key={x} value={x}>{VISIBILITY_LABEL[x]}</option>)}
          </select>
        </label>
        <label>Thứ tự ưu tiên
          <input type="number" min={1} max={9999} step={1} value={v.sortOrder} onChange={set('sortOrder')} placeholder="VD: 1 – để trống = xếp sau" />
        </label>
        <p className="muted small" style={{ alignSelf: 'end', margin: '0 0 10px' }}>Số nhỏ đứng trước ở Tin tức, Kho tài liệu và danh sách dự án.</p>
        <label>Kinh độ (WGS84)<input inputMode="decimal" value={v.lng} onChange={set('lng')} placeholder="105.8342" /></label>
        <label>Vĩ độ (WGS84)<input inputMode="decimal" value={v.lat} onChange={set('lat')} placeholder="21.0278" /></label>
        <label className="full">Mô tả<textarea rows={4} value={v.description} onChange={set('description')} /></label>
        <p className="muted full">Dự án chỉ hiện trên bản đồ công khai khi Trạng thái = <b>Đã công bố</b> và Hiển thị = <b>Công khai</b>.</p>
        {error && <p className="alert error full">{error}</p>}
        {saved && <p className="alert ok full">Đã lưu.</p>}
        {!readOnly && <div className="full"><button className="btn primary">{busy ? 'Đang lưu…' : submitLabel}</button></div>}
      </fieldset>
    </form>
  );
}
