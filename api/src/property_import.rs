//! Nhập sản phẩm hàng loạt từ CSV (Excel → "Lưu thành CSV UTF-8") và file mẫu.
//! Ghép theo mã: mã mới → tạo Nháp; mã đã có → cập nhật ô có giá trị. Chỉ ghi khi không còn lỗi nào.
use std::collections::HashMap;

use serde_json::{json, Value};
use worker::Response;

use crate::core::*;
use crate::p;
use crate::properties::{self as props, PropInput};
use crate::storage;
use crate::util::{csv_cell, match_enum, normalize_key, parse_csv, parse_loose_number, parse_price_vnd, parse_yes_no};

const MAX_IMPORT_MB: f64 = 5.0;
const MAX_IMPORT_ROWS: usize = 5000;

type EnumItems = &'static [(&'static str, &'static str, &'static [&'static str])];

/// Nhãn tiếng Việt của loại sản phẩm ("townhouse" → "Liền kề").
pub(crate) fn property_type_label(key: &str) -> &'static str {
    PROPERTY_TYPE.iter().find(|(k, _, _)| *k == key).map(|(_, l, _)| *l).unwrap_or("San pham")
}

const PROPERTY_TYPE: EnumItems = &[
    ("villa", "Biệt thự", &["BT"]),
    ("townhouse", "Liền kề", &["Nhà liền kề", "LK"]),
    ("apartment", "Chung cư - Căn hộ", &["Căn hộ", "Chung cư", "CH"]),
    ("shophouse", "Kiot - Cửa hàng", &["Shophouse", "Kiot", "Ki ốt", "Kiốt", "Cửa hàng"]),
    ("residential_land", "Nhà đất thổ cư", &["Thổ cư", "Đất thổ cư", "Nhà thổ cư", "Nhà đất"]),
    ("auction_land", "Đất đấu giá", &["Đấu giá"]),
    ("service_land", "Đất dịch vụ", &["Dịch vụ"]),
    ("other", "Khác", &[]),
    ("land", "Đất nền", &[]),
    ("office", "Văn phòng", &[]),
];
const PROPERTY_TYPE_SHOWN: usize = 8;
const TRANSACTION: EnumItems = &[("sale", "Bán", &[]), ("rent", "Cho thuê", &[])];
const SALE_STATUS: EnumItems = &[
    ("upcoming", "Sắp mở bán", &[]), ("available", "Đang mở bán", &[]), ("reserved", "Đã giữ chỗ", &[]), ("deposited", "Đã đặt cọc", &[]),
    ("sold", "Đã bán", &[]), ("rented", "Đã cho thuê", &[]), ("unavailable", "Tạm ngừng", &[]),
];
const LEGAL: EnumItems = &[
    ("deposit_contract", "Hợp đồng cọc - Phiếu thu", &["Hợp đồng cọc", "HĐ cọc", "Đặt cọc", "Phiếu thu", "Hợp đồng đặt cọc"]),
    ("sale_contract", "Hợp đồng mua bán", &["HĐMB", "HĐ mua bán"]),
    ("certificate", "Đã có sổ đỏ", &["Đã có sổ", "Sổ đỏ", "Sổ hồng", "Có sổ", "Đã có sổ hồng"]),
    ("other", "Giấy tờ khác", &["Khác"]),
    ("certificate_pending", "Đang làm sổ", &[]),
    ("investment_approved", "Đã phê duyệt đầu tư", &[]),
];
const LEGAL_SHOWN: usize = 4;
const DIRECTION: EnumItems = &[
    ("east", "Đông", &["E", "Hướng Đông"]), ("west", "Tây", &["W", "Hướng Tây"]), ("south", "Nam", &["S", "Hướng Nam"]),
    ("north", "Bắc", &["N", "Hướng Bắc"]), ("northeast", "Đông Bắc", &["NE", "ĐB", "Hướng Đông Bắc"]),
    ("southeast", "Đông Nam", &["SE", "ĐN", "Hướng Đông Nam"]), ("northwest", "Tây Bắc", &["NW", "TB", "Hướng Tây Bắc"]),
    ("southwest", "Tây Nam", &["SW", "TN", "Hướng Tây Nam"]),
];
const LOT_FEATURE: EnumItems = &[
    ("normal", "Lô thường", &["Thường"]), ("slot", "Lô xẻ khe", &["Xẻ khe", "Lô khe", "Khe"]),
    ("corner", "Lô góc", &["Góc", "Căn góc"]), ("two_sides", "Lô 2 mặt thoáng", &["2 mặt thoáng", "Hai mặt thoáng", "Lô hai mặt thoáng", "2 mặt tiền"]),
];
const VISIBILITY: EnumItems = &[("public", "Công khai", &[]), ("private", "Riêng tư", &[]), ("internal", "Nội bộ", &[])];

