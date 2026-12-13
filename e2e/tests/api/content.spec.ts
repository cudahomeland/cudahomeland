// Nội dung công khai: tin tức, tài liệu (file, Range, ZIP), sản phẩm, liên hệ.
import { expect, test } from '@playwright/test';
import { P, PDF, anon, fixtures, login, ok, uniq, type Fixtures } from '../../helpers';

let f: Fixtures;
test.beforeAll(() => {
  f = fixtures();
});

test.describe('Tin tức', () => {
  test('nháp không công khai → công bố thì hiện, lưu trữ thì ẩn', async () => {
    const admin = await login(f.users.admin.email);
    const a = await anon();
    const title = `Tin E2E ${uniq()}`;
    const n = await ok(admin.post(`${P}/admin/news`, { data: { title, summary: 'Tóm tắt E2E', content: '## Mục 1\n\nNội dung **đậm**.', projectIds: [f.projects.pub] } }), 201);
    expect(n.slug).toMatch(/^tin-e2e-/);
    await ok(a.get(`${P}/news/${n.slug}`), 404);
    await ok(admin.post(`${P}/admin/news/${n.id}/publish`));
    const d = await ok(a.get(`${P}/news/${n.slug}`));
    expect(d.title).toBe(title);
    const list = await ok(a.get(`${P}/news?projectId=${f.projects.pub}`));
    expect(list.items.map((x: { id: string }) => x.id)).toContain(n.id);
    // lượt xem: cùng người xem chỉ đếm 1 lần
    const v1 = await ok(a.post(`${P}/news/${n.id}/view`));
    const v2 = await ok(a.post(`${P}/news/${n.id}/view`));
    expect(v2.viewCount ?? v2.views).toBe(v1.viewCount ?? v1.views);
    await ok(admin.post(`${P}/admin/news/${n.id}/archive`));
    await ok(a.get(`${P}/news/${n.slug}`), 404);
  });

  test('tiêu đề quá ngắn → 400; dự án ngoài phạm vi → 404', async () => {
    const admin = await login(f.users.admin.email);
    await ok(admin.post(`${P}/admin/news`, { data: { title: 'abc' } }), 400);
    await ok(admin.post(`${P}/admin/news`, { data: { title: 'Tin dự án khác', projectIds: [f.projects.other] } }), 404);
  });

  test('tin gắn dự án nội bộ không lộ ra ngoài', async () => {
    const admin = await login(f.users.admin.email);
    const n = await ok(admin.post(`${P}/admin/news`, { data: { title: `Tin nội bộ ${uniq()}`, content: 'x', projectIds: [f.projects.internal] } }), 201);
    await ok(admin.post(`${P}/admin/news/${n.id}/publish`));
    const a = await anon();
    await ok(a.get(`${P}/news/${n.slug}`), 404);
  });
});

test.describe('Tài liệu', () => {
  async function publishedDoc(files: [Buffer, string][]) {
    const admin = await login(f.users.admin.email);
    const doc = await ok(admin.post(`${P}/admin/documents`, { data: { title: `Tài liệu E2E ${uniq()}`, projectIds: [f.projects.pub] } }), 201);
    const [first, ...rest] = files;
    await ok(admin.post(`${P}/admin/documents/${doc.id}/file`, { multipart: { file: { name: first[1], mimeType: 'application/octet-stream', buffer: first[0] } } }), 201);
    for (const [buf, name] of rest) {
      await ok(admin.post(`${P}/admin/documents/${doc.id}/files`, { multipart: { file: { name, mimeType: 'application/octet-stream', buffer: buf } } }), 201);
    }
    await ok(admin.post(`${P}/admin/documents/${doc.id}/publish`));
    return { admin, doc };
  }

  test('chặn file đổi đuôi / HTML', async () => {
    const admin = await login(f.users.admin.email);
    const doc = await ok(admin.post(`${P}/admin/documents`, { data: { title: `Tài liệu chặn ${uniq()}` } }), 201);
    const up = (buffer: Buffer, name: string) => admin.post(`${P}/admin/documents/${doc.id}/file`, { multipart: { file: { name, mimeType: 'application/octet-stream', buffer } } });
    expect((await up(Buffer.from('<html><script>alert(1)</script></html>'), 'bang-gia.html')).status()).toBe(400);
    expect((await up(Buffer.from('MZ\x90\x00 exe'), 'bang-gia.pdf')).status()).toBe(400);
    expect((await up(PDF, 'bang-gia.docx')).status()).toBe(400);
  });

  test('tải file công khai: đủ byte, Content-Disposition tiếng Việt, Range 206', async () => {
    const { doc } = await publishedDoc([[PDF, 'Quyết định 1-500.pdf']]);
    const a = await anon();
    const r = await a.get(`${P}/documents/${doc.id}/file`);
    expect(r.status()).toBe(200);
    expect(r.headers()['content-type']).toBe('application/pdf');
    expect(Buffer.compare(await r.body(), PDF)).toBe(0);
    expect(r.headers()['content-disposition']).toContain("filename*=UTF-8''");
    const part = await a.get(`${P}/documents/${doc.id}/file`, { headers: { range: 'bytes=0-7' } });
    expect(part.status()).toBe(206);
    expect(part.headers()['content-range']).toBe(`bytes 0-7/${PDF.length}`);
    expect((await part.body()).toString()).toBe('%PDF-1.4');
  });

  test('Range vượt quá kích thước file → 416 (không 500, không Content-Length sai)', async () => {
    const { doc } = await publishedDoc([[PDF, 'range.pdf']]);
    const a = await anon();
    const r = await a.get(`${P}/documents/${doc.id}/file`, { headers: { range: `bytes=${PDF.length + 100}-` } });
    expect(r.status(), `status ${r.status()}, content-length ${r.headers()['content-length']}`).toBe(416);
    expect(r.headers()['content-range']).toBe(`bytes */${PDF.length}`);
  });

  test('tải cả bộ ZIP: Content-Length khớp, tên trùng được đánh số', async () => {
    const pdf2 = Buffer.concat([PDF, Buffer.from('% ban 2\n')]);
    const { doc } = await publishedDoc([[PDF, 'a.pdf'], [pdf2, 'a.pdf']]);
    const a = await anon();
    const r = await a.get(`${P}/documents/${doc.id}/bundle`);
    expect(r.status()).toBe(200);
    const body = await r.body();
    expect(r.headers()['content-type']).toBe('application/zip');
    // Workers bỏ Content-Length tự đặt trên stream thường → cần FixedLengthStream
    expect.soft(Number(r.headers()['content-length']), 'thiếu Content-Length cho file ZIP').toBe(body.length);
    expect(body.subarray(0, 4).toString('latin1')).toBe('PK\x03\x04');
    const names = body.toString('latin1');
    expect(names).toContain('a.pdf');
    expect(names).toContain('a (2).pdf');
    // dấu hiệu kết thúc ZIP (End of central directory)
    expect(body.subarray(body.length - 22, body.length - 18).toString('latin1')).toBe('PK\x05\x06');
  });

  test('tài liệu nháp không tải được', async () => {
    const admin = await login(f.users.admin.email);
    const doc = await ok(admin.post(`${P}/admin/documents`, { data: { title: `Tài liệu nháp ${uniq()}` } }), 201);
    await ok(admin.post(`${P}/admin/documents/${doc.id}/file`, { multipart: { file: { name: 'x.pdf', mimeType: 'application/pdf', buffer: PDF } } }), 201);
    const a = await anon();
    expect((await a.get(`${P}/documents/${doc.id}/file`)).status()).toBe(404);
  });
});

