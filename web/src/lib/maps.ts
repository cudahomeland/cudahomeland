/** Đọc tên địa điểm, mã địa điểm Google và toạ độ từ đường dẫn Google Maps đầy đủ (đã lưu ở Quản trị → Cài đặt). */
export function mapsPlace(url: string | null | undefined): { name: string | null; placeId: string | null; lat: number | null; lng: number | null } | null {
  if (!url) return null;
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  const m = u.pathname.match(/\/maps\/place\/([^/]+)/);
  let name: string | null = null;
  if (m) { try { name = decodeURIComponent(m[1].replace(/\+/g, ' ')).trim() || null; } catch { name = null; } }
  if (!name) name = u.searchParams.get('q');
  // !1s0x…:0x… là mã địa điểm; !3d<vĩ độ>!4d<kinh độ> là vị trí ghim; @<vĩ độ>,<kinh độ> là tâm khung nhìn
  const id = u.pathname.match(/!1s(0x[0-9a-f]+(?::|%3A)0x[0-9a-f]+)/i);
  const pin = u.pathname.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/) ?? u.pathname.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  let lat: number | null = pin ? Number(pin[1]) : null;
  let lng: number | null = pin ? Number(pin[2]) : null;
  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) { lat = null; lng = null; }
  if (lat === null && !name) return null;
  return { name, placeId: id ? id[1].replace(/%3A/i, ':') : null, lat, lng };
}

/**
 * Địa chỉ nhúng bản đồ Google (không cần khoá API).
 * Có mã địa điểm → kiểu nhúng của nút "Nhúng bản đồ": hiện thẻ tên, địa chỉ, đánh giá của văn phòng.
 * Không có → ghim theo toạ độ hoặc tìm theo tên.
 */
export function mapsEmbedSrc(url: string | null | undefined): string | null {
  const p = mapsPlace(url);
  if (!p) return null;
  if (p.placeId && p.lat !== null && p.name) {
    return 'https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d1500'
      + `!2d${p.lng}!3d${p.lat}!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1`
      + `!3m3!1m2!1s${encodeURIComponent(p.placeId)}!2s${encodeURIComponent(p.name).replace(/!/g, '%21')}`
      + '!5e0!3m2!1svi!2s!4v1700000000000!5m2!1svi!2s';
  }
  const q = p.lat !== null ? `${p.lat},${p.lng}` : p.name!;
  return `https://maps.google.com/maps?q=${encodeURIComponent(q)}&z=16&hl=vi&output=embed`;
}