/// (trường, nhãn cột trong file mẫu, tên cột chấp nhận đã chuẩn hoá)
const COLUMNS: [(&str, &str, &[&str]); 17] = [
    ("code", "Mã sản phẩm", &["ma_san_pham", "code", "ma", "ma_sp", "ma_can"]),
    ("title", "Tên", &["ten", "title", "ten_san_pham"]),
    ("propertyType", "Loại", &["loai", "property_type", "type", "loai_san_pham", "loai_hinh"]),
    ("transactionType", "Hình thức", &["hinh_thuc", "transaction_type", "giao_dich"]),
    ("areaM2", "Diện tích (m2)", &["dien_tich_m2", "dien_tich_m", "dien_tich", "area_m2", "area"]),
    ("price", "Giá (VND)", &["gia_vnd", "gia", "price", "gia_ban", "gia_thue"]),
    ("pricePublic", "Hiện giá", &["hien_gia", "price_public", "cong_khai_gia"]),
    ("roadWidth", "Đường rộng (m)", &["duong_rong_m", "duong_rong", "lo_gioi", "do_rong_duong", "road_width"]),
    ("direction", "Hướng nhà", &["huong_nha", "huong", "direction"]),
    ("lotFeature", "Đặc điểm", &["dac_diem", "dac_diem_lo", "vi_tri_lo", "lot_feature"]),
    ("saleStatus", "Trạng thái", &["trang_thai", "sale_status", "trang_thai_ban", "tinh_trang"]),
    ("legalStatus", "Pháp lý", &["phap_ly", "legal_status"]),
    ("parcelCode", "Mã lô", &["ma_lo", "parcel_code", "ma_thua"]),
    ("lng", "Kinh độ", &["kinh_do", "lng", "lon", "longitude"]),
    ("lat", "Vĩ độ", &["vi_do", "lat", "latitude"]),
    ("visibility", "Hiển thị", &["hien_thi", "visibility", "che_do_hien_thi"]),
    ("description", "Mô tả", &["mo_ta", "description", "ghi_chu"]),
];

fn label_of(field: &str) -> &'static str {
    COLUMNS.iter().find(|c| c.0 == field).map(|c| c.1).unwrap_or("")
}

/// File CSV mẫu (UTF-8 có BOM để Excel mở đúng tiếng Việt).
pub async fn template(c: &mut Ctx) -> ApiResult<Response> {
    c.require("project.read")?;
    let rows: [Vec<&str>; 3] = [
        COLUMNS.iter().map(|c| c.1).collect(),
        vec!["LK-01", "Liền kề LK-01", "Liền kề", "Bán", "90", "8,5 tỷ", "Có", "13,5", "Đông Nam", "Lô góc", "Đang mở bán", "Đã có sổ đỏ", "", "105.8345", "21.0275", "Công khai", "Gần công viên"],
        vec!["CH-1205", "Căn hộ 12.05", "Chung cư - Căn hộ", "Cho thuê", "75,5", "15 triệu", "Không", "", "Tây Bắc", "", "Đang mở bán", "Hợp đồng mua bán", "", "105.8350", "21.0270", "Công khai", ""],
    ];
    let body = format!("\u{feff}{}\r\n", rows.iter().map(|r| r.iter().map(|s| csv_cell(s)).collect::<Vec<_>>().join(",")).collect::<Vec<_>>().join("\r\n"));
    let resp = Response::ok(body)?;
    with_headers(resp, &[
        ("Content-Type", "text/csv; charset=utf-8"),
        ("Content-Disposition", &crate::util::content_disposition("mau-nhap-san-pham.csv", false)),
    ])
}