test.describe('Sản phẩm', () => {
  test('SALES chỉ sửa sản phẩm của mình; công bố thì hiện công khai', async () => {
    const sales = await login(f.users.sales.email);
    const sales2 = await login(f.users.sales2.email);
    const admin = await login(f.users.admin.email);
    const code = uniq('LK-');
    const p = await ok(sales.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code, location: [105.83, 21.025], price: 3_000_000_000, areaM2: 100 } }), 201);
    await ok(sales2.patch(`${P}/admin/properties/${p.id}`, { data: { saleStatus: 'reserved' } }), 404);
    await ok(sales.get(`${P}/admin/properties/${p.id}`));
    const a = await anon();
    await ok(a.get(`${P}/properties/${p.id}`), 404);
    await ok(admin.post(`${P}/admin/properties/${p.id}/publish`));
    const pub = await ok(a.get(`${P}/properties/${p.id}`));
    expect(pub.code).toBe(code);
    expect(pub.location).toEqual([105.83, 21.025]);
    const search = await ok(a.get(`${P}/properties?projectId=${f.projects.pub}&limit=100`));
    expect(search.items.map((x: { id: string }) => x.id)).toContain(p.id);
  });

  test('validate: thiếu vị trí, toạ độ mét, mã trùng', async () => {
    const gis = await login(f.users.gis.email);
    const url = `${P}/admin/projects/${f.projects.pub}/properties`;
    await ok(gis.post(url, { data: { code: uniq('NL-') } }), 400);
    await ok(gis.post(url, { data: { code: uniq('M-'), location: [585000, 2325000] } }), 400);
    const code = uniq('DUP-');
    await ok(gis.post(url, { data: { code, location: [105.83, 21.025] } }), 201);
    await ok(gis.post(url, { data: { code, location: [105.83, 21.025] } }), 409);
  });

  test('sản phẩm của dự án nội bộ không lộ ra ngoài dù đã công bố', async () => {
    const admin = await login(f.users.admin.email);
    const p = await ok(admin.post(`${P}/admin/projects/${f.projects.internal}/properties`, { data: { code: uniq('IN-'), location: [105.83, 21.025] } }), 201);
    await ok(admin.post(`${P}/admin/properties/${p.id}/publish`));
    const a = await anon();
    await ok(a.get(`${P}/properties/${p.id}`), 404);
  });
});

test.describe('Liên hệ', () => {
  test('khách gửi liên hệ → quản trị thấy; ô bẫy spam bị bỏ qua', async () => {
    const a = await anon();
    const name = `Khách E2E ${uniq()}`;
    const sent = await a.post(`${P}/contact`, { data: { fullName: name, phone: '0983 072 038', message: 'Tư vấn giúp tôi', projectId: f.projects.pub } });
    expect([200, 201], await sent.text()).toContain(sent.status());
    const bot = await a.post(`${P}/contact`, { data: { fullName: 'Bot', phone: '0983072038', website: 'http://spam' } });
    expect([200, 201]).toContain(bot.status());
    await ok(a.post(`${P}/contact`, { data: { fullName: 'A', phone: 'abc' } }), 400);
    const admin = await login(f.users.admin.email);
    const list = await ok(admin.get(`${P}/admin/contacts?limit=100`));
    const items = (list.items ?? list) as { fullName: string }[];
    expect(items.some((c) => c.fullName === name)).toBeTruthy();
    expect(items.some((c) => c.fullName === 'Bot')).toBeFalsy();
  });
});
