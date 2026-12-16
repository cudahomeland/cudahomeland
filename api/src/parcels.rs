//! Lô đất của dự án: danh sách, GeoJSON theo khung nhìn, nhập từ GeoJSON hoặc lớp CAD, lưu trữ.
use std::collections::HashMap;

use geo::{BoundingRect, Geometry, Intersects, MultiPolygon, Point};
use serde_json::{json, Map, Value};
use worker::Response;

use crate::core::*;
use crate::geom;
use crate::p;
use crate::util::{normalize_key, parse_loose_number};

const MAX_PARCELS: usize = 20_000;
const CODE_KEYS: [&str; 11] = ["parcel_code", "ma_lo", "ma_thua", "so_lo", "so_thua", "code", "ma", "name", "ten", "text", "label"];
const BLOCK_KEYS: [&str; 5] = ["block", "khu", "phan_khu", "o_dat", "block_code"];
const AREA_KEYS: [&str; 4] = ["area_m2", "area", "dien_tich", "dien_tich_m2"];
const LANDUSE_KEYS: [&str; 5] = ["land_use", "muc_dich", "muc_dich_su_dung", "loai_dat", "chuc_nang"];
/// Thuộc tính kỹ thuật của lớp CAD, không đưa vào thuộc tính lô
const CAD_KEYS: [&str; 4] = ["layer", "type", "handle", "color"];

fn issue(row: usize, msg: impl Into<String>) -> Value {
    json!({ "row": row, "message": msg.into() })
}

/// Chữ trong bản vẽ chỉ là số đo ("250", "250m2") → không phải mã lô.
fn is_measure(t: &str) -> bool {
    let s = t.trim().to_lowercase();
    let s = s.trim_end_matches("m2").trim_end_matches("m²").trim_end_matches('m').trim();
    let mut parts = s.splitn(2, ['.', ',']);
    let a = parts.next().unwrap_or("");
    let b = parts.next();
    !a.is_empty() && a.chars().all(|c| c.is_ascii_digit()) && b.map(|b| !b.is_empty() && b.chars().all(|c| c.is_ascii_digit())).unwrap_or(true)
}

fn pick<'a>(props: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a Value> {
    for k in keys {
        if let Some((_, v)) = props.iter().find(|(key, v)| normalize_key(key) == *k && !v.is_null() && !val_str(v).trim().is_empty()) {
            return Some(v);
        }
    }
    None
}

