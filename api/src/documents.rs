//! Kho tài liệu: công khai (danh sách, nhóm, tải file, tải cả bộ ZIP) và quản trị (soạn, tải file, công bố).
use serde_json::{json, Value};
use worker::Response;

use crate::core::*;
use crate::p;
use crate::storage::{self, Magic, Serve, ZipEntry};
use crate::util::{like_pattern, slugify};

const MAX_DOCUMENT_MB: f64 = 50.0;
/// File lớn gửi theo từng phần (R2 multipart, phần 8 MB) – giới hạn mỗi file
const MAX_LARGE_DOCUMENT_MB: f64 = 500.0;
const MAX_FILES: usize = 50;
const DOWNLOAD_DEDUPE_MS: f64 = 600_000.0;
const CATEGORIES: [&str; 4] = ["so-do", "bieu-mau", "van-ban", "khac"];

/// Đuôi file → (định dạng thật bắt buộc, MIME, xem ngay được trên trình duyệt)
fn file_type(ext: &str) -> Option<(Magic, &'static str, bool)> {
    Some(match ext {
        "pdf" => (Magic::Pdf, "application/pdf", true),
        "doc" => (Magic::Ole, "application/msword", false),
        "docx" => (Magic::Zip, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", false),
        "xls" => (Magic::Ole, "application/vnd.ms-excel", false),
        "xlsx" => (Magic::Zip, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", false),
        "ppt" => (Magic::Ole, "application/vnd.ms-powerpoint", false),
        "pptx" => (Magic::Zip, "application/vnd.openxmlformats-officedocument.presentationml.presentation", false),
        "jpg" | "jpeg" => (Magic::Jpg, "image/jpeg", true),
        "png" => (Magic::Png, "image/png", true),
        "webp" => (Magic::Webp, "image/webp", true),
        "dwg" => (Magic::Dwg, "application/acad", false),
        "dxf" => (Magic::Dxf, "application/dxf", false),
        "zip" => (Magic::Zip, "application/zip", false),
        _ => return None,
    })
}
const EXTENSIONS: &str = "pdf, doc, docx, xls, xlsx, ppt, pptx, jpg, jpeg, png, webp, dwg, dxf, zip";

const PUBLIC_PROJECT: &str = "p.status = 'published' AND p.visibility = 'public'";
const HAS_LINKS: &str = "EXISTS (SELECT 1 FROM document_projects dp WHERE dp.document_id = d.id)";

fn public_doc() -> String {
    format!(
        "d.status = 'published' AND d.file_key IS NOT NULL AND (NOT {HAS_LINKS} OR EXISTS (
          SELECT 1 FROM document_projects dp JOIN projects p ON p.id = dp.project_id WHERE dp.document_id = d.id AND {PUBLIC_PROJECT}))"
    )
}

fn columns(only_public: bool) -> String {
    format!(
        "d.id, d.title, d.description, d.category,
         (SELECT json_group_array(json_object('id', x.id, 'name', x.name)) FROM (
            SELECT p.id, p.name FROM document_projects dp JOIN projects p ON p.id = dp.project_id
             WHERE dp.document_id = d.id{} ORDER BY p.name) x) AS projects,
         d.file_name, d.file_ext, d.file_size, d.file_key, d.file_version, d.status, d.published_at, d.download_count,
         d.created_at, d.updated_at, d.sort_order, u.full_name AS author_name,
         (SELECT json_group_array(json_object('id', f.id, 'name', f.file_name, 'ext', f.file_ext, 'size', f.file_size, 'key', f.file_key)) FROM (
            SELECT * FROM document_files WHERE document_id = d.id ORDER BY position, created_at) f) AS extra_files",
        if only_public { format!(" AND {PUBLIC_PROJECT}") } else { String::new() }
    )
}
const FROM: &str = "documents d LEFT JOIN users u ON u.id = d.created_by";
/** Thứ tự hiển thị (trang công khai và quản trị như nhau): thứ tự tự sắp → mới đăng/tạo trước. */
const ORDER: &str = "d.sort_order IS NULL, d.sort_order, COALESCE(d.published_at, d.created_at) DESC, d.id";

struct DocFile {
    id: String,
    name: String,
    ext: String,
    size: u64,
    url: String,
    key: String,
}

fn files_of(r: &Value) -> Vec<DocFile> {
    let (Some(key), Some(ext)) = (r.os("file_key"), r.os("file_ext")) else { return vec![] };
    let id = r.s("id");
    let mut out = vec![DocFile {
        id: "main".into(),
        name: r.os("file_name").unwrap_or_else(|| format!("tai-lieu.{ext}")),
        url: format!("/api/v1/documents/{id}/file?v={}", r.i("file_version")),
        size: r.f("file_size") as u64,
        ext,
        key,
    }];
    if let Some(extra) = r.j("extra_files", json!([])).as_array() {
        for x in extra {
            let fid = x.s("id");
            out.push(DocFile {
                url: format!("/api/v1/documents/{id}/files/{fid}?v=1"),
                id: fid,
                name: x.s("name"),
                ext: x.s("ext"),
                size: x.f("size") as u64,
                key: x.s("key"),
            });
        }
    }
    out
}

