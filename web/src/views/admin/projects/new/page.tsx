'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { AdminProject } from '@/shared/types';
import { api } from '@/lib/api';
import { useCan } from '../../auth-context';
import { ProjectForm, toBody, toFormValues } from '../ProjectForm';

export default function NewProjectPage() {
  const router = useRouter();
  const canCreate = useCan('project.create');
  if (!canCreate) return <p className="alert error">Bạn không có quyền tạo dự án.</p>;

  return (
    <>
      <div className="page-head">
        <h1>Tạo dự án</h1>
        <Link href="/admin/projects">← Danh sách</Link>
      </div>
      <ProjectForm
        initial={toFormValues()}
        submitLabel="Tạo dự án"
        onSubmit={async (v) => {
          const p = await api<AdminProject>('/admin/projects', { method: 'POST', body: toBody(v) });
          router.replace(`/admin/projects/${p.id}`);
        }}
      />
    </>
  );
}
