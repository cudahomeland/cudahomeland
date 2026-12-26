// Cao tầng: đọc bảng căn hộ từ Excel/CSV, file mẫu, định dạng hiển thị.
import { normalizeKey } from '@/shared/map-core';
import type { HighriseUnit } from '@/shared/types';

/** Cột của bảng căn (khoá gửi lên máy chủ) và các tiêu đề cột được chấp nhận (đã bỏ dấu). */
export const UNIT_COLUMNS: { key: string; title: string; aliases: string[]; example: string }[] = [
  { key: 'code', title: 'Mã căn', aliases: ['ma_can', 'ma_can_ho', 'ma', 'can_ho', 'can', 'code'], example: 'HH03A-10-01' },
  { key: 'floor', title: 'Tầng', aliases: ['tang', 'floor'], example: '10' },
  { key: 'axis', title: 'Trục', aliases: ['truc', 'truc_can', 'axis', 'so_can'], example: '01' },
  { key: 'unitType', title: 'Loại căn', aliases: ['loai_can', 'loai', 'loai_hinh', 'kieu_can', 'type'], example: '3N2VS' },
  { key: 'areaNet', title: 'DT thông thủy (m²)', aliases: ['dt_thong_thuy', 'dien_tich_thong_thuy', 'thong_thuy', 'dt_tt'], example: '73,9' },
  { key: 'areaGross', title: 'DT tim tường (m²)', aliases: ['dt_tim_tuong', 'dien_tich_tim_tuong', 'tim_tuong', 'dt_timtuong'], example: '80,81' },
  { key: 'direction', title: 'Hướng', aliases: ['huong', 'huong_ban_cong', 'huong_cua'], example: 'Tây Bắc' },
  { key: 'view', title: 'View', aliases: ['view', 'tam_nhin', 'huong_nhin'], example: 'Hồ điều hòa' },
  { key: 'price', title: 'Giá (VNĐ)', aliases: ['gia', 'gia_ban', 'gia_vnd', 'tong_gia', 'gia_ban_vnd', 'price'], example: '3,47 tỷ' },
  { key: 'pricePublic', title: 'Hiện giá', aliases: ['hien_gia', 'cong_khai_gia', 'hien_thi_gia'], example: 'Có' },
  { key: 'saleStatus', title: 'Trạng thái', aliases: ['trang_thai', 'tinh_trang', 'trang_thai_ban', 'status'], example: 'Đang mở bán' },
  { key: 'note', title: 'Ghi chú', aliases: ['ghi_chu', 'note'], example: '' },
];

export type UnitImportRow = Record<string, string> & { line: number };

function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e6) / 1e6);
  return String(v).trim();
}

/** Bảng (mảng các dòng) → dòng căn hộ: tìm dòng tiêu đề trong 10 dòng đầu (có "Tầng" và "Trục"). */
export function rowsFromTable(table: unknown[][]): { rows: UnitImportRow[]; missing: string[]; unknown: string[] } {
  const findCol = (titles: string[]) => {
    const map: Record<string, number> = {};
    titles.forEach((t, i) => {
      const k = normalizeKey(t).replace(/_m2$|_m$/, '');
      if (!k) return;
      const col = UNIT_COLUMNS.find((c) => c.aliases.includes(k)) ?? UNIT_COLUMNS.find((c) => c.aliases.some((a) => k.startsWith(a + '_')));
      if (col && map[col.key] === undefined) map[col.key] = i;
    });
    return map;
  };
  let headerAt = -1;
  let map: Record<string, number> = {};
  for (let i = 0; i < Math.min(10, table.length); i++) {
    const m = findCol((table[i] ?? []).map(cellText));
    if (m.floor !== undefined && m.axis !== undefined) { headerAt = i; map = m; break; }
  }
  if (headerAt < 0) return { rows: [], missing: ['Tầng', 'Trục'], unknown: [] };
  const titles = (table[headerAt] ?? []).map(cellText);
  const unknown = titles.filter((t, i) => t && !Object.values(map).includes(i));
  const rows: UnitImportRow[] = [];
  for (let i = headerAt + 1; i < table.length; i++) {
    const r = table[i] ?? [];
    const o: UnitImportRow = { line: i + 1 } as UnitImportRow;
    let any = false;
    for (const [k, idx] of Object.entries(map)) {
      const t = cellText(r[idx]);
      if (t) { o[k] = t; any = true; }
    }
    if (any) rows.push(o);
  }
  return { rows, missing: [], unknown };
}

/** CSV đơn giản (dấu phẩy hoặc chấm phẩy, có ngoặc kép). */
export function parseCsv(text: string): string[][] {
  const t = text.replace(/^\uFEFF/, '');
  const firstLine = t.split(/\r?\n/, 1)[0] ?? '';
  const delim = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const out: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) {
      if (ch === '"' && t[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      row.push(cur); out.push(row); row = []; cur = '';
    } else cur += ch;
  }
  if (cur || row.length) { row.push(cur); out.push(row); }
  return out;
}