fn to_summary(r: &Value) -> Value {
    let files = files_of(r);
    let id = r.s("id");
    let extra: Vec<String> = files.iter().skip(1).map(|f| f.id.chars().take(4).collect()).collect();
    json!({
        "id": id, "title": r.s("title"), "description": r.os("description"), "category": r.s("category"),
        "projects": r.j("projects", json!([])), "fileName": r.os("file_name"), "fileExt": r.os("file_ext"), "fileSize": r.of("file_size").map(|f| f as i64),
        "fileUrl": r.os("file_key").map(|_| format!("/api/v1/documents/{id}/file?v={}", r.i("file_version"))),
        "files": files.iter().map(|f| json!({ "id": f.id, "name": f.name, "ext": f.ext, "size": f.size, "url": f.url })).collect::<Vec<_>>(),
        "bundleUrl": (files.len() >= 2).then(|| format!("/api/v1/documents/{id}/bundle?v={}-{}", r.i("file_version"), extra.join(""))),
        "publishedAt": r.os("published_at"), "downloadCount": r.i("download_count"), "updatedAt": r.s("updated_at"),
        // Link trang tài liệu /tai-lieu/<tên-không-dấu>-<8 ký tự đầu id> (tìm theo 8 ký tự cuối, đổi tên không hỏng link)
        "slug": format!("{}-{}", slugify(&r.s("title")), id.get(..8).unwrap_or(&id)),
    })
}

fn to_admin(r: &Value) -> Value {
    let mut v = to_summary(r);
    v["status"] = json!(r.s("status"));
    v["fileVersion"] = json!(r.i("file_version"));
    v["authorName"] = json!(r.os("author_name"));
    v["createdAt"] = json!(r.s("created_at"));
    v["sortOrder"] = json!(r.oi("sort_order"));
    v
}

fn project_ids_of(r: &Value) -> Vec<String> {
    r.j("projects", json!([])).as_array().map(|a| a.iter().filter_map(|p| p["id"].as_str().map(String::from)).collect()).unwrap_or_default()
}

// ---------------------------------------------------------------- Công khai

pub async fn list(c: &mut Ctx) -> ApiResult<Response> {
    let limit = clamp_limit(c.q("limit"), 20, 50);
    let offset = offset_of(c.q("offset"));
    let mut where_ = vec![public_doc()];
    let mut params: Vec<P> = vec![];
    match c.q("projectId") {
        Some("none") => where_.push(format!("NOT {HAS_LINKS}")),
        Some(pid) => {
            if !is_uuid(pid) {
                return json_ok(&page(vec![], 0, limit, offset));
            }
            where_.push(format!(
                "EXISTS (SELECT 1 FROM document_projects dp JOIN projects p ON p.id = dp.project_id WHERE dp.document_id = d.id AND dp.project_id = ? AND {PUBLIC_PROJECT})"
            ));
            params.push(pid.to_lowercase().into());
        }
        None => {}
    }
    if let Some(cat) = c.q("category") {
        if !CATEGORIES.contains(&cat) {
            return json_ok(&page(vec![], 0, limit, offset));
        }
        where_.push("d.category = ?".into());
        params.push(cat.into());
    }
    if let Some(q) = c.q("q").map(str::trim).filter(|s| !s.is_empty()) {
        let like = like_pattern(q);
        where_.push("(d.title LIKE ? ESCAPE '\\' OR d.description LIKE ? ESCAPE '\\' OR d.file_name LIKE ? ESCAPE '\\')".into());
        params.extend([P::from(&like), P::from(&like), P::from(&like)]);
    }
    let w = where_.join(" AND ");
    let total = first(&c.db, &format!("SELECT count(*) AS n FROM {FROM} WHERE {w}"), &params).await?.map(|r| r.i("n")).unwrap_or(0);
    params.extend(p![limit, offset]);
    let rows = query(&c.db, &format!("SELECT {} FROM {FROM} WHERE {w} ORDER BY {ORDER} LIMIT ? OFFSET ?", columns(true)), &params).await?;
    json_ok(&page(rows.iter().map(to_summary).collect(), total, limit, offset))
}

/// Một tài liệu công khai (GET /documents/:id) – id đầy đủ hoặc 8 ký tự đầu (dùng cho trang /tai-lieu/<slug>).
pub async fn detail(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let id = id.to_lowercase();
    let short = id.len() == 8 && id.bytes().all(|b| b.is_ascii_hexdigit());
    let cond = if is_uuid(&id) {
        "d.id = ?1"
    } else if short {
        // mọi id bắt đầu bằng "xxxxxxxx-" nằm giữa "xxxxxxxx" và "xxxxxxxx." ('.' > '-')
        "d.id > ?1 AND d.id < ?1 || '.'"
    } else {
        return not_found("Không tìm thấy tài liệu");
    };
    let sql = format!("SELECT {} FROM {FROM} WHERE {cond} AND {} ORDER BY d.published_at LIMIT 1", columns(true), public_doc());
    match first(&c.db, &sql, &p![id]).await? {
        Some(r) => json_ok(&to_summary(&r)),
        None => not_found("Không tìm thấy tài liệu"),
    }
}

