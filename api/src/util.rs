//! Tiện ích chuỗi: chuẩn hoá tiếng Việt, slug, tên file tải về, số điện thoại, CSV.
use unicode_normalization::UnicodeNormalization;

/// Bỏ dấu tiếng Việt (giữ chữ hoa/thường).
pub fn strip_accents(s: &str) -> String {
    s.nfd()
        .filter(|c| !('\u{0300}'..='\u{036f}').contains(c))
        .map(|c| match c {
            'đ' => 'd',
            'Đ' => 'D',
            c => c,
        })
        .collect()
}

/// Chuẩn hoá để so khớp: bỏ dấu, chữ thường, ký tự lạ → "_" (giống normalizeKey ở map-core).
pub fn normalize_key(s: &str) -> String {
    let mut out = String::new();
    let mut pending = false;
    for c in strip_accents(s).to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            if pending && !out.is_empty() {
                out.push('_');
            }
            pending = false;
            out.push(c);
        } else {
            pending = true;
        }
    }
    out
}

/// Độ dài tối đa phần chữ của slug (cắt ở ranh giới từ, không cắt đôi một chữ)
pub const SLUG_MAX: usize = 120;

/// "Khởi công Khu đô thị Thanh Hà!" → "khoi-cong-khu-do-thi-thanh-ha".
/// Dài quá SLUG_MAX thì bỏ bớt các chữ cuối (giống slugify ở web/src/shared/types.ts).
pub fn slugify(s: &str) -> String {
    let k = normalize_key(s);
    let mut out = String::new();
    for w in k.split('_').filter(|w| !w.is_empty()) {
        let extra = if out.is_empty() { 0 } else { 1 };
        if out.len() + extra + w.len() > SLUG_MAX {
            if out.is_empty() {
                out = w.chars().take(SLUG_MAX).collect();
            }
            break;
        }
        if extra == 1 {
            out.push('-');
        }
        out.push_str(w);
    }
    if out.is_empty() { "bai-viet".into() } else { out }
}

#[cfg(test)]
mod slug_tests {
    use super::slugify;
    #[test]
    fn cat_o_ranh_gioi_tu() {
        let t = "Xã Bình Minh lấy ý kiến nhân dân về phương án bồi thường, hỗ trợ, tái định cư phục vụ hai dự án giao thông";
        assert_eq!(slugify(t), "xa-binh-minh-lay-y-kien-nhan-dan-ve-phuong-an-boi-thuong-ho-tro-tai-dinh-cu-phuc-vu-hai-du-an-giao-thong");
        assert_eq!(slugify("Khởi công Khu đô thị Thanh Hà!"), "khoi-cong-khu-do-thi-thanh-ha");
        assert_eq!(slugify("!!!"), "bai-viet");
        assert_eq!(slugify(&"a".repeat(200)).len(), 120);
        assert!(slugify(&"tu ".repeat(60)).len() <= 120 && !slugify(&"tu ".repeat(60)).ends_with('-'));
    }
}

/// Header Content-Disposition theo RFC 6266/5987 (hỗ trợ tên tiếng Việt).
pub fn content_disposition(name: &str, inline: bool) -> String {
    let ascii: String = strip_accents(name)
        .chars()
        .map(|c| if (' '..='~').contains(&c) && c != '"' && c != '\\' { c } else { '_' })
        .collect();
    let enc = percent_encoding::utf8_percent_encode(name, percent_encoding::NON_ALPHANUMERIC).to_string();
    format!("{}; filename=\"{ascii}\"; filename*=UTF-8''{enc}", if inline { "inline" } else { "attachment" })
}

/// Số điện thoại: giữ chữ số và dấu + ở đầu; 8–15 chữ số.
pub fn normalize_phone(raw: &str, min_digits: usize) -> Option<String> {
    let d: String = raw.trim().chars().filter(|c| !matches!(c, ' ' | '.' | '-' | '(' | ')' | '\t')).collect();
    let digits = d.strip_prefix('+').unwrap_or(&d);
    (digits.len() >= min_digits && digits.len() <= 15 && digits.chars().all(|c| c.is_ascii_digit())).then_some(d)
}

