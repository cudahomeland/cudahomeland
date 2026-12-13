//! Quản trị dự án: danh sách theo phạm vi, tạo, sửa, lưu trữ, xoá vĩnh viễn.
use serde_json::{json, Value};
use worker::Response;

use crate::auth::has_global_scope;
use crate::core::*;
use crate::p;
use crate::projects::to_public_project;
use crate::properties::{VISIBILITIES, WORKFLOW_STATUSES};

const COLUMNS: &str = "id, code, name, province, project_type, description, kind, status, visibility, sort_order, lng, lat, created_at, updated_at";
const KINDS: [&str; 2] = ["project", "planning"];

fn to_admin(r: &Value) -> Value {
    let mut v = to_public_project(r);
    let o = v.as_object_mut().unwrap();
    o.insert("kind".into(), json!(r.s("kind")));
    o.insert("sortOrder".into(), json!(r.oi("sort_order")));
    o.insert("status".into(), json!(r.s("status")));
    o.insert("visibility".into(), json!(r.s("visibility")));
    o.insert("createdAt".into(), json!(r.s("created_at")));
    o.insert("updatedAt".into(), json!(r.s("updated_at")));
    v
}

async fn load(c: &Ctx, id: &str) -> ApiResult<Value> {
    match first(&c.db, &format!("SELECT {COLUMNS} FROM projects WHERE id = ?"), &p![id]).await? {
        Some(r) => Ok(to_admin(&r)),
        None => not_found("Không tìm thấy dự án"),
    }
}

fn check_id(id: &str) -> ApiResult<()> {
    if is_uuid(id) { Ok(()) } else { bad("Validation failed (uuid is expected)") }
}

pub async fn list(c: &mut Ctx) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    let mut wh: Vec<String> = vec![];
    let mut params: Vec<P> = vec![];
    if let Some(scope) = c.scope(&u).await? {
        if scope.is_empty() {
            return json_ok(&Vec::<Value>::new());
        }
        // Phạm vi lớn hơn giới hạn tham số D1 → lọc bằng bảng phân quyền
        wh.push("id IN (SELECT project_id FROM project_user_access WHERE user_id = ?)".into());
        params.push((&u.id).into());
    }
    let kind = c.q("kind").unwrap_or("project").to_string();
    if !KINDS.contains(&kind.as_str()) {
        return bad("kind không hợp lệ");
    }
    wh.push("kind = ?".into());
    params.push(kind.into());
    for (k, col, allowed) in [("status", "status", &WORKFLOW_STATUSES[..]), ("visibility", "visibility", &VISIBILITIES[..])] {
        if let Some(v) = c.q(k).filter(|v| !v.is_empty()) {
            if !allowed.contains(&v) {
                return bad(format!("{k} không hợp lệ"));
            }
            wh.push(format!("{col} = ?"));
            params.push(v.into());
        }
    }
    if let Some(pv) = c.q("province").filter(|v| !v.is_empty()) {
        wh.push("province = ?".into());
        params.push(pv.chars().take(120).collect::<String>().into());
    }
    if let Some(q) = c.q("q").map(str::trim).filter(|v| !v.is_empty()) {
        let pat = crate::util::like_pattern(&q.chars().take(120).collect::<String>());
        wh.push("(name LIKE ? ESCAPE '\\' OR code LIKE ? ESCAPE '\\')".into());
        params.extend(p![&pat, &pat]);
    }
    let rows = query(
        &c.db,
        &format!("SELECT {COLUMNS} FROM projects WHERE {} ORDER BY sort_order IS NULL, sort_order, updated_at DESC LIMIT 500", wh.join(" AND ")),
        &params,
    )
    .await?;
    json_ok(&rows.iter().map(to_admin).collect::<Vec<_>>())
}

pub async fn get(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    check_id(id)?;
    c.assert_access(&u, id).await?;
    json_ok(&load(c, id).await?)
}