/** Đọc file Excel (.xlsx) hoặc CSV thành dòng căn hộ. */
export async function readUnitFile(file: File): Promise<ReturnType<typeof rowsFromTable>> {
  if (file.size > 10 * 1024 * 1024) throw new Error('File quá lớn (tối đa 10 MB).');
  if (/\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import('read-excel-file/browser');
    const table = await readSheet(file);
    return rowsFromTable(table as unknown[][]);
  }
  if (/\.xls$/i.test(file.name)) throw new Error('File .xls (Excel cũ) chưa hỗ trợ – trong Excel chọn File → Save As → Excel Workbook (.xlsx).');
  return rowsFromTable(parseCsv(await file.text()));
}

/** File mẫu CSV (Excel mở được, giữ dấu tiếng Việt nhờ BOM). */
export function unitTemplateCsv(buildingCode: string, sample: HighriseUnit[] = []): Blob {
  const esc = (s: string) => (/[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = [UNIT_COLUMNS.map((c) => c.title).join(',')];
  if (sample.length) {
    for (const u of sample) {
      lines.push([u.code, String(u.floor), u.axis, u.unitType ?? '', u.areaNet?.toString().replace('.', ',') ?? '', u.areaGross?.toString().replace('.', ',') ?? '',
        u.direction ?? '', u.view ?? '', u.price ? String(u.price) : '', u.pricePublic ? 'Có' : 'Không', SALE_LABEL[u.saleStatus] ?? u.saleStatus, u.note ?? ''].map(esc).join(','));
    }
  } else {
    lines.push(UNIT_COLUMNS.map((c) => esc(c.key === 'code' ? `${buildingCode}-10-01` : c.example)).join(','));
    lines.push(['', '10', '02', '2N2VS', '68,49', '73,2', 'Đông Nam', '', '2530000000', 'Không', 'Đã giữ chỗ', ''].map(esc).join(','));
  }
  return new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
}

const SALE_LABEL: Record<string, string> = {
  upcoming: 'Sắp mở bán', available: 'Đang mở bán', reserved: 'Đã giữ chỗ', deposited: 'Đã đặt cọc',
  sold: 'Đã bán', rented: 'Đã cho thuê', unavailable: 'Tạm ngừng',
};

/** Màu ô căn hộ theo trạng thái (dễ phân biệt trên bảng hàng). */
export const UNIT_STATUS_COLOR: Record<string, string> = {
  upcoming: '#94a3b8', available: '#16a34a', reserved: '#f59e0b', deposited: '#f97316',
  sold: '#dc2626', rented: '#0d9488', unavailable: '#64748b',
};

/** "3,47 tỷ" / "850 triệu" / "Liên hệ" */
export function fmtUnitPrice(n: number | null | undefined): string {
  if (!n) return 'Liên hệ';
  const f = (v: number, d: number) => v.toLocaleString('vi-VN', { maximumFractionDigits: d });
  return n >= 1e9 ? `${f(n / 1e9, 2)} tỷ` : n >= 1e6 ? `${f(n / 1e6, 0)} triệu` : `${f(n, 0)} đ`;
}

export const fmtM2 = (n: number | null | undefined) => (n ? `${n.toLocaleString('vi-VN', { maximumFractionDigits: 2 })} m²` : '—');

/** Danh sách trục của tòa (sắp theo số rồi chữ). */
/** Chuẩn hoá trục như máy chủ: "7" → "07", "5a" → "05A". */
export function normAxis(raw: string): string {
  const t = raw.trim().toUpperCase().replace(/\s+/g, '');
  return /^\d(?!\d)/.test(t) ? `0${t}` : t;
}

/** Mã căn tự sinh: mã tòa + tầng + trục, VD "B1.2 CHC01" tầng 9 trục 07 → "B1.2 CHC01 907". */
export const unitCode = (buildingCode: string, floor: number, axis: string) => `${buildingCode} ${floor}${normAxis(axis)}`;

/** Loại căn chọn sẵn khi đăng căn */
export const UNIT_TYPES = ['1 ngủ', '2 ngủ', '3 ngủ', '4 ngủ'];

export function axesOf(units: Pick<HighriseUnit, 'axis'>[]): string[] {
  return [...new Set(units.map((u) => u.axis))].sort((a, b) => a.localeCompare(b, 'vi', { numeric: true }));
}

/** Tên tầng: "Tầng 1 (Đế)" cho các tầng đế. */
export const floorName = (f: number, podium: number) => `Tầng ${f}${f <= podium ? ' (Đế)' : ''}`;
