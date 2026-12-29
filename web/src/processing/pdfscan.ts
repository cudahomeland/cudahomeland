// Đo nhanh "độ nặng" của file PDF trước khi dựng bằng pdf.js: tổng dung lượng (nén) các stream nét vẽ
// (nội dung trang, Form XObject) – không tính ảnh, phông chữ, metadata.
// pdf.js phải giải nén + giữ toàn bộ nét vẽ của trang trong bộ nhớ: bản vẽ CAD ~370 MB nét vẽ (QH04-QHSDD-A0FIT)
// làm pdf.js hết 8 GB bộ nhớ sau 16 phút; trên trình duyệt luồng dựng chết lặng lẽ → trang chờ mãi.
// Đọc file theo từng khúc, nhảy qua thân stream nhờ /Length → file vài trăm MB chỉ mất vài giây.

export interface PdfWeight {
  /** Tổng byte (nén) các stream nét vẽ */
  vectorBytes: number;
  /** Stream nét vẽ lớn nhất */
  maxStream: number;
}

const CHUNK = 1 << 20;
const OBJ = /(\d+)\s+(\d+)\s+obj\b/g;
/** Stream không phải nét vẽ: ảnh, phông, metadata, bảng tham chiếu, stream đối tượng, hàm/màu… */
const NOT_VECTOR = /\/Subtype\s*\/(Image|XML|Type1C|CIDFontType0C|OpenType)\b|\/Type\s*\/(XRef|ObjStm|Metadata|EmbeddedFile)\b|\/Length[123]\b|\/FunctionType|\/N\s+\d+\s*\/Alternate|\/ShadingType/;

/** Đọc một khúc file dạng latin1 (1 byte = 1 ký tự → vị trí ký tự = vị trí byte). */
async function readAt(blob: Blob, pos: number, len: number): Promise<string> {
  const buf = new Uint8Array(await blob.slice(pos, pos + len).arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode.apply(null, buf.subarray(i, i + 8192) as unknown as number[]);
  return s;
}

export async function scanPdfWeight(blob: Blob, onProgress?: (done: number, total: number) => void): Promise<PdfWeight> {
  let vectorBytes = 0, maxStream = 0, pos = 0, last = 0;
  const size = blob.size;
  while (pos < size) {
    const text = await readAt(blob, pos, CHUNK);
    OBJ.lastIndex = 0;
    let m: RegExpExecArray | null;
    let next = pos + Math.max(1, text.length - 64); // không thấy obj trọn vẹn → đọc tiếp (chừa mép khúc)
    while ((m = OBJ.exec(text))) {
      const head = m.index + m[0].length;
      const endobj = text.indexOf('endobj', head);
      const st = text.indexOf('stream', head);
      if (st < 0 || (endobj >= 0 && endobj < st)) {
        if (endobj < 0) { next = pos + m.index; break; } // đối tượng thường bị cắt ở mép khúc
        OBJ.lastIndex = endobj;
        continue;
      }
      const dict = text.slice(head, st);
      const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
      // thân stream bắt đầu sau dấu xuống dòng ngay sau từ khoá "stream"
      let body = st + 6;
      if (text[body] === '\r') body++;
      if (text[body] === '\n') body++;
      if (!len) { OBJ.lastIndex = body; continue; } // /Length gián tiếp: bỏ qua, đọc tiếp tìm endstream
      const n = Number(len[1]);
      if (!NOT_VECTOR.test(dict)) { vectorBytes += n; maxStream = Math.max(maxStream, n); }
      const after = pos + body + n;
      if (body + n >= text.length) { next = after; break; }
      OBJ.lastIndex = body + n;
      next = pos + Math.max(body + n, text.length - 64);
    }
    pos = Math.max(next, pos + 1);
    if (onProgress && (pos - last > 8 * CHUNK || pos >= size)) { last = pos; onProgress(Math.min(pos, size), size); }
  }
  return { vectorBytes, maxStream };
}