pub async fn groups(c: &mut Ctx) -> ApiResult<Response> {
    let pd = public_doc();
    let rows = query(
        &c.db,
        &format!(
            "SELECT p.id AS project_id, p.name AS project_name, count(*) AS count, max(d.published_at) AS latest, p.sort_order
               FROM documents d JOIN document_projects dp ON dp.document_id = d.id JOIN projects p ON p.id = dp.project_id
              WHERE {pd} AND {PUBLIC_PROJECT} GROUP BY p.id, p.name, p.sort_order
              ORDER BY p.sort_order IS NULL, p.sort_order, latest DESC"
        ),
        &[],
    )
    .await?;
    let general = first(&c.db, &format!("SELECT count(*) AS n FROM documents d WHERE {pd} AND NOT {HAS_LINKS}"), &[]).await?.map(|r| r.i("n")).unwrap_or(0);
    let total = first(&c.db, &format!("SELECT count(*) AS n FROM documents d WHERE {pd}"), &[]).await?.map(|r| r.i("n")).unwrap_or(0);
    let mut out: Vec<Value> = rows.iter().map(|r| json!({ "projectId": r.s("project_id"), "projectName": r.s("project_name"), "count": r.i("count") })).collect();
    if general > 0 {
        out.push(json!({ "projectId": null, "projectName": "Tài liệu chung", "count": general }));
    }
    json_ok(&json!({ "total": total, "groups": out }))
}

/// Tài liệu có file mà người xem được mở: công khai, hoặc người quản lý trong phạm vi dự án.
async fn readable(c: &Ctx, id: &str) -> ApiResult<(Value, bool)> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy tài liệu");
    }
    let Some(r) = first(&c.db, &format!("SELECT {}, ({}) AS is_public FROM {FROM} WHERE d.id = ?", columns(false), public_doc()), &p![id]).await? else {
        return not_found("Không tìm thấy tài liệu");
    };
    if r.os("file_key").is_none() || r.os("file_ext").is_none() {
        return not_found("Không tìm thấy tài liệu");
    }
    let is_public = r.b("is_public");
    if !is_public {
        let Some(u) = c.user.clone().filter(|u| crate::auth::has_permission(&u.role, "documents.manage")) else { return not_found("Không tìm thấy tài liệu") };
        if !c.in_scope(&u, &project_ids_of(&r)).await? {
            return not_found("Không tìm thấy tài liệu");
        }
    }
    Ok((r, is_public))
}

pub async fn file(c: &mut Ctx, id: &str, fid: &str) -> ApiResult<Response> {
    let (r, is_public) = readable(c, id).await?;
    let files = files_of(&r);
    let fid = fid.to_lowercase();
    let Some(f) = files.iter().find(|f| f.id == fid) else { return not_found("Không tìm thấy tài liệu") };
    let inline = c.q("inline") == Some("1");
    // xem ngay trên trình duyệt (?inline=1, cả ảnh thu nhỏ) không tính là lượt tải
    let ranged = c.req.headers().get("range").ok().flatten().map(|r| !r.starts_with("bytes=0-")).unwrap_or(false);
    if is_public && !inline && !ranged && storage::dedupe(c, "doc", id, DOWNLOAD_DEDUPE_MS).await? {
        exec(&c.db, "UPDATE documents SET download_count = download_count + 1 WHERE id = ?", &p![id]).await?;
    }
    let (mime, can_inline) = file_type(&f.ext).map(|t| (t.1, t.2)).unwrap_or(("application/octet-stream", false));
    storage::serve(
        c,
        Serve {
            key: &f.key,
            mime,
            cache: if is_public { "public, max-age=3600" } else { "private, no-store" },
            download_name: Some(&f.name),
            inline: inline && can_inline,
        },
        "Không tìm thấy tài liệu",
    )
    .await
}

pub async fn bundle(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let (r, is_public) = readable(c, id).await?;
    let files = files_of(&r);
    if files.len() < 2 {
        return not_found("Tài liệu chỉ có một file");
    }
    let names = storage::unique_names(&files.iter().map(|f| f.name.clone()).collect::<Vec<_>>());
    let entries: Vec<ZipEntry> = files.iter().zip(names).map(|(f, name)| ZipEntry { name, key: f.key.clone(), size: f.size }).collect();
    for e in &entries {
        if storage::exists(&c.bucket, &e.key).await? != Some(e.size) {
            return not_found("Thiếu file trong bộ tài liệu");
        }
    }
    if is_public && storage::dedupe(c, "doc", id, DOWNLOAD_DEDUPE_MS).await? {
        exec(&c.db, "UPDATE documents SET download_count = download_count + 1 WHERE id = ?", &p![id]).await?;
    }
    let base: String = {
        let t: String = r.s("title").chars().map(|ch| if "\\/:*?\"<>|".contains(ch) || ch.is_control() { ' ' } else { ch }).collect();
        let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
        let t: String = t.chars().take(150).collect();
        if t.is_empty() { "tai-lieu".into() } else { t }
    };
    let size = storage::zip_size(&entries);
    let mut resp = storage::stream_response(storage::zip_stream(c.bucket.clone(), entries), size)?;
    let h = resp.headers_mut();
    h.set("Content-Type", "application/zip")?;
    h.set("Content-Length", &size.to_string())?;
    h.set("Content-Disposition", &crate::util::content_disposition(&format!("{base}.zip"), false))?;
    h.set("Cache-Control", if is_public { "public, max-age=3600" } else { "private, no-store" })?;
    Ok(resp)
}

