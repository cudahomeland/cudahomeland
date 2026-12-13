import type { SaleStatus } from '../types';

/** Màu trạng thái bán trên bản đồ (tương phản tốt trên ảnh vệ tinh). */
export const SALE_STATUS_COLOR: Record<SaleStatus, string> = {
  upcoming: '#a78bfa',
  available: '#ef4444', // đỏ = đang mở bán (theo màu logo)
  reserved: '#f59e0b',
  deposited: '#f97316',
  sold: '#22c55e', // xanh = đã bán
  rented: '#14b8a6', // xanh ngọc, tránh nhầm với đỏ "đang mở bán"
  unavailable: '#94a3b8',
};

/** Biểu thức MapLibre tô màu theo thuộc tính saleStatus. */
export function saleStatusColorExpr(prop = 'saleStatus'): unknown[] {
  const pairs = Object.entries(SALE_STATUS_COLOR).flat();
  return ['match', ['get', prop], ...pairs, '#64748b'];
}

/** Chuẩn hoá để so khớp tiêu đề cột / giá trị: bỏ dấu, chữ thường, ký tự lạ → "_". */
export function normalizeKey(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** Nhận mã ("sold") hoặc nhãn tiếng Việt ("Đã bán", "da ban") → mã. Không khớp → null. */
export function matchEnum<T extends string>(raw: string, codes: readonly T[], labels: Record<T, string>,
  aliases: Partial<Record<T, string[]>> = {}): T | null {
  const k = normalizeKey(raw);
  if (!k) return null;
  for (const c of codes) {
    if (normalizeKey(c) === k || normalizeKey(labels[c]) === k) return c;
  }
  for (const c of codes) {
    if (aliases[c]?.some((a) => normalizeKey(a) === k)) return c;
  }
  return null;
}

/**
 * Đọc số kiểu Việt Nam/Excel: "250", "250,5", "250.5", "1.250,5", "1,250.5", "3.500.000.000".
 * Không đọc được → NaN.
 */
export function parseLooseNumber(raw: string): number {
  let s = raw.trim().replace(/\s+/g, '');
  if (!s) return NaN;
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    // Dấu xuất hiện sau cùng là dấu thập phân
    const dec = lastDot > lastComma ? '.' : ',';
    const thou = dec === '.' ? ',' : '.';
    s = s.split(thou).join('').replace(dec, '.');
  } else if (lastComma >= 0) {
    // Chỉ có dấu phẩy: nhiều dấu hoặc đúng 3 chữ số phía sau → phân tách hàng nghìn
    const parts = s.split(',');
    s = parts.length > 2 || (parts[1].length === 3 && parts[0] !== '0') ? parts.join('') : parts.join('.');
  } else if (lastDot >= 0) {
    const parts = s.split('.');
    s = parts.length > 2 || (parts[1].length === 3 && parts[0] !== '0') ? parts.join('') : s;
  }
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}

/**
 * Giá VND: "3500000000", "3.500.000.000", "3,5 tỷ", "850 triệu", "15tr". Ô trống → null.
 * Không đọc được → NaN.
 */
export function parsePriceVnd(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  const m = /^([\d.,\s]+)\s*(ty|tỷ|tỉ|ti|trieu|triệu|tr|nghin|nghìn|k)?\s*(vnd|vnđ|đ|d|dong|đồng)?$/.exec(s);
  if (!m) return NaN;
  const unit = m[2] ? normalizeKey(m[2]) : '';
  const mult = unit === 'ty' || unit === 'ti' ? 1e9 : unit === 'trieu' || unit === 'tr' ? 1e6 : unit === 'nghin' || unit === 'k' ? 1e3 : 1;
  const num = mult > 1 ? parseLooseNumber(m[1].replace(/,/g, '.').replace(/\.(?=.*\.)/g, '')) : parseLooseNumber(m[1]);
  return Number.isFinite(num) ? Math.round(num * mult) : NaN;
}

/** "Có/Không", "x", "yes", "1"... Ô trống → null. Không đọc được → undefined. */
export function parseYesNo(raw: string): boolean | null | undefined {
  const k = normalizeKey(raw);
  if (!k) return null;
  if (['co', 'x', 'yes', 'y', 'true', '1', 'hien', 'hien_thi'].includes(k)) return true;
  if (['khong', 'no', 'n', 'false', '0', 'an'].includes(k)) return false;
  return undefined;
}

/** 3500000000 → "3,5 tỷ"; 850000000 → "850 triệu"; null → "Liên hệ". */
export function formatPriceVnd(n: number | null | undefined, rent = false): string {
  if (n === null || n === undefined) return 'Liên hệ';
  const fmt = (v: number) => v.toLocaleString('vi-VN', { maximumFractionDigits: 2 });
  const s = n >= 1e9 ? `${fmt(n / 1e9)} tỷ` : n >= 1e6 ? `${fmt(n / 1e6)} triệu` : `${fmt(n)} đ`;
  return rent ? `${s}/tháng` : s;
}

/**
 * Nhãn giá ngắn gọn trên bản đồ, chính xác tới triệu đồng: "2 tỷ 685 tr", "850 tr", "15 tr/th".
 * Đã bán / đã cho thuê không hiện giá; không có giá → "Liên hệ".
 */
export function priceTag(price: number | null | undefined, opts: { rent?: boolean; saleStatus?: string } = {}): string {
  if (opts.saleStatus === 'sold') return 'Đã bán';
  if (opts.saleStatus === 'rented') return 'Đã thuê';
  if (price === null || price === undefined || !(price > 0)) return 'Liên hệ';
  const tr = Math.round(price / 1e6);
  const suffix = opts.rent ? '/th' : '';
  if (tr < 1) return `${Math.round(price / 1000).toLocaleString('vi-VN')}k${suffix}`;
  const ty = Math.floor(tr / 1000);
  const rest = tr % 1000;
  const parts = [ty ? `${ty.toLocaleString('vi-VN')} tỷ` : '', rest ? `${rest} tr` : ''].filter(Boolean);
  return parts.join(' ') + suffix;
}

/** Đoán dấu phân cách cột của CSV (Excel tiếng Việt thường lưu bằng dấu phẩy hoặc chấm phẩy). */
export function detectDelimiter(firstLine: string): ',' | ';' | '\t' {
  const count = (ch: string) => {
    let n = 0;
    let quoted = false;
    for (const c of firstLine) {
      if (c === '"') quoted = !quoted;
      else if (c === ch && !quoted) n++;
    }
    return n;
  };
  const c = { ',': count(','), ';': count(';'), '\t': count('\t') };
  return (Object.entries(c).sort((a, b) => b[1] - a[1])[0][0]) as ',' | ';' | '\t';
}

/**
 * Đọc CSV theo RFC 4180 (ô có ngoặc kép, xuống dòng trong ô, "" là dấu ngoặc).
 * Bỏ BOM, bỏ dòng trống. Trả về mảng dòng, mỗi dòng là mảng ô (đã trim).
 */
export function parseCsv(text: string, delimiter?: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const d = delimiter ?? detectDelimiter(src.split(/\r?\n/, 1)[0] ?? '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === d) { row.push(cell.trim()); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  row.push(cell.trim());
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

/** Ghi một ô CSV (thêm ngoặc kép khi cần). */
export function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",;\r\n\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
