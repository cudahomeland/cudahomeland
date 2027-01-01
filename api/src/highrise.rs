//! Cao tầng: tòa chung cư (khối 3D theo số tầng), căn hộ theo tầng × trục, ảnh mặt bằng tầng / layout căn.
//! Công khai: GET /highrise (các tòa đã đăng), GET /highrise/buildings/:id (căn + ảnh), GET /highrise-images/:id.
//! Quản trị: tạo/sửa/xoá tòa (property.publish / property.delete), nhập bảng căn (dòng đọc từ Excel/CSV ở trình duyệt),
//! sửa từng căn (Kinh doanh – property.status – đổi trạng thái bán), ảnh mặt bằng/layout.
//! Kinh doanh (property.manage) tự đăng căn: Nháp → Gửi duyệt → quản trị (property.publish) Duyệt / Trả lại.
//! Chỉ căn đã duyệt (status = published) hiện ngoài trang; Kinh doanh chỉ sửa/xoá căn do mình đăng.
use serde_json::{json, Map, Value};
use worker::Response;

use crate::auth::{has_permission, AuthUser};
use crate::core::*;
use crate::geom::parse_geometry;
use crate::p;
use crate::properties::avatar_url;
use crate::storage::{self, Magic, Serve};
use crate::util::{clean_text, match_enum, parse_loose_number, parse_price_vnd, parse_yes_no};

const MAX_IMAGE_MB: f64 = 15.0;
const MAX_UNITS_PER_IMPORT: usize = 3000;
const MAX_IMAGES_PER_BUILDING: i64 = 80;
const PUBLIC_PROJECT: &str = "p.status = 'published' AND p.visibility = 'public'";

type EnumItems = &'static [(&'static str, &'static str, &'static [&'static str])];
pub const SALE_STATUS: EnumItems = &[
    ("upcoming", "Sắp mở bán", &["chua mo ban", "chua_mo_ban"]),
    ("available", "Đang mở bán", &["con hang", "con_hang", "dang ban", "mo ban", "con"]),
    ("reserved", "Đã giữ chỗ", &["giu cho", "lock", "khoa"]),
    ("deposited", "Đã đặt cọc", &["dat coc", "coc"]),
    ("sold", "Đã bán", &["ban roi", "het"]),
    ("rented", "Đã cho thuê", &[]),
    ("unavailable", "Tạm ngừng", &["ngung ban", "tam dung"]),
];

const B_COLS: &str = "b.id, b.project_id, p.name AS project_name, b.code, b.name, b.block, b.floors, b.podium_floors, b.floor_height,
  b.footprint, b.description, b.status, b.sort_order, b.updated_at,
  (SELECT count(*) FROM hr_units u WHERE u.building_id = b.id AND u.status = 'published') AS unit_count,
  (SELECT count(*) FROM hr_units u WHERE u.building_id = b.id AND u.status = 'published' AND u.sale_status = 'available') AS available_count,
  (SELECT min(u.price) FROM hr_units u WHERE u.building_id = b.id AND u.status = 'published' AND u.sale_status = 'available' AND u.price_public = 1 AND u.price > 0) AS price_from,
  (SELECT count(*) FROM hr_units u WHERE u.building_id = b.id AND u.status = 'review') AS review_count";
const B_FROM: &str = "hr_buildings b JOIN projects p ON p.id = b.project_id";
const B_ORDER: &str = "ORDER BY p.sort_order IS NULL, p.sort_order, p.name, b.sort_order IS NULL, b.sort_order, b.code";

const U_COLS: &str = "u.id, u.floor, u.axis, u.code, u.unit_type, u.area_net, u.area_gross, u.direction, u.view, u.price, u.price_public,
  u.sale_status, u.note, u.updated_at, u.status, u.created_by, u.review_note";
pub const UNIT_WORKFLOW: [&str; 4] = ["draft", "review", "published", "rejected"];
/// Người đăng căn (Kinh doanh) – hiện tên + SĐT ngoài trang để khách gọi thẳng.
const U_AGENT: &str = "LEFT JOIN users cu ON cu.id = u.created_by AND cu.is_active = 1 AND cu.role <> 'CUSTOMER'";
const I_COLS: &str = "i.id, i.kind, i.title, i.floor_from, i.floor_to, i.axes, i.width, i.height, i.sort_order, i.placement, i.axis_points, i.model3d";

fn building_json(r: &Value) -> Value {
    json!({
        "id": r.s("id"), "projectId": r.s("project_id"), "projectName": r.s("project_name"), "code": r.s("code"), "name": r.s("name"),
        "block": r.os("block"), "floors": r.i("floors"), "podiumFloors": r.i("podium_floors"), "floorHeight": num(r.f("floor_height")),
        "footprint": r.j("footprint", Value::Null), "description": r.os("description"), "status": r.s("status"), "sortOrder": r.oi("sort_order"),
        "unitCount": r.i("unit_count"), "availableCount": r.i("available_count"), "priceFrom": onum(r.of("price_from")),
        "reviewCount": r.i("review_count"),
        "updatedAt": r.s("updated_at"),
    })
}

fn unit_json(r: &Value, admin: bool) -> Value {
    let public_price = r.b("price_public");
    let mut v = json!({
        "id": r.s("id"), "floor": r.i("floor"), "axis": r.s("axis"), "code": r.s("code"), "unitType": r.os("unit_type"),
        "areaNet": onum(r.of("area_net")), "areaGross": onum(r.of("area_gross")), "direction": r.os("direction"), "view": r.os("view"),
        "price": if admin || public_price { onum(r.of("price")) } else { Value::Null }, "pricePublic": public_price,
        "saleStatus": r.s("sale_status"),
        "agent": r.os("agent_name").map(|n| json!({ "name": n, "phone": r.os("agent_phone"), "avatarUrl": avatar_url(&r.s("agent_id"), r.os("agent_avatar")) })).unwrap_or(Value::Null),
    });
    if admin {
        v["note"] = json!(r.os("note"));
        v["updatedAt"] = json!(r.s("updated_at"));
        v["status"] = json!(r.os("status").unwrap_or_else(|| "published".into()));
        v["createdBy"] = json!(r.os("created_by"));
        v["reviewNote"] = json!(r.os("review_note"));
    }
    v
}

pub fn image_url(id: &str, thumb: bool) -> String {
    format!("/api/v1/highrise-images/{id}{}", if thumb { "?size=thumb" } else { "" })
}
fn image_key(building: &str, id: &str, thumb: bool) -> String {
    format!("highrise/{building}/{id}{}", if thumb { "-thumb" } else { "" })
}

fn image_json(r: &Value) -> Value {
    let axes: Vec<String> = r.os("axes").map(|a| a.split(',').map(str::to_string).filter(|s| !s.is_empty()).collect()).unwrap_or_default();
    json!({
        "id": r.s("id"), "kind": r.s("kind"), "title": r.os("title"), "floorFrom": r.oi("floor_from"), "floorTo": r.oi("floor_to"),
        "axes": axes, "width": r.oi("width"), "height": r.oi("height"), "sortOrder": r.i("sort_order"),
        "url": image_url(&r.s("id"), false), "thumbUrl": image_url(&r.s("id"), true),
        "placement": r.j("placement", Value::Null),
        "axisPoints": r.j("axis_points", Value::Null),
        "model3d": r.j("model3d", Value::Null),
    })
}

async fn units_and_images(c: &Ctx, id: &str, admin: bool) -> ApiResult<(Vec<Value>, Vec<Value>)> {
    let only_published = if admin { "" } else { " AND u.status = 'published'" };
    let units = query(
        &c.db,
        &format!("SELECT {U_COLS}, cu.id AS agent_id, cu.full_name AS agent_name, cu.phone AS agent_phone, cu.avatar_updated_at AS agent_avatar FROM hr_units u {U_AGENT} WHERE u.building_id = ?{only_published} ORDER BY u.floor DESC, u.axis"),
        &p![id],
    )
    .await?;
    let images = query(
        &c.db,
        &format!("SELECT {I_COLS} FROM hr_images i WHERE i.building_id = ? ORDER BY i.kind, i.sort_order, i.floor_from, i.created_at"),
        &p![id],
    )
    .await?;
    Ok((units.iter().map(|u| unit_json(u, admin)).collect(), images.iter().map(image_json).collect()))
}

// ================================================================ Công khai

/// Các tòa đã đăng của dự án công khai (kèm ranh khối nhà để dựng 3D).
pub async fn list_public(c: &mut Ctx) -> ApiResult<Response> {
    let rows = query(&c.db, &format!("SELECT {B_COLS} FROM {B_FROM} WHERE b.status = 'published' AND {PUBLIC_PROJECT} {B_ORDER}"), &[]).await?;
    let mut projects: Vec<Value> = vec![];
    for r in &rows {
        if !projects.iter().any(|p| p["id"] == json!(r.s("project_id"))) {
            projects.push(json!({ "id": r.s("project_id"), "name": r.s("project_name") }));
        }
    }
    let out = with_headers(Response::from_json(&json!({ "projects": projects, "buildings": rows.iter().map(building_json).collect::<Vec<_>>() }))?, &[(
        "Cache-Control",
        "public, max-age=30",
    )])?;
    Ok(out)
}

pub async fn detail_public(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy tòa nhà");
    }
    let Some(r) = first(&c.db, &format!("SELECT {B_COLS} FROM {B_FROM} WHERE b.id = ? AND b.status = 'published' AND {PUBLIC_PROJECT}"), &p![id]).await?
    else {
        return not_found("Không tìm thấy tòa nhà");
    };
    let (units, images) = units_and_images(c, id, false).await?;
    let mut b = building_json(&r);
    b["units"] = json!(units);
    b["images"] = json!(images);
    with_headers(Response::from_json(&b)?, &[("Cache-Control", "public, max-age=30")])
}