// ---------------------------------------------------------------- Quản trị

async fn scope_sql(c: &Ctx, u: &crate::auth::AuthUser, params: &mut Vec<P>) -> ApiResult<String> {
    match c.scope(u).await? {
        None => Ok("1 = 1".into()),
        Some(s) if s.is_empty() => Ok(format!("NOT {HAS_LINKS}")),
        Some(s) => {
            params.extend(s.iter().map(P::from));
            Ok(format!("NOT EXISTS (SELECT 1 FROM document_projects dp WHERE dp.document_id = d.id AND dp.project_id NOT IN ({}))", placeholders(s.len())))
        }
    }
}

pub async fn admin_list(c: &mut Ctx) -> ApiResult<Response> {
    let u = c.require("documents.manage")?;
    let limit = clamp_limit(c.q("limit"), 30, 100);
    let offset = offset_of(c.q("offset"));
    let mut params: Vec<P> = vec![];
    let mut where_ = vec![scope_sql(c, &u, &mut params).await?];
    match c.q("projectId") {
        Some("none") => where_.push(format!("NOT {HAS_LINKS}")),
        Some(pid) => {
            if !is_uuid(pid) {
                return bad("projectId không hợp lệ");
            }
            where_.push("EXISTS (SELECT 1 FROM document_projects dp WHERE dp.document_id = d.id AND dp.project_id = ?)".into());
            params.push(pid.to_lowercase().into());
        }
        None => {}
    }
    match c.q("status") {
        Some(s) if ["draft", "published", "archived"].contains(&s) => {
            where_.push("d.status = ?".into());
            params.push(s.into());
        }
        Some(_) => return bad("status không hợp lệ"),
        None => where_.push("d.status <> 'archived'".into()),
    }
    if let Some(cat) = c.q("category") {
        if !CATEGORIES.contains(&cat) {
            return bad("Loại tài liệu không hợp lệ");
        }
        where_.push("d.category = ?".into());
        params.push(cat.into());
    }
    if let Some(q) = c.q("q").map(str::trim).filter(|s| !s.is_empty()) {
        let like = like_pattern(q);
        where_.push("(d.title LIKE ? ESCAPE '\\' OR d.file_name LIKE ? ESCAPE '\\')".into());
        params.extend([P::from(&like), P::from(&like)]);
    }
    let w = where_.join(" AND ");
    let total = first(&c.db, &format!("SELECT count(*) AS n FROM {FROM} WHERE {w}"), &params).await?.map(|r| r.i("n")).unwrap_or(0);
    params.extend(p![limit, offset]);
    let rows = query(&c.db, &format!("SELECT {} FROM {FROM} WHERE {w} ORDER BY {ORDER} LIMIT ? OFFSET ?", columns(false)), &params).await?;
    // Số thứ tự trong toàn kho (cả khi đang lọc) – đúng số dùng khi gõ để đổi thứ tự
    let all = query(&c.db, &format!("SELECT d.id FROM documents d ORDER BY {ORDER}"), &[]).await?;
    let pos: std::collections::HashMap<String, usize> = all.iter().enumerate().map(|(i, r)| (r.s("id"), i + 1)).collect();
    let items = rows.iter().map(|r| {
        let mut v = to_admin(r);
        v["position"] = json!(pos.get(&r.s("id")));
        v
    });
    json_ok(&page(items.collect(), total, limit, offset))
}

async fn load(c: &Ctx, u: &crate::auth::AuthUser, id: &str) -> ApiResult<Value> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy tài liệu");
    }
    let Some(r) = first(&c.db, &format!("SELECT {} FROM {FROM} WHERE d.id = ?", columns(false)), &p![id]).await? else {
        return not_found("Không tìm thấy tài liệu");
    };
    if !c.in_scope(u, &project_ids_of(&r)).await? {
        return not_found("Không tìm thấy tài liệu");
    }
    Ok(r)
}

pub async fn admin_get(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("documents.manage")?;
    json_ok(&to_admin(&load(c, &u, id).await?))
}

fn validate(b: &Value, creating: bool) -> ApiResult<()> {
    if creating || b.get("title").is_some() {
        let n = b.get("title").and_then(Value::as_str).unwrap_or("").trim().chars().count();
        if !(3..=255).contains(&n) {
            return bad("Tên tài liệu phải từ 3 đến 255 ký tự");
        }
    }
    if let Some(Some(d)) = opt_str(b, "description")? {
        if d.chars().count() > 2000 {
            return bad("Mô tả tối đa 2.000 ký tự");
        }
    }
    if let Some(cat) = b.get("category") {
        if !cat.as_str().map(|s| CATEGORIES.contains(&s)).unwrap_or(false) {
            return bad("Loại tài liệu không hợp lệ");
        }
    }
    Ok(())
}

