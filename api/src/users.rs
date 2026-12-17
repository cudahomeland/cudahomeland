//! Quản lý người dùng (quyền user.manage) + ảnh chân dung công khai.
//! Ảnh chân dung: trình duyệt quản trị cắt vuông, thu về 400 px và bỏ EXIF trước khi gửi.
use serde_json::{json, Value};
use worker::Response;

use crate::auth::{has_global_scope, has_permission, hash_password, revoke_all_sessions, ROLES};
use crate::core::*;
use crate::p;
use crate::properties::{avatar_url, normalize_contact_phone};
use crate::storage::{self, Magic, Serve};

const MAX_AVATAR_MB: f64 = 2.0;
const AVATAR_MAX_PX: u32 = 1024;

fn avatar_key(id: &str) -> String {
    format!("users/{id}/avatar.jpg")
}

const SELECT: &str = "SELECT u.id, u.email, u.full_name, u.role, u.is_active, u.last_login_at, u.created_at, u.phone, u.avatar_updated_at,
  (SELECT group_concat(a.project_id) FROM project_user_access a WHERE a.user_id = u.id) AS project_ids,
  (SELECT count(*) FROM properties pr WHERE pr.created_by = u.id) AS property_count FROM users u";

fn to_admin(r: &Value) -> Value {
    let ids: Vec<String> = r.os("project_ids").map(|s| s.split(',').filter(|x| !x.is_empty()).map(String::from).collect()).unwrap_or_default();
    json!({
        "id": r.s("id"), "email": r.s("email"), "fullName": r.s("full_name"), "role": r.s("role"), "isActive": r.b("is_active"),
        "lastLoginAt": r.os("last_login_at"), "createdAt": r.s("created_at"), "projectIds": ids, "phone": r.os("phone"),
        "avatarUrl": avatar_url(&r.s("id"), r.os("avatar_updated_at")), "propertyCount": r.i("property_count"),
    })
}

async fn get(c: &Ctx, id: &str) -> ApiResult<Value> {
    if !is_uuid(id) {
        return bad("Validation failed (uuid is expected)");
    }
    match first(&c.db, &format!("{SELECT} WHERE u.id = ?"), &p![id]).await? {
        Some(r) => Ok(to_admin(&r)),
        None => not_found("Không tìm thấy người dùng"),
    }
}

pub async fn list(c: &mut Ctx) -> ApiResult<Response> {
    c.require("user.manage")?;
    let rows = query(&c.db, &format!("{SELECT} ORDER BY u.created_at"), &[]).await?;
    json_ok(&rows.iter().map(to_admin).collect::<Vec<_>>())
}

pub(crate) fn check_password(p: &str) -> ApiResult<()> {
    let n = p.chars().count();
    if n < 10 {
        return bad("Mật khẩu tối thiểu 10 ký tự");
    }
    if n > 200 {
        return bad("Mật khẩu quá dài");
    }
    Ok(())
}

fn check_name(s: &str) -> ApiResult<String> {
    let s = s.trim();
    let n = s.chars().count();
    if !(2..=255).contains(&n) {
        return bad("Họ tên từ 2 đến 255 ký tự");
    }
    Ok(s.to_string())
}

fn read_phone(b: &Value) -> ApiResult<Option<Option<String>>> {
    match opt_str(b, "phone")? {
        None => Ok(None),
        Some(None) => Ok(Some(None)),
        Some(Some(s)) if s.chars().count() > 30 => bad("Số điện thoại quá dài"),
        Some(Some(s)) => Ok(Some(normalize_contact_phone(&s)?)),
    }
}

pub async fn create(c: &mut Ctx) -> ApiResult<Response> {
    let actor = c.require("user.manage")?;
    let b = c.body().await?;
    let email = req_str(&b, "email")?.trim().to_lowercase();
    if !crate::util::is_email(&email) || email.len() > 255 {
        return bad("Email không hợp lệ");
    }
    let name = check_name(&req_str(&b, "fullName")?)?;
    let role = req_str(&b, "role")?;
    if !ROLES.contains(&role.as_str()) {
        return bad("Vai trò không hợp lệ");
    }
    let password = req_str(&b, "password")?;
    check_password(&password)?;
    let phone = read_phone(&b)?.flatten();
    if first(&c.db, "SELECT 1 AS x FROM users WHERE lower(email) = ?", &p![&email]).await?.is_some() {
        return conflict("Email đã tồn tại");
    }
    let id = new_id();
    let now = now_iso();
    batch(
        &c.db,
        vec![
            (
                "INSERT INTO users (id, email, full_name, phone, password_hash, role, is_active, created_by, updated_by, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)"
                    .into(),
                p![&id, &email, &name, phone, hash_password(&password), &role, &actor.id, &actor.id, &now, &now],
            ),
            c.audit_stmt(Some(&actor.id), "user.create", "user", Some(&id), json!({ "email": email, "role": role })),
        ],
    )
    .await
    .map_err(|e| if format!("{e:?}").contains("UNIQUE") { ApiError::Conflict("Email đã tồn tại".into()) } else { e })?;
    json_status(&get(c, &id).await?, 201)
}

