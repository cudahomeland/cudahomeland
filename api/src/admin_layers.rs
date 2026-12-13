//! Quản trị lớp bản đồ: tạo/sửa/công bố/lưu trữ lớp, thay đối tượng lớp GeoJSON, ranh giới dự án, vùng hiển thị.
use geo::BoundingRect;
use serde_json::{json, Map, Value};
use worker::Response;

use crate::auth::has_permission;
use crate::core::*;
use crate::geom;
use crate::p;
use crate::projects::{admin_layer, features_in, LAYER_SELECT};
use crate::properties::VISIBILITIES;

pub const LAYER_TYPES: [&str; 5] = ["geojson", "raster_xyz", "wms", "vector_tiles", "image"];
const MANUAL_LAYER_TYPES: [&str; 4] = ["geojson", "raster_xyz", "wms", "vector_tiles"];
const GEOMETRY_TYPES: [&str; 6] = ["Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon"];
const MAX_FEATURES: usize = 20000;

// ================================================================ Kiểm tra cấu hình lớp

fn is_hex(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit())
}

/// Văn bản hiển thị không chứa thẻ HTML. Ok(None) = bỏ trống, Err = sai.
fn plain_text(v: Option<&Value>, max: usize) -> Result<Option<String>, ()> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if s.is_empty() => Ok(None),
        Some(Value::String(s)) if s.chars().count() <= max && !s.contains(['<', '>']) => Ok(Some(s.trim().to_string())),
        _ => Err(()),
    }
}

fn num_in(v: Option<&Value>, min: f64, max: f64, integer: bool) -> Result<Option<f64>, ()> {
    let n = match v {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::String(s)) if s.is_empty() => return Ok(None),
        Some(Value::String(s)) => s.trim().parse::<f64>().map_err(|_| ())?,
        Some(Value::Number(n)) => n.as_f64().ok_or(())?,
        _ => return Err(()),
    };
    if !n.is_finite() || n < min || n > max || (integer && n.fract() != 0.0) {
        return Err(());
    }
    Ok(Some(n))
}

/// Chỉ https (http chỉ cho máy local khi phát triển).
pub fn check_tile_url(url: &str) -> Option<&'static str> {
    if url.len() > 2000 || url.chars().any(|c| c.is_whitespace() || "\"'<>\\".contains(c)) {
        return Some("URL chứa ký tự không hợp lệ");
    }
    let mut tmp = String::new();
    let mut depth = false;
    for ch in url.chars() {
        match ch {
            '{' => depth = true,
            '}' if depth => {
                depth = false;
                tmp.push('0');
            }
            _ if depth => {}
            _ => tmp.push(ch),
        }
    }
    let Ok(u) = url::Url::parse(&tmp) else { return Some("URL không hợp lệ") };
    match u.scheme() {
        "https" => None,
        "http" if matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")) => None,
        _ => Some("URL phải dùng https://"),
    }
}

fn is_internal_image(url: &str) -> bool {
    url.strip_prefix("/api/v1/layers/").and_then(|s| s.strip_suffix("/image")).map(is_uuid).unwrap_or(false)
}