pub async fn image(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy ảnh");
    }
    let Some(r) = first(
        &c.db,
        &format!(
            "SELECT i.building_id, b.project_id, (b.status = 'published' AND {PUBLIC_PROJECT}) AS is_public
               FROM hr_images i JOIN hr_buildings b ON b.id = i.building_id JOIN projects p ON p.id = b.project_id WHERE i.id = ?"
        ),
        &p![id],
    )
    .await?
    else {
        return not_found("Không tìm thấy ảnh");
    };
    let is_public = r.b("is_public");
    if !is_public {
        let Some(u) = c.user.clone().filter(|u| has_permission(&u.role, "project.read")) else { return not_found("Không tìm thấy ảnh") };
        if c.assert_access(&u, &r.s("project_id")).await.is_err() {
            return not_found("Không tìm thấy ảnh");
        }
    }
    let key = image_key(&r.s("building_id"), id, c.q("size") == Some("thumb"));
    storage::serve(
        c,
        Serve { key: &key, mime: "", cache: if is_public { "public, max-age=86400" } else { "private, no-store" }, download_name: None, inline: false },
        "Không tìm thấy ảnh",
    )
    .await
}

// ================================================================ Quản trị: tòa nhà

async fn load_building(c: &Ctx, u: &AuthUser, id: &str) -> ApiResult<Value> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy tòa nhà");
    }
    let Some(r) = first(&c.db, &format!("SELECT {B_COLS} FROM {B_FROM} WHERE b.id = ?"), &p![id]).await? else {
        return not_found("Không tìm thấy tòa nhà");
    };
    if c.assert_access(u, &r.s("project_id")).await.is_err() {
        return not_found("Không tìm thấy tòa nhà");
    }
    Ok(r)
}

pub async fn admin_list(c: &mut Ctx) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    let mut w = vec!["p.status <> 'archived'".to_string()];
    let mut params: Vec<P> = vec![];
    if let Some(pid) = c.q("projectId").filter(|s| !s.is_empty()) {
        w.push("b.project_id = ?".into());
        params.push(pid.into());
    }
    if let Some(s) = c.scope(&u).await? {
        if s.is_empty() {
            return json_ok(&json!([]));
        }
        w.push(format!("b.project_id IN ({})", placeholders(s.len())));
        params.extend(s.iter().map(P::from));
    }
    let rows = query(&c.db, &format!("SELECT {B_COLS} FROM {B_FROM} WHERE {} {B_ORDER}", w.join(" AND ")), &params).await?;
    json_ok(&rows.iter().map(building_json).collect::<Vec<_>>())
}

pub async fn admin_get(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    let r = load_building(c, &u, id).await?;
    let (units, images) = units_and_images(c, id, true).await?;
    let mut b = building_json(&r);
    b["units"] = json!(units);
    b["images"] = json!(images);
    json_ok(&b)
}

/// Đọc các trường tòa nhà từ body (tạo mới: bắt buộc code, name, floors).
fn building_fields(b: &Value, creating: bool) -> ApiResult<Vec<(&'static str, P)>> {
    let mut out: Vec<(&'static str, P)> = vec![];
    let text = |k: &str, max: usize, required: bool| -> ApiResult<Option<P>> {
        match b.get(k) {
            None if required => bad(format!("Thiếu {k}")),
            None => Ok(None),
            Some(Value::Null) if required => bad(format!("Thiếu {k}")),
            Some(Value::Null) => Ok(Some(P::N)),
            Some(Value::String(s)) => {
                let t = clean_text(s);
                if t.is_empty() {
                    if required {
                        return bad(format!("Thiếu {k}"));
                    }
                    return Ok(Some(P::N));
                }
                if t.chars().count() > max {
                    return bad(format!("{k} quá dài (tối đa {max} ký tự)"));
                }
                Ok(Some(t.into()))
            }
            _ => bad(format!("{k} phải là chuỗi")),
        }
    };
    if let Some(v) = text("code", 40, creating)? {
        out.push(("code", v));
    }
    if let Some(v) = text("name", 120, creating)? {
        out.push(("name", v));
    }
    if let Some(v) = text("block", 60, false)? {
        out.push(("block", v));
    }
    if let Some(v) = b.get("description") {
        match v {
            Value::Null => out.push(("description", P::N)),
            Value::String(s) if s.chars().count() <= 5000 => out.push(("description", if s.trim().is_empty() { P::N } else { s.trim().into() })),
            _ => return bad("Mô tả tối đa 5000 ký tự"),
        }
    }
    let int = |k: &str, lo: i64, hi: i64, label: &str| -> ApiResult<Option<P>> {
        match b.get(k) {
            None | Some(Value::Null) => Ok(None),
            Some(v) => match v.as_f64() {
                Some(n) if n.fract() == 0.0 && (lo as f64..=hi as f64).contains(&n) => Ok(Some((n as i64).into())),
                _ => bad(format!("{label} phải là số nguyên {lo}–{hi}")),
            },
        }
    };
    match int("floors", 1, 120, "Số tầng")? {
        Some(v) => out.push(("floors", v)),
        None if creating => return bad("Thiếu số tầng"),
        None => {}
    }
    if let Some(v) = int("podiumFloors", 0, 20, "Số tầng đế")? {
        out.push(("podium_floors", v));
    }
    if b.get("sortOrder").is_some() {
        out.push(("sort_order", int("sortOrder", 1, 9999, "Thứ tự")?.unwrap_or(P::N)));
    }
    if let Some(v) = b.get("floorHeight").filter(|v| !v.is_null()) {
        match v.as_f64() {
            Some(n) if (2.0..=10.0).contains(&n) => out.push(("floor_height", n.into())),
            _ => return bad("Chiều cao tầng phải từ 2 đến 10 m"),
        }
    }
    if let Some(v) = b.get("status") {
        match v.as_str() {
            Some(s @ ("draft" | "published")) => out.push(("status", s.into())),
            _ => return bad("Trạng thái không hợp lệ"),
        }
    }
    if let Some(v) = b.get("footprint") {
        if v.is_null() {
            for k in ["footprint", "min_x", "min_y", "max_x", "max_y"] {
                out.push((k, P::N));
            }
        } else {
            let (g, bb) = parse_geometry(v)?;
            if !matches!(g, geo::Geometry::Polygon(_) | geo::Geometry::MultiPolygon(_)) {
                return bad("Ranh tòa nhà phải là vùng (Polygon)");
            }
            out.push(("footprint", crate::geom::to_geojson(&g).to_string().into()));
            out.push(("min_x", bb[0].into()));
            out.push(("min_y", bb[1].into()));
            out.push(("max_x", bb[2].into()));
            out.push(("max_y", bb[3].into()));
        }
    }
    Ok(out)
}

fn map_unique(e: ApiError) -> ApiError {
    match e {
        ApiError::Conflict(_) => ApiError::Conflict("Mã tòa đã có trong dự án này".into()),
        other => other,
    }
}

pub async fn create(c: &mut Ctx) -> ApiResult<Response> {
    let u = c.require("property.publish")?;
    let b = c.body().await?;
    let project_id = req_str(&b, "projectId")?.to_lowercase();
    if !is_uuid(&project_id) {
        return bad("Dự án không hợp lệ");
    }
    c.assert_access(&u, &project_id).await?;
    if first(&c.db, "SELECT 1 AS x FROM projects WHERE id = ? AND status <> 'archived'", &p![&project_id]).await?.is_none() {
        return not_found("Không tìm thấy dự án");
    }
    let fields = building_fields(&b, true)?;
    let id = new_id();
    let now = now_iso();
    let mut cols = vec!["id", "project_id", "created_by", "updated_by", "created_at", "updated_at"];
    let mut params = p![&id, &project_id, &u.id, &u.id, &now, &now];
    for (k, v) in fields {
        cols.push(k);
        params.push(v);
    }
    let sql = format!("INSERT INTO hr_buildings ({}) VALUES ({})", cols.join(", "), placeholders(cols.len()));
    batch(&c.db, vec![(sql, params), c.audit_stmt(Some(&u.id), "highrise.create", "project", Some(&project_id), json!({ "buildingId": id }))])
        .await
        .map_err(map_unique)?;
    let r = load_building(c, &u, &id).await?;
    json_status(&building_json(&r), 201)
}

pub async fn update(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("property.publish")?;
    let row = load_building(c, &u, id).await?;
    let b = c.body().await?;
    let fields = building_fields(&b, false)?;
    if fields.is_empty() {
        return json_ok(&building_json(&row));
    }
    // Giảm số tầng: không được để căn hộ nằm trên tầng không còn tồn tại
    if let Some((_, P::F(n))) = fields.iter().find(|(k, _)| *k == "floors") {
        let top = first(&c.db, "SELECT max(floor) AS m FROM hr_units WHERE building_id = ?", &p![id]).await?.and_then(|r| r.oi("m"));
        if let Some(t) = top.filter(|t| *t as f64 > *n) {
            return bad(format!("Đang có căn hộ ở tầng {t} – xoá các căn đó trước khi giảm số tầng"));
        }
    }
    let keys: Vec<String> = fields.iter().map(|(k, _)| k.to_string()).collect();
    let mut sets: Vec<String> = fields.iter().map(|(k, _)| format!("{k} = ?")).collect();
    sets.push("updated_by = ?".into());
    sets.push("updated_at = ?".into());
    let mut params: Vec<P> = fields.into_iter().map(|(_, v)| v).collect();
    params.extend(p![&u.id, now_iso(), id]);
    batch(
        &c.db,
        vec![
            (format!("UPDATE hr_buildings SET {} WHERE id = ?", sets.join(", ")), params),
            c.audit_stmt(Some(&u.id), "highrise.update", "project", Some(&row.s("project_id")), json!({ "buildingId": id, "fields": keys })),
        ],
    )
    .await
    .map_err(map_unique)?;
    json_ok(&building_json(&load_building(c, &u, id).await?))
}

pub async fn delete(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("property.delete")?;
    let row = load_building(c, &u, id).await?;
    batch(
        &c.db,
        vec![
            ("DELETE FROM hr_units WHERE building_id = ?".into(), p![id]),
            ("DELETE FROM hr_images WHERE building_id = ?".into(), p![id]),
            ("DELETE FROM hr_buildings WHERE id = ?".into(), p![id]),
            c.audit_stmt(
                Some(&u.id),
                "highrise.delete",
                "project",
                Some(&row.s("project_id")),
                json!({ "buildingId": id, "code": row.s("code"), "name": row.s("name"), "units": row.i("unit_count") }),
            ),
        ],
    )
    .await?;
    let _ = storage::delete_prefix(&c.bucket, &format!("highrise/{id}/")).await;
    json_ok(&json!({ "ok": true }))
}

// ================================================================ Quản trị: căn hộ

/// Trục căn: "1" → "01" để sắp xếp đúng; giữ chữ cái ("5a" → "05A").
pub fn norm_axis(raw: &str) -> Option<String> {
    let t: String = raw.trim().to_uppercase().chars().filter(|c| !c.is_whitespace()).collect();
    if t.is_empty() || t.chars().count() > 10 || !t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.') {
        return None;
    }
    let digits: String = t.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.len() == 1 {
        return Some(format!("0{t}"));
    }
    Some(t)
}