pub async fn update(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let actor = c.require("user.manage")?;
    let b = c.body().await?;
    let role = match b.get("role") {
        None => None,
        Some(Value::String(r)) if ROLES.contains(&r.as_str()) => Some(r.clone()),
        _ => return bad("Vai trò không hợp lệ"),
    };
    let active = opt_bool(&b, "isActive")?;
    // Chống tự khoá mình hoặc tự hạ quyền (tránh hệ thống mất SUPER_ADMIN)
    if actor.id == id && (role.as_deref().map(|r| r != actor.role).unwrap_or(false) || active == Some(false)) {
        return bad("Không thể tự đổi vai trò hoặc tự khóa tài khoản của chính mình");
    }
    get(c, id).await?;
    let mut sets: Vec<&str> = vec![];
    let mut params: Vec<P> = vec![];
    let mut detail = json!({});
    if let Some(n) = b.get("fullName") {
        let n = check_name(n.as_str().unwrap_or(""))?;
        sets.push("full_name = ?");
        detail["fullName"] = json!(n);
        params.push(n.into());
    }
    if let Some(ph) = read_phone(&b)? {
        sets.push("phone = ?");
        detail["phone"] = json!(ph);
        params.push(ph.into());
    }
    if let Some(r) = &role {
        sets.push("role = ?");
        detail["role"] = json!(r);
        params.push(r.into());
    }
    if let Some(a) = active {
        sets.push("is_active = ?");
        detail["isActive"] = json!(a);
        params.push(a.into());
    }
    let password = match b.get("password") {
        None => None,
        Some(Value::String(p)) => {
            check_password(p)?;
            Some(p.clone())
        }
        _ => return bad("Mật khẩu không hợp lệ"),
    };
    if let Some(pw) = &password {
        sets.push("password_hash = ?");
        detail["passwordChanged"] = json!(true);
        params.push(hash_password(pw).into());
    }
    let mut stmts = vec![];
    if !sets.is_empty() {
        params.extend(p![&actor.id, now_iso(), id]);
        stmts.push((format!("UPDATE users SET {}, updated_by = ?, updated_at = ? WHERE id = ?", sets.join(", ")), params));
    }
    stmts.push(c.audit_stmt(Some(&actor.id), "user.update", "user", Some(id), detail));
    batch(&c.db, stmts).await?;
    // Khoá tài khoản, đổi mật khẩu hoặc đổi vai trò → đăng xuất mọi phiên hiện có
    if active == Some(false) || password.is_some() || role.is_some() {
        revoke_all_sessions(c, id).await?;
    }
    json_ok(&get(c, id).await?)
}

/// Xoá hẳn người dùng (DELETE /admin/users/:id?transferTo=<id người nhận tin>).
/// Tin đăng không bị xoá: còn tin thì bắt buộc chọn người nhận (người này thành "Nhân viên tư vấn" của tin).
/// Phiên đăng nhập và quyền dự án xoá theo; nhật ký giữ lại email, họ tên của người bị xoá.
pub async fn delete(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let actor = c.require("user.manage")?;
    if actor.id == id {
        return bad("Không thể tự xóa tài khoản của chính mình");
    }
    let target = get(c, id).await?;
    let count = target.i("propertyCount");
    let transfer = c.q("transferTo").map(str::to_lowercase);
    if count > 0 {
        let Some(to) = &transfer else {
            return conflict(format!("Người này đang có {count} tin đăng. Hãy chọn người nhận các tin này trước khi xóa."));
        };
        if to == id {
            return bad("Người nhận tin phải là người khác");
        }
        let to_user = get(c, to).await?;
        let role = to_user.s("role");
        if !to_user.b("isActive") || !has_permission(&role, "property.manage") {
            return bad("Người nhận tin phải đang hoạt động và có quyền quản lý sản phẩm");
        }
        if !has_global_scope(&role) {
            let missing = query(
                &c.db,
                "SELECT DISTINCT p.code FROM properties pr JOIN projects p ON p.id = pr.project_id
                  WHERE pr.created_by = ? AND pr.project_id NOT IN (SELECT project_id FROM project_user_access WHERE user_id = ?) ORDER BY p.code",
                &p![id, to],
            )
            .await?;
            if !missing.is_empty() {
                let codes: Vec<String> = missing.iter().map(|r| r.s("code")).collect();
                return bad(format!("Người nhận chưa được cấp dự án: {}. Hãy cấp dự án cho người này trước.", codes.join(", ")));
            }
        }
    }
    let mut stmts = vec![];
    if count > 0 {
        stmts.push(("UPDATE properties SET created_by = ? WHERE created_by = ?".to_string(), p![transfer.clone(), id]));
    }
    stmts.push(("DELETE FROM sessions WHERE user_id = ?".into(), p![id]));
    stmts.push(("DELETE FROM project_user_access WHERE user_id = ?".into(), p![id]));
    stmts.push(("DELETE FROM users WHERE id = ?".into(), p![id]));
    let detail = json!({
        "email": target.s("email"), "fullName": target.s("fullName"), "role": target.s("role"),
        "properties": count, "transferredTo": if count > 0 { transfer } else { None },
    });
    stmts.push(c.audit_stmt(Some(&actor.id), "user.delete", "user", Some(id), detail));
    batch(&c.db, stmts).await?;
    let _ = c.bucket.delete(avatar_key(id)).await;
    Ok(Response::empty()?.with_status(204))
}