fn val_str(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

struct Cand {
    idx: usize,
    code: String,
    block: Option<String>,
    area: Option<f64>,
    land_use: Option<String>,
    attributes: Value,
    geometry: Value,
}

fn candidate(idx: usize, geometry: Value, props: &Map<String, Value>, code: Option<&Value>, warnings: &mut Vec<Value>) -> Cand {
    let code: String = code.map(val_str).unwrap_or_default().trim().chars().take(100).collect();
    if code.is_empty() {
        warnings.push(issue(idx, "Bỏ qua vùng không có mã lô"));
    }
    let area = match pick(props, &AREA_KEYS) {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => parse_loose_number(&s.replace("m2", "").replace("m²", "").replace("M2", "")),
        _ => None,
    }
    .filter(|a| *a > 0.0 && *a < 1e9);
    let used: Vec<&str> = CODE_KEYS.iter().chain(&BLOCK_KEYS).chain(&AREA_KEYS).chain(&LANDUSE_KEYS).copied().collect();
    let attributes: Map<String, Value> = props
        .iter()
        .filter(|(k, v)| !used.contains(&normalize_key(k).as_str()) && matches!(v, Value::Null | Value::String(_) | Value::Number(_) | Value::Bool(_)))
        .take(30)
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let s = |v: Option<&Value>| v.map(val_str).map(|s| s.trim().chars().take(100).collect::<String>()).filter(|s| !s.is_empty());
    Cand { idx, code, block: s(pick(props, &BLOCK_KEYS)), land_use: s(pick(props, &LANDUSE_KEYS)), area, attributes: Value::Object(attributes), geometry }
}

fn from_geojson(input: &Value, code_field: Option<&str>, warnings: &mut Vec<Value>) -> ApiResult<Vec<Cand>> {
    let feats: Vec<Value> = match input.get("type").and_then(Value::as_str) {
        Some("FeatureCollection") => input.get("features").and_then(Value::as_array).cloned().unwrap_or_default(),
        Some("Feature") => vec![input.clone()],
        _ => return bad("Dữ liệu phải là GeoJSON FeatureCollection hoặc Feature"),
    };
    if feats.len() > MAX_PARCELS * 3 {
        return bad("File quá nhiều đối tượng");
    }
    let mut out = vec![];
    let mut other = 0;
    for (i, f) in feats.iter().enumerate() {
        let g = f.get("geometry").cloned().unwrap_or(Value::Null);
        let t = g.get("type").and_then(Value::as_str).unwrap_or("");
        if t != "Polygon" && t != "MultiPolygon" {
            other += 1;
            continue;
        }
        let props = f.get("properties").and_then(Value::as_object).cloned().unwrap_or_default();
        let code = match code_field {
            Some(k) => props.get(k),
            None => pick(&props, &CODE_KEYS),
        }
        .cloned();
        out.push(candidate(i + 1, g, &props, code.as_ref(), warnings));
    }
    if other > 0 {
        warnings.push(issue(0, format!("Bỏ qua {other} đối tượng không phải vùng (điểm, đường, chữ)")));
    }
    out.retain(|c| !c.code.is_empty());
    Ok(out)
}

/// Lô từ lớp GeoJSON của dự án (thường là lớp CAD đã căn chỉnh): mã lô từ codeField hoặc chữ (TEXT) nằm trong vùng.
async fn from_layer(c: &Ctx, project_id: &str, layer_id: &str, code_field: Option<&str>, cad: Option<Vec<String>>, warnings: &mut Vec<Value>) -> ApiResult<Vec<Cand>> {
    if first(&c.db, "SELECT id FROM map_layers WHERE id = ? AND project_id = ? AND layer_type = 'geojson' AND status <> 'archived'", &p![layer_id, project_id])
        .await?
        .is_none()
    {
        return bad("Lớp không tồn tại trong dự án hoặc không phải lớp GeoJSON");
    }
    let mut polys = query(
        &c.db,
        "SELECT geometry, properties FROM map_features WHERE layer_id = ? AND geom_type IN ('Polygon', 'MultiPolygon') ORDER BY rowid",
        &p![layer_id],
    )
    .await?;
    if let Some(cad) = &cad {
        polys.retain(|r| r.j("properties", json!({})).get("layer").and_then(Value::as_str).map(|l| cad.iter().any(|x| x == l)).unwrap_or(false));
    }
    if polys.len() > MAX_PARCELS {
        return bad(format!("Lớp có quá {MAX_PARCELS} vùng – lọc bớt layer CAD"));
    }
    let texts: Vec<(Point<f64>, String)> = if code_field.is_none() {
        query(
            &c.db,
            "SELECT min_x, min_y, trim(json_extract(properties, '$.text')) AS text FROM map_features
              WHERE layer_id = ? AND geom_type = 'Point' AND trim(coalesce(json_extract(properties, '$.text'), '')) <> ''",
            &p![layer_id],
        )
        .await?
        .iter()
        .map(|r| (Point::new(r.f("min_x"), r.f("min_y")), r.s("text")))
        .collect()
    } else {
        vec![]
    };
    let mut out = vec![];
    for (i, r) in polys.iter().enumerate() {
        let gj = r.j("geometry", Value::Null);
        let props: Map<String, Value> = r.j("properties", json!({})).as_object().cloned().unwrap_or_default();
        let code: Option<Value> = match code_field {
            Some(k) => props.get(k).cloned(),
            None => {
                let Some(g) = geom::from_geojson(&gj) else { continue };
                let rect = g.bounding_rect();
                let mut found: Vec<String> = vec![];
                for (pt, t) in &texts {
                    let inside_rect = rect.map(|b| pt.x() >= b.min().x && pt.x() <= b.max().x && pt.y() >= b.min().y && pt.y() <= b.max().y).unwrap_or(false);
                    if inside_rect && g.intersects(pt) && !is_measure(t) && !found.contains(t) {
                        found.push(t.clone());
                    }
                }
                match found.len() {
                    0 => None,
                    1 => Some(json!(found[0])),
                    n => {
                        let shown = found.iter().take(4).cloned().collect::<Vec<_>>().join(", ");
                        warnings.push(issue(i + 1, format!("Bỏ qua vùng chứa nhiều chữ ({shown}{}) – có thể là đường bao khu", if n > 4 { "…" } else { "" })));
                        continue;
                    }
                }
            }
        };
        let props: Map<String, Value> = props.into_iter().filter(|(k, _)| !CAD_KEYS.contains(&k.as_str())).collect();
        let cand = candidate(i + 1, gj, &props, code.as_ref(), warnings);
        if !cand.code.is_empty() {
            out.push(cand);
        }
    }
    Ok(out)
}

pub async fn list(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    if !is_uuid(project_id) {
        return bad("Validation failed (uuid is expected)");
    }
    c.assert_access(&u, project_id).await?;
    let rows = query(
        &c.db,
        &format!(
            "SELECT pc.id, pc.project_id, pc.parcel_code, pc.block, pc.area_m2, pc.land_use, pc.attributes, pc.updated_at,
                    (SELECT count(*) FROM properties pr WHERE pr.parcel_id = pc.id AND pr.status <> 'archived') AS n
               FROM parcels pc WHERE pc.project_id = ? AND pc.archived_at IS NULL ORDER BY pc.block IS NULL, pc.block, pc.parcel_code LIMIT {MAX_PARCELS}"
        ),
        &p![project_id],
    )
    .await?;
    let out: Vec<Value> = rows
        .iter()
        .map(|r| json!({ "id": r.s("id"), "projectId": r.s("project_id"), "parcelCode": r.s("parcel_code"), "block": r.os("block"),
                         "areaM2": onum(r.of("area_m2")), "landUse": r.os("land_use"), "attributes": r.j("attributes", json!({})),
                         "propertyCount": r.i("n"), "updatedAt": r.s("updated_at") }))
        .collect();
    json_ok(&out)
}

pub async fn geojson(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    if !is_uuid(project_id) {
        return bad("Validation failed (uuid is expected)");
    }
    c.assert_access(&u, project_id).await?;
    let b = geom::require_bbox(c.q("bbox"))?;
    const LIMIT: usize = 5000;
    let rows = query(
        &c.db,
        "SELECT pc.id, pc.parcel_code, pc.block, pc.area_m2, pc.geometry,
                (SELECT count(*) FROM properties pr WHERE pr.parcel_id = pc.id AND pr.status <> 'archived') AS n
           FROM parcels pc WHERE pc.project_id = ? AND pc.archived_at IS NULL AND pc.max_x >= ? AND pc.min_x <= ? AND pc.max_y >= ? AND pc.min_y <= ?
          LIMIT ?",
        &p![project_id, b[0], b[2], b[1], b[3], LIMIT + 1],
    )
    .await?;
    let features: Vec<Value> = rows
        .iter()
        .take(LIMIT)
        .map(|r| json!({ "type": "Feature", "id": r.s("id"), "geometry": r.j("geometry", Value::Null),
                         "properties": { "id": r.s("id"), "parcelCode": r.s("parcel_code"), "block": r.os("block"), "areaM2": onum(r.of("area_m2")), "propertyCount": r.i("n") } }))
        .collect();
    json_ok(&json!({ "type": "FeatureCollection", "truncated": rows.len() > LIMIT, "features": features }))
}

/// Hiện lô trên bản đồ công khai từ mức zoom này (khớp PARCEL_MIN_ZOOM của web)
const PUBLIC_PARCEL_MIN_ZOOM: f64 = 15.0;
const PUBLIC_PARCEL_LIMIT: usize = 8000;
/// Khoá thuộc tính số tầng của lô (nhập từ CAD/GeoJSON)
const FLOOR_KEYS: [&str; 5] = ["tang_cao", "so_tang", "floors", "tang", "bh"];

/// Lô đất của các dự án công khai trong khung nhìn (bản đồ quy hoạch chia lô).
/// Lô đã gắn sản phẩm đang công bố kèm id + trạng thái bán của sản phẩm đó.
/// Hình lô ghép thẳng từ chuỗi GeoJSON đã lưu (không phân tích lại) để giữ CPU thấp khi trả vài nghìn lô.
pub async fn public_geojson(c: &mut Ctx) -> ApiResult<Response> {
    let b = geom::require_bbox(c.q("bbox"))?;
    let zoom: f64 = c.q("zoom").and_then(|z| z.parse().ok()).unwrap_or(f64::NAN);
    if !(zoom >= PUBLIC_PARCEL_MIN_ZOOM) {
        return with_headers(Response::from_json(&json!({ "type": "FeatureCollection", "features": [], "truncated": false }))?, &[("Cache-Control", "public, max-age=60")]);
    }
    let rows = query(
        &c.db,
        "SELECT pc.id, pc.project_id, pc.parcel_code, pc.block, pc.area_m2, pc.land_use, pc.attributes, pc.geometry,
                (SELECT json_object('id', pr.id, 'saleStatus', pr.sale_status) FROM properties pr
                  WHERE pr.parcel_id = pc.id AND pr.status = 'published' AND pr.visibility = 'public'
                  ORDER BY pr.updated_at DESC LIMIT 1) AS prop
           FROM parcels pc JOIN projects p ON p.id = pc.project_id
          WHERE pc.archived_at IS NULL AND p.status = 'published' AND p.visibility = 'public'
            AND pc.max_x >= ? AND pc.min_x <= ? AND pc.max_y >= ? AND pc.min_y <= ?
          LIMIT ?",
        &p![b[0], b[2], b[1], b[3], PUBLIC_PARCEL_LIMIT + 1],
    )
    .await?;
    let mut out = String::with_capacity(rows.len() * 600 + 64);
    out.push_str("{\"type\":\"FeatureCollection\",\"truncated\":");
    out.push_str(if rows.len() > PUBLIC_PARCEL_LIMIT { "true" } else { "false" });
    out.push_str(",\"features\":[");
    for (i, r) in rows.iter().take(PUBLIC_PARCEL_LIMIT).enumerate() {
        let geometry = r.s("geometry");
        if !geometry.starts_with('{') {
            continue;
        }
        let attrs = r.j("attributes", json!({}));
        let floors = attrs
            .as_object()
            .and_then(|m| FLOOR_KEYS.iter().find_map(|k| m.iter().find(|(key, _)| normalize_key(key) == *k).map(|(_, v)| v)))
            .and_then(|v| match v { Value::Number(n) => n.as_f64(), Value::String(s) => parse_loose_number(s), _ => None })
            .filter(|f| *f > 0.0 && *f < 200.0);
        let prop = r.j("prop", Value::Null);
        let props = json!({
            "id": r.s("id"), "projectId": r.s("project_id"), "parcelCode": r.s("parcel_code"), "block": r.os("block"),
            "areaM2": onum(r.of("area_m2")), "landUse": r.os("land_use"), "floors": onum(floors),
            "propertyId": prop.get("id").cloned().unwrap_or(Value::Null), "saleStatus": prop.get("saleStatus").cloned().unwrap_or(Value::Null),
        });
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"type\":\"Feature\",\"geometry\":");
        out.push_str(&geometry);
        out.push_str(",\"properties\":");
        out.push_str(&props.to_string());
        out.push('}');
    }
    out.push_str("]}");
    let mut resp = Response::ok(out)?;
    resp.headers_mut().set("Content-Type", "application/json; charset=utf-8")?;
    with_headers(resp, &[("Cache-Control", "public, max-age=60")])
}

