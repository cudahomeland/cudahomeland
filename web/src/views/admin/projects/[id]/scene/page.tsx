'use client';

import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { AdminProject, GeoJsonGeometry } from '@/shared/types';
import { api } from '@/lib/api';
import ModelsTab from './ModelsTab';
import PanoramasTab from './PanoramasTab';

/** Quản trị 3D & 360 của một dự án (mục 10.2, 10.3 đề cương). */
export default function ProjectScenePage() {
  const { id } = useParams<{ id: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const tab = search.get('tab') === 'panoramas' ? 'panoramas' : 'models';
  const [project, setProject] = useState<AdminProject | null>(null);
  const [boundary, setBoundary] = useState<GeoJsonGeometry | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<AdminProject>(`/admin/projects/${id}`).then(setProject).catch((e) => setError(e.message));
    api<{ boundary: GeoJsonGeometry | null }>(`/admin/projects/${id}/boundary`).then((b) => setBoundary(b.boundary)).catch(() => undefined);
  }, [id]);

  if (error) return <><p className="alert error">{error}</p><Link href="/admin/projects">← Danh sách dự án</Link></>;
  if (!project) return <p className="muted">Đang tải…</p>;

  const setTab = (t: string) => router.replace(`/admin/projects/${id}/scene${t === 'panoramas' ? '?tab=panoramas' : ''}`);
  return (
    <div className="props-admin">
      <div className="page-head">
        <h1>3D &amp; 360 · {project.name}</h1>
        <Link href={`/admin/projects/${id}`}>← Về dự án</Link>
      </div>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'models'} onClick={() => setTab('models')}>Mô hình 3D</button>
        <button role="tab" aria-selected={tab === 'panoramas'} onClick={() => setTab('panoramas')}>Panorama 360</button>
      </div>
      {tab === 'models'
        ? <ModelsTab projectId={id} boundary={boundary} />
        : <PanoramasTab projectId={id} boundary={boundary} />}
    </div>
  );
}
