//! Đăng nhập, phiên, phân quyền theo vai trò (RBAC) và phạm vi dự án, nhật ký thao tác.
//! Định dạng mật khẩu giữ nguyên như hệ cũ (scrypt:N:r:p:salt:key) để tài khoản chuyển sang vẫn đăng nhập được.
use base64::{engine::general_purpose::STANDARD as B64, engine::general_purpose::URL_SAFE_NO_PAD as B64URL, Engine};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use worker::Response;

use crate::core::*;
use crate::p;

pub const SESSION_COOKIE: &str = "vreg_session";
pub const SESSION_TTL_MS: f64 = 8.0 * 60.0 * 60.0 * 1000.0;
const LOGIN_MAX_FAILURES: i64 = 5;
const LOGIN_WINDOW_MS: f64 = 15.0 * 60.0 * 1000.0;

pub const ROLES: [&str; 5] = ["SUPER_ADMIN", "ADMIN", "GIS_EDITOR", "SALES", "CUSTOMER"];

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthUser {
    pub id: String,
    pub email: String,
    pub full_name: String,
    pub role: String,
    pub permissions: Vec<&'static str>,
}

/// Ma trận quyền theo vai trò – nguồn quyết định duy nhất (giống apps/api/src/auth/permissions.ts).
pub fn permissions_of(role: &str) -> Vec<&'static str> {
    match role {
        "SUPER_ADMIN" => vec![
            "admin.access", "project.read", "project.create", "project.update", "project.archive", "project.delete", "layer.manage",
            "layer.publish", "user.manage", "audit.read", "property.manage", "property.status", "property.publish", "property.delete", "scene.manage",
            "scene.publish", "news.manage", "news.publish", "documents.manage", "documents.publish", "settings.manage", "contacts.manage",
        ],
        "ADMIN" => vec![
            "admin.access", "project.read", "project.create", "project.update", "project.archive", "layer.manage", "layer.publish",
            "audit.read", "property.manage", "property.status", "property.publish", "property.delete", "scene.manage", "scene.publish", "news.manage",
            "news.publish", "documents.manage", "documents.publish", "settings.manage", "contacts.manage",
        ],
        "GIS_EDITOR" => vec!["admin.access", "project.read", "layer.manage", "property.manage", "scene.manage"],
        "SALES" => vec!["admin.access", "project.read", "property.manage", "property.status"],
        _ => vec![],
    }
}

pub fn has_permission(role: &str, p: &str) -> bool {
    permissions_of(role).contains(&p)
}

/// SALES chỉ xem/sửa sản phẩm do chính mình đăng.
pub fn own_properties_only(role: &str) -> bool {
    role == "SALES"
}

pub fn has_global_scope(role: &str) -> bool {
    role == "SUPER_ADMIN"
}

fn to_user(r: &Value) -> AuthUser {
    let role = r.s("role");
    AuthUser { id: r.s("id"), email: r.s("email"), full_name: r.s("full_name"), permissions: permissions_of(&role), role }
}

// ---------------------------------------------------------------- Mật khẩu

const N_LOG2: u8 = 14; // N = 16384
const R: u32 = 8;
const PP: u32 = 1;

pub fn hash_password(password: &str) -> String {
    let salt = random_bytes(16);
    let params = scrypt::Params::new(N_LOG2, R, PP, 64).expect("scrypt params");
    let mut key = [0u8; 64];
    scrypt::scrypt(password.as_bytes(), &salt, &params, &mut key).expect("scrypt");
    format!("scrypt:16384:{R}:{PP}:{}:{}", B64.encode(&salt), B64.encode(key))
}