fn cell(row: &Value, k: &str) -> String {
    match row.get(k) {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => if *b { "có".into() } else { "không".into() },
        _ => String::new(),
    }
}

struct UnitRow {
    floor: i64,
    axis: String,
    code: Option<String>,
    fields: Vec<(&'static str, P)>,
}

/// Một dòng của bảng căn (giá trị dạng chữ như trong Excel). Ô trống = giữ nguyên khi cập nhật.
fn parse_unit_row(row: &Value, max_floor: i64) -> Result<UnitRow, String> {
    let floor_raw = cell(row, "floor");
    let floor = parse_loose_number(floor_raw.trim_start_matches(|c: char| c == 'T' || c == 't'))
        .filter(|n| n.fract() == 0.0)
        .map(|n| n as i64)
        .ok_or_else(|| format!("Tầng \"{floor_raw}\" không hợp lệ"))?;
    if floor < 1 || floor > max_floor {
        return Err(format!("Tầng {floor} ngoài phạm vi 1–{max_floor} của tòa"));
    }
    let axis_raw = cell(row, "axis");
    let axis = norm_axis(&axis_raw).ok_or_else(|| format!("Trục \"{axis_raw}\" không hợp lệ"))?;
    let code = Some(clean_text(&cell(row, "code"))).filter(|s| !s.is_empty());
    if code.as_ref().is_some_and(|s| s.chars().count() > 40) {
        return Err("Mã căn tối đa 40 ký tự".into());
    }
    let mut f: Vec<(&'static str, P)> = vec![];
    for (k, col, max) in [("unitType", "unit_type", 30), ("direction", "direction", 60), ("view", "view", 120), ("note", "note", 500)] {
        let v = clean_text(&cell(row, k));
        if !v.is_empty() {
            if v.chars().count() > max {
                return Err(format!("{k} quá dài (tối đa {max} ký tự)"));
            }
            f.push((col, v.into()));
        }
    }
    for (k, col, label) in [("areaNet", "area_net", "DT thông thủy"), ("areaGross", "area_gross", "DT tim tường")] {
        let raw = cell(row, k);
        let raw = raw.trim_end_matches("m²").trim_end_matches("m2").trim();
        if !raw.is_empty() {
            match parse_loose_number(raw) {
                Some(n) if n > 0.0 && n < 10_000.0 => f.push((col, n.into())),
                _ => return Err(format!("{label} \"{raw}\" không hợp lệ")),
            }
        }
    }
    let price_raw = cell(row, "price");
    match parse_price_vnd(&price_raw) {
        Ok(Some(n)) if n >= 0.0 && n < 1e13 => f.push(("price", n.into())),
        Ok(None) => {}
        _ => return Err(format!("Giá \"{price_raw}\" không hợp lệ (VD: 3,47 tỷ hoặc 3470000000)")),
    }
    let pp = cell(row, "pricePublic");
    match parse_yes_no(&pp) {
        Some(Some(b)) => f.push(("price_public", b.into())),
        Some(None) => {}
        None => return Err(format!("Hiện giá \"{pp}\" không hợp lệ (Có/Không)")),
    }
    let st = cell(row, "saleStatus");
    if !st.is_empty() {
        match match_enum(&st, SALE_STATUS) {
            Some(s) => f.push(("sale_status", s.into())),
            None => return Err(format!("Trạng thái \"{st}\" không hợp lệ")),
        }
    }
    Ok(UnitRow { floor, axis, code, fields: f })
}

/// Mã căn tự sinh: mã tòa + tầng + trục, VD "B1.2 CHC01" tầng 9 trục 07 → "B1.2 CHC01 907".
fn default_code(building_code: &str, floor: i64, axis: &str) -> String {
    format!("{building_code} {floor}{axis}")
}

/// Thông tin căn lấy theo trục (cùng trục ở tầng gần nhất): loại căn, diện tích, hướng, view.
const AXIS_FIELDS: [&str; 5] = ["unit_type", "area_net", "area_gross", "direction", "view"];

/// Nhập bảng căn: { rows: [{floor, axis, code, unitType, areaNet, areaGross, direction, view, price, pricePublic, saleStatus, note}],
/// replace?: bool }. Căn đã có (cùng tầng + trục) được cập nhật, căn mới được thêm; replace = xoá căn không có trong file.
pub async fn import_units(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("property.publish")?;
    let b_row = load_building(c, &u, id).await?;
    let body = c.body().await?;
    let Some(rows) = body.get("rows").and_then(Value::as_array) else { return bad("Thiếu danh sách căn (rows)") };
    if rows.is_empty() {
        return bad("File không có dòng căn hộ nào");
    }
    if rows.len() > MAX_UNITS_PER_IMPORT {
        return bad(format!("Tối đa {MAX_UNITS_PER_IMPORT} căn mỗi lần nhập"));
    }
    let replace = body.get("replace").and_then(Value::as_bool).unwrap_or(false);
    let max_floor = b_row.i("floors");
    let bcode = b_row.s("code");

    let existing = query(&c.db, "SELECT id, floor, axis, code FROM hr_units WHERE building_id = ?", &p![id]).await?;
    let mut errors: Vec<Value> = vec![];
    let mut seen: std::collections::HashMap<(i64, String), usize> = Default::default();
    let mut codes: std::collections::HashMap<String, usize> = Default::default();
    let mut parsed: Vec<(usize, UnitRow)> = vec![];
    for (i, r) in rows.iter().enumerate() {
        let line = r.get("line").and_then(Value::as_i64).unwrap_or(i as i64 + 2);
        match parse_unit_row(r, max_floor) {
            Err(e) => errors.push(json!({ "line": line, "message": e })),
            Ok(ur) => {
                let key = (ur.floor, ur.axis.clone());
                if let Some(prev) = seen.get(&key) {
                    errors.push(json!({ "line": line, "message": format!("Trùng tầng {} trục {} với dòng {}", ur.floor, ur.axis, prev) }));
                    continue;
                }
                let code = ur.code.clone().unwrap_or_else(|| default_code(&bcode, ur.floor, &ur.axis));
                if let Some(prev) = codes.get(&code.to_uppercase()) {
                    errors.push(json!({ "line": line, "message": format!("Trùng mã căn {code} với dòng {prev}") }));
                    continue;
                }
                seen.insert(key, line as usize);
                codes.insert(code.to_uppercase(), line as usize);
                parsed.push((line as usize, ur));
            }
        }
    }
    if !errors.is_empty() {
        return json_status(&json!({ "created": 0, "updated": 0, "removed": 0, "errors": errors.into_iter().take(200).collect::<Vec<_>>() }), 400);
    }
    // Mã căn trùng với căn khác (không cùng tầng/trục) đang có trong tòa
    for (line, ur) in &parsed {
        let code = ur.code.clone().unwrap_or_else(|| default_code(&bcode, ur.floor, &ur.axis));
        if let Some(e) = existing.iter().find(|e| e.s("code").eq_ignore_ascii_case(&code) && !(e.i("floor") == ur.floor && e.s("axis") == ur.axis)) {
            let moving = replace || parsed.iter().any(|(_, o)| o.floor == e.i("floor") && o.axis == e.s("axis"));
            if !moving {
                errors.push(json!({ "line": line, "message": format!("Mã căn {code} đã dùng cho tầng {} trục {}", e.i("floor"), e.s("axis")) }));
            }
        }
    }
    if !errors.is_empty() {
        return json_status(&json!({ "created": 0, "updated": 0, "removed": 0, "errors": errors }), 400);
    }

    let now = now_iso();
    let mut stmts: Vec<(String, Vec<P>)> = vec![];
    let (mut created, mut updated) = (0usize, 0usize);
    let mut removed = 0usize;
    if replace {
        let keep: Vec<String> = existing
            .iter()
            .filter(|e| parsed.iter().any(|(_, o)| o.floor == e.i("floor") && o.axis == e.s("axis")))
            .map(|e| e.s("id"))
            .collect();
        removed = existing.len() - keep.len();
        for e in existing.iter().filter(|e| !keep.contains(&e.s("id"))) {
            stmts.push(("DELETE FROM hr_units WHERE id = ?".into(), p![e.s("id")]));
        }
    }
    // Đổi mã trước (đặt mã tạm) để tránh vướng UNIQUE khi hai căn đổi mã cho nhau
    for (_, ur) in &parsed {
        if let Some(e) = existing.iter().find(|e| e.i("floor") == ur.floor && e.s("axis") == ur.axis) {
            if ur.code.as_ref().is_some_and(|c| !c.eq_ignore_ascii_case(&e.s("code"))) {
                stmts.push(("UPDATE hr_units SET code = ? WHERE id = ?".into(), p![format!("~{}", e.s("id")), e.s("id")]));
            }
        }
    }
    for (_, ur) in &parsed {
        match existing.iter().find(|e| e.i("floor") == ur.floor && e.s("axis") == ur.axis) {
            Some(e) => {
                let mut sets: Vec<String> = ur.fields.iter().map(|(k, _)| format!("{k} = ?")).collect();
                let mut params: Vec<P> = ur.fields.iter().map(|(_, v)| v.clone()).collect();
                if let Some(code) = &ur.code {
                    sets.push("code = ?".into());
                    params.push(code.into());
                }
                sets.push("updated_by = ?".into());
                sets.push("updated_at = ?".into());
                params.extend(p![&u.id, &now, e.s("id")]);
                stmts.push((format!("UPDATE hr_units SET {} WHERE id = ?", sets.join(", ")), params));
                updated += 1;
            }
            None => {
                let mut cols = vec!["id", "building_id", "floor", "axis", "code", "updated_by", "created_at", "updated_at"];
                let code = ur.code.clone().unwrap_or_else(|| default_code(&bcode, ur.floor, &ur.axis));
                let mut params = p![new_id(), id, ur.floor, &ur.axis, code, &u.id, &now, &now];
                for (k, v) in &ur.fields {
                    cols.push(k);
                    params.push(v.clone());
                }
                stmts.push((format!("INSERT INTO hr_units ({}) VALUES ({})", cols.join(", "), placeholders(cols.len())), params));
                created += 1;
            }
        }
    }
    stmts.push(("UPDATE hr_buildings SET updated_at = ?, updated_by = ? WHERE id = ?".into(), p![&now, &u.id, id]));
    stmts.push(c.audit_stmt(
        Some(&u.id),
        "highrise.import",
        "project",
        Some(&b_row.s("project_id")),
        json!({ "buildingId": id, "code": bcode, "created": created, "updated": updated, "removed": removed, "replace": replace }),
    ));
    for chunk in stmts.chunks(400) {
        batch(&c.db, chunk.to_vec()).await.map_err(|e| match e {
            ApiError::Conflict(_) => ApiError::Conflict("Mã căn bị trùng – kiểm tra lại cột Mã căn".into()),
            other => other,
        })?;
    }
    json_ok(&json!({ "created": created, "updated": updated, "removed": removed, "errors": [] }))
}

async fn load_unit(c: &Ctx, u: &AuthUser, id: &str) -> ApiResult<Value> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy căn hộ");
    }
    let Some(r) = first(
        &c.db,
        &format!("SELECT {U_COLS}, u.building_id, b.project_id, b.floors, b.code AS building_code, cu.id AS agent_id, cu.full_name AS agent_name, cu.phone AS agent_phone, cu.avatar_updated_at AS agent_avatar FROM hr_units u JOIN hr_buildings b ON b.id = u.building_id {U_AGENT} WHERE u.id = ?"),
        &p![id],
    )
    .await?
    else {
        return not_found("Không tìm thấy căn hộ");
    };
    if c.assert_access(u, &r.s("project_id")).await.is_err() {
        return not_found("Không tìm thấy căn hộ");
    }
    Ok(r)
}