/// Kiểm tra body; `creating` = bắt buộc mã + tên. Trả về (cột, giá trị) theo thứ tự body.
fn read_fields(b: &Value, creating: bool) -> ApiResult<Vec<(&'static str, &'static str, P)>> {
    let mut out: Vec<(&'static str, &'static str, P)> = vec![];
    match b.get("code") {
        None if creating => return bad("Nhập mã dự án"),
        None => {}
        Some(v) => {
            let s = v.as_str().unwrap_or("");
            let ok = (2..=80).contains(&s.len())
                && s.chars().next().map(|c| c.is_ascii_uppercase() || c.is_ascii_digit()).unwrap_or(false)
                && s.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '-');
            if !ok {
                return bad("Mã dự án chỉ gồm chữ IN HOA, số và dấu gạch ngang (2–80 ký tự)");
            }
            out.push(("code", "code", s.into()));
        }
    }
    match b.get("name") {
        None if creating => return bad("Nhập tên dự án"),
        None => {}
        Some(v) => {
            let s = v.as_str().unwrap_or("");
            if !(2..=255).contains(&s.chars().count()) {
                return bad("Tên dự án từ 2 đến 255 ký tự");
            }
            out.push(("name", "name", s.into()));
        }
    }
    for (k, col, max) in [("province", "province", 120), ("projectType", "project_type", 50), ("description", "description", 5000)] {
        match b.get(k) {
            None => {}
            Some(Value::Null) => out.push((k_static(k), col, P::N)),
            Some(Value::String(s)) if s.chars().count() <= max => out.push((k_static(k), col, s.as_str().into())),
            _ => return bad(format!("{k} không hợp lệ (tối đa {max} ký tự)")),
        }
    }
    for (k, allowed) in [("status", &WORKFLOW_STATUSES[..]), ("visibility", &VISIBILITIES[..])] {
        match b.get(k) {
            None => {}
            Some(Value::String(s)) if allowed.contains(&s.as_str()) => out.push((k_static(k), k_static(k), s.as_str().into())),
            _ => return bad(format!("{k} không hợp lệ")),
        }
    }
    match b.get("sortOrder") {
        None => {}
        Some(Value::Null) => out.push(("sortOrder", "sort_order", P::N)),
        Some(v) => match v.as_i64() {
            Some(n) if (1..=9999).contains(&n) && v.as_f64() == Some(n as f64) => out.push(("sortOrder", "sort_order", n.into())),
            _ => return bad("Thứ tự ưu tiên từ 1 đến 9999"),
        },
    }
    let (lng, lat) = (b.get("lng"), b.get("lat"));
    if lng.is_some() || lat.is_some() {
        let lng = lng.and_then(Value::as_f64).filter(|v| v.abs() <= 180.0).ok_or_else(|| ApiError::BadRequest("Kinh độ không hợp lệ".into()))?;
        let lat = lat.and_then(Value::as_f64).filter(|v| v.abs() <= 90.0).ok_or_else(|| ApiError::BadRequest("Vĩ độ không hợp lệ".into()))?;
        out.push(("lng", "lng", lng.into()));
        out.push(("lat", "lat", lat.into()));
    }
    Ok(out)
}

fn k_static(k: &str) -> &'static str {
    match k {
        "province" => "province",
        "projectType" => "projectType",
        "description" => "description",
        "status" => "status",
        _ => "visibility",
    }
}

fn detail_of(fields: &[(&'static str, &'static str, P)]) -> Value {
    let mut d = json!({});
    for (k, _, v) in fields {
        d[*k] = match v {
            P::S(s) => json!(s),
            P::F(f) => num(*f),
            P::N => Value::Null,
        };
    }
    d
}

fn unique_err(e: ApiError) -> ApiError {
    if format!("{e:?}").contains("UNIQUE") { ApiError::Conflict("Mã dự án đã tồn tại".into()) } else { e }
}

pub async fn create(c: &mut Ctx) -> ApiResult<Response> {
    let u = c.require("project.create")?;
    let b = c.body().await?;
    let fields = read_fields(&b, true)?;
    let kind = match b.get("kind") {
        None => "project".to_string(),
        Some(Value::String(k)) if KINDS.contains(&k.as_str()) => k.clone(),
        _ => return bad("kind không hợp lệ"),
    };
    let code = fields.iter().find(|f| f.1 == "code").map(|f| f.2.clone()).unwrap_or(P::N);
    if let P::S(code) = &code {
        if first(&c.db, "SELECT 1 AS x FROM projects WHERE code = ?", &p![code]).await?.is_some() {
            return conflict("Mã dự án đã tồn tại");
        }
    }
    let id = new_id();
    let now = now_iso();
    let mut cols: Vec<&str> = fields.iter().map(|f| f.1).collect();
    let mut params: Vec<P> = fields.iter().map(|f| f.2.clone()).collect();
    if !cols.contains(&"status") {
        cols.push("status");
        params.push("draft".into());
    }
    if !cols.contains(&"visibility") {
        cols.push("visibility");
        params.push("private".into());
    }
    cols.extend(["id", "kind", "created_by", "updated_by", "created_at", "updated_at"]);
    params.extend(p![&id, &kind, &u.id, &u.id, &now, &now]);
    let mut stmts = vec![(format!("INSERT INTO projects ({}) VALUES ({})", cols.join(", "), placeholders(cols.len())), params)];
    // Người tạo (không phải SUPER_ADMIN) được cấp quyền trên dự án vừa tạo
    if !has_global_scope(&u.role) {
        stmts.push(("INSERT INTO project_user_access (user_id, project_id, granted_by, granted_at) VALUES (?, ?, ?, ?)".into(), p![&u.id, &id, &u.id, &now]));
    }
    let code_s = if let P::S(s) = &code { s.clone() } else { String::new() };
    stmts.push(c.audit_stmt(Some(&u.id), "project.create", "project", Some(&id), json!({ "code": code_s })));
    batch(&c.db, stmts).await.map_err(unique_err)?;
    json_status(&load(c, &id).await?, 201)
}