pub fn is_email(s: &str) -> bool {
    let Some((a, b)) = s.split_once('@') else { return false };
    !a.is_empty() && !a.contains(char::is_whitespace) && b.contains('.') && !b.starts_with('.') && !b.ends_with('.')
        && !b.contains('@') && !b.contains(char::is_whitespace)
}

/// Bỏ ký tự điều khiển, gộp khoảng trắng.
pub fn clean_text(s: &str) -> String {
    let t: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Chuỗi LIKE an toàn: %từ khoá% với ký tự đặc biệt được thoát (dùng kèm ESCAPE '\').
pub fn like_pattern(q: &str) -> String {
    let mut s = String::from("%");
    for c in q.chars() {
        if matches!(c, '%' | '_' | '\\') {
            s.push('\\');
        }
        s.push(c);
    }
    s.push('%');
    s
}

// ---------------------------------------------------------------- CSV

/// Đoán dấu phân cách cột (Excel tiếng Việt: phẩy hoặc chấm phẩy).
pub fn detect_delimiter(first_line: &str) -> char {
    let count = |ch: char| {
        let mut n = 0;
        let mut quoted = false;
        for c in first_line.chars() {
            if c == '"' {
                quoted = !quoted;
            } else if c == ch && !quoted {
                n += 1;
            }
        }
        n
    };
    let mut best = (',', count(','));
    for ch in [';', '\t'] {
        let n = count(ch);
        if n > best.1 {
            best = (ch, n);
        }
    }
    best.0
}

/// Đọc CSV theo RFC 4180; bỏ BOM, bỏ dòng trống; ô đã trim.
pub fn parse_csv(text: &str) -> Vec<Vec<String>> {
    let src = text.trim_start_matches('\u{feff}');
    let d = detect_delimiter(src.lines().next().unwrap_or(""));
    let mut rows = vec![];
    let mut row: Vec<String> = vec![];
    let mut cell = String::new();
    let mut quoted = false;
    let chars: Vec<char> = src.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if quoted {
            if c == '"' {
                if chars.get(i + 1) == Some(&'"') {
                    cell.push('"');
                    i += 1;
                } else {
                    quoted = false;
                }
            } else {
                cell.push(c);
            }
        } else if c == '"' {
            quoted = true;
        } else if c == d {
            row.push(cell.trim().to_string());
            cell.clear();
        } else if c == '\n' || c == '\r' {
            if c == '\r' && chars.get(i + 1) == Some(&'\n') {
                i += 1;
            }
            row.push(cell.trim().to_string());
            if row.iter().any(|x| !x.is_empty()) {
                rows.push(std::mem::take(&mut row));
            } else {
                row.clear();
            }
            cell.clear();
        } else {
            cell.push(c);
        }
        i += 1;
    }
    row.push(cell.trim().to_string());
    if row.iter().any(|x| !x.is_empty()) {
        rows.push(row);
    }
    rows
}

pub fn csv_cell(s: &str) -> String {
    if s.contains(['"', ',', ';', '\r', '\n', '\t']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

/// Đọc số kiểu Việt Nam/Excel: "250,5", "1.250,5", "3.500.000.000". Không đọc được → None.
pub fn parse_loose_number(raw: &str) -> Option<f64> {
    let mut s: String = raw.trim().chars().filter(|c| !c.is_whitespace()).collect();
    if s.is_empty() {
        return None;
    }
    let last_dot = s.rfind('.');
    let last_comma = s.rfind(',');
    match (last_dot, last_comma) {
        (Some(d), Some(c)) => {
            let (dec, thou) = if d > c { ('.', ',') } else { (',', '.') };
            s = s.replace(thou, "").replace(dec, ".");
        }
        (None, Some(_)) => {
            let parts: Vec<&str> = s.split(',').collect();
            s = if parts.len() > 2 || (parts[1].len() == 3 && parts[0] != "0") { parts.join("") } else { parts.join(".") };
        }
        (Some(_), None) => {
            let parts: Vec<&str> = s.split('.').collect();
            if parts.len() > 2 || (parts[1].len() == 3 && parts[0] != "0") {
                s = parts.join("");
            }
        }
        _ => {}
    }
    let body = s.strip_prefix('-').unwrap_or(&s);
    let valid = !body.is_empty()
        && body.split_once('.').map_or(body.chars().all(|c| c.is_ascii_digit()), |(a, b)| {
            !a.is_empty() && !b.is_empty() && a.chars().all(|c| c.is_ascii_digit()) && b.chars().all(|c| c.is_ascii_digit())
        });
    if valid { s.parse().ok() } else { None }
}

/// Giá VND: "3500000000", "3,5 tỷ", "850 triệu", "15tr". Ô trống → Ok(None); sai → Err.
pub fn parse_price_vnd(raw: &str) -> Result<Option<f64>, ()> {
    let s = raw.trim().to_lowercase();
    if s.is_empty() {
        return Ok(None);
    }
    let split = s.find(|c: char| !(c.is_ascii_digit() || c == '.' || c == ',' || c.is_whitespace())).unwrap_or(s.len());
    let (num_part, rest) = s.split_at(split);
    if num_part.trim().is_empty() {
        return Err(());
    }
    let rest_key = normalize_key(rest);
    let units: [(&str, f64); 6] = [("ty", 1e9), ("ti", 1e9), ("trieu", 1e6), ("tr", 1e6), ("nghin", 1e3), ("k", 1e3)];
    let mut mult = 1.0;
    let mut remaining = rest_key.as_str();
    for (u, m) in units {
        if let Some(r) = remaining.strip_prefix(u) {
            mult = m;
            remaining = r.trim_start_matches('_');
            break;
        }
    }
    if !remaining.is_empty() && !["vnd", "d", "dong"].contains(&remaining) {
        return Err(());
    }
    let n = if mult > 1.0 {
        // "3,5 tỷ" / "3.5 tỷ": dấu cuối là thập phân
        let t = num_part.trim().replace(',', ".");
        let parts: Vec<&str> = t.split('.').collect();
        let joined = if parts.len() > 2 { format!("{}.{}", parts[..parts.len() - 1].join(""), parts[parts.len() - 1]) } else { t.clone() };
        joined.parse::<f64>().ok()
    } else {
        parse_loose_number(num_part)
    };
    n.filter(|v| v.is_finite()).map(|v| Some((v * mult).round())).ok_or(())
}

/// "Có/Không", "x", "yes", "1"... Ô trống → Some(None); không đọc được → None.
pub fn parse_yes_no(raw: &str) -> Option<Option<bool>> {
    let k = normalize_key(raw);
    if k.is_empty() {
        return Some(None);
    }
    if ["co", "x", "yes", "y", "true", "1", "hien", "hien_thi"].contains(&k.as_str()) {
        return Some(Some(true));
    }
    if ["khong", "no", "n", "false", "0", "an"].contains(&k.as_str()) {
        return Some(Some(false));
    }
    None
}

/// Nhận mã hoặc nhãn tiếng Việt hoặc cách viết khác → mã.
pub fn match_enum(raw: &str, items: &[(&'static str, &'static str, &[&str])]) -> Option<&'static str> {
    let k = normalize_key(raw);
    if k.is_empty() {
        return None;
    }
    for (code, label, _) in items {
        if normalize_key(code) == k || normalize_key(label) == k {
            return Some(code);
        }
    }
    for (code, _, aliases) in items {
        if aliases.iter().any(|a| normalize_key(a) == k) {
            return Some(code);
        }
    }
    None
}