/// Căn do chính người này đăng (Kinh doanh sửa/xoá được).
fn is_own(u: &AuthUser, row: &Value) -> bool {
    has_permission(&u.role, "property.manage") && row.os("created_by").as_deref() == Some(u.id.as_str())
}

/// Sửa một căn. Quản trị (property.publish) sửa mọi trường; Kinh doanh sửa mọi trường của căn mình đăng
/// (căn đã duyệt mà đổi thông tin → về Chờ duyệt), căn của người khác chỉ đổi trạng thái bán.
pub async fn update_unit(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("property.status")?;
    let row = load_unit(c, &u, id).await?;
    let body = c.body().await?;
    let Some(obj) = body.as_object() else { return bad("Body phải là JSON object") };
    let full = has_permission(&u.role, "property.publish");
    let own = is_own(&u, &row);
    let info_change = obj.keys().any(|k| k != "saleStatus");
    if !full && !own && info_change {
        return forbidden("Bạn chỉ được đổi trạng thái bán của căn hộ do người khác đăng");
    }
    let obj = { let mut o = obj.clone(); o.remove("status"); o.remove("reviewNote"); o };
    let obj = &obj;
    // Dùng lại bộ đọc dòng nhập: ghép giá trị cũ để kiểm tra tầng/trục
    let mut merged = Map::new();
    merged.insert("floor".into(), json!(row.i("floor").to_string()));
    merged.insert("axis".into(), json!(row.s("axis")));
    for (k, v) in obj {
        let s = match v {
            Value::Null => String::new(),
            Value::Bool(b) => if *b { "có".into() } else { "không".into() },
            Value::Number(n) => n.to_string(),
            Value::String(s) => s.clone(),
            _ => return bad(format!("{k} không hợp lệ")),
        };
        merged.insert(k.clone(), json!(s));
    }
    let ur = parse_unit_row(&Value::Object(merged), row.i("floors")).map_err(ApiError::BadRequest)?;
    let mut sets: Vec<String> = vec![];
    let mut params: Vec<P> = vec![];
    for (k, v) in &ur.fields {
        sets.push(format!("{k} = ?"));
        params.push(v.clone());
    }
    // Ô để trống khi sửa tay = xoá giá trị (khác với nhập file)
    let nullable = [("unitType", "unit_type"), ("direction", "direction"), ("view", "view"), ("note", "note"), ("areaNet", "area_net"), ("areaGross", "area_gross"), ("price", "price")];
    for (k, col) in nullable {
        if obj.get(k).is_some_and(|v| v.is_null() || v.as_str().is_some_and(|s| s.trim().is_empty())) {
            sets.push(format!("{col} = NULL"));
        }
    }
    if obj.contains_key("floor") || obj.contains_key("axis") {
        sets.push("floor = ?".into());
        params.push(ur.floor.into());
        sets.push("axis = ?".into());
        params.push((&ur.axis).into());
    }
    if let Some(code) = &ur.code {
        sets.push("code = ?".into());
        params.push(code.into());
    }
    if sets.is_empty() {
        return json_ok(&unit_json(&row, true));
    }
    // Kinh doanh đổi thông tin căn đã duyệt / bị trả lại → quản trị xem lại
    let wf_before = row.os("status").unwrap_or_else(|| "published".into());
    if !full && info_change {
        match wf_before.as_str() {
            "published" => sets.push("status = 'review'".into()),
            "rejected" => sets.push("status = 'draft'".into()),
            _ => {}
        }
    }
    sets.push("updated_by = ?".into());
    sets.push("updated_at = ?".into());
    params.extend(p![&u.id, now_iso(), id]);
    let changed: Vec<&String> = obj.keys().collect();
    batch(
        &c.db,
        vec![
            (format!("UPDATE hr_units SET {} WHERE id = ?", sets.join(", ")), params),
            c.audit_stmt(
                Some(&u.id),
                "highrise.unit",
                "project",
                Some(&row.s("project_id")),
                json!({ "buildingId": row.s("building_id"), "unit": row.s("code"), "fields": changed, "from": row.s("sale_status") }),
            ),
        ],
    )
    .await
    .map_err(|e| match e {
        ApiError::Conflict(_) => ApiError::Conflict("Mã căn hoặc tầng/trục đã có căn khác".into()),
        other => other,
    })?;
    json_ok(&unit_json(&load_unit(c, &u, id).await?, true))
}