/// Kiểm tra và làm sạch cấu hình lớp (chỉ giữ khoá đã biết). Lỗi → 400 gộp các thông báo.
pub fn validate_layer_config(layer_type: &str, raw_source: &Value, raw_style: &Value, raw_legend: &Value) -> ApiResult<(Value, Value, Value)> {
    let mut errors: Vec<String> = vec![];
    let empty = Map::new();
    let src = raw_source.as_object().unwrap_or(&empty);
    let sty = raw_style.as_object().unwrap_or(&empty);
    let mut source = Map::new();
    let mut style = Map::new();
    let mut legend: Vec<Value> = vec![];
    if !LAYER_TYPES.contains(&layer_type) {
        return bad("Loại lớp không hợp lệ");
    }
    if !raw_source.is_null() && !raw_source.is_object() {
        errors.push("Cấu hình nguồn phải là object".into());
    }
    if !raw_style.is_null() && !raw_style.is_object() {
        errors.push("Kiểu hiển thị phải là object".into());
    }
    let url = src.get("url").and_then(Value::as_str).unwrap_or("");
    match layer_type {
        "geojson" => {
            if src.get("url").map(|u| !u.is_null() && u != "").unwrap_or(false) {
                errors.push("Lớp GeoJSON lấy dữ liệu từ hệ thống, không dùng URL ngoài".into());
            }
        }
        "image" => {
            if is_internal_image(url) {
                source.insert("url".into(), json!(url));
            } else {
                errors.push("URL ảnh không hợp lệ".into());
            }
            let coords: Option<Vec<[f64; 2]>> = src.get("coordinates").and_then(Value::as_array).filter(|a| a.len() == 4).and_then(|a| {
                a.iter()
                    .map(|p| {
                        let p = p.as_array().filter(|p| p.len() == 2)?;
                        let (x, y) = (p[0].as_f64()?, p[1].as_f64()?);
                        (x.abs() <= 180.0 && y.abs() <= 85.0).then_some([x, y])
                    })
                    .collect()
            });
            match coords {
                Some(c) => {
                    source.insert("coordinates".into(), json!(c));
                }
                None => errors.push("Toạ độ 4 góc ảnh không hợp lệ".into()),
            }
        }
        _ => {
            if url.is_empty() {
                errors.push("Thiếu URL nguồn".into());
            } else {
                match check_tile_url(url) {
                    Some(e) => errors.push(e.into()),
                    None => {
                        source.insert("url".into(), json!(url));
                    }
                }
                if (layer_type == "raster_xyz" || layer_type == "vector_tiles") && !(url.contains("{z}") && url.contains("{x}") && (url.contains("{y}") || url.contains("{-y}"))) {
                    errors.push("URL tile phải có {z}, {x} và {y}".into());
                }
            }
        }
    }
    match plain_text(src.get("attribution"), 300) {
        Err(_) => errors.push("Attribution không hợp lệ (tối đa 300 ký tự, không chứa < >)".into()),
        Ok(Some(a)) => {
            source.insert("attribution".into(), json!(a));
        }
        Ok(None) => {}
    }
    if layer_type != "geojson" && layer_type != "image" {
        match (num_in(src.get("minzoom"), 0.0, 24.0, true), num_in(src.get("maxzoom"), 0.0, 24.0, true)) {
            (Ok(mn), Ok(mx)) => {
                if let Some(v) = mn {
                    source.insert("minzoom".into(), json!(v as i64));
                }
                if let Some(v) = mx {
                    source.insert("maxzoom".into(), json!(v as i64));
                }
                if let (Some(a), Some(b)) = (mn, mx) {
                    if a > b {
                        errors.push("minzoom phải ≤ maxzoom".into());
                    }
                }
            }
            _ => errors.push("minzoom/maxzoom phải là số nguyên 0–24".into()),
        }
    }
    if layer_type == "raster_xyz" || layer_type == "wms" {
        match num_in(src.get("tileSize"), 256.0, 512.0, true) {
            Ok(Some(t)) if t == 256.0 || t == 512.0 => {
                source.insert("tileSize".into(), json!(t as i64));
            }
            Ok(None) => {}
            _ => errors.push("tileSize chỉ nhận 256 hoặc 512".into()),
        }
    }
    if layer_type == "wms" {
        match src.get("wmsLayers").and_then(Value::as_str) {
            Some(s) if (1..=200).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || "_:.,- ".contains(c)) => {
                source.insert("wmsLayers".into(), json!(s));
            }
            _ => errors.push("Thiếu hoặc sai tên lớp WMS (LAYERS)".into()),
        }
        let ver = src.get("wmsVersion").and_then(Value::as_str).unwrap_or("1.3.0");
        if ver == "1.1.1" || ver == "1.3.0" {
            source.insert("wmsVersion".into(), json!(ver));
        } else {
            errors.push("Phiên bản WMS chỉ nhận 1.1.1 hoặc 1.3.0".into());
        }
        let fmt = src.get("wmsFormat").and_then(Value::as_str).unwrap_or("image/png");
        if fmt == "image/png" || fmt == "image/jpeg" {
            source.insert("wmsFormat".into(), json!(fmt));
        } else {
            errors.push("Định dạng WMS chỉ nhận image/png hoặc image/jpeg".into());
        }
    }
    if layer_type == "vector_tiles" {
        match src.get("sourceLayer").and_then(Value::as_str) {
            Some(s) if (1..=100).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || "_-.".contains(c)) => {
                source.insert("sourceLayer".into(), json!(s));
            }
            _ => errors.push("Thiếu hoặc sai tên source-layer".into()),
        }
    }
    if let Some(c) = sty.get("color") {
        match c.as_str() {
            Some(s) if is_hex(s) => {
                style.insert("color".into(), json!(s.to_lowercase()));
            }
            _ => errors.push("Màu phải có dạng #rrggbb".into()),
        }
    }
    for (k, min, max) in [("fillOpacity", 0.0, 1.0), ("lineWidth", 0.0, 20.0), ("circleRadius", 1.0, 30.0)] {
        match num_in(sty.get(k), min, max, false) {
            Err(_) => errors.push(format!("{k} phải trong khoảng {min}–{max}")),
            Ok(Some(v)) => {
                style.insert(k.into(), num(v));
            }
            Ok(None) => {}
        }
    }
    if !raw_legend.is_null() {
        match raw_legend.as_array().filter(|a| a.len() <= 20) {
            None => errors.push("Chú giải phải là danh sách tối đa 20 mục".into()),
            Some(items) => {
                for it in items {
                    let label = plain_text(it.get("label"), 80).ok().flatten();
                    let color = it.get("color").and_then(Value::as_str).filter(|c| is_hex(c));
                    match (label, color) {
                        (Some(l), Some(c)) => legend.push(json!({ "label": l, "color": c.to_lowercase() })),
                        _ => {
                            errors.push("Mỗi mục chú giải cần nhãn (≤ 80 ký tự) và màu #rrggbb".into());
                            break;
                        }
                    }
                }
            }
        }
    }
    if !errors.is_empty() {
        return bad(errors.join("; "));
    }
    Ok((Value::Object(source), Value::Object(style), Value::Array(legend)))
}

