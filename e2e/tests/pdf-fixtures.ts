// Tạo PDF thử nghiệm (dùng chung cho các test tải bản vẽ).
/** PDF 1 trang có ảnh nhiễu RGB không nén (khó nén → file gốc và ảnh dựng đều lớn). */
export function noisyPdf(w: number, h: number): Buffer {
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

/** PDF 1 trang chỉ có nét vẽ (như bản vẽ CAD xuất PDF): stream nội dung không nén ~`mb` MB gồm các đoạn thẳng. */
export function vectorPdf(mb: number): Buffer {
  const line = '10 10 m 590 790 l S\n';
  const content = Buffer.from(line.repeat(Math.ceil((mb * 1e6) / line.length)), 'latin1');
  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let len = 0;
  const push = (b: Buffer | string) => { const x = typeof b === 'string' ? Buffer.from(b, 'latin1') : b; parts.push(x); len += x.length; };
  push('%PDF-1.7\n');
  const obj = (n: number, body: string, stream?: Buffer) => {
    offsets[n] = len;
    push(`${n} 0 obj\n${body}`);
    if (stream) { push('\nstream\n'); push(stream); push('\nendstream'); }
    push('\nendobj\n');
  };
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R >>');
  obj(4, `<< /Length ${content.length} >>`, content);
  const xref = len;
  push(`xref\n0 5\n0000000000 65535 f \n${[1, 2, 3, 4].map((n) => `${String(offsets[n]).padStart(10, '0')} 00000 n \n`).join('')}`);
  push(`trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}