/// Body (giá trị dạng chữ hoặc số như form) → dòng chữ cho parse_unit_row.
fn body_as_row(obj: &Map<String, Value>) -> ApiResult<Value> {
    let mut m = Map::new();
    for (k, v) in obj {
        let s = match v {
            Value::Null => String::new(),
            Value::Bool(b) => if *b { "có".into() } else { "không".into() },
            Value::Number(n) => n.to_string(),
            Value::String(s) => s.clone(),
            _ => return bad(format!("{k} không hợp lệ")),
        };
        m.insert(k.clone(), json!(s));
    }
    Ok(Value::Object(m))
}

/// Đăng một căn mới (form). Kinh doanh: lưu Nháp, hoặc gửi duyệt luôn khi submit = true; quản trị: đăng ngay.
pub async fn create_unit(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("property.manage")?;
    let b_row = load_building(c, &u, id).await?;
    let body = c.body().await?;
    let Some(obj) = body.as_object() else { return bad("Body phải là JSON object") };
    let mut ur = parse_unit_row(&body_as_row(obj)?, b_row.i("floors")).map_err(ApiError::BadRequest)?;
    let full = has_permission(&u.role, "property.publish");
    if !full {
        // Kinh doanh chỉ nhập giá: mã căn tự sinh, thông tin căn lấy theo căn cùng trục (nếu trục đã có căn)
        ur.code = None;
        let tpl = first(
            &c.db,
            "SELECT unit_type, area_net, area_gross, direction, view FROM hr_units WHERE building_id = ? AND axis = ? ORDER BY status <> 'published', abs(floor - ?) LIMIT 1",
            &p![id, &ur.axis, ur.floor],
        )
        .await?;
        if let Some(t) = tpl {
            ur.fields.retain(|(k, _)| !AXIS_FIELDS.contains(k));
            for k in AXIS_FIELDS {
                match &t[k] {
                    Value::String(v) => ur.fields.push((k, v.clone().into())),
                    Value::Number(n) => if let Some(x) = n.as_f64() { ur.fields.push((k, x.into())) },
                    _ => {}
                }
            }
        }
    }
    let submit = obj.get("submit").and_then(Value::as_bool).unwrap_or(false);
    let status = if full { "published" } else if submit { "review" } else { "draft" };
    let now = now_iso();
    let uid = new_id();
    let code = ur.code.clone().unwrap_or_else(|| default_code(&b_row.s("code"), ur.floor, &ur.axis));
    let mut cols = vec!["id", "building_id", "floor", "axis", "code", "status", "created_by", "updated_by", "created_at", "updated_at"];
    let mut params = p![&uid, id, ur.floor, &ur.axis, &code, status, &u.id, &u.id, &now, &now];
    for (k, v) in &ur.fields {
        cols.push(k);
        params.push(v.clone());
    }
    batch(
        &c.db,
        vec![
            (format!("INSERT INTO hr_units ({}) VALUES ({})", cols.join(", "), placeholders(cols.len())), params),
            c.audit_stmt(Some(&u.id), "highrise.unit_create", "project", Some(&b_row.s("project_id")), json!({ "buildingId": id, "unit": code, "status": status })),
        ],
    )
    .await
    .map_err(|e| match e {
        ApiError::Conflict(_) => ApiError::Conflict(format!("Tầng {} trục {} hoặc mã căn {code} đã có căn khác", ur.floor, ur.axis)),
        other => other,
    })?;
    let out = unit_json(&load_unit(c, &u, &uid).await?, true);
    Ok(Response::from_json(&out)?.with_status(201))
}

/// Quy trình duyệt căn: submit (Kinh doanh gửi duyệt căn của mình), approve / reject (quản trị).
pub async fn unit_workflow(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("property.manage")?;
    let row = load_unit(c, &u, id).await?;
    let body = c.body().await?;
    let action = body.get("action").and_then(Value::as_str).unwrap_or("");
    let note = clean_text(body.get("note").and_then(Value::as_str).unwrap_or(""));
    if note.chars().count() > 500 {
        return bad("Lý do tối đa 500 ký tự");
    }
    let full = has_permission(&u.role, "property.publish");
    let st = row.os("status").unwrap_or_else(|| "published".into());
    let next = match action {
        "submit" => {
            if !full && !is_own(&u, &row) {
                return forbidden("Bạn chỉ gửi duyệt được căn do mình đăng");
            }
            if st != "draft" && st != "rejected" {
                return conflict("Chỉ gửi duyệt được căn đang ở Nháp hoặc bị trả lại");
            }
            "review"
        }
        "approve" | "reject" => {
            if !full {
                return forbidden("Chỉ quản trị được duyệt căn");
            }
            if st == "published" {
                return conflict("Căn đã được duyệt");
            }
            if action == "approve" { "published" } else { "rejected" }
        }
        _ => return bad("action phải là submit, approve hoặc reject"),
    };
    let review_note: Option<String> = (next == "rejected" && !note.is_empty()).then_some(note);
    batch(
        &c.db,
        vec![
            (
                "UPDATE hr_units SET status = ?, review_note = ?, updated_by = ?, updated_at = ? WHERE id = ?".into(),
                p![next, review_note, &u.id, now_iso(), id],
            ),
            c.audit_stmt(Some(&u.id), &format!("highrise.unit_{action}"), "project", Some(&row.s("project_id")), json!({ "buildingId": row.s("building_id"), "unit": row.s("code"), "from": st, "to": next })),
        ],
    )
    .await?;
    json_ok(&unit_json(&load_unit(c, &u, id).await?, true))
}

