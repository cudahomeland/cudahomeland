// Dựng bản vẽ PDF trên trình duyệt (processing/pdf.ts) với bản vẽ CAD nặng (hàng trăm nghìn nét):
// - toàn bộ xử lý chạy trong Web Worker (processFileOffThread) → luồng chính gần như không bị chặn
//   (trước đây đơ cả phút; máy yếu vẫn đơ khi chỉ có bước vẽ ở luồng nền)
// - ảnh nhỏ trang đang dùng thu từ ảnh vừa dựng (không trắng trơn)
// Chạy thẳng mô-đun xử lý qua Vite dev server, không cần đăng nhập/tải lên.
import { expect, test } from '@playwright/test';

/** PDF 1 trang A1 chứa `segments` đoạn thẳng (giống bản vẽ CAD xuất PDF), không nén. */
function cadPdf(segments: number, text = false): string {
  const ops: string[] = ['0.2 w 0 0 0 RG'];
  let x = 20, y = 20;
  for (let i = 0; i < segments; i++) {
    const nx = 20 + ((i * 37) % 1640), ny = 20 + ((i * 53) % 2330);
    ops.push(`${x} ${y} m ${nx} ${ny} l`);
    x = nx; y = ny;
    if (i % 1000 === 999) ops.push('S');
  }
  ops.push('S');
  if (text) ops.push('BT /F1 120 Tf 100 1200 Td (QUY HOACH 1/500) Tj ET');
  const content = ops.join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1684 2384] /Contents 4 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.7\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

async function run(page: import('@playwright/test').Page, pdf: string) {
  await page.goto('/tin-tuc');
  return page.evaluate(async (pdf) => {
    let maxGap = 0;
    let last = performance.now();
    const timer = setInterval(() => { const n = performance.now(); maxGap = Math.max(maxGap, n - last); last = n; }, 50);
    const steps: string[] = [];
    try {
      const { processFileOffThread } = await import('/src/processing/process.ts' as string);
      const form: FormData = await processFileOffThread(new Blob([pdf], { type: 'application/pdf' }), 'pdf', { onProgress: (m: string) => steps.push(m) });
      const thumb = form.get('page-1') as Blob;
      const bmp = await createImageBitmap(thumb);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = c.getContext('2d')!;
      ctx.drawImage(bmp, 0, 0);
      const d = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
      let dark = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] < 200) dark++;
      return {
        status: form.get('status'), error: form.get('error'), rendered: (form.get('rendered') as Blob | null)?.size ?? 0,
        renderedType: (form.get('rendered') as Blob | null)?.type ?? '', meta: JSON.parse(String(form.get('metadata') ?? '{}')),
        thumb: [bmp.width, bmp.height], darkPct: (100 * dark) / (d.length / 4), maxGap, steps,
      };
    } finally {
      clearInterval(timer);
    }
  }, pdf);
}

test('PDF CAD nặng: dựng trong Web Worker, trang không đơ, ảnh nhỏ có nội dung', async ({ page }) => {
  test.setTimeout(180_000);
  const result = await run(page, cadPdf(300_000));

  expect(result.error).toBeNull();
  expect(result.status).toBe('ready');
  expect(result.rendered).toBeGreaterThan(0);
  expect(Math.max(...result.thumb)).toBeLessThanOrEqual(360);
  expect(result.darkPct, 'ảnh nhỏ trang 1 không được trắng trơn').toBeGreaterThan(1);
  expect(result.steps.some((s) => /Đang dựng trang 1/.test(s)), 'có báo bước dựng trang').toBe(true);
  // Mọi bước nặng đều ở Web Worker → luồng chính chỉ khựng rất ngắn
  expect(result.maxGap, 'luồng chính không bị chặn').toBeLessThan(1_000);
});

test('PDF có chữ (phông chuẩn): dựng được trong Web Worker', async ({ page }) => {
  test.setTimeout(120_000);
  const result = await run(page, cadPdf(2_000, true));
  expect(result.error).toBeNull();
  expect(result.status).toBe('ready');
  expect(result.darkPct).toBeGreaterThan(0.5);
  // Khổ A1 (1684×2384 pt): đủ 300 dpi (trước đây giới hạn 8000 px → 241 dpi), luôn PNG (không đổi sang JPEG làm nhoè chữ)
  expect(result.meta.dpi).toBe(300);
  expect(Math.max(result.meta.width, result.meta.height)).toBeGreaterThan(9000);
  expect(result.renderedType).toBe('image/png');
});
