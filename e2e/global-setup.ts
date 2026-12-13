// Tạo dữ liệu mẫu qua chính API (dự án + người dùng mỗi vai trò) rồi ghi id ra .wrangler/fixtures.json.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { FIXTURES_FILE, P, login, ok, uniq, type Fixtures } from './helpers';
import { SUPER_ADMIN, password } from './env';

export default async function globalSetup() {
  const su = await login(SUPER_ADMIN);
  const me = await ok(su.get(`${P}/auth/me`));
  const tag = uniq();

  const project = async (code: string, name: string, extra: Record<string, unknown>) =>
    (await ok(su.post(`${P}/admin/projects`, { data: { code: `${code}-${tag}`, name, lng: 105.83, lat: 21.025, ...extra } }), 201)).id as string;

  const projects = {
    pub: await project('E2E-PUB', 'Dự án E2E công khai', { status: 'published', visibility: 'public' }),
    internal: await project('E2E-INT', 'Dự án E2E nội bộ', { status: 'published', visibility: 'internal' }),
    other: await project('E2E-OTH', 'Dự án E2E khác', { status: 'published', visibility: 'public', lng: 108.22, lat: 16.05 }),
    draft: await project('E2E-DRF', 'Dự án E2E nháp', { status: 'draft', visibility: 'public' }),
  };

  const user = async (key: string, role: string, projectIds: string[]) => {
    const email = `e2e-${key}-${tag.toLowerCase()}@example.test`;
    const u = await ok(su.post(`${P}/admin/users`, { data: { email, fullName: `E2E ${key}`, role, password: password() } }), 201);
    await ok(su.put(`${P}/admin/users/${u.id}/projects`, { data: { projectIds } }));
    return { id: u.id as string, email };
  };

  const users = {
    super: { id: me.id as string, email: SUPER_ADMIN },
    admin: await user('admin', 'ADMIN', [projects.pub, projects.internal, projects.draft]),
    gis: await user('gis', 'GIS_EDITOR', [projects.pub, projects.internal]),
    sales: await user('sales', 'SALES', [projects.pub]),
    sales2: await user('sales2', 'SALES', [projects.pub]),
  };

  const f: Fixtures = { projects, users };
  mkdirSync(dirname(FIXTURES_FILE), { recursive: true });
  writeFileSync(FIXTURES_FILE, JSON.stringify(f, null, 2));
  await su.dispose();
}
