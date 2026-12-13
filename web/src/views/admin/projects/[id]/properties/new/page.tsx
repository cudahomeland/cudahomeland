'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { AdminProject, AdminPropertyDetail, GeoJsonGeometry } from '@/shared/types';
import { api } from '@/lib/api';
import { useCan } from '../../../../auth-context';
import PropertyEditor from '../../../../properties/PropertyEditor';

export default function NewPropertyPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const canManage = useCan('property.manage');
  const [project, setProject] = useState<AdminProject | null>(null);
  const [boundary, setBoundary] = useState<GeoJsonGeometry | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<AdminProject>(`/admin/projects/${id}`).then(setProject).catch((e) => setError(e.message));
    api<{ boundary: GeoJsonGeometry | null }>(`/admin/projects/${id}/boundary`).then((b) => setBoundary(b.boundary)).catch(() => undefined);
  }, [id]);

  if (error) return <p className="alert error">{error}</p>;
  if (!project) return <p className="muted">Đang tải…</p>;
  if (!canManage) return <p className="alert error">Bạn không có quyền thêm sản phẩm.</p>;

  return (
    <div className="props-admin">
      <div className="page-head">
        <h1>Thêm sản phẩm · {project.name}</h1>
        <Link href={`/admin/projects/${id}/properties`}>← Danh sách sản phẩm</Link>
      </div>
      <PropertyEditor
        projectId={id} boundary={boundary} perms={{ core: true, sale: true }} submitLabel="Tạo sản phẩm (Nháp)"
        onSubmit={async (body) => {
          const p = await api<AdminPropertyDetail>(`/admin/projects/${id}/properties`, { method: 'POST', body });
          router.replace(`/admin/properties/${p.id}?created=1`);
        }}
      />
    </div>
  );
}