pub async fn update(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("project.update")?;
    check_id(id)?;
    let b = c.body().await?;
    c.assert_access(&u, id).await?;
    if b.get("kind").is_some() {
        return bad("Không đổi được loại dự án sau khi tạo");
    }
    let fields = read_fields(&b, false)?;
    let has_lng = b.get("lng").is_some();
    if has_lng != b.get("lat").is_some() {
        return bad("Kinh độ và vĩ độ phải đi cùng nhau");
    }
    load(c, id).await?;
    if fields.is_empty() {
        return json_ok(&load(c, id).await?);
    }
    if let Some((_, _, P::S(code))) = fields.iter().find(|f| f.1 == "code") {
        if first(&c.db, "SELECT 1 AS x FROM projects WHERE code = ? AND id <> ?", &p![code, id]).await?.is_some() {
            return conflict("Mã dự án đã tồn tại");
        }
    }
    let mut detail = detail_of(&fields);
    if has_lng {
        let o = detail.as_object_mut().unwrap();
        let loc = json!([o.remove("lng"), o.remove("lat")]);
        o.insert("location".into(), loc);
    }
    let sets: Vec<String> = fields.iter().map(|f| format!("{} = ?", f.1)).collect();
    let mut params: Vec<P> = fields.into_iter().map(|f| f.2).collect();
    params.extend(p![&u.id, now_iso(), id]);
    batch(
        &c.db,
        vec![
            (format!("UPDATE projects SET {}, updated_by = ?, updated_at = ? WHERE id = ?", sets.join(", ")), params),
            c.audit_stmt(Some(&u.id), "project.update", "project", Some(id), detail),
        ],
    )
    .await
    .map_err(unique_err)?;
    json_ok(&load(c, id).await?)
}

/// "Xoá" = lưu trữ (archived + private), giữ lịch sử.
pub async fn archive(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("project.archive")?;
    check_id(id)?;
    c.assert_access(&u, id).await?;
    load(c, id).await?;
    batch(
        &c.db,
        vec![
            ("UPDATE projects SET status = 'archived', visibility = 'private', updated_by = ?, updated_at = ? WHERE id = ?".into(), p![&u.id, now_iso(), id]),
            c.audit_stmt(Some(&u.id), "project.archive", "project", Some(id), json!({})),
        ],
    )
    .await?;
    json_ok(&load(c, id).await?)
}