// ================================================================ Đầu vào GeoJSON

pub struct FeatureInput {
    pub geometry: geo::Geometry<f64>,
    pub geometry_json: Value,
    pub geom_type: &'static str,
    pub bbox: geom::BBox,
    pub properties: Value,
}

/// FeatureCollection / Feature / Geometry → danh sách đối tượng đã kiểm tra hình học + phạm vi WGS84.
pub fn read_features(input: &Value, allowed: &[&str]) -> ApiResult<Vec<FeatureInput>> {
    let Some(obj) = input.as_object() else { return bad("Dữ liệu phải là GeoJSON (FeatureCollection, Feature hoặc Geometry)") };
    let list: Vec<Value> = match obj.get("type").and_then(Value::as_str) {
        Some("FeatureCollection") => obj.get("features").and_then(Value::as_array).cloned().ok_or_else(|| ApiError::BadRequest("FeatureCollection thiếu mảng features".into()))?,
        Some("Feature") => vec![input.clone()],
        _ => vec![json!({ "type": "Feature", "geometry": input, "properties": {} })],
    };
    if list.is_empty() {
        return bad("GeoJSON không có đối tượng nào");
    }
    if list.len() > MAX_FEATURES {
        return bad(format!("Tối đa {MAX_FEATURES} đối tượng mỗi lần tải lên"));
    }
    let mut out = Vec::with_capacity(list.len());
    let mut errs: Vec<String> = vec![];
    for (i, f) in list.iter().enumerate() {
        let n = i + 1;
        let g = f.get("geometry").filter(|g| g.is_object());
        if f.get("type").and_then(Value::as_str) != Some("Feature") || g.is_none() {
            return bad(format!("Đối tượng #{n} không phải Feature có geometry hợp lệ"));
        }
        let g = g.unwrap();
        let t = g.get("type").and_then(Value::as_str).unwrap_or("?");
        if !allowed.contains(&t) {
            return bad(format!("Đối tượng #{n}: loại hình học \"{t}\" không được hỗ trợ"));
        }
        let Some(geometry) = geom::from_geojson(g) else {
            errs.push(format!("#{n}: hình học không hợp lệ (sai cấu trúc toạ độ)"));
            if errs.len() >= 5 { break; } else { continue; }
        };
        let Some(r) = geometry.bounding_rect() else {
            errs.push(format!("#{n}: hình học rỗng"));
            if errs.len() >= 5 { break; } else { continue; }
        };
        let bbox = [r.min().x, r.min().y, r.max().x, r.max().y];
        if bbox[0] < -180.0 || bbox[2] > 180.0 || bbox[1] < -90.0 || bbox[3] > 90.0 {
            errs.push(format!("#{n}: toạ độ ngoài phạm vi WGS84 (file có thể đang ở hệ VN-2000/mét – cần chuyển về EPSG:4326)"));
        } else if let Some(e) = geom::validity_error(&geometry) {
            errs.push(format!("#{n}: hình học không hợp lệ ({e})"));
        }
        if errs.len() >= 5 {
            break;
        }
        let properties = f.get("properties").filter(|p| p.is_object()).cloned().unwrap_or(json!({}));
        let gt = geom::geom_type(&geometry);
        out.push(FeatureInput { geometry_json: geom::to_geojson(&geometry), geometry, geom_type: gt, bbox, properties });
    }
    if !errs.is_empty() {
        return bad(format!("GeoJSON có đối tượng lỗi: {}", errs.join("; ")));
    }
    Ok(out)
}