/**
 * Đổi thứ tự (POST /admin/documents/:id/move): {"beforeId": X} đặt ngay trước X, {"afterId": X} ngay sau X,
 * {"position": "top"|"bottom"|n} (n = số thứ tự, 1 là đầu). Đánh số lại toàn bộ kho 10, 20, 30… theo thứ tự hiện tại (gồm cả nháp, lưu trữ).
 */
pub async fn move_doc(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("documents.manage")?;
    if !is_uuid(id) {
        return not_found("Không tìm thấy tài liệu");
    }
    let b = c.body().await?;
    let id = id.to_lowercase();
    let rows = query(&c.db, &format!("SELECT d.id, d.title, d.sort_order FROM documents d ORDER BY {ORDER}"), &[]).await?;
    let mut ids: Vec<String> = rows.iter().map(|r| r.s("id")).collect();
    let Some(from) = ids.iter().position(|x| *x == id) else { return not_found("Không tìm thấy tài liệu") };
    let moving = ids.remove(from);
    let target = |key: &str| -> ApiResult<Option<usize>> {
        match b.get(key).and_then(Value::as_str) {
            None => Ok(None),
            Some(t) => ids.iter().position(|x| x.eq_ignore_ascii_case(t)).map(Some).ok_or_else(|| ApiError::BadRequest("Tài liệu đích không tồn tại".into())),
        }
    };
    let at = if let Some(i) = target("beforeId")? {
        i
    } else if let Some(i) = target("afterId")? {
        i + 1
    } else {
        match b.get("position") {
            Some(Value::String(s)) if s == "top" => 0,
            Some(Value::String(s)) if s == "bottom" => ids.len(),
            // số thứ tự gõ tay (1 = đầu); lớn hơn số tài liệu → xuống cuối
            Some(Value::Number(n)) if n.as_i64().is_some_and(|n| n >= 1) => (n.as_i64().unwrap() as usize - 1).min(ids.len()),
            _ => return bad("Cần beforeId, afterId hoặc position (số thứ tự từ 1, top, bottom)"),
        }
    };
    ids.insert(at, moving);
    let old: std::collections::HashMap<String, Option<i64>> = rows.iter().map(|r| (r.s("id"), r.oi("sort_order"))).collect();
    let mut stmts = vec![];
    for (i, d) in ids.iter().enumerate() {
        let n = (i as i64 + 1) * 10;
        if old.get(d).copied().flatten() != Some(n) {
            stmts.push(("UPDATE documents SET sort_order = ? WHERE id = ?".to_string(), p![n, d]));
        }
    }
    let title = rows.iter().find(|r| r.s("id") == id).map(|r| r.s("title")).unwrap_or_default();
    stmts.push(c.audit_stmt(Some(&u.id), "document.move", "document", Some(&id), json!({ "title": title, "from": from + 1, "to": at + 1 })));
    batch(&c.db, stmts).await?;
    json_ok(&json!({ "ok": true, "position": at + 1, "total": ids.len() }))
}

pub async fn create(c: &mut Ctx) -> ApiResult<Response> {
    let u = c.require("documents.manage")?;
    let b = c.body().await?;
    validate(&b, true)?;
    let pids = crate::news::read_project_ids(&b)?.unwrap_or_default();
    for pid in &pids {
        c.assert_access(&u, pid).await?;
    }
    let id = new_id();
    let now = now_iso();
    let title = b["title"].as_str().unwrap().trim().to_string();
    let desc = opt_str(&b, "description")?.flatten().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let mut stmts = vec![(
        // Đã có thứ tự tự sắp → tài liệu mới đứng đầu; chưa sắp bao giờ → theo ngày như cũ (NULL)
        "INSERT INTO documents (id, title, description, category, created_by, updated_by, created_at, updated_at, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT MIN(sort_order) - 10 FROM documents))".to_string(),
        p![&id, &title, desc, b.get("category").and_then(Value::as_str).unwrap_or("khac"), &u.id, &u.id, &now, &now],
    )];
    for pid in &pids {
        stmts.push(("INSERT INTO document_projects (document_id, project_id) VALUES (?, ?)".into(), p![&id, pid]));
    }
    stmts.push(c.audit_stmt(Some(&u.id), "document.create", "document", Some(&id), json!({ "title": title, "projectIds": pids })));
    batch(&c.db, stmts).await?;
    json_status(&to_admin(&load(c, &u, &id).await?), 201)
}