/// Xoá một căn: quản trị xoá mọi căn, Kinh doanh xoá căn do mình đăng.
pub async fn delete_unit(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("property.manage")?;
    let row = load_unit(c, &u, id).await?;
    if !has_permission(&u.role, "property.publish") && !is_own(&u, &row) {
        return forbidden("Bạn chỉ xoá được căn do mình đăng");
    }
    batch(
        &c.db,
        vec![
            ("DELETE FROM hr_units WHERE id = ?".into(), p![id]),
            c.audit_stmt(Some(&u.id), "highrise.unit_delete", "project", Some(&row.s("project_id")), json!({ "buildingId": row.s("building_id"), "unit": row.s("code") })),
        ],
    )
    .await?;
    json_ok(&json!({ "ok": true }))
}

/// Xoá căn: { ids: [...] } hoặc { all: true } (xoá cả bảng căn của tòa).
pub async fn delete_units(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("property.publish")?;
    let b_row = load_building(c, &u, id).await?;
    let body = c.body().await?;
    let all = body.get("all").and_then(Value::as_bool).unwrap_or(false);
    let ids: Vec<String> = body.get("ids").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).filter(|s| is_uuid(s)).map(str::to_lowercase).collect()).unwrap_or_default();
    if !all && ids.is_empty() {
        return bad("Chọn căn cần xoá");
    }
    let mut stmts = vec![];
    if all {
        stmts.push(("DELETE FROM hr_units WHERE building_id = ?".to_string(), p![id]));
    } else {
        for chunk in ids.chunks(90) {
            let mut params = p![id];
            params.extend(chunk.iter().map(P::from));
            stmts.push((format!("DELETE FROM hr_units WHERE building_id = ? AND id IN ({})", placeholders(chunk.len())), params));
        }
    }
    stmts.push(c.audit_stmt(Some(&u.id), "highrise.units_delete", "project", Some(&b_row.s("project_id")), json!({ "buildingId": id, "all": all, "count": ids.len() })));
    batch(&c.db, stmts).await?;
    json_ok(&json!({ "ok": true }))
}

// ================================================================ Quản trị: ảnh mặt bằng / layout

fn parse_axes(raw: &str) -> ApiResult<Option<String>> {
    let mut out: Vec<String> = vec![];
    for part in raw.split([',', ';', ' ']).filter(|s| !s.trim().is_empty()) {
        let a = norm_axis(part).ok_or_else(|| ApiError::BadRequest(format!("Trục \"{part}\" không hợp lệ")))?;
        if !out.contains(&a) {
            out.push(a);
        }
    }
    if out.len() > 40 {
        return bad("Tối đa 40 trục cho một ảnh");
    }
    Ok((!out.is_empty()).then(|| out.join(",")))
}

fn parse_floor_range(from: Option<String>, to: Option<String>, max: i64) -> ApiResult<(Option<i64>, Option<i64>)> {
    let read = |s: Option<String>, label: &str| -> ApiResult<Option<i64>> {
        match s.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            None => Ok(None),
            Some(s) => match s.parse::<i64>() {
                Ok(n) if (1..=max).contains(&n) => Ok(Some(n)),
                _ => bad(format!("{label} phải từ 1 đến {max}")),
            },
        }
    };
    let f = read(from, "Từ tầng")?;
    let t = read(to, "Đến tầng")?;
    let (f, t) = match (f, t) {
        (Some(a), None) => (Some(a), Some(a)),
        (None, Some(b)) => (Some(b), Some(b)),
        x => x,
    };
    if let (Some(a), Some(b)) = (f, t) {
        if a > b {
            return bad("\"Từ tầng\" phải nhỏ hơn hoặc bằng \"Đến tầng\"");
        }
    }
    Ok((f, t))
}

/// Tải ảnh (multipart): file = bản hiển thị (≤ 4096 px, trình duyệt đã thu nhỏ), thumb = ảnh nhỏ,
/// kind = floor | layout, title, floorFrom, floorTo, axes ("01,02,05A").
pub async fn upload_image(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("property.publish")?;
    let b_row = load_building(c, &u, id).await?;
    let n = first(&c.db, "SELECT count(*) AS n FROM hr_images WHERE building_id = ?", &p![id]).await?.map(|r| r.i("n")).unwrap_or(0);
    if n >= MAX_IMAGES_PER_BUILDING {
        return bad(format!("Mỗi tòa tối đa {MAX_IMAGES_PER_BUILDING} ảnh"));
    }
    let form = storage::read_form(c).await?;
    let kind = storage::form_text(&form, "kind").unwrap_or_default();
    if kind != "floor" && kind != "layout" {
        return bad("Loại ảnh phải là floor (mặt bằng tầng) hoặc layout (layout căn)");
    }
    let title = storage::form_text(&form, "title").map(|s| clean_text(&s)).filter(|s| !s.is_empty());
    if title.as_ref().is_some_and(|t| t.chars().count() > 120) {
        return bad("Tiêu đề ảnh tối đa 120 ký tự");
    }
    let (from, to) = parse_floor_range(storage::form_text(&form, "floorFrom"), storage::form_text(&form, "floorTo"), b_row.i("floors"))?;
    let axes = parse_axes(&storage::form_text(&form, "axes").unwrap_or_default())?;
    if kind == "floor" && from.is_none() {
        return bad("Mặt bằng tầng: nhập tầng áp dụng (VD từ tầng 3 đến tầng 18)");
    }
    if kind == "layout" && axes.is_none() {
        return bad("Layout căn: nhập trục căn áp dụng (VD 01, 05A)");
    }
    let Some((_, display)) = storage::form_file(&form, "file", MAX_IMAGE_MB).await? else { return bad("Chưa chọn ảnh (trường \"file\")") };
    let thumb = storage::form_file(&form, "thumb", MAX_IMAGE_MB).await?.map(|(_, b)| b);
    let check = |b: &[u8]| -> ApiResult<(u32, u32, &'static str)> {
        let mime = match storage::sniff(b) {
            Some(Magic::Webp) => "image/webp",
            Some(Magic::Jpg) => "image/jpeg",
            Some(Magic::Png) => "image/png",
            _ => return bad("Chỉ nhận ảnh JPG, PNG hoặc WebP"),
        };
        let (w, h) = storage::image_size(b).ok_or_else(|| ApiError::BadRequest("Ảnh bị hỏng hoặc quá lớn".into()))?;
        Ok((w, h, mime))
    };
    let (w, h, mime) = check(&display)?;
    if w > 4096 || h > 4096 {
        return bad("Ảnh quá lớn – hãy tải lại trang quản trị (ảnh được thu nhỏ tự động trước khi gửi)");
    }
    let thumb_mime = match &thumb {
        Some(t) => check(t)?.2,
        None => mime,
    };
    let img = new_id();
    let size = display.len();
    storage::put(&c.bucket, &image_key(id, &img, false), display.clone(), mime).await?;
    storage::put(&c.bucket, &image_key(id, &img, true), thumb.unwrap_or(display), thumb_mime).await?;
    batch(
        &c.db,
        vec![
            (
                "INSERT INTO hr_images (id, building_id, kind, title, floor_from, floor_to, axes, width, height, size_bytes, sort_order, created_by, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
                    .into(),
                p![&img, id, &kind, title, from, to, axes, w, h, size, n, &u.id, now_iso()],
            ),
            c.audit_stmt(Some(&u.id), "highrise.image", "project", Some(&b_row.s("project_id")), json!({ "buildingId": id, "imageId": img, "kind": kind })),
        ],
    )
    .await?;
    let r = first(&c.db, &format!("SELECT {I_COLS} FROM hr_images i WHERE i.id = ?"), &p![&img]).await?.unwrap_or(Value::Null);
    json_status(&image_json(&r), 201)
}

async fn load_image(c: &Ctx, u: &AuthUser, id: &str) -> ApiResult<Value> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy ảnh");
    }
    let Some(r) = first(
        &c.db,
        &format!("SELECT {I_COLS}, i.building_id, b.project_id, b.floors FROM hr_images i JOIN hr_buildings b ON b.id = i.building_id WHERE i.id = ?"),
        &p![id],
    )
    .await?
    else {
        return not_found("Không tìm thấy ảnh");
    };
    if c.assert_access(u, &r.s("project_id")).await.is_err() {
        return not_found("Không tìm thấy ảnh");
    }
    Ok(r)
}