/// Chèn đối tượng theo gói JSON (json_each): mỗi câu lệnh một tham số ≤ ~1,5 MB – ít câu lệnh, không vượt
/// giới hạn số truy vấn mỗi lần gọi Worker của D1.
pub fn insert_feature_stmts(layer_id: &str, rows: &[(&str, &Value, &Value, geom::BBox)], now: &str) -> Vec<(String, Vec<P>)> {
    const SQL: &str = "INSERT INTO map_features (id, layer_id, geom_type, geometry, properties, min_x, min_y, max_x, max_y, created_at)
      SELECT json_extract(value, '$.i'), ?1, json_extract(value, '$.t'), json_extract(value, '$.g'), json_extract(value, '$.p'),
             json_extract(value, '$.b[0]'), json_extract(value, '$.b[1]'), json_extract(value, '$.b[2]'), json_extract(value, '$.b[3]'), ?2
        FROM json_each(?3)";
    let mut out = vec![];
    let mut buf = String::from("[");
    let flush = |buf: &mut String, out: &mut Vec<(String, Vec<P>)>| {
        if buf.len() > 1 {
            buf.push(']');
            out.push((SQL.to_string(), p![layer_id, now, std::mem::replace(buf, String::from("["))]));
        }
    };
    for (t, g, pr, b) in rows {
        let item = json!({ "i": new_id(), "t": t, "g": g, "p": pr, "b": b }).to_string();
        if buf.len() + item.len() > 1_500_000 {
            flush(&mut buf, &mut out);
        }
        if buf.len() > 1 {
            buf.push(',');
        }
        buf.push_str(&item);
    }
    flush(&mut buf, &mut out);
    out
}