pub async fn update(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("documents.manage")?;
    let row = load(c, &u, id).await?;
    let b = c.body().await?;
    validate(&b, false)?;
    let pids = crate::news::read_project_ids(&b)?;
    if let Some(pids) = &pids {
        for pid in pids {
            c.assert_access(&u, pid).await?;
        }
    }
    let mut sets = vec![];
    let mut params: Vec<P> = vec![];
    if let Some(t) = b.get("title").and_then(Value::as_str) {
        sets.push("title = ?");
        params.push(t.trim().into());
    }
    if let Some(d) = opt_str(&b, "description")? {
        sets.push("description = ?");
        params.push(d.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).into());
    }
    if let Some(cat) = b.get("category").and_then(Value::as_str) {
        sets.push("category = ?");
        params.push(cat.into());
    }
    if sets.is_empty() && pids.is_none() {
        return json_ok(&to_admin(&row));
    }
    let fields: Vec<&String> = b.as_object().map(|o| o.keys().collect()).unwrap_or_default();
    params.extend(p![&u.id, now_iso(), id]);
    let mut stmts = vec![(format!("UPDATE documents SET {}updated_by = ?, updated_at = ? WHERE id = ?", sets.iter().map(|s| format!("{s}, ")).collect::<String>()), params)];
    if let Some(pids) = &pids {
        stmts.push(("DELETE FROM document_projects WHERE document_id = ?".into(), p![id]));
        for pid in pids {
            stmts.push(("INSERT INTO document_projects (document_id, project_id) VALUES (?, ?)".into(), p![id, pid]));
        }
    }
    stmts.push(c.audit_stmt(Some(&u.id), "document.update", "document", Some(id), json!({ "fields": fields })));
    batch(&c.db, stmts).await?;
    json_ok(&to_admin(&load(c, &u, id).await?))
}

pub async fn set_status(c: &mut Ctx, id: &str, status: &str) -> ApiResult<Response> {
    let u = c.require("documents.publish")?;
    let row = load(c, &u, id).await?;
    if status == "published" && row.os("file_key").is_none() {
        return bad("Tài liệu chưa có file – hãy tải file lên trước khi đăng");
    }
    let action = match status {
        "published" => "document.publish",
        "archived" => "document.archive",
        _ if row.s("status") == "archived" => "document.restore",
        _ => "document.unpublish",
    };
    let now = now_iso();
    batch(
        &c.db,
        vec![
            (
                "UPDATE documents SET status = ?, updated_by = ?, updated_at = ?,
                   published_at = CASE WHEN ? = 'published' THEN COALESCE(published_at, ?) ELSE published_at END WHERE id = ?"
                    .into(),
                p![status, &u.id, &now, status, &now, id],
            ),
            c.audit_stmt(Some(&u.id), action, "document", Some(id), json!({ "title": row.s("title") })),
        ],
    )
    .await?;
    json_ok(&to_admin(&load(c, &u, id).await?))
}

/// Kiểm tra file: đuôi được nhận, nội dung thật khớp đuôi (không tin đuôi).
fn check_upload(name: &str, data: &[u8]) -> ApiResult<(String, String, &'static str)> {
    let ext = storage::ext_of(name);
    let Some((magic, mime, _)) = file_type(&ext) else {
        return bad(format!("Không nhận file .{} – chỉ nhận: {EXTENSIONS}", if ext.is_empty() { "?" } else { &ext }));
    };
    if storage::sniff(&data[..data.len().min(4096)]) != Some(magic) {
        return bad(format!("Nội dung file không đúng định dạng .{ext}"));
    }
    Ok((ext, crate::auth::sha256_hex(data), mime))
}

async fn read_upload(c: &mut Ctx) -> ApiResult<(String, Vec<u8>)> {
    let form = storage::read_form(c).await?;
    storage::form_file(&form, "file", MAX_DOCUMENT_MB).await?.ok_or_else(|| ApiError::BadRequest("Chưa chọn file (trường \"file\")".into()))
}

/// Tải lên / thay file đầu tiên. File cũ được giữ (phiên bản trước).
pub async fn upload_file(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("documents.manage")?;
    let row = load(c, &u, id).await?;
    let (name, data) = read_upload(c).await?;
    replace_main(c, &u, id, &row, name, data).await?;
    json_status(&to_admin(&load(c, &u, id).await?), 201)
}

async fn replace_main(c: &Ctx, u: &crate::auth::AuthUser, id: &str, row: &Value, name: String, data: Vec<u8>) -> ApiResult<()> {
    if row.s("status") == "archived" {
        return bad("Tài liệu đã bị xoá – khôi phục trước khi thay file");
    }
    let (ext, sha, mime) = check_upload(&name, &data)?;
    let version = row.i("file_version") + 1;
    let key = format!("documents/{id}/v{version}.{ext}");
    let size = data.len();
    storage::put(&c.bucket, &key, data, mime).await?;
    register_main(c, u, id, version, &name, &ext, size, &key, &sha).await
}

#[allow(clippy::too_many_arguments)]
async fn register_main(c: &Ctx, u: &crate::auth::AuthUser, id: &str, version: i64, name: &str, ext: &str, size: usize, key: &str, sha: &str) -> ApiResult<()> {
    batch(
        &c.db,
        vec![
            (
                "UPDATE documents SET file_name = ?, file_ext = ?, file_size = ?, file_key = ?, file_sha256 = ?, file_version = ?,
                   updated_by = ?, updated_at = ? WHERE id = ?"
                    .into(),
                p![name, ext, size, key, sha, version, &u.id, now_iso(), id],
            ),
            c.audit_stmt(Some(&u.id), "document.file", "document", Some(id), json!({ "name": name, "size": size, "sha256": sha, "version": version, "scan": "skipped" })),
        ],
    )
    .await
}