pub fn verify_password(password: &str, stored: &str) -> bool {
    let parts: Vec<&str> = stored.split(':').collect();
    if parts.len() != 6 || parts[0] != "scrypt" {
        return false;
    }
    let (Ok(n), Ok(r), Ok(p)) = (parts[1].parse::<u64>(), parts[2].parse::<u32>(), parts[3].parse::<u32>()) else { return false };
    if !n.is_power_of_two() || n < 2 {
        return false;
    }
    let (Ok(salt), Ok(expected)) = (B64.decode(parts[4]), B64.decode(parts[5])) else { return false };
    if expected.is_empty() || expected.len() > 128 {
        return false;
    }
    let Ok(params) = scrypt::Params::new(n.trailing_zeros() as u8, r, p, expected.len()) else { return false };
    let mut actual = vec![0u8; expected.len()];
    if scrypt::scrypt(password.as_bytes(), &salt, &params, &mut actual).is_err() {
        return false;
    }
    // so sánh thời gian hằng
    actual.iter().zip(expected.iter()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

fn dummy_hash() -> String {
    format!("scrypt:16384:8:1:AAAAAAAAAAAAAAAAAAAAAA==:{}", B64.encode([0u8; 64]))
}

pub fn hash_token(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

// ---------------------------------------------------------------- Phiên

/// Đọc người dùng của phiên còn hiệu lực (cookie vreg_session).
pub async fn load_session(c: &mut Ctx) -> ApiResult<()> {
    let Some(token) = c.session_token.clone() else { return Ok(()) };
    if token.is_empty() || token.len() > 200 {
        return Ok(());
    }
    let row = first(
        &c.db,
        "SELECT u.id, u.email, u.full_name, u.role FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.is_active = 1",
        &p![hash_token(&token), now_iso()],
    )
    .await?;
    c.user = row.as_ref().map(to_user);
    Ok(())
}

impl Ctx {
    /// Bắt buộc đăng nhập.
    pub fn user(&self) -> ApiResult<&AuthUser> {
        self.user.as_ref().ok_or_else(|| ApiError::Unauthorized("Vui lòng đăng nhập".into()))
    }

    /// Bắt buộc đăng nhập + có quyền theo vai trò.
    pub fn require(&self, perm: &str) -> ApiResult<AuthUser> {
        let u = self.user()?;
        if !has_permission(&u.role, perm) {
            return forbidden("Bạn không có quyền thực hiện thao tác này");
        }
        Ok(u.clone())
    }

    /// 'all' (None) với SUPER_ADMIN; ngược lại danh sách id dự án được cấp.
    pub async fn scope(&self, u: &AuthUser) -> ApiResult<Option<Vec<String>>> {
        if has_global_scope(&u.role) {
            return Ok(None);
        }
        let rows = query(&self.db, "SELECT project_id FROM project_user_access WHERE user_id = ?", &p![&u.id]).await?;
        Ok(Some(rows.iter().map(|r| r.s("project_id")).collect()))
    }

    /// 404 (không phải 403) khi dự án nằm ngoài phạm vi – không lộ sự tồn tại.
    pub async fn assert_access(&self, u: &AuthUser, project_id: &str) -> ApiResult<()> {
        if has_global_scope(&u.role) {
            return Ok(());
        }
        let ok = first(&self.db, "SELECT 1 AS ok FROM project_user_access WHERE user_id = ? AND project_id = ?", &p![&u.id, project_id]).await?;
        if ok.is_none() {
            return not_found("Không tìm thấy dự án");
        }
        Ok(())
    }

    pub async fn in_scope(&self, u: &AuthUser, project_ids: &[String]) -> ApiResult<bool> {
        match self.scope(u).await? {
            None => Ok(true),
            Some(s) => Ok(project_ids.iter().all(|id| s.contains(id))),
        }
    }

    /// Ghi nhật ký thao tác.
    pub async fn audit(&self, actor: Option<&str>, action: &str, entity_type: &str, entity_id: Option<&str>, detail: Value) -> ApiResult<()> {
        let (sql, p) = self.audit_stmt(actor, action, entity_type, entity_id, detail);
        exec(&self.db, &sql, &p).await?;
        Ok(())
    }

    /// Câu lệnh ghi nhật ký – dùng trong batch cùng thao tác nghiệp vụ.
    pub fn audit_stmt(&self, actor: Option<&str>, action: &str, entity_type: &str, entity_id: Option<&str>, detail: Value) -> (String, Vec<P>) {
        (
            "INSERT INTO audit_logs (id, actor_id, action, entity_type, entity_id, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)".into(),
            p![new_id(), actor, action, entity_type, entity_id, detail.to_string(), self.ip(), now_iso()],
        )
    }

    fn secure_cookie(&self) -> bool {
        self.var("ENVIRONMENT").map(|e| e == "production").unwrap_or(true)
    }

    pub fn session_cookie(&self, token: &str, max_age_s: i64) -> String {
        let secure = if self.secure_cookie() { "; Secure" } else { "" };
        format!("{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age_s}{secure}")
    }
}

// ---------------------------------------------------------------- Endpoint auth

pub async fn login(c: &mut Ctx) -> ApiResult<Response> {
    let body = c.body().await?;
    let email = body.get("email").and_then(Value::as_str).unwrap_or("").trim().to_lowercase();
    let password = body.get("password").and_then(Value::as_str).unwrap_or("").to_string();
    if email.len() > 255 || !email.contains('@') || email.starts_with('@') || email.ends_with('@') {
        return bad("Email không hợp lệ");
    }
    if password.is_empty() || password.chars().count() > 200 {
        return bad("Mật khẩu không hợp lệ");
    }
    let key = format!("{}|{}", c.ip().unwrap_or_else(|| "-".into()), email);
    let since = iso_offset(-LOGIN_WINDOW_MS);
    let fails = first(&c.db, "SELECT count(*) AS n FROM login_failures WHERE key = ? AND created_at > ?", &p![&key, &since]).await?;
    if fails.map(|r| r.i("n")).unwrap_or(0) >= LOGIN_MAX_FAILURES {
        return Err(ApiError::TooMany("Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau 15 phút.".into(), 900));
    }

    let user = first(&c.db, "SELECT id, email, full_name, role, password_hash, is_active FROM users WHERE lower(email) = ?", &p![&email]).await?;
    // Luôn chạy verify (kể cả khi không có user) để không lộ email nào tồn tại qua thời gian phản hồi.
    let hash = user.as_ref().map(|u| u.s("password_hash")).unwrap_or_else(dummy_hash);
    let ok = verify_password(&password, &hash);
    let user = match user {
        Some(u) if ok && u.b("is_active") => u,
        other => {
            let uid = other.as_ref().map(|u| u.s("id"));
            batch(
                &c.db,
                vec![
                    ("INSERT INTO login_failures (key, created_at) VALUES (?, ?)".into(), p![&key, now_iso()]),
                    ("DELETE FROM login_failures WHERE created_at < ?".into(), p![iso_offset(-LOGIN_WINDOW_MS * 4.0)]),
                    c.audit_stmt(uid.as_deref(), "auth.login_failed", "user", uid.as_deref(), json!({ "email": email })),
                ],
            )
            .await?;
            return Err(ApiError::Unauthorized("Email hoặc mật khẩu không đúng".into()));
        }
    };

    let token = B64URL.encode(random_bytes(32));
    let uid = user.s("id");
    let ua: Option<String> = c.user_agent.clone().map(|s| s.chars().take(500).collect());
    batch(
        &c.db,
        vec![
            (
                "INSERT INTO sessions (id, user_id, token_hash, ip, user_agent, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)".into(),
                p![new_id(), &uid, hash_token(&token), c.ip(), ua, iso_offset(SESSION_TTL_MS), now_iso()],
            ),
            ("UPDATE users SET last_login_at = ? WHERE id = ?".into(), p![now_iso(), &uid]),
            ("DELETE FROM login_failures WHERE key = ?".into(), p![&key]),
            ("DELETE FROM sessions WHERE expires_at < ?".into(), p![iso_offset(-7.0 * 86_400_000.0)]),
            c.audit_stmt(Some(&uid), "auth.login", "user", Some(&uid), json!({})),
        ],
    )
    .await?;
    let mut r = Response::from_json(&to_user(&user))?;
    r.headers_mut().set("Set-Cookie", &c.session_cookie(&token, (SESSION_TTL_MS / 1000.0) as i64))?;
    Ok(r)
}

pub async fn logout(c: &mut Ctx) -> ApiResult<Response> {
    if let Some(token) = c.session_token.clone() {
        exec(&c.db, "UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL", &p![now_iso(), hash_token(&token)]).await?;
        if let Some(u) = c.user.clone() {
            c.audit(Some(&u.id), "auth.logout", "user", Some(&u.id), json!({})).await?;
        }
    }
    let mut r = Response::empty()?.with_status(204);
    r.headers_mut().set("Set-Cookie", &c.session_cookie("", 0))?;
    Ok(r)
}

pub async fn me(c: &mut Ctx) -> ApiResult<Response> {
    json_ok(c.user()?)
}

/// Người dùng tự đổi mật khẩu: phải nhập đúng mật khẩu hiện tại (giới hạn số lần sai như đăng nhập).
/// Giữ phiên đang dùng, đăng xuất mọi thiết bị khác.
pub async fn change_password(c: &mut Ctx) -> ApiResult<Response> {
    let u = c.user()?.clone();
    let b = c.body().await?;
    let current = b.get("currentPassword").and_then(Value::as_str).unwrap_or("").to_string();
    let new = b.get("newPassword").and_then(Value::as_str).unwrap_or("").to_string();
    if current.is_empty() || current.chars().count() > 200 {
        return bad("Vui lòng nhập mật khẩu hiện tại");
    }
    crate::users::check_password(&new)?;
    if new == current {
        return bad("Mật khẩu mới phải khác mật khẩu hiện tại");
    }
    let key = format!("password|{}", u.id);
    let fails = first(&c.db, "SELECT count(*) AS n FROM login_failures WHERE key = ? AND created_at > ?", &p![&key, iso_offset(-LOGIN_WINDOW_MS)]).await?;
    if fails.map(|r| r.i("n")).unwrap_or(0) >= LOGIN_MAX_FAILURES {
        return Err(ApiError::TooMany("Nhập sai mật khẩu quá nhiều lần. Vui lòng thử lại sau 15 phút.".into(), 900));
    }
    let hash = first(&c.db, "SELECT password_hash FROM users WHERE id = ?", &p![&u.id]).await?.map(|r| r.s("password_hash")).unwrap_or_default();
    if !verify_password(&current, &hash) {
        exec(&c.db, "INSERT INTO login_failures (key, created_at) VALUES (?, ?)", &p![&key, now_iso()]).await?;
        return bad("Mật khẩu hiện tại không đúng");
    }
    let now = now_iso();
    let keep = c.session_token.as_deref().map(hash_token).unwrap_or_default();
    batch(
        &c.db,
        vec![
            ("UPDATE users SET password_hash = ?, updated_by = ?, updated_at = ? WHERE id = ?".into(), p![hash_password(&new), &u.id, &now, &u.id]),
            ("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND token_hash <> ? AND revoked_at IS NULL".into(), p![&now, &u.id, keep]),
            ("DELETE FROM login_failures WHERE key = ?".into(), p![&key]),
            c.audit_stmt(Some(&u.id), "auth.password_change", "user", Some(&u.id), json!({})),
        ],
    )
    .await?;
    Ok(Response::empty()?.with_status(204))
}

pub async fn revoke_all_sessions(c: &Ctx, user_id: &str) -> ApiResult<()> {
    exec(&c.db, "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL", &p![now_iso(), user_id]).await?;
    Ok(())
}

// ---------------------------------------------------------------- Nhật ký (quản trị)

pub async fn audit_list(c: &mut Ctx) -> ApiResult<Response> {
    let u = c.require("audit.read")?;
    let mut where_ = vec![];
    let mut params: Vec<P> = vec![];
    if !has_global_scope(&u.role) {
        where_.push("a.entity_type = 'project' AND a.entity_id IN (SELECT project_id FROM project_user_access WHERE user_id = ?)".to_string());
        params.push(u.id.clone().into());
    }
    if let Some(t) = c.q("entityType") {
        where_.push("a.entity_type = ?".into());
        params.push(t.into());
    }
    if let Some(id) = c.q("entityId") {
        if !is_uuid(id) {
            return bad("entityId không hợp lệ");
        }
        where_.push("a.entity_id = ?".into());
        params.push(id.into());
    }
    let limit = clamp_limit(c.q("limit"), 100, 500);
    params.push(limit.into());
    let sql = format!(
        "SELECT a.id, a.actor_id, u.email AS actor_email, a.action, a.entity_type, a.entity_id, a.detail, a.ip, a.created_at
           FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id {} ORDER BY a.created_at DESC LIMIT ?",
        if where_.is_empty() { String::new() } else { format!("WHERE {}", where_.join(" AND ")) }
    );
    let rows = query(&c.db, &sql, &params).await?;
    let out: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "id": r.s("id"), "actorId": r.os("actor_id"), "actorEmail": r.os("actor_email"), "action": r.s("action"),
                "entityType": r.s("entity_type"), "entityId": r.os("entity_id"), "detail": r.j("detail", json!({})),
                "ip": r.os("ip"), "createdAt": r.s("created_at"),
            })
        })
        .collect();
    json_ok(&out)
}