/// Câu lệnh thay toàn bộ đối tượng của một lớp (xoá cũ, chèn mới theo nhóm, cập nhật khung bao + số lượng).
pub fn replace_feature_stmts(layer_id: &str, features: &[FeatureInput], user_id: Option<&str>) -> Vec<(String, Vec<P>)> {
    let now = now_iso();
    let mut stmts: Vec<(String, Vec<P>)> = vec![("DELETE FROM map_features WHERE layer_id = ?".into(), p![layer_id])];
    let rows: Vec<(&str, &Value, &Value, geom::BBox)> = features.iter().map(|f| (f.geom_type, &f.geometry_json, &f.properties, f.bbox)).collect();
    stmts.extend(insert_feature_stmts(layer_id, &rows, &now));
    let ext = features.iter().fold(None::<geom::BBox>, |acc, f| {
        Some(match acc {
            None => f.bbox,
            Some(a) => [a[0].min(f.bbox[0]), a[1].min(f.bbox[1]), a[2].max(f.bbox[2]), a[3].max(f.bbox[3])],
        })
    });
    let e = ext.unwrap_or([0.0; 4]);
    let has = ext.is_some();
    stmts.push((
        "UPDATE map_layers SET feature_count = ?, min_x = ?, min_y = ?, max_x = ?, max_y = ?, updated_by = COALESCE(?, updated_by), updated_at = ? WHERE id = ?".into(),
        p![features.len(), has.then_some(e[0]), has.then_some(e[1]), has.then_some(e[2]), has.then_some(e[3]), user_id, &now, layer_id],
    ));
    stmts
}

// ================================================================ Endpoint

async fn load_row(c: &Ctx, id: &str) -> ApiResult<Value> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy lớp");
    }
    first(&c.db, &format!("{LAYER_SELECT} WHERE l.id = ?"), &p![id]).await?.ok_or_else(|| ApiError::NotFound("Không tìm thấy lớp".into()))
}

async fn load_scoped(c: &Ctx, id: &str) -> ApiResult<Value> {
    let u = c.user()?.clone();
    let r = load_row(c, id).await?;
    if c.assert_access(&u, &r.s("project_id")).await.is_err() {
        return not_found("Không tìm thấy lớp");
    }
    Ok(r)
}

fn check_project(id: &str) -> ApiResult<()> {
    if is_uuid(id) { Ok(()) } else { bad("Validation failed (uuid is expected)") }
}

pub async fn list(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    check_project(project_id)?;
    c.assert_access(&u, project_id).await?;
    let rows = query(&c.db, &format!("{LAYER_SELECT} WHERE l.project_id = ? ORDER BY l.sort_order, l.title"), &p![project_id]).await?;
    json_ok(&rows.iter().map(admin_layer).collect::<Vec<_>>())
}

pub async fn get(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    c.require("project.read")?;
    json_ok(&admin_layer(&load_scoped(c, id).await?))
}

/// Trường chung của lớp (title, description, opacity, sortOrder, isVisible, visibility) → (cột, giá trị)
fn common_fields(b: &Value) -> ApiResult<Vec<(&'static str, P)>> {
    let mut out = vec![];
    if let Some(t) = b.get("title") {
        let s = t.as_str().unwrap_or("");
        if !(2..=255).contains(&s.chars().count()) {
            return bad("Tên lớp từ 2 đến 255 ký tự");
        }
        out.push(("title", s.into()));
    }
    if let Some(d) = opt_str(b, "description")? {
        if d.as_deref().map(|s| s.chars().count() > 2000).unwrap_or(false) {
            return bad("Mô tả tối đa 2000 ký tự");
        }
        out.push(("description", d.into()));
    }
    if let Some(o) = b.get("opacity") {
        let Some(v) = o.as_f64().filter(|v| (0.0..=1.0).contains(v)) else { return bad("opacity phải từ 0 đến 1") };
        out.push(("opacity", v.into()));
    }
    if let Some(s) = b.get("sortOrder") {
        let Some(v) = s.as_i64().filter(|v| v.abs() <= 100000) else { return bad("sortOrder phải là số nguyên") };
        out.push(("sort_order", v.into()));
    }
    if let Some(v) = opt_bool(b, "isVisible")? {
        out.push(("is_visible", v.into()));
    }
    match b.get("visibility") {
        None => {}
        Some(Value::String(s)) if VISIBILITIES.contains(&s.as_str()) => out.push(("visibility", s.as_str().into())),
        _ => return bad("visibility không hợp lệ"),
    }
    Ok(out)
}