/// Sửa tiêu đề / tầng / trục / thứ tự của ảnh.
pub async fn update_image(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("property.publish")?;
    let r = load_image(c, &u, id).await?;
    let b = c.body().await?;
    let mut sets: Vec<String> = vec![];
    let mut params: Vec<P> = vec![];
    if let Some(v) = b.get("title") {
        let t = v.as_str().map(clean_text).filter(|s| !s.is_empty());
        if t.as_ref().is_some_and(|t| t.chars().count() > 120) {
            return bad("Tiêu đề ảnh tối đa 120 ký tự");
        }
        sets.push("title = ?".into());
        params.push(t.into());
    }
    if b.get("floorFrom").is_some() || b.get("floorTo").is_some() {
        let s = |k: &str| b.get(k).and_then(|v| if v.is_number() { Some(v.to_string()) } else { v.as_str().map(str::to_string) });
        let (f, t) = parse_floor_range(s("floorFrom"), s("floorTo"), r.i("floors"))?;
        if r.s("kind") == "floor" && f.is_none() {
            return bad("Mặt bằng tầng cần tầng áp dụng");
        }
        sets.push("floor_from = ?".into());
        params.push(f.into());
        sets.push("floor_to = ?".into());
        params.push(t.into());
    }
    if let Some(v) = b.get("axes") {
        let a = parse_axes(v.as_str().unwrap_or(""))?;
        if r.s("kind") == "layout" && a.is_none() {
            return bad("Layout căn cần trục áp dụng");
        }
        sets.push("axes = ?".into());
        params.push(a.into());
    }
    if let Some(v) = b.get("placement") {
        sets.push("placement = ?".into());
        params.push(parse_placement(v)?.map(|p| p.to_string()).into());
    }
    if let Some(v) = b.get("axisPoints") {
        sets.push("axis_points = ?".into());
        params.push(parse_axis_points(v)?.map(|p| p.to_string()).into());
    }
    if let Some(v) = b.get("model3d") {
        if r.s("kind") != "layout" && !v.is_null() {
            return bad("Chỉ dựng 3D trên ảnh layout căn");
        }
        sets.push("model3d = ?".into());
        params.push(parse_model3d(v)?.map(|p| p.to_string()).into());
    }
    if let Some(v) = b.get("sortOrder") {
        sets.push("sort_order = ?".into());
        params.push(v.as_i64().unwrap_or(0).clamp(0, 9999).into());
    }
    if !sets.is_empty() {
        params.push(id.into());
        exec(&c.db, &format!("UPDATE hr_images SET {} WHERE id = ?", sets.join(", ")), &params).await?;
    }
    json_ok(&image_json(&load_image(c, &u, id).await?))
}

/// Vị trí ảnh trên bản đồ: tâm (lng/lat), bề rộng (m), góc xoay (độ, chiều kim đồng hồ). `null` = bỏ vị trí.
pub fn parse_placement(v: &Value) -> ApiResult<Option<Value>> {
    if v.is_null() {
        return Ok(None);
    }
    let n = |k: &str| v.get(k).and_then(Value::as_f64).filter(|x| x.is_finite());
    let (Some(lng), Some(lat), Some(width), Some(rot)) = (n("lng"), n("lat"), n("width"), n("rotation")) else {
        return Err(ApiError::BadRequest("Vị trí ảnh cần lng, lat, width, rotation".into()));
    };
    if !(-180.0..=180.0).contains(&lng) || !(-85.0..=85.0).contains(&lat) {
        return Err(ApiError::BadRequest("Toạ độ ảnh không hợp lệ".into()));
    }
    if !(1.0..=3000.0).contains(&width) {
        return Err(ApiError::BadRequest("Bề rộng ảnh phải từ 1 đến 3000 m".into()));
    }
    let rot = rot.rem_euclid(360.0);
    let r6 = |x: f64| (x * 1e7).round() / 1e7;
    let r2 = |x: f64| (x * 100.0).round() / 100.0;
    Ok(Some(json!({ "lng": r6(lng), "lat": r6(lat), "width": r2(width), "rotation": r2(rot) })))
}

/// Vị trí trục căn trên ảnh mặt bằng, x, y trong 0..1: một điểm {"01": [x, y]} hoặc ranh căn {"01": [[x, y], [x, y], [x, y], …]}
/// (3–60 đỉnh). `null` / {} = bỏ hết.
pub fn parse_axis_points(v: &Value) -> ApiResult<Option<Value>> {
    if v.is_null() {
        return Ok(None);
    }
    let Some(o) = v.as_object() else {
        return Err(ApiError::BadRequest("Vị trí trục căn phải dạng {\"01\": [x, y]}".into()));
    };
    if o.len() > 200 {
        return Err(ApiError::BadRequest("Tối đa 200 trục căn trên một mặt bằng".into()));
    }
    let r4 = |x: f64| (x * 10000.0).round() / 10000.0;
    let mut out = serde_json::Map::new();
    for (k, p) in o {
        let axis = clean_text(k);
        if axis.is_empty() || axis.chars().count() > 10 {
            return Err(ApiError::BadRequest(format!("Trục căn \"{k}\" không hợp lệ")));
        }
        let pair = |p: &Value| -> Option<[f64; 2]> {
            let a = p.as_array()?;
            let xy: Vec<f64> = a.iter().filter_map(Value::as_f64).collect();
            (a.len() == 2 && xy.len() == 2 && xy.iter().all(|x| x.is_finite() && (0.0..=1.0).contains(x))).then(|| [r4(xy[0]), r4(xy[1])])
        };
        let err = || ApiError::BadRequest(format!("Vị trí trục {axis} phải là [x, y] hoặc ranh 3–60 đỉnh [[x, y], …] trong khoảng 0..1"));
        let ring = p.as_array().filter(|a| a.first().is_some_and(Value::is_array));
        let v = match ring {
            Some(a) => {
                let pts: Vec<[f64; 2]> = a.iter().map(pair).collect::<Option<_>>().ok_or_else(err)?;
                if !(3..=60).contains(&pts.len()) {
                    return Err(err());
                }
                json!(pts)
            }
            None => json!(pair(p).ok_or_else(err)?),
        };
        out.insert(axis, v);
    }
    Ok(if out.is_empty() { None } else { Some(Value::Object(out)) })
}

/// Mô hình 3D căn từ ảnh layout: ranh sàn (3–80 đỉnh), tường (≤ 400 đoạn), diện tích (m², quy ảnh ra mét), cao tường (m).
/// x, y trong 0..1 theo ảnh. `null` = bỏ mô hình.
pub fn parse_model3d(v: &Value) -> ApiResult<Option<Value>> {
    if v.is_null() {
        return Ok(None);
    }
    let err = |m: &str| ApiError::BadRequest(m.to_string());
    let r4 = |x: f64| (x * 10000.0).round() / 10000.0;
    let pt = |p: &Value| -> Option<[f64; 2]> {
        let a = p.as_array()?;
        let xy: Vec<f64> = a.iter().filter_map(Value::as_f64).collect();
        (a.len() == 2 && xy.len() == 2 && xy.iter().all(|x| x.is_finite() && (0.0..=1.0).contains(x))).then(|| [r4(xy[0]), r4(xy[1])])
    };
    let ring: Vec<[f64; 2]> = v.get("ring").and_then(Value::as_array).and_then(|a| a.iter().map(pt).collect::<Option<_>>())
        .ok_or_else(|| err("Ranh sàn phải là [[x, y], …] trong khoảng 0..1"))?;
    if !(3..=80).contains(&ring.len()) {
        return Err(err("Ranh sàn cần 3–80 góc"));
    }
    let walls: Vec<[[f64; 2]; 2]> = match v.get("walls") {
        None | Some(Value::Null) => vec![],
        Some(w) => w.as_array().and_then(|a| a.iter().map(|s| {
            let s = s.as_array().filter(|s| s.len() == 2)?;
            Some([pt(&s[0])?, pt(&s[1])?])
        }).collect::<Option<_>>()).ok_or_else(|| err("Tường phải là [[[x1, y1], [x2, y2]], …] trong khoảng 0..1"))?,
    };
    if walls.len() > 400 {
        return Err(err("Tối đa 400 đoạn tường"));
    }
    // khối tường đặc (vùng tô kín): đa giác 3–60 đỉnh
    let solids: Vec<Vec<[f64; 2]>> = match v.get("solids") {
        None | Some(Value::Null) => vec![],
        Some(w) => w.as_array().and_then(|a| a.iter().map(|p| {
            let pts: Vec<[f64; 2]> = p.as_array()?.iter().map(pt).collect::<Option<_>>()?;
            (3..=60).contains(&pts.len()).then_some(pts)
        }).collect::<Option<_>>()).ok_or_else(|| err("Khối tường phải là [[[x, y], …], …] mỗi khối 3–60 góc trong khoảng 0..1"))?,
    };
    if solids.len() > 300 {
        return Err(err("Tối đa 300 khối tường"));
    }
    // cửa sổ kính / lan can ban công / cửa ra vào: {"k": "window" | "railing" | "door", "p": [[x, y], …]}
    let openings: Vec<Value> = match v.get("openings") {
        None | Some(Value::Null) => vec![],
        Some(w) => w.as_array().and_then(|a| a.iter().map(|o| {
            let k = o.get("k")?.as_str().filter(|k| ["window", "railing", "door"].contains(k))?;
            let pts: Vec<[f64; 2]> = o.get("p")?.as_array()?.iter().map(pt).collect::<Option<_>>()?;
            (3..=40).contains(&pts.len()).then(|| json!({ "k": k, "p": pts }))
        }).collect::<Option<_>>()).ok_or_else(|| err("Cửa / lan can phải là [{\"k\": \"window\"|\"railing\"|\"door\", \"p\": [[x, y], …]}]"))?,
    };
    if openings.len() > 200 {
        return Err(err("Tối đa 200 cửa / lan can"));
    }
    let outer = v.get("outer").and_then(Value::as_bool).unwrap_or(true);
    let area = v.get("area").and_then(Value::as_f64).filter(|x| x.is_finite() && (5.0..=2000.0).contains(x))
        .ok_or_else(|| err("Diện tích căn phải từ 5 đến 2000 m²"))?;
    let height = match v.get("height") {
        None | Some(Value::Null) => 2.8,
        Some(h) => h.as_f64().filter(|x| x.is_finite() && (2.0..=6.0).contains(x)).ok_or_else(|| err("Chiều cao tường phải từ 2 đến 6 m"))?,
    };
    let r2 = |x: f64| (x * 100.0).round() / 100.0;
    Ok(Some(json!({ "ring": ring, "walls": walls, "solids": solids, "openings": openings, "outer": outer, "area": r2(area), "height": r2(height) })))
}