pub async fn set_projects(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let actor = c.require("user.manage")?;
    let b = c.body().await?;
    let Some(arr) = b.get("projectIds").and_then(Value::as_array) else { return bad("projectIds phải là mảng") };
    if arr.len() > 1000 {
        return bad("Tối đa 1000 dự án");
    }
    let mut ids: Vec<String> = vec![];
    for v in arr {
        match v.as_str() {
            Some(s) if is_uuid(s) => {
                let s = s.to_lowercase();
                if !ids.contains(&s) {
                    ids.push(s);
                }
            }
            _ => return bad("Mỗi phần tử projectIds phải là UUID"),
        }
    }
    get(c, id).await?;
    let mut found = 0;
    for chunk in ids.chunks(90) {
        let params: Vec<P> = chunk.iter().map(P::from).collect();
        found += first(&c.db, &format!("SELECT count(*) AS n FROM projects WHERE id IN ({})", placeholders(chunk.len())), &params).await?.map(|r| r.i("n")).unwrap_or(0);
    }
    if found as usize != ids.len() {
        return bad("Có dự án không tồn tại");
    }
    let now = now_iso();
    let mut stmts = vec![("DELETE FROM project_user_access WHERE user_id = ?".to_string(), p![id])];
    for pid in &ids {
        stmts.push(("INSERT INTO project_user_access (user_id, project_id, granted_by, granted_at) VALUES (?, ?, ?, ?)".into(), p![id, pid, &actor.id, &now]));
    }
    stmts.push(c.audit_stmt(Some(&actor.id), "user.set_projects", "user", Some(id), json!({ "projectIds": ids })));
    batch(&c.db, stmts).await?;
    json_ok(&get(c, id).await?)
}

pub async fn set_avatar(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let actor = c.require("user.manage")?;
    get(c, id).await?;
    let form = storage::read_form(c).await?;
    let Some((_, data)) = storage::form_file(&form, "file", MAX_AVATAR_MB).await? else { return bad("Chưa chọn ảnh (trường \"file\")") };
    let mime = match storage::sniff(&data[..data.len().min(64)]) {
        Some(Magic::Jpg) => "image/jpeg",
        Some(Magic::Png) => "image/png",
        Some(Magic::Webp) => "image/webp",
        _ => return bad("Ảnh chân dung phải là JPG, PNG hoặc WebP"),
    };
    match storage::image_size(&data) {
        Some((w, h)) if w <= AVATAR_MAX_PX && h <= AVATAR_MAX_PX => {}
        Some(_) => return bad("Ảnh chân dung quá lớn – hãy tải lại trang quản trị rồi thử lại"),
        None => return bad("Ảnh bị hỏng"),
    }
    storage::put(&c.bucket, &avatar_key(id), data, mime).await?;
    let now = now_iso();
    batch(
        &c.db,
        vec![
            ("UPDATE users SET avatar_updated_at = ?, updated_by = ?, updated_at = ? WHERE id = ?".into(), p![&now, &actor.id, &now, id]),
            c.audit_stmt(Some(&actor.id), "user.avatar", "user", Some(id), json!({})),
        ],
    )
    .await?;
    json_status(&get(c, id).await?, 201)
}

pub async fn remove_avatar(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let actor = c.require("user.manage")?;
    get(c, id).await?;
    let now = now_iso();
    batch(
        &c.db,
        vec![
            ("UPDATE users SET avatar_updated_at = NULL, updated_by = ?, updated_at = ? WHERE id = ?".into(), p![&actor.id, &now, id]),
            c.audit_stmt(Some(&actor.id), "user.avatar_remove", "user", Some(id), json!({})),
        ],
    )
    .await?;
    let _ = c.bucket.delete(avatar_key(id)).await;
    json_ok(&get(c, id).await?)
}

/// Ảnh chân dung công khai: chỉ của nhân viên đang hoạt động (không phải tài khoản khách hàng).
pub async fn public_avatar(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    if !is_uuid(id)
        || first(&c.db, "SELECT 1 AS x FROM users WHERE id = ? AND is_active = 1 AND role <> 'CUSTOMER' AND avatar_updated_at IS NOT NULL", &p![id])
            .await?
            .is_none()
    {
        return not_found("Không có ảnh");
    }
    let key = avatar_key(id);
    storage::serve(c, Serve { key: &key, mime: "", cache: "public, max-age=86400", download_name: None, inline: false }, "Không có ảnh").await
}