pub async fn create(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    check_project(project_id)?;
    let b = c.body().await?;
    c.assert_access(&u, project_id).await?;
    if b.get("title").is_none() {
        return bad("Nhập tên lớp");
    }
    let layer_type = b.get("layerType").and_then(Value::as_str).unwrap_or("");
    if !MANUAL_LAYER_TYPES.contains(&layer_type) {
        return bad("Loại lớp không hợp lệ");
    }
    let mut fields = common_fields(&b)?;
    let (source, style, legend) = validate_layer_config(
        layer_type,
        b.get("source").unwrap_or(&Value::Null),
        b.get("style").unwrap_or(&Value::Null),
        b.get("legend").unwrap_or(&Value::Null),
    )?;
    if !fields.iter().any(|f| f.0 == "sort_order") {
        let next = first(&c.db, "SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM map_layers WHERE project_id = ?", &p![project_id]).await?.map(|r| r.i("n")).unwrap_or(10);
        fields.push(("sort_order", next.into()));
    }
    if !fields.iter().any(|f| f.0 == "visibility") {
        fields.push(("visibility", "private".into()));
    }
    let id = new_id();
    let now = now_iso();
    let title = b["title"].as_str().unwrap_or("").to_string();
    let mut cols: Vec<&str> = fields.iter().map(|f| f.0).collect();
    let mut params: Vec<P> = fields.into_iter().map(|f| f.1).collect();
    cols.extend(["id", "project_id", "layer_type", "source_config", "style", "legend", "status", "created_by", "updated_by", "created_at", "updated_at"]);
    params.extend(p![&id, project_id, layer_type, source.to_string(), style.to_string(), legend.to_string(), "draft", &u.id, &u.id, &now, &now]);
    batch(
        &c.db,
        vec![
            (format!("INSERT INTO map_layers ({}) VALUES ({})", cols.join(", "), placeholders(cols.len())), params),
            c.audit_stmt(Some(&u.id), "layer.create", "project", Some(project_id), json!({ "layerId": id, "title": title, "layerType": layer_type })),
        ],
    )
    .await?;
    json_status(&admin_layer(&load_row(c, &id).await?), 201)
}

fn assert_can_modify(c: &Ctx, row: &Value) -> ApiResult<()> {
    let u = c.user()?;
    if row.s("status") == "published" && !has_permission(&u.role, "layer.publish") {
        return forbidden("Lớp đã công bố – chỉ người có quyền công bố mới được chỉnh sửa");
    }
    if row.s("status") == "archived" {
        return conflict("Lớp đã lưu trữ, không thể chỉnh sửa");
    }
    Ok(())
}

pub async fn update(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    let mut b = c.body().await?;
    let row = load_scoped(c, id).await?;
    assert_can_modify(c, &row)?;
    let mut fields = common_fields(&b)?;
    // Bỏ tham số phiên bản (?v=…) mà API gắn vào URL ảnh hệ thống khi trả về
    if let Some(url) = b.get("source").and_then(|s| s.get("url")).and_then(Value::as_str) {
        if let Some((base, _)) = url.split_once("?v=") {
            if is_internal_image(base) {
                b["source"]["url"] = json!(base);
            }
        }
    }
    if b.get("source").is_some() || b.get("style").is_some() || b.get("legend").is_some() {
        let cur_src = row.j("source_config", json!({}));
        let cur_sty = row.j("style", json!({}));
        let cur_leg = row.j("legend", json!([]));
        let (s, st, l) = validate_layer_config(
            &row.s("layer_type"),
            b.get("source").unwrap_or(&cur_src),
            b.get("style").unwrap_or(&cur_sty),
            b.get("legend").unwrap_or(&cur_leg),
        )?;
        if b.get("source").is_some() {
            fields.push(("source_config", s.to_string().into()));
        }
        if b.get("style").is_some() {
            fields.push(("style", st.to_string().into()));
        }
        if b.get("legend").is_some() {
            fields.push(("legend", l.to_string().into()));
        }
    }
    match b.get("status") {
        None => {}
        Some(Value::String(s)) if s == "draft" || s == "review" => fields.push(("status", s.as_str().into())),
        _ => return bad("status chỉ nhận draft hoặc review"),
    }
    if fields.is_empty() {
        return json_ok(&admin_layer(&row));
    }
    let sets: Vec<String> = fields.iter().map(|f| format!("{} = ?", f.0)).collect();
    let mut params: Vec<P> = fields.into_iter().map(|f| f.1).collect();
    params.extend(p![&u.id, now_iso(), id]);
    let mut detail = b.clone();
    detail["layerId"] = json!(id);
    batch(
        &c.db,
        vec![
            (format!("UPDATE map_layers SET {}, updated_by = ?, updated_at = ? WHERE id = ?", sets.join(", ")), params),
            c.audit_stmt(Some(&u.id), "layer.update", "project", Some(&row.s("project_id")), detail),
        ],
    )
    .await?;
    json_ok(&admin_layer(&load_row(c, id).await?))
}

