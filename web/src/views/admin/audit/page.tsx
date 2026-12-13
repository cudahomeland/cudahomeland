'use client';

import { useEffect, useState } from 'react';
import type { AuditLogEntry } from '@/shared/types';
import { api } from '@/lib/api';
import { useCan } from '../auth-context';

export default function AuditPage() {
  const can = useCan('audit.read');
  const [logs, setLogs] = useState<AuditLogEntry[] | null>(null);
  const [type, setType] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!can) return;
    api<AuditLogEntry[]>(`/admin/audit-logs?limit=200${type ? `&entityType=${type}` : ''}`)
      .then(setLogs).catch((e) => setError(e.message));
  }, [can, type]);

  if (!can) return <p className="alert error">Bạn không có quyền xem nhật ký.</p>;

  return (
    <>
      <div className="page-head">
        <h1>Nhật ký thao tác</h1>
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">Tất cả</option>
          <option value="project">Dự án</option>
          <option value="user">Người dùng / đăng nhập</option>
        </select>
      </div>
      {error && <p className="alert error">{error}</p>}
      {logs && (
        <table className="table compact">
          <thead><tr><th>Thời gian</th><th>Người thực hiện</th><th>Hành động</th><th>Đối tượng</th><th>Chi tiết</th><th>IP</th></tr></thead>
          <tbody>
            {logs.map((l) => (
              <tr key={l.id}>
                <td>{new Date(l.createdAt).toLocaleString('vi-VN')}</td>
                <td>{l.actorEmail ?? '—'}</td>
                <td><code>{l.action}</code></td>
                <td>{l.entityType}{l.entityId ? ` · ${l.entityId.slice(0, 8)}` : ''}</td>
                <td className="detail">{JSON.stringify(l.detail)}</td>
                <td>{l.ip ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