/// Xoá vĩnh viễn dự án và toàn bộ dữ liệu + file. Bắt buộc gõ đúng mã dự án.
pub async fn purge(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("project.delete")?;
    check_id(id)?;
    let b = c.body().await.unwrap_or(json!({}));
    c.assert_access(&u, id).await?;
    let Some(pr) = first(&c.db, "SELECT code, name FROM projects WHERE id = ?", &p![id]).await? else { return not_found("Không tìm thấy dự án") };
    let code = pr.s("code");
    if b.get("confirmCode").and_then(Value::as_str).map(str::trim).unwrap_or("") != code {
        return bad(format!("Gõ đúng mã dự án \"{code}\" để xác nhận xoá vĩnh viễn"));
    }
    let counts = first(
        &c.db,
        "SELECT (SELECT count(*) FROM properties WHERE project_id = ?1) AS properties, (SELECT count(*) FROM parcels WHERE project_id = ?1) AS parcels,
                (SELECT count(*) FROM map_layers WHERE project_id = ?1) AS layers, (SELECT count(*) FROM map_files WHERE project_id = ?1) AS files,
                (SELECT count(*) FROM property_media WHERE project_id = ?1) AS media, (SELECT count(*) FROM models_3d WHERE project_id = ?1) AS models,
                (SELECT count(*) FROM panoramas WHERE project_id = ?1) AS panoramas",
        &p![id],
    )
    .await?
    .unwrap_or_default();
    let mut result = json!({ "id": id, "code": code, "name": pr.s("name") });
    for k in ["properties", "parcels", "layers", "files", "media", "models", "panoramas"] {
        result[k] = json!(counts.i(k));
    }
    let now = now_iso();
    let props = "SELECT id FROM properties WHERE project_id = ?1";
    let parcels = "SELECT id FROM parcels WHERE project_id = ?1";
    let steps: Vec<String> = vec![
        // Mô hình/ảnh 360 của dự án khác lỡ gắn vào lô/sản phẩm của dự án này → bỏ gắn, không xoá
        format!("UPDATE models_3d SET property_id = NULL WHERE project_id <> ?1 AND property_id IN ({props})"),
        format!("UPDATE models_3d SET parcel_id = NULL WHERE project_id <> ?1 AND parcel_id IN ({parcels})"),
        format!("UPDATE panoramas SET property_id = NULL WHERE project_id <> ?1 AND property_id IN ({props})"),
        format!("UPDATE panoramas SET parcel_id = NULL WHERE project_id <> ?1 AND parcel_id IN ({parcels})"),
        "DELETE FROM panoramas WHERE project_id = ?1".into(),
        "DELETE FROM model_3d_files WHERE model_id IN (SELECT id FROM models_3d WHERE project_id = ?1)".into(),
        "DELETE FROM models_3d WHERE project_id = ?1".into(),
        format!("DELETE FROM property_media WHERE project_id = ?1 OR property_id IN ({props})"),
        format!("DELETE FROM property_history WHERE property_id IN ({props})"),
        "DELETE FROM properties WHERE project_id = ?1".into(),
        "DELETE FROM parcels WHERE project_id = ?1".into(),
        // Lớp ↔ job căn chỉnh ↔ file trỏ vòng vào nhau → gỡ liên kết trước khi xoá
        "UPDATE map_layers SET georef_job_id = NULL WHERE project_id = ?1".into(),
        "UPDATE georeference_jobs SET layer_id = NULL WHERE project_id = ?1".into(),
        "DELETE FROM georeference_jobs WHERE project_id = ?1".into(),
        "DELETE FROM map_features WHERE layer_id IN (SELECT id FROM map_layers WHERE project_id = ?1)".into(),
        "DELETE FROM map_layers WHERE project_id = ?1".into(),
        "DELETE FROM map_files WHERE project_id = ?1".into(),
        // Bài/tài liệu CHỈ thuộc dự án này được giữ lại thành mục chung dạng nháp
        "UPDATE news_posts SET status = CASE WHEN status = 'published' THEN 'draft' ELSE status END, updated_at = ?2
          WHERE EXISTS (SELECT 1 FROM news_projects np WHERE np.post_id = news_posts.id AND np.project_id = ?1)
            AND NOT EXISTS (SELECT 1 FROM news_projects np WHERE np.post_id = news_posts.id AND np.project_id <> ?1)".into(),
        "DELETE FROM news_projects WHERE project_id = ?1".into(),
        "UPDATE documents SET status = CASE WHEN status = 'published' THEN 'draft' ELSE status END, updated_at = ?2
          WHERE EXISTS (SELECT 1 FROM document_projects dp WHERE dp.document_id = documents.id AND dp.project_id = ?1)
            AND NOT EXISTS (SELECT 1 FROM document_projects dp WHERE dp.document_id = documents.id AND dp.project_id <> ?1)".into(),
        "DELETE FROM document_projects WHERE project_id = ?1".into(),
        "DELETE FROM project_user_access WHERE project_id = ?1".into(),
        "UPDATE contact_messages SET project_id = NULL WHERE project_id = ?1".into(),
        "DELETE FROM projects WHERE id = ?1".into(),
    ];
    let mut stmts: Vec<(String, Vec<P>)> = steps
        .into_iter()
        .map(|s| {
            let params = if s.contains("?2") { p![id, &now] } else { p![id] };
            (s, params)
        })
        .collect();
    let mut detail = result.clone();
    detail.as_object_mut().unwrap().remove("id");
    stmts.push(c.audit_stmt(Some(&u.id), "project.delete", "project", Some(id), detail));
    batch(&c.db, stmts).await?;
    // Xoá file sau khi CSDL đã xoá xong; lỗi xoá file không làm hỏng việc xoá dữ liệu
    let _ = crate::storage::delete_prefix(&c.bucket, &format!("projects/{id}/")).await;
    json_ok(&result)
}