pub async fn delete_image(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("property.publish")?;
    let r = load_image(c, &u, id).await?;
    batch(
        &c.db,
        vec![
            ("DELETE FROM hr_images WHERE id = ?".into(), p![id]),
            c.audit_stmt(Some(&u.id), "highrise.image_delete", "project", Some(&r.s("project_id")), json!({ "buildingId": r.s("building_id"), "imageId": id })),
        ],
    )
    .await?;
    let bid = r.s("building_id");
    for thumb in [false, true] {
        let _ = c.bucket.delete(image_key(&bid, id, thumb)).await;
    }
    json_ok(&json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn axis_points() {
        assert!(parse_axis_points(&Value::Null).unwrap().is_none());
        assert!(parse_axis_points(&json!({})).unwrap().is_none());
        let p = parse_axis_points(&json!({"01": [0.123456, 0.5], " 05A ": [0, 1]})).unwrap().unwrap();
        assert_eq!(p, json!({"01": [0.1235, 0.5], "05A": [0.0, 1.0]}));
        assert!(parse_axis_points(&json!({"01": [1.2, 0.5]})).is_err());
        assert!(parse_axis_points(&json!({"01": [0.2]})).is_err());
        assert!(parse_axis_points(&json!([1, 2])).is_err());
        let r = parse_axis_points(&json!({"01": [[0.1, 0.1], [0.3, 0.1], [0.3, 0.4], [0.1, 0.4]]})).unwrap().unwrap();
        assert_eq!(r["01"].as_array().unwrap().len(), 4);
        assert!(parse_axis_points(&json!({"01": [[0.1, 0.1], [0.3, 0.1]]})).is_err());
        assert!(parse_axis_points(&json!({"01": [[0.1, 0.1], [0.3, 1.1], [0.2, 0.2]]})).is_err());
    }

    #[test]
    fn model3d() {
        assert!(parse_model3d(&Value::Null).unwrap().is_none());
        let m = parse_model3d(&json!({"ring": [[0.1, 0.1], [0.5, 0.1], [0.5, 0.6]], "walls": [[[0.2, 0.1], [0.2, 0.6]]], "area": 68.864})).unwrap().unwrap();
        assert_eq!(m["area"], json!(68.86));
        assert_eq!(m["height"], json!(2.8));
        assert_eq!(m["walls"].as_array().unwrap().len(), 1);
        assert_eq!(m["outer"], json!(true));
        assert_eq!(m["solids"], json!([]));
        let m = parse_model3d(&json!({"ring": [[0.1, 0.1], [0.5, 0.1], [0.5, 0.6]], "solids": [[[0.1, 0.1], [0.5, 0.1], [0.5, 0.12], [0.1, 0.12]]], "outer": false, "area": 60})).unwrap().unwrap();
        assert_eq!(m["solids"].as_array().unwrap().len(), 1);
        assert_eq!(m["outer"], json!(false));
        let m = parse_model3d(&json!({"ring": [[0.1, 0.1], [0.5, 0.1], [0.5, 0.6]], "openings": [{"k": "window", "p": [[0.1, 0.1], [0.2, 0.1], [0.2, 0.11]]}], "area": 60})).unwrap().unwrap();
        assert_eq!(m["openings"][0]["k"], json!("window"));
        assert!(parse_model3d(&json!({"ring": [[0.1, 0.1], [0.5, 0.1], [0.5, 0.6]], "openings": [{"k": "roof", "p": [[0.1, 0.1], [0.2, 0.1], [0.2, 0.11]]}], "area": 60})).is_err());
        assert!(parse_model3d(&json!({"ring": [[0.1, 0.1], [0.5, 0.1], [0.5, 0.6]], "solids": [[[0.1, 0.1], [0.5, 0.1]]], "area": 60})).is_err());
        assert!(parse_model3d(&json!({"ring": [[0.1, 0.1], [0.5, 0.1]], "area": 60})).is_err());
        assert!(parse_model3d(&json!({"ring": [[0.1, 0.1], [0.5, 0.1], [0.5, 0.6]], "area": 1})).is_err());
        assert!(parse_model3d(&json!({"ring": [[0.1, 0.1], [0.5, 0.1], [0.5, 0.6]], "walls": [[[0.2, 0.1]]], "area": 60})).is_err());
        assert!(parse_model3d(&json!({"ring": [[0.1, 0.1], [0.5, 0.1], [0.5, 0.6]], "area": 60, "height": 9})).is_err());
    }

    #[test]
    fn placement() {
        assert!(parse_placement(&Value::Null).unwrap().is_none());
        let p = parse_placement(&json!({"lng": 105.8, "lat": 21.0, "width": 80.123, "rotation": -10.0})).unwrap().unwrap();
        assert_eq!(p["width"], json!(80.12));
        assert_eq!(p["rotation"], json!(350.0));
        assert!(parse_placement(&json!({"lng": 105.8, "lat": 21.0, "width": 0.5, "rotation": 0})).is_err());
        assert!(parse_placement(&json!({"lng": 105.8, "lat": 21.0})).is_err());
    }

    #[test]
    fn axis() {
        assert_eq!(norm_axis("1").as_deref(), Some("01"));
        assert_eq!(norm_axis("5a").as_deref(), Some("05A"));
        assert_eq!(norm_axis("15A").as_deref(), Some("15A"));
        assert_eq!(norm_axis(" 09 a").as_deref(), Some("09A"));
        assert_eq!(norm_axis(""), None);
        assert_eq!(norm_axis("a/b"), None);
    }

    #[test]
    fn unit_row() {
        let r = json!({ "floor": "T10", "axis": "1", "unitType": "3N2VS", "areaNet": "73,9", "areaGross": "80.81 m²", "price": "3,47 tỷ",
                        "pricePublic": "Có", "saleStatus": "Đang mở bán" });
        let u = parse_unit_row(&r, 19).unwrap();
        assert_eq!((u.floor, u.axis.as_str()), (10, "01"));
        let get = |k: &str| u.fields.iter().find(|(c, _)| *c == k).map(|(_, v)| format!("{v:?}"));
        assert_eq!(get("area_net").as_deref(), Some("F(73.9)"));
        assert_eq!(get("area_gross").as_deref(), Some("F(80.81)"));
        assert_eq!(get("price").as_deref(), Some("F(3470000000.0)"));
        assert_eq!(get("sale_status").as_deref(), Some("S(\"available\")"));
        assert!(parse_unit_row(&json!({ "floor": "25", "axis": "01" }), 19).is_err());
        assert!(parse_unit_row(&json!({ "floor": "2", "axis": "01", "saleStatus": "abc" }), 19).is_err());
        assert_eq!(default_code("HH03A", 3, "05A"), "HH03A 305A");
        assert_eq!(default_code("B1.2 CHC01", 9, "07"), "B1.2 CHC01 907");
    }
}