/// Lưu trữ lô (chỉ khi không còn sản phẩm nào gắn với lô).
pub async fn archive(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    if !is_uuid(id) {
        return bad("Validation failed (uuid is expected)");
    }
    let Some(p) = first(&c.db, "SELECT project_id, parcel_code FROM parcels WHERE id = ? AND archived_at IS NULL", &p![id]).await? else {
        return not_found("Không tìm thấy lô");
    };
    if c.assert_access(&u, &p.s("project_id")).await.is_err() {
        return not_found("Không tìm thấy lô");
    }
    let n = first(&c.db, "SELECT count(*) AS n FROM properties WHERE parcel_id = ? AND status <> 'archived'", &p![id]).await?.map(|r| r.i("n")).unwrap_or(0);
    if n > 0 {
        return conflict(format!("Lô còn {n} sản phẩm gắn kèm – gỡ hoặc lưu trữ sản phẩm trước"));
    }
    let now = now_iso();
    batch(
        &c.db,
        vec![
            ("UPDATE parcels SET archived_at = ?, updated_by = ?, updated_at = ? WHERE id = ?".into(), p![&now, &u.id, &now, id]),
            c.audit_stmt(Some(&u.id), "parcel.archive", "project", Some(&p.s("project_id")), json!({ "parcelId": id, "code": p.s("parcel_code") })),
        ],
    )
    .await?;
    json_ok(&json!({ "ok": true }))
}