struct Row {
    line: usize,
    input: PropInput,
    parcel_code: Option<String>,
    raw: serde_json::Map<String, Value>,
}

fn issue(row: usize, field: Option<&str>, msg: impl Into<String>) -> Value {
    let mut v = json!({ "row": row, "message": msg.into() });
    if let Some(f) = field {
        v["field"] = json!(f);
    }
    v
}

fn parse_rows(text: &str, errors: &mut Vec<Value>, warnings: &mut Vec<Value>) -> Vec<Row> {
    let table = parse_csv(text);
    if table.len() < 2 {
        errors.push(issue(1, None, "File không có dòng dữ liệu nào (dòng 1 phải là tiêu đề cột)"));
        return vec![];
    }
    if table.len() - 1 > MAX_IMPORT_ROWS {
        errors.push(issue(1, None, format!("Tối đa {MAX_IMPORT_ROWS} dòng mỗi lần nhập (file có {} dòng)", table.len() - 1)));
        return vec![];
    }
    let mut col_of: Vec<(&'static str, usize)> = vec![];
    for (i, h) in table[0].iter().enumerate() {
        let k = normalize_key(h);
        let Some(col) = COLUMNS.iter().find(|c| c.2.contains(&k.as_str())) else {
            if !k.is_empty() {
                warnings.push(issue(1, Some(h), format!("Bỏ qua cột không dùng: \"{h}\"")));
            }
            continue;
        };
        if col_of.iter().any(|(f, _)| *f == col.0) {
            errors.push(issue(1, Some(h), format!("Cột \"{}\" bị lặp", col.1)));
        } else {
            col_of.push((col.0, i));
        }
    }
    let has = |f: &str| col_of.iter().any(|(x, _)| *x == f);
    if !has("code") {
        errors.push(issue(1, None, "Thiếu cột \"Mã sản phẩm\""));
    }
    if has("lng") != has("lat") {
        errors.push(issue(1, None, "Cần có đủ cả hai cột \"Kinh độ\" và \"Vĩ độ\""));
    }
    if !errors.is_empty() {
        return vec![];
    }

    let mut rows = vec![];
    let mut seen: HashMap<String, usize> = HashMap::new();
    for (idx, cells) in table.iter().skip(1).enumerate() {
        let line = idx + 2;
        let get = |f: &str| col_of.iter().find(|(x, _)| *x == f).and_then(|(_, i)| cells.get(*i)).map(|s| s.trim().to_string()).unwrap_or_default();
        let mut err = |f: &str, m: String| errors.push(issue(line, Some(label_of(f)), m));
        let mut input = PropInput::default();
        let mut raw = serde_json::Map::new();
        for (f, _) in &col_of {
            raw.insert(f.to_string(), json!(get(f)));
        }

        let code = get("code");
        if code.is_empty() {
            err("code", "Thiếu mã sản phẩm".into());
        } else if code.chars().count() > 100 {
            err("code", "Mã dài quá 100 ký tự".into());
        } else if let Some(prev) = seen.get(&code.to_lowercase()) {
            err("code", format!("Mã \"{code}\" trùng với dòng {prev}"));
        } else {
            seen.insert(code.to_lowercase(), line);
            input.set("code", json!(code));
        }
        let title = get("title");
        if !title.is_empty() {
            input.set("title", json!(title.chars().take(255).collect::<String>()));
        }
        let desc = get("description");
        if !desc.is_empty() {
            input.set("description", json!(desc.chars().take(5000).collect::<String>()));
        }
        let enums: [(&str, &'static str, EnumItems, usize); 7] = [
            ("propertyType", "property_type", PROPERTY_TYPE, PROPERTY_TYPE_SHOWN),
            ("transactionType", "transaction_type", TRANSACTION, 2),
            ("saleStatus", "sale_status", SALE_STATUS, 7),
            ("legalStatus", "legal_status", LEGAL, LEGAL_SHOWN),
            ("direction", "direction", DIRECTION, 8),
            ("lotFeature", "lot_feature", LOT_FEATURE, 4),
            ("visibility", "visibility", VISIBILITY, 3),
        ];
        for (f, col, items, shown) in enums {
            let v = get(f);
            if v.is_empty() {
                continue;
            }
            match match_enum(&v, items) {
                Some(code) => input.set(col, json!(code)),
                None => err(f, format!("Giá trị \"{v}\" không hợp lệ (dùng: {})", items.iter().take(shown).map(|i| i.1).collect::<Vec<_>>().join(", "))),
            }
        }
        let road = get("roadWidth");
        if !road.is_empty() {
            match parse_loose_number(road.trim_end_matches(['m', 'M'])) {
                Some(n) if n > 0.0 && n <= 500.0 => input.set("road_width_m", json!((n * 100.0).round() / 100.0)),
                _ => err("roadWidth", format!("Đường rộng \"{road}\" không hợp lệ (số mét, ví dụ 13,5)")),
            }
        }
        let area = get("areaM2");
        if !area.is_empty() {
            match parse_loose_number(&area) {
                Some(n) if n > 0.0 && n < 1e8 => input.set("area_m2", json!((n * 100.0).round() / 100.0)),
                _ => err("areaM2", format!("Diện tích \"{area}\" không hợp lệ")),
            }
        }
        let price = get("price");
        if !price.is_empty() {
            match parse_price_vnd(&price) {
                Ok(Some(n)) if (0.0..1e15).contains(&n) => input.set("price", json!(n)),
                _ => err("price", format!("Giá \"{price}\" không đọc được (VD: 3500000000, 3,5 tỷ, 850 triệu)")),
            }
        }
        let pp = get("pricePublic");
        if !pp.is_empty() {
            match parse_yes_no(&pp) {
                Some(Some(b)) => input.set("price_public", json!(b)),
                _ => err("pricePublic", format!("\"{pp}\" không hợp lệ (dùng Có/Không)")),
            }
        }
        let (lng_s, lat_s) = (get("lng"), get("lat"));
        if !lng_s.is_empty() || !lat_s.is_empty() {
            // Toạ độ luôn là số thập phân (không phân tách hàng nghìn): "105.834" hoặc "105,834"
            let coord = |s: &str| -> f64 {
                let body = s.strip_prefix('-').unwrap_or(s);
                let mut parts = body.splitn(2, ['.', ',']);
                let a = parts.next().unwrap_or("");
                let ok_a = !a.is_empty() && a.chars().all(|c| c.is_ascii_digit());
                let ok_b = parts.next().map(|b| !b.is_empty() && b.chars().all(|c| c.is_ascii_digit())).unwrap_or(true);
                if ok_a && ok_b { s.replace(',', ".").parse().unwrap_or(f64::NAN) } else { f64::NAN }
            };
            let (lng, lat) = (coord(&lng_s), coord(&lat_s));
            if lng_s.is_empty() || lat_s.is_empty() {
                err(if lng_s.is_empty() { "lng" } else { "lat" }, "Cần đủ cả kinh độ và vĩ độ".into());
            } else if !((-180.0..=180.0).contains(&lng) && (-90.0..=90.0).contains(&lat)) {
                err("lng", format!("Toạ độ ({lng_s}, {lat_s}) không phải kinh độ/vĩ độ WGS84 – toạ độ VN-2000 (mét) cần chuyển đổi trước"));
            } else {
                if !((102.0..=117.5).contains(&lng) && (7.0..=23.5).contains(&lat)) {
                    warnings.push(issue(line, Some("Kinh độ"), "Vị trí nằm ngoài lãnh thổ Việt Nam – kiểm tra lại (có thể đảo kinh độ/vĩ độ)"));
                }
                input.location = Some([lng, lat]);
            }
        }
        let parcel_code = Some(get("parcelCode")).filter(|s| !s.is_empty());
        rows.push(Row { line, input, parcel_code, raw });
    }
    rows
}

pub async fn import_csv(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("property.manage")?;
    if !is_uuid(project_id) {
        return bad("Validation failed (uuid is expected)");
    }
    let form = storage::read_form(c).await?;
    let Some((name, buf)) = storage::form_file(&form, "file", MAX_IMPORT_MB).await? else { return bad("Chưa chọn file (trường \"file\")") };
    let dry_run = matches!(storage::form_text(&form, "dryRun").as_deref(), Some("true") | Some("1"));
    c.assert_access(&u, project_id).await?;
    if !["csv", "txt"].contains(&storage::ext_of(&name).as_str()) {
        return bad("Chỉ nhận file CSV. Trong Excel chọn File → Save As → \"CSV UTF-8 (Comma delimited)\".");
    }
    if buf.starts_with(b"PK\x03\x04") {
        return bad("Đây là file Excel (.xlsx) đổi đuôi – hãy lưu lại thành \"CSV UTF-8\".");
    }
    let mut warnings: Vec<Value> = vec![];
    let mut errors: Vec<Value> = vec![];
    let text = match String::from_utf8(buf.clone()) {
        Ok(t) => t,
        Err(_) => {
            warnings.push(issue(1, None, "File không phải UTF-8 – một số ký tự tiếng Việt có thể sai. Nên lưu bằng \"CSV UTF-8\"."));
            String::from_utf8_lossy(&buf).into_owned()
        }
    };
    let mut rows = parse_rows(&text, &mut errors, &mut warnings);
    let total = rows.len();
    let result = |created: usize, updated: usize, unchanged: usize, preview: Vec<Value>, errors: &Vec<Value>, warnings: &Vec<Value>| {
        json!({ "dryRun": dry_run, "total": total, "created": created, "updated": updated, "unchanged": unchanged,
                "errors": errors, "warnings": warnings, "preview": preview })
    };
    if rows.is_empty() {
        return json_ok(&result(0, 0, 0, vec![], &errors, &warnings));
    }

    // Dữ liệu hiện có: sản phẩm theo mã, lô theo mã
    let existing: HashMap<String, Value> = query(&c.db, &format!("SELECT {} FROM {} WHERE pr.project_id = ?", props::columns(false), props::FROM), &p![project_id])
        .await?
        .into_iter()
        .map(|r| (r.s("code").to_lowercase(), r))
        .collect();
    let parcels: HashMap<String, String> = query(&c.db, "SELECT id, parcel_code FROM parcels WHERE project_id = ? AND archived_at IS NULL", &p![project_id])
        .await?
        .into_iter()
        .map(|r| (r.s("parcel_code").to_lowercase(), r.s("id")))
        .collect();

    // Cảnh báo vị trí nằm ngoài ranh giới dự án (không chặn)
    let boundary = first(&c.db, "SELECT boundary_geojson FROM projects WHERE id = ?", &p![project_id])
        .await?
        .and_then(|r| crate::geom::from_geojson(&r.j("boundary_geojson", Value::Null)))
        .and_then(crate::geom::to_multipolygon);
    if let Some(b) = &boundary {
        for r in &rows {
            if let Some([lng, lat]) = r.input.location {
                if !crate::geom::contains_point(b, lng, lat) {
                    warnings.push(issue(r.line, Some("Kinh độ"), "Vị trí nằm ngoài ranh giới dự án"));
                }
            }
        }
    }

    enum Action {
        Create,
        Update(Value, Vec<String>),
        Unchanged,
    }
    let mut plan: Vec<(usize, Action)> = vec![];
    for (i, row) in rows.iter_mut().enumerate() {
        let Some(code) = row.input.str_of("code") else { continue };
        if let Some(pc) = &row.parcel_code {
            match parcels.get(&pc.to_lowercase()) {
                Some(pid) => row.input.set("parcel_id", json!(pid)),
                None => {
                    errors.push(issue(row.line, Some("Mã lô"), format!("Không có lô \"{pc}\" trong dự án")));
                    continue;
                }
            }
        }
        match existing.get(&code.to_lowercase()) {
            Some(ex) if !props::can_see(&u, ex.os("created_by").as_deref()) => {
                errors.push(issue(row.line, Some("Mã sản phẩm"), format!("Mã \"{code}\" đã được dùng cho sản phẩm khác – chọn mã khác")));
            }
            Some(ex) => {
                row.input.set("code", json!(ex.s("code"))); // giữ nguyên cách viết mã hiện có
                let changed = props::changed_columns(ex, &row.input);
                if changed.is_empty() {
                    plan.push((i, Action::Unchanged));
                    continue;
                }
                // nhập hàng loạt: người không có quyền công bố không sửa nội dung tin đang công bố (sửa từng tin thì tin về Chờ duyệt)
                let deny = props::deny_reason(&u, Some(&ex.s("status")), &changed).or_else(|| {
                    (props::needs_review(&u, &ex.s("status")) && changed.iter().any(|c| c != "sale_status"))
                        .then(|| "Sản phẩm đang công bố – hãy sửa trực tiếp trên trang sản phẩm (sửa xong sẽ chờ duyệt lại)".to_string())
                });
                match deny {
                    Some(d) => errors.push(issue(row.line, Some("Mã sản phẩm"), format!("{}: {d}", ex.s("code")))),
                    None => plan.push((i, Action::Update(ex.clone(), changed))),
                }
            }
            None => {
                if row.input.location.is_none() && row.input.get("parcel_id").is_none() {
                    errors.push(issue(row.line, Some("Kinh độ"), "Sản phẩm mới cần Kinh độ/Vĩ độ hoặc Mã lô"));
                    continue;
                }
                if row.input.get("visibility").is_none() {
                    row.input.set("visibility", json!("public"));
                }
                plan.push((i, Action::Create));
            }
        }
    }
    let count = |f: fn(&Action) -> bool| plan.iter().filter(|(_, a)| f(a)).count();
    let created = count(|a| matches!(a, Action::Create));
    let updated = count(|a| matches!(a, Action::Update(..)));
    let unchanged = count(|a| matches!(a, Action::Unchanged));
    let preview: Vec<Value> = plan
        .iter()
        .take(20)
        .map(|(i, a)| {
            let r = &rows[*i];
            let mut v = Value::Object(r.raw.clone());
            v["line"] = json!(r.line);
            v["action"] = json!(match a {
                Action::Create => "create",
                Action::Update(..) => "update",
                Action::Unchanged => "unchanged",
            });
            v
        })
        .collect();
    let res = result(created, updated, unchanged, preview, &errors, &warnings);
    if dry_run || !errors.is_empty() {
        return json_ok(&res);
    }

    let mut stmts = vec![];
    let mut parcel_cache: HashMap<String, ([f64; 2], Option<f64>)> = HashMap::new();
    let note = format!("Nhập từ {name}");
    for (i, a) in &plan {
        let row = &rows[*i];
        let parcel = match row.input.str_of("parcel_id") {
            Some(pid) => {
                if !parcel_cache.contains_key(&pid) {
                    let info = props::parcel_info(c, project_id, &pid).await?;
                    parcel_cache.insert(pid.clone(), info);
                }
                parcel_cache.get(&pid).cloned()
            }
            None => None,
        };
        match a {
            Action::Create => stmts.extend(props::insert_stmts(project_id, &row.input, parcel.as_ref(), &u, "import").1),
            Action::Update(ex, changed) => stmts.extend(props::update_stmts(ex, &row.input, parcel.as_ref(), changed, &u, "import", Some(&note))),
            Action::Unchanged => {}
        }
    }
    stmts.push(c.audit_stmt(Some(&u.id), "property.import", "project", Some(project_id), json!({
        "file": name, "sha256": crate::auth::sha256_hex(&buf), "rows": total, "created": created, "updated": updated, "unchanged": unchanged,
    })));
    batch(&c.db, stmts).await.map_err(props::map_code_conflict)?;
    json_ok(&res)
}
