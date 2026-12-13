//! Liên hệ: khách gửi yêu cầu tư vấn (/lien-he), quản trị xem và xử lý.
use serde_json::{json, Value};
use worker::Response;

use crate::core::*;
use crate::p;
use crate::util::{is_email, like_pattern, normalize_phone};

const LIMIT_IP: i64 = 5;
const LIMIT_PHONE: i64 = 3;
const STATUSES: [&str; 3] = ["new", "done", "spam"];

fn clean(s: &str, keep_newlines: bool) -> String {
    let s = s.replace("\r\n", "\n").replace('\r', "\n");
    let mapped: String = s.chars().map(|c| if c.is_control() && !(keep_newlines && c == '\n') { ' ' } else { c }).collect();
    let mut out = String::new();
    let mut prev_space = false;
    for c in mapped.chars() {
        let sp = c == ' ' || c == '\t';
        if sp && prev_space {
            continue;
        }
        prev_space = sp;
        out.push(if c == '\t' { ' ' } else { c });
    }
    out.trim().to_string()
}

const SELECT: &str = "SELECT c.id, c.full_name, c.phone, c.email, c.project_id, p.name AS project_name, c.message, c.status, c.note,
  c.created_at, c.handled_at, u.full_name AS handled_by_name
  FROM contact_messages c LEFT JOIN projects p ON p.id = c.project_id LEFT JOIN users u ON u.id = c.handled_by";

fn to_message(r: &Value) -> Value {
    json!({
        "id": r.s("id"), "fullName": r.s("full_name"), "phone": r.s("phone"), "email": r.os("email"), "projectId": r.os("project_id"),
        "projectName": r.os("project_name"), "message": r.os("message"), "status": r.s("status"), "note": r.os("note"),
        "createdAt": r.s("created_at"), "handledAt": r.os("handled_at"), "handledByName": r.os("handled_by_name"),
    })
}

pub async fn create(c: &mut Ctx) -> ApiResult<Response> {
    let body = c.body().await?;
    // Ô ẩn "website": máy gửi rác hay điền → bỏ qua, vẫn trả "đã gửi".
    if body.get("website").and_then(Value::as_str).map(|s| !s.trim().is_empty()).unwrap_or(false) {
        return json_ok(&json!({ "ok": true }));
    }
    let str_of = |k: &str| -> Option<String> {
        match body.get(k) {
            None | Some(Value::Null) => Some(String::new()),
            Some(Value::String(s)) => Some(s.clone()),
            _ => None,
        }
    };
    let (Some(name), Some(phone_raw), Some(email_raw), Some(msg_raw), Some(pid)) =
        (str_of("fullName"), str_of("phone"), str_of("email"), str_of("message"), str_of("projectId"))
    else {
        return bad("Dữ liệu gửi lên không hợp lệ.");
    };
    let full_name = clean(&name, false);
    let n = full_name.chars().count();
    if !(2..=100).contains(&n) {
        return bad("Vui lòng nhập họ tên (2–100 ký tự).");
    }
    let Some(phone) = normalize_phone(&phone_raw, 8) else { return bad("Số điện thoại không hợp lệ, VD: 0983 072 038.") };
    let email = Some(clean(&email_raw, false).to_lowercase()).filter(|s| !s.is_empty());
    if let Some(e) = &email {
        if e.len() > 200 || !is_email(e) {
            return bad("Email không hợp lệ.");
        }
    }
    let message = Some(clean(&msg_raw, true)).filter(|s| !s.is_empty());
    if message.as_ref().map(|m| m.chars().count() > 2000).unwrap_or(false) {
        return bad("Nội dung tối đa 2000 ký tự.");
    }
    let mut project_id: Option<String> = None;
    let pid = pid.trim().to_lowercase();
    if !pid.is_empty() {
        if !is_uuid(&pid) {
            return bad("Dự án không hợp lệ.");
        }
        let p = first(&c.db, "SELECT id FROM projects WHERE id = ? AND status = 'published' AND visibility = 'public'", &p![&pid]).await?;
        if p.is_none() {
            return bad("Dự án không hợp lệ.");
        }
        project_id = Some(pid);
    }
    let ip = c.ip().unwrap_or_else(|| "-".into());
    let counts = first(
        &c.db,
        "SELECT sum(CASE WHEN ip = ? THEN 1 ELSE 0 END) AS by_ip,
                sum(CASE WHEN phone = ? AND created_at > ? THEN 1 ELSE 0 END) AS by_phone
           FROM contact_messages WHERE created_at > ?",
        &p![&ip, &phone, iso_offset(-600_000.0), iso_offset(-3_600_000.0)],
    )
    .await?
    .unwrap_or_default();
    if counts.i("by_ip") >= LIMIT_IP || counts.i("by_phone") >= LIMIT_PHONE {
        return Err(ApiError::TooMany("Bạn đã gửi nhiều yêu cầu trong thời gian ngắn. Vui lòng thử lại sau hoặc gọi hotline.".into(), 600));
    }
    let ua: Option<String> = c.user_agent.clone().map(|s| s.chars().take(300).collect());
    exec(
        &c.db,
        "INSERT INTO contact_messages (id, full_name, phone, email, project_id, message, ip, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        &p![new_id(), full_name, phone, email, project_id, message, ip, ua, now_iso()],
    )
    .await?;
    json_status(&json!({ "ok": true }), 201)
}