/// Nhập/cập nhật lô theo mã. Chạy thử (dryRun): chỉ tính toán, không ghi.
pub async fn import(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    if !is_uuid(project_id) {
        return bad("Validation failed (uuid is expected)");
    }
    let b = c.body().await?;
    c.assert_access(&u, project_id).await?;
    let gj = b.get("geojson").filter(|v| !v.is_null());
    let layer_id = b.get("layerId").and_then(Value::as_str).filter(|s| !s.is_empty());
    if gj.is_some() == layer_id.is_some() {
        return bad("Chọn một nguồn: file GeoJSON hoặc lớp bản đồ");
    }
    if layer_id.map(|l| !is_uuid(l)).unwrap_or(false) {
        return bad("layerId không hợp lệ");
    }
    let code_field = b.get("codeField").and_then(Value::as_str).filter(|s| !s.is_empty()).map(|s| s.chars().take(100).collect::<String>());
    let cad: Option<Vec<String>> = b.get("cadLayers").and_then(Value::as_array).filter(|a| !a.is_empty()).map(|a| a.iter().take(200).filter_map(|x| x.as_str().map(String::from)).collect());
    let dry_run = b.get("dryRun").and_then(Value::as_bool).unwrap_or(false);

    let mut warnings: Vec<Value> = vec![];
    let mut errors: Vec<Value> = vec![];
    let cands = match layer_id {
        Some(l) => from_layer(c, project_id, l, code_field.as_deref(), cad.clone(), &mut warnings).await?,
        None => from_geojson(gj.unwrap(), code_field.as_deref(), &mut warnings)?,
    };
    if cands.len() > MAX_PARCELS {
        return bad(format!("Tối đa {MAX_PARCELS} lô mỗi lần nhập"));
    }
    let mut seen: HashMap<String, usize> = HashMap::new();
    for cd in &cands {
        let k = cd.code.to_lowercase();
        if let Some(prev) = seen.get(&k) {
            errors.push(issue(cd.idx, format!("Mã lô \"{}\" trùng với đối tượng #{prev}", cd.code)));
        } else {
            seen.insert(k, cd.idx);
        }
    }
    let total = cands.len();
    let result = |created: usize, updated: usize, unchanged: usize, preview: Vec<Value>, errors: &Vec<Value>, warnings: &Vec<Value>| {
        json!({ "dryRun": dry_run, "total": total, "created": created, "updated": updated, "unchanged": unchanged,
                "errors": errors, "warnings": warnings, "preview": preview })
    };
    if cands.is_empty() {
        errors.push(issue(0, "Không tìm thấy vùng (polygon) nào có mã lô"));
        return json_ok(&result(0, 0, 0, vec![], &errors, &warnings));
    }

    // Chuẩn hoá hình: MultiPolygon, toạ độ WGS84
    struct Prepared {
        cand: Cand,
        geom: MultiPolygon<f64>,
        gj: String,
        bbox: geom::BBox,
        area: f64,
    }
    let mut prepared: Vec<Prepared> = vec![];
    for cd in cands {
        let g = geom::from_geojson(&cd.geometry).and_then(geom::to_multipolygon).filter(|m| !m.0.is_empty());
        let Some(mp) = g else {
            warnings.push(issue(cd.idx, format!("Lô \"{}\": hình không hợp lệ/rỗng – bỏ qua", cd.code)));
            continue;
        };
        let gg = Geometry::MultiPolygon(mp.clone());
        match geom::validity_error(&gg) {
            Some(e) if e.contains("WGS84") => {
                errors.push(issue(cd.idx, format!("Lô \"{}\": toạ độ ngoài phạm vi WGS84 (VN-2000/mét cần căn chỉnh trước)", cd.code)));
                continue;
            }
            Some(_) => {
                warnings.push(issue(cd.idx, format!("Lô \"{}\": hình không hợp lệ/rỗng – bỏ qua", cd.code)));
                continue;
            }
            None => {}
        }
        let area = cd.area.unwrap_or_else(|| (geom::area_m2(&gg) * 10.0).round() / 10.0);
        prepared.push(Prepared { gj: geom::to_geojson(&gg).to_string(), bbox: geom::bbox_of(&gg).unwrap_or([0.0; 4]), area, geom: mp, cand: cd });
    }

    let existing: HashMap<String, Value> = query(
        &c.db,
        "SELECT id, parcel_code, block, area_m2, land_use, attributes, geometry, archived_at FROM parcels WHERE project_id = ?",
        &p![project_id],
    )
    .await?
    .into_iter()
    .map(|r| (r.s("parcel_code").to_lowercase(), r))
    .collect();

    let (mut created, mut updated, mut unchanged) = (0, 0, 0);
    let mut preview = vec![];
    let mut stmts: Vec<(String, Vec<P>)> = vec![];
    let mut changed_parcels: Vec<(String, MultiPolygon<f64>)> = vec![];
    let now = now_iso();
    prepared.sort_by_key(|p| p.cand.idx);
    for pr in &prepared {
        let cd = &pr.cand;
        let ex = existing.get(&cd.code.to_lowercase());
        if preview.len() < 20 {
            preview.push(json!({ "line": cd.idx, "action": if ex.is_some() { "update" } else { "create" }, "parcelCode": cd.code,
                                 "block": cd.block, "areaM2": num(pr.area), "landUse": cd.land_use }));
        }
        let b = pr.bbox;
        match ex {
            None => {
                created += 1;
                stmts.push((
                    "INSERT INTO parcels (id, project_id, parcel_code, block, area_m2, land_use, attributes, geometry, min_x, min_y, max_x, max_y,
                       created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
                        .into(),
                    p![new_id(), project_id, &cd.code, cd.block.clone(), pr.area, cd.land_use.clone(), cd.attributes.to_string(), &pr.gj,
                       b[0], b[1], b[2], b[3], &u.id, &u.id, &now, &now],
                ));
            }
            Some(e) => {
                let same = e.os("archived_at").is_none()
                    && e.j("geometry", Value::Null) == serde_json::from_str::<Value>(&pr.gj).unwrap_or(Value::Null)
                    && e.os("block") == cd.block
                    && e.of("area_m2").map(|a| (a - pr.area).abs() < 1e-9).unwrap_or(false)
                    && e.os("land_use") == cd.land_use
                    && e.j("attributes", json!({})) == cd.attributes;
                if same {
                    unchanged += 1;
                    continue;
                }
                updated += 1;
                stmts.push((
                    "UPDATE parcels SET block = ?, area_m2 = ?, land_use = ?, attributes = ?, geometry = ?, min_x = ?, min_y = ?, max_x = ?, max_y = ?,
                       archived_at = NULL, updated_by = ?, updated_at = ? WHERE id = ?"
                        .into(),
                    p![cd.block.clone(), pr.area, cd.land_use.clone(), cd.attributes.to_string(), &pr.gj, b[0], b[1], b[2], b[3], &u.id, &now, e.s("id")],
                ));
                changed_parcels.push((e.s("id"), pr.geom.clone()));
            }
        }
    }
    let res = result(created, updated, unchanged, preview, &errors, &warnings);
    if dry_run || !errors.is_empty() {
        return json_ok(&res);
    }

    // Lô đổi hình: đưa điểm của sản phẩm gắn kèm vào trong lô mới
    for chunk in changed_parcels.chunks(90) {
        let ids: Vec<P> = chunk.iter().map(|(id, _)| P::from(id)).collect();
        let props = query(&c.db, &format!("SELECT id, parcel_id, lng, lat FROM properties WHERE parcel_id IN ({})", placeholders(ids.len())), &ids).await?;
        for pr in props {
            let Some((_, mp)) = chunk.iter().find(|(id, _)| *id == pr.s("parcel_id")) else { continue };
            if !geom::contains_point(mp, pr.f("lng"), pr.f("lat")) {
                if let Some(pt) = geom::interior_point(&Geometry::MultiPolygon(mp.clone())) {
                    stmts.push(("UPDATE properties SET lng = ?, lat = ?, updated_at = ? WHERE id = ?".into(), p![pt[0], pt[1], &now, pr.s("id")]));
                }
            }
        }
    }
    let source = match layer_id {
        Some(l) => json!({ "layerId": l, "codeField": code_field.clone().unwrap_or_else(|| "text".into()), "cadLayers": cad }),
        None => json!("geojson"),
    };
    stmts.push(c.audit_stmt(Some(&u.id), "parcel.import", "project", Some(project_id),
        json!({ "source": source, "created": created, "updated": updated, "unchanged": unchanged })));
    batch(&c.db, stmts).await?;
    json_ok(&res)
}