/// Thêm một file vào tài liệu. Chưa có file → thành file đầu tiên.
pub async fn add_file(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("documents.manage")?;
    let row = load(c, &u, id).await?;
    let (name, data) = read_upload(c).await?;
    if row.s("status") == "archived" {
        return bad("Tài liệu đã bị xoá – khôi phục trước khi thêm file");
    }
    if row.os("file_key").is_none() {
        replace_main(c, &u, id, &row, name, data).await?;
        return json_status(&to_admin(&load(c, &u, id).await?), 201);
    }
    if files_of(&row).len() >= MAX_FILES {
        return bad(format!("Một tài liệu tối đa {MAX_FILES} file"));
    }
    let (ext, sha, mime) = check_upload(&name, &data)?;
    let fid = new_id();
    let key = format!("documents/{id}/f-{fid}.{ext}");
    let size = data.len();
    storage::put(&c.bucket, &key, data, mime).await?;
    register_extra(c, &u, id, &fid, &name, &ext, size, &key, &sha).await?;
    json_status(&to_admin(&load(c, &u, id).await?), 201)
}

#[allow(clippy::too_many_arguments)]
async fn register_extra(c: &Ctx, u: &crate::auth::AuthUser, id: &str, fid: &str, name: &str, ext: &str, size: usize, key: &str, sha: &str) -> ApiResult<()> {
    let now = now_iso();
    batch(
        &c.db,
        vec![
            (
                "INSERT INTO document_files (id, document_id, position, file_name, file_ext, file_size, file_key, file_sha256, created_by, created_at)
                 VALUES (?, ?, (SELECT COALESCE(max(position), 0) + 1 FROM document_files WHERE document_id = ?), ?, ?, ?, ?, ?, ?, ?)"
                    .into(),
                p![fid, id, id, name, ext, size, key, sha, &u.id, &now],
            ),
            ("UPDATE documents SET updated_by = ?, updated_at = ? WHERE id = ?".into(), p![&u.id, &now, id]),
            c.audit_stmt(Some(&u.id), "document.file.add", "document", Some(id), json!({ "fileId": fid, "name": name, "size": size, "sha256": sha, "scan": "skipped" })),
        ],
    )
    .await?;
    Ok(())
}

// ---------------------------------------------------------------- File lớn: tải theo từng phần (R2 multipart)
//
// Gửi một lần tối đa MAX_DOCUMENT_MB; file lớn hơn (bản vẽ quy hoạch PDF vài trăm MB) trình duyệt chia phần 8 MB.
// Khoá R2 do máy chủ dựng từ id tài liệu + id phiên tải + đuôi file đã kiểm tra.

fn upload_key(id: &str, uid: &str, ext: &str) -> String {
    format!("documents/{id}/f-{uid}.{ext}")
}

/// Kiểm tra quyền, tài liệu, đuôi file → (người dùng, dòng tài liệu, đuôi)
async fn large_target(c: &mut Ctx, id: &str, name: &str) -> ApiResult<(crate::auth::AuthUser, Value, String, &'static str)> {
    let u = c.require("documents.manage")?;
    let row = load(c, &u, id).await?;
    if row.s("status") == "archived" {
        return bad("Tài liệu đã bị xoá – khôi phục trước khi thêm file");
    }
    let ext = storage::ext_of(name);
    let Some((_, mime, _)) = file_type(&ext) else {
        return bad(format!("Không nhận file .{} – chỉ nhận: {EXTENSIONS}", if ext.is_empty() { "?" } else { &ext }));
    };
    Ok((u, row, ext, mime))
}

/// POST /admin/documents/:id/multipart {name, size} → {fileId, uploadId}
pub async fn multipart_start(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let b = c.body().await?;
    let name = storage::safe_name(b["name"].as_str().unwrap_or(""));
    let (_, row, ext, mime) = large_target(c, id, &name).await?;
    if b["size"].as_f64().is_some_and(|n| n > MAX_LARGE_DOCUMENT_MB * 1024.0 * 1024.0) {
        return Err(ApiError::PayloadTooLarge(format!("File quá lớn (tối đa {MAX_LARGE_DOCUMENT_MB} MB mỗi file)")));
    }
    if row.os("file_key").is_some() && files_of(&row).len() >= MAX_FILES {
        return bad(format!("Một tài liệu tối đa {MAX_FILES} file"));
    }
    let uid = new_id();
    let up = c.bucket.create_multipart_upload(upload_key(id, &uid, &ext))
        .http_metadata(worker::HttpMetadata { content_type: Some(mime.into()), ..Default::default() }).execute().await?;
    json_ok(&json!({ "fileId": uid, "uploadId": up.upload_id().await }))
}

/// PUT /admin/documents/:id/multipart/:uid/:part?uploadId=&name=
pub async fn multipart_part(c: &mut Ctx, id: &str, uid: &str, part: &str) -> ApiResult<Response> {
    let n = crate::files::part_number(part)?;
    let upload_id = crate::files::upload_id_q(c)?;
    if !is_uuid(uid) {
        return bad("Phiên tải không hợp lệ");
    }
    let name = storage::safe_name(c.q("name").unwrap_or(""));
    let (_, _, ext, _) = large_target(c, id, &name).await?;
    crate::files::put_part(c, &upload_key(id, &uid.to_lowercase(), &ext), &upload_id, n).await
}