pub async fn list(c: &mut Ctx) -> ApiResult<Response> {
    c.require("contacts.manage")?;
    let mut where_ = vec![];
    let mut params: Vec<P> = vec![];
    match c.q("status") {
        Some(s) if STATUSES.contains(&s) => {
            where_.push("c.status = ?".to_string());
            params.push(s.into());
        }
        Some(_) => return bad("Trạng thái không hợp lệ."),
        None => where_.push("c.status <> 'spam'".into()),
    }
    if let Some(q) = c.q("q").map(str::trim).filter(|s| !s.is_empty()) {
        let like = like_pattern(q);
        where_.push(
            "(c.full_name LIKE ? ESCAPE '\\' OR c.phone LIKE ? ESCAPE '\\' OR c.email LIKE ? ESCAPE '\\' OR c.message LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\')"
                .into(),
        );
        for _ in 0..5 {
            params.push(P::from(&like));
        }
    }
    let w = format!("WHERE {}", where_.join(" AND "));
    let limit = clamp_limit(c.q("limit"), 30, 100);
    let offset = offset_of(c.q("offset"));
    let total = first(&c.db, &format!("SELECT count(*) AS n FROM contact_messages c LEFT JOIN projects p ON p.id = c.project_id {w}"), &params)
        .await?
        .map(|r| r.i("n"))
        .unwrap_or(0);
    let mut lp = params.clone();
    lp.extend(p![limit, offset]);
    let rows = query(&c.db, &format!("{SELECT} {w} ORDER BY (c.status = 'new') DESC, c.created_at DESC, c.id LIMIT ? OFFSET ?"), &lp).await?;
    let new_count = first(&c.db, "SELECT count(*) AS n FROM contact_messages WHERE status = 'new'", &[]).await?.map(|r| r.i("n")).unwrap_or(0);
    let mut out = page(rows.iter().map(to_message).collect(), total, limit, offset);
    out["newCount"] = json!(new_count);
    json_ok(&out)
}

pub async fn update(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("contacts.manage")?;
    if !is_uuid(id) {
        return bad("Validation failed (uuid is expected)");
    }
    let body = c.body().await?;
    let mut sets: Vec<String> = vec![];
    let mut params: Vec<P> = vec![];
    if let Some(st) = body.get("status") {
        let Some(st) = st.as_str().filter(|s| STATUSES.contains(s)) else { return bad("Trạng thái không hợp lệ.") };
        sets.push("status = ?".into());
        params.push(st.into());
        if st == "new" {
            sets.push("handled_by = NULL, handled_at = NULL".into());
        } else {
            sets.push("handled_by = ?, handled_at = ?".into());
            params.extend(p![&u.id, now_iso()]);
        }
    }
    let mut note_changed = false;
    if let Some(n) = body.get("note") {
        let note = match n {
            Value::Null => String::new(),
            Value::String(s) => clean(s, true),
            _ => return bad("Ghi chú không hợp lệ."),
        };
        if note.chars().count() > 2000 {
            return bad("Ghi chú tối đa 2000 ký tự.");
        }
        sets.push("note = ?".into());
        params.push(Some(note).filter(|s| !s.is_empty()).into());
        note_changed = true;
    }
    if !sets.is_empty() {
        params.push(id.into());
        let n = exec(&c.db, &format!("UPDATE contact_messages SET {} WHERE id = ?", sets.join(", ")), &params).await?;
        if n == 0 {
            return not_found("Không tìm thấy liên hệ.");
        }
        let mut detail = json!({ "status": body.get("status") });
        if note_changed {
            detail["note"] = json!("đã sửa");
        }
        c.audit(Some(&u.id), "contact.update", "contact_message", Some(id), detail).await?;
    }
    match first(&c.db, &format!("{SELECT} WHERE c.id = ?"), &p![id]).await? {
        Some(r) => json_ok(&to_message(&r)),
        None => not_found("Không tìm thấy liên hệ."),
    }
}
