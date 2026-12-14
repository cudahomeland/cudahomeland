// Tải bản vẽ PDF lớn qua giao diện quản trị: file gốc + kết quả xử lý > 30 MB → gửi làm hai lần
// (file gốc, rồi kết quả qua /admin/files/:id/artifacts) để Worker API không vượt giới hạn bộ nhớ 128 MB.
// Trước đây gửi một lần ~60 MB → production báo "Không kết nối được máy chủ API".
import { expect, test } from '@playwright/test';
import { API_URL } from '../../env';
import { P, fixtures, login, ok } from '../../helpers';

/** PDF 1 trang có ảnh nhiễu RGB không nén (khó nén → file gốc và ảnh dựng đều lớn). */
function noisyPdf(w: number, h: number): Buffer {
  const img = Buffer.alloc(w * h * 3);
  let s = 12345;
  for (let i = 0; i < img.length; i++) { s = (s * 1103515245 + 12345) >>> 0; img[i] = s >>> 24; }
  const content = Buffer.from('q 600 0 0 800 0 0 cm /Im1 Do Q');
  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let len = 0;
  const push = (b: Buffer | string) => { const x = typeof b === 'string' ? Buffer.from(b, 'latin1') : b; parts.push(x); len += x.length; };
  push('%PDF-1.7\n');
  const obj = (n: number, body: Buffer | string, stream?: Buffer) => {
    offsets[n] = len;
    push(`${n} 0 obj\n`);
    push(body);
    if (stream) { push('\nstream\n'); push(stream); push('\nendstream'); }
    push('\nendobj\n');
  };
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /XObject << /Im1 5 0 R >> >> >>');
  obj(4, `<< /Length ${content.length} >>`, content);
  obj(5, `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${img.length} >>`, img);
  const xref = len;
  push(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map((n) => `${String(offsets[n]).padStart(10, '0')} 00000 n \n`).join('')}`);
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}

test('PDF lớn: gửi file gốc rồi kết quả xử lý riêng, file sẵn sàng', async ({ page }) => {
  test.setTimeout(240_000);
  const f = fixtures();
  const admin = await login(f.users.admin.email, API_URL);
  await page.context().addCookies((await admin.storageState()).cookies);

  const pdf = noisyPdf(3200, 2400); // ~23 MB
  const posts: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/v1\/admin\/(projects\/[^/]+\/files|files\/[^/]+\/(claim|artifacts))$/.test(r.url())) posts.push(new URL(r.url()).pathname.replace(/[0-9a-f-]{36}/g, ':id')); });

  await page.goto(`/admin/projects/${f.projects.pub}`);
  const input = page.locator('input[type=file][accept*=".pdf"]').first();
  await input.setInputFiles({ name: 'ban-ve-lon.pdf', mimeType: 'application/pdf', buffer: pdf });
  await expect(page.getByText(/Đã tải lên "ban-ve-lon\.pdf"/)).toBeVisible({ timeout: 200_000 });

  expect(posts).toEqual([
    '/api/v1/admin/projects/:id/files',
    '/api/v1/admin/files/:id/claim',
    '/api/v1/admin/files/:id/artifacts',
  ]);

  const files: Array<{ originalName: string; status: string; metadata: Record<string, unknown> }> =
    await ok(admin.get(`${P}/admin/projects/${f.projects.pub}/files`));
  const up = files.find((x) => x.originalName === 'ban-ve-lon.pdf');
  expect(up?.status).toBe('ready');
  expect(up?.metadata.pageThumbs).toBe(1);
  await admin.dispose();
});