pub async fn publish(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("layer.publish")?;
    let row = load_scoped(c, id).await?;
    match row.s("status").as_str() {
        "published" => return conflict("Lớp đã được công bố"),
        "archived" => return conflict("Lớp đã lưu trữ"),
        _ => {}
    }
    if row.s("layer_type") == "geojson" && row.i("feature_count") == 0 {
        return bad("Lớp chưa có dữ liệu, không thể công bố");
    }
    let now = now_iso();
    let n = exec(
        &c.db,
        "UPDATE map_layers SET status = 'published', published_at = ?, published_by = ?, updated_by = ?, updated_at = ? WHERE id = ? AND status = ?",
        &p![&now, &u.id, &u.id, &now, id, row.s("status")],
    )
    .await?;
    if n == 0 {
        return conflict("Mục này vừa được người khác đổi trạng thái. Hãy tải lại trang.");
    }
    c.audit(Some(&u.id), "layer.publish", "project", Some(&row.s("project_id")), json!({ "layerId": id, "title": row.s("title"), "visibility": row.s("visibility") })).await?;
    json_status(&admin_layer(&load_row(c, id).await?), 201)
}

pub async fn archive(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("layer.publish")?;
    let row = load_scoped(c, id).await?;
    let n = exec(&c.db, "UPDATE map_layers SET status = 'archived', updated_by = ?, updated_at = ? WHERE id = ? AND status = ?", &p![&u.id, now_iso(), id, row.s("status")]).await?;
    if n == 0 {
        return conflict("Mục này vừa được người khác đổi trạng thái. Hãy tải lại trang.");
    }
    c.audit(Some(&u.id), "layer.archive", "project", Some(&row.s("project_id")), json!({ "layerId": id, "title": row.s("title") })).await?;
    json_ok(&admin_layer(&load_row(c, id).await?))
}

pub async fn features(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    c.require("project.read")?;
    let row = load_scoped(c, id).await?;
    if row.s("layer_type") != "geojson" {
        return bad("Lớp này không lưu đối tượng trong hệ thống");
    }
    let b = geom::require_bbox(c.q("bbox"))?;
    let tol = geom::tolerance_for(c.q("zoom"));
    let limit = clamp_limit(c.q("limit"), 5000, 20000);
    // Quản trị xem toàn bộ đối tượng (không cắt theo vùng hiển thị)
    json_ok(&features_in(&c.db, id, &row.s("project_id"), b, tol, limit, false).await?)
}

/// Thay toàn bộ đối tượng của lớp GeoJSON (không cho phép khi lớp đang công bố).
pub async fn replace_features(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    let body = c.body().await?;
    let row = load_scoped(c, id).await?;
    if row.s("layer_type") != "geojson" {
        return bad("Chỉ lớp GeoJSON mới tải đối tượng lên được");
    }
    match row.s("status").as_str() {
        "published" => return conflict("Lớp đang công bố. Hãy chuyển về Nháp trước khi thay dữ liệu."),
        "archived" => return conflict("Lớp đã lưu trữ"),
        _ => {}
    }
    let input = body.get("geojson").cloned().unwrap_or(body);
    let features = read_features(&input, &GEOMETRY_TYPES)?;
    let mut stmts = replace_feature_stmts(id, &features, Some(&u.id));
    stmts.push(c.audit_stmt(Some(&u.id), "layer.features_replace", "project", Some(&row.s("project_id")),
        json!({ "layerId": id, "previous": row.i("feature_count"), "count": features.len() })));
    batch(&c.db, stmts).await?;
    json_ok(&admin_layer(&load_row(c, id).await?))
}