/// POST /admin/documents/:id/multipart/:uid/complete {uploadId, name, sha256, parts}
pub async fn multipart_complete(c: &mut Ctx, id: &str, uid: &str) -> ApiResult<Response> {
    let b = c.body().await?;
    if !is_uuid(uid) {
        return bad("Phiên tải không hợp lệ");
    }
    let uid = uid.to_lowercase();
    let name = storage::safe_name(b["name"].as_str().unwrap_or(""));
    let (u, row, ext, _) = large_target(c, id, &name).await?;
    let Some(upload_id) = b["uploadId"].as_str().filter(|s| !s.is_empty()) else { return bad("Thiếu uploadId") };
    let Some(sha) = b["sha256"].as_str().filter(|s| s.len() == 64 && s.chars().all(|ch| ch.is_ascii_hexdigit())).map(str::to_lowercase) else {
        return bad("Thiếu mã kiểm tra sha256");
    };
    let parts = crate::files::parse_parts(&b)?;
    let key = upload_key(id, &uid, &ext);
    let obj = c.bucket.resume_multipart_upload(key.clone(), upload_id.to_string())?.complete(parts).await
        .map_err(|e| ApiError::BadRequest(format!("Không ghép được các phần file đã tải ({e})")))?;
    let size = obj.size() as usize;
    let head = storage::head_bytes(&c.bucket, &key, 4096).await?;
    let magic = file_type(&ext).map(|t| t.0);
    let reject = if storage::sniff(&head) != magic {
        Some(ApiError::BadRequest(format!("Nội dung file không đúng định dạng .{ext}")))
    } else if size as f64 > MAX_LARGE_DOCUMENT_MB * 1024.0 * 1024.0 {
        Some(ApiError::PayloadTooLarge(format!("File quá lớn (tối đa {MAX_LARGE_DOCUMENT_MB} MB mỗi file)")))
    } else if row.os("file_key").is_some() && files_of(&row).len() >= MAX_FILES {
        Some(ApiError::BadRequest(format!("Một tài liệu tối đa {MAX_FILES} file")))
    } else {
        None
    };
    if let Some(e) = reject {
        let _ = c.bucket.delete(&key).await;
        return Err(e);
    }
    if row.os("file_key").is_none() {
        register_main(c, &u, id, row.i("file_version") + 1, &name, &ext, size, &key, &sha).await?;
    } else {
        register_extra(c, &u, id, &uid, &name, &ext, size, &key, &sha).await?;
    }
    json_status(&to_admin(&load(c, &u, id).await?), 201)
}

/// Bỏ một file khỏi tài liệu (file đã lưu vẫn giữ trong kho). Bỏ file đầu → file kế tiếp lên thay.
pub async fn remove_file(c: &mut Ctx, id: &str, fid: &str) -> ApiResult<Response> {
    let u = c.require("documents.manage")?;
    let row = load(c, &u, id).await?;
    if row.s("status") == "archived" {
        return bad("Tài liệu đã bị xoá – khôi phục trước khi sửa");
    }
    let files = files_of(&row);
    let fid = fid.to_lowercase();
    let Some(target) = files.iter().find(|f| f.id == fid) else { return not_found("Không tìm thấy file") };
    let now = now_iso();
    let mut stmts: Vec<(String, Vec<P>)> = vec![];
    if target.id != "main" {
        stmts.push(("DELETE FROM document_files WHERE id = ? AND document_id = ?".into(), p![&target.id, id]));
    } else if let Some(next) = files.get(1) {
        let sha = first(&c.db, "SELECT file_sha256 FROM document_files WHERE id = ?", &p![&next.id]).await?.map(|r| r.s("file_sha256"));
        stmts.push((
            "UPDATE documents SET file_name = ?, file_ext = ?, file_size = ?, file_key = ?, file_sha256 = ?, file_version = file_version + 1 WHERE id = ?".into(),
            p![&next.name, &next.ext, next.size as f64, &next.key, sha, id],
        ));
        stmts.push(("DELETE FROM document_files WHERE id = ?".into(), p![&next.id]));
    } else {
        if row.s("status") == "published" {
            return bad("Tài liệu đang đăng cần ít nhất một file – hãy thêm file khác trước");
        }
        stmts.push(("UPDATE documents SET file_name = NULL, file_ext = NULL, file_size = NULL, file_key = NULL, file_sha256 = NULL WHERE id = ?".into(), p![id]));
    }
    stmts.push(("UPDATE documents SET updated_by = ?, updated_at = ? WHERE id = ?".into(), p![&u.id, &now, id]));
    stmts.push(c.audit_stmt(Some(&u.id), "document.file.remove", "document", Some(id), json!({ "fileId": target.id, "name": target.name })));
    batch(&c.db, stmts).await?;
    json_ok(&to_admin(&load(c, &u, id).await?))
}
