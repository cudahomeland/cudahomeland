// Đọc tối thiểu EXIF (GPS, ngày chụp) và XMP GPano (hướng tâm ảnh) từ ảnh JPEG – dùng cho panorama 360°.
export interface PanoMeta { lng: number | null; lat: number | null; date: string | null; heading: number | null }

export async function readPanoMeta(blob: Blob): Promise<PanoMeta> {
  const out: PanoMeta = { lng: null, lat: null, date: null, heading: null };
  const buf = new Uint8Array(await blob.slice(0, 512 * 1024).arrayBuffer());
  const v = new DataView(buf.buffer);
  if (v.getUint16(0) !== 0xffd8) return out;
  let p = 2;
  while (p + 4 < buf.length) {
    if (buf[p] !== 0xff) break;
    const marker = buf[p + 1];
    const len = v.getUint16(p + 2);
    const start = p + 4;
    if (marker === 0xe1) {
      const head = new TextDecoder('latin1').decode(buf.subarray(start, Math.min(start + 40, buf.length)));
      if (head.startsWith('Exif\0\0')) {
        try { Object.assign(out, parseExif(v, start + 6, out)); } catch { /* EXIF hỏng → bỏ qua */ }
      } else if (head.startsWith('http://ns.adobe.com/xap/1.0/')) {
        const xmp = new TextDecoder('utf-8').decode(buf.subarray(start, Math.min(start + len - 2, buf.length)));
        const m = /PoseHeadingDegrees(?:="|>)\s*(-?[\d.]+)/.exec(xmp);
        if (m) out.heading = ((Number(m[1]) % 360) + 360) % 360;
      }
    }
    if (marker === 0xda) break; // bắt đầu dữ liệu ảnh
    p = start + len - 2;
  }
  return out;
}

function parseExif(v: DataView, tiff: number, out: PanoMeta): Partial<PanoMeta> {
  const le = v.getUint16(tiff) === 0x4949;
  const u16 = (o: number) => v.getUint16(tiff + o, le);
  const u32 = (o: number) => v.getUint32(tiff + o, le);
  const entries = (ifd: number) => {
    const n = u16(ifd);
    const list: { tag: number; type: number; count: number; off: number }[] = [];
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      list.push({ tag: u16(e), type: u16(e + 2), count: u32(e + 4), off: e + 8 });
    }
    return list;
  };
  const ascii = (e: { count: number; off: number }) => {
    const o = e.count > 4 ? u32(e.off) : e.off;
    let s = '';
    for (let i = 0; i < e.count - 1; i++) s += String.fromCharCode(v.getUint8(tiff + o + i));
    return s;
  };
  const rationals = (e: { count: number; off: number }) => {
    const o = u32(e.off);
    return Array.from({ length: e.count }, (_, i) => u32(o + i * 8) / (u32(o + i * 8 + 4) || 1));
  };
  const res: Partial<PanoMeta> = {};
  const ifd0 = entries(u32(4));
  let date: string | null = null;
  for (const e of ifd0) {
    if (e.tag === 0x0132) date ??= ascii(e);
    if (e.tag === 0x8769) for (const x of entries(u32(e.off))) if (x.tag === 0x9003) date = ascii(x);
    if (e.tag === 0x8825) {
      const g: Record<number, (typeof ifd0)[number]> = {};
      for (const x of entries(u32(e.off))) g[x.tag] = x;
      if (g[2] && g[4]) {
        const dms = (a: number[]) => a[0] + a[1] / 60 + a[2] / 3600;
        const lat = dms(rationals(g[2])) * (g[1] && ascii(g[1]) === 'S' ? -1 : 1);
        const lng = dms(rationals(g[4])) * (g[3] && ascii(g[3]) === 'W' ? -1 : 1);
        if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng)) {
          res.lat = Math.round(lat * 1e7) / 1e7;
          res.lng = Math.round(lng * 1e7) / 1e7;
        }
      }
    }
  }
  const m = date && /^(\d{4}):(\d{2}):(\d{2})/.exec(date);
  if (m && m[1] !== '0000') res.date = `${m[1]}-${m[2]}-${m[3]}`;
  void out;
  return res;
}