pub async fn get_boundary(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    check_project(project_id)?;
    c.assert_access(&u, project_id).await?;
    let r = first(&c.db, "SELECT boundary_geojson, clip_margin_m FROM projects WHERE id = ?", &p![project_id]).await?;
    json_ok(&json!({
        "boundary": r.as_ref().map(|r| r.j("boundary_geojson", Value::Null)).unwrap_or(Value::Null),
        "clipMarginM": r.as_ref().and_then(|r| r.oi("clip_margin_m")),
    }))
}

/// Ranh giới dự án từ GeoJSON polygon (gộp nhiều polygon). null = xoá.
pub async fn set_boundary(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("project.update")?;
    check_project(project_id)?;
    let b = c.body().await?;
    c.assert_access(&u, project_id).await?;
    let now = now_iso();
    let input = b.get("geojson").cloned().unwrap_or(Value::Null);
    if input.is_null() {
        batch(
            &c.db,
            vec![
                ("UPDATE projects SET boundary_geojson = NULL, min_x = NULL, min_y = NULL, max_x = NULL, max_y = NULL, boundary_hash = NULL, updated_by = ?, updated_at = ? WHERE id = ?".into(),
                 p![&u.id, &now, project_id]),
                c.audit_stmt(Some(&u.id), "project.boundary_clear", "project", Some(project_id), json!({})),
            ],
        )
        .await?;
        return json_ok(&json!({ "boundary": null }));
    }
    // Kiểm tra từng đối tượng (phạm vi WGS84, hợp lệ) rồi gộp
    let features = read_features(&input, &["Polygon", "MultiPolygon"])?;
    let mp = crate::properties::read_polygons(&input)?;
    let g = geo::Geometry::MultiPolygon(mp);
    let gj = geom::to_geojson(&g);
    let text = gj.to_string();
    let Some(bb) = geom::bbox_of(&g) else { return bad("Hình học rỗng") };
    let pt = geom::interior_point(&g);
    batch(
        &c.db,
        vec![
            (
                "UPDATE projects SET boundary_geojson = ?, min_x = ?, min_y = ?, max_x = ?, max_y = ?, boundary_hash = ?, updated_by = ?, updated_at = ? WHERE id = ?".into(),
                p![&text, bb[0], bb[1], bb[2], bb[3], geom::boundary_hash(&text), &u.id, &now, project_id],
            ),
            // Dự án chưa có vị trí → lấy một điểm trong ranh giới để dự án hiện trên bản đồ công khai
            ("UPDATE projects SET lng = ?, lat = ? WHERE id = ? AND lng IS NULL".into(), p![pt.map(|p| p[0]), pt.map(|p| p[1]), project_id]),
            c.audit_stmt(Some(&u.id), "project.boundary_set", "project", Some(project_id), json!({ "polygons": features.len() })),
        ],
    )
    .await?;
    json_ok(&json!({ "boundary": gj }))
}

pub async fn set_layer_clip(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("project.update")?;
    check_project(project_id)?;
    let b = c.body().await?;
    c.assert_access(&u, project_id).await?;
    let margin = match b.get("marginM") {
        None | Some(Value::Null) => None,
        Some(v) => match v.as_i64() {
            Some(n) if (0..=5000).contains(&n) && v.as_f64() == Some(n as f64) => Some(n),
            _ => return bad("marginM phải là số nguyên 0–5000"),
        },
    };
    batch(
        &c.db,
        vec![
            ("UPDATE projects SET clip_margin_m = ?, updated_by = ?, updated_at = ? WHERE id = ?".into(), p![margin, &u.id, now_iso(), project_id]),
            c.audit_stmt(Some(&u.id), "project.layer_clip", "project", Some(project_id), json!({ "marginM": margin })),
        ],
    )
    .await?;
    json_ok(&json!({ "clipMarginM": margin }))
}
