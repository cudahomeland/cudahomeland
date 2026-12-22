//! Tin tức: công khai (danh sách, nhóm theo dự án, chi tiết, lượt xem, ảnh) và quản trị.
use serde_json::{json, Value};
use worker::Response;

use crate::core::*;
use crate::p;
use crate::storage::{self, Magic, Serve};
use crate::util::{like_pattern, slugify};

const MAX_CONTENT_CHARS: usize = 100_000;
const MAX_IMAGE_MB: f64 = 15.0;
const VIEW_DEDUPE_MS: f64 = 600_000.0;

const PUBLIC_PROJECT: &str = "p.status = 'published' AND p.visibility = 'public'";
const HAS_LINKS: &str = "EXISTS (SELECT 1 FROM news_projects np WHERE np.post_id = n.id)";

fn public_news() -> String {
    format!(
        "n.status = 'published' AND (NOT {HAS_LINKS} OR EXISTS (
          SELECT 1 FROM news_projects np JOIN projects p ON p.id = np.project_id WHERE np.post_id = n.id AND {PUBLIC_PROJECT}))"
    )
}

fn projects_json(only_public: bool) -> String {
    format!(
        "(SELECT json_group_array(json_object('id', x.id, 'name', x.name)) FROM (
           SELECT p.id, p.name FROM news_projects np JOIN projects p ON p.id = np.project_id
            WHERE np.post_id = n.id{} ORDER BY p.sort_order IS NULL, p.sort_order, p.name) x)",
        if only_public { format!(" AND {PUBLIC_PROJECT}") } else { String::new() }
    )
}

fn columns(only_public: bool) -> String {
    format!(
        "n.id, n.slug, n.title, n.summary, n.content, n.cover_image_id, {} AS projects, n.status, n.featured, n.published_at,
         n.view_count, n.created_at, n.updated_at, u.full_name AS author_name",
        projects_json(only_public)
    )
}
const FROM: &str = "news_posts n LEFT JOIN users u ON u.id = n.created_by";

pub fn image_url(id: &str, thumb: bool) -> String {
    format!("/api/v1/news-images/{id}{}", if thumb { "?size=thumb" } else { "" })
}
fn image_key(post: &str, id: &str, thumb: bool) -> String {
    format!("news/{post}/{id}{}.webp", if thumb { "-thumb" } else { "" })
}

/// Link bài = tiêu đề không dấu ("xa-binh-minh-lay-y-kien-…"); trùng với bài khác thì thêm "-2", "-3"…
async fn unique_slug(c: &Ctx, title: &str, id: &str) -> ApiResult<String> {
    let base = slugify(title);
    for i in 1..1000 {
        let s = if i == 1 { base.clone() } else { format!("{base}-{i}") };
        if first(&c.db, "SELECT 1 AS x FROM news_posts WHERE slug = ? AND id <> ?", &p![&s, id]).await?.is_none() {
            return Ok(s);
        }
    }
    Ok(format!("{base}-{}", hex::encode(random_bytes(3))))
}

fn to_summary(r: &Value) -> Value {
    json!({
        "id": r.s("id"), "slug": r.s("slug"), "title": r.s("title"), "summary": r.os("summary"),
        "coverUrl": r.os("cover_image_id").map(|i| image_url(&i, true)), "projects": r.j("projects", json!([])),
        "publishedAt": r.os("published_at"), "viewCount": r.i("view_count"), "authorName": r.os("author_name"), "featured": r.b("featured"),
    })
}
fn to_admin(r: &Value) -> Value {
    let mut v = to_summary(r);
    v["status"] = json!(r.s("status"));
    v["content"] = json!(r.s("content"));
    v["coverImageId"] = json!(r.os("cover_image_id"));
    v["createdAt"] = json!(r.s("created_at"));
    v["updatedAt"] = json!(r.s("updated_at"));
    v
}

// ---------------------------------------------------------------- Công khai

pub async fn list(c: &mut Ctx) -> ApiResult<Response> {
    let limit = clamp_limit(c.q("limit"), 12, 50);
    let offset = offset_of(c.q("offset"));
    let mut where_ = vec![public_news()];
    let mut params: Vec<P> = vec![];
    match c.q("projectId") {
        Some("none") => where_.push(format!("NOT {HAS_LINKS}")),
        Some(pid) => {
            if !is_uuid(pid) {
                return json_ok(&page(vec![], 0, limit, offset));
            }
            where_.push(format!(
                "EXISTS (SELECT 1 FROM news_projects np JOIN projects p ON p.id = np.project_id WHERE np.post_id = n.id AND np.project_id = ? AND {PUBLIC_PROJECT})"
            ));
            params.push(pid.to_lowercase().into());
        }
        None => {}
    }
    if let Some(q) = c.q("q").map(str::trim).filter(|s| !s.is_empty()) {
        let like = like_pattern(q);
        where_.push("(n.title LIKE ? ESCAPE '\\' OR n.summary LIKE ? ESCAPE '\\')".into());
        params.extend([P::from(&like), P::from(&like)]);
    }
    if c.q("featured") == Some("1") {
        where_.push("n.featured = 1".into());
    }
    let order = if c.q("sort") == Some("views") { "n.view_count DESC, n.published_at DESC, n.id" } else { "n.published_at DESC, n.id" };
    let w = where_.join(" AND ");
    let total = first(&c.db, &format!("SELECT count(*) AS n FROM {FROM} WHERE {w}"), &params).await?.map(|r| r.i("n")).unwrap_or(0);
    let mut lp = params.clone();
    lp.extend(p![limit, offset]);
    let rows = query(&c.db, &format!("SELECT {} FROM {FROM} WHERE {w} ORDER BY {order} LIMIT ? OFFSET ?", columns(true)), &lp).await?;
    json_ok(&page(rows.iter().map(to_summary).collect(), total, limit, offset))
}

pub async fn categories(c: &mut Ctx) -> ApiResult<Response> {
    let pn = public_news();
    let groups = query(
        &c.db,
        &format!(
            "SELECT p.id AS project_id, p.name AS project_name, count(*) AS count, max(n.published_at) AS latest, p.sort_order
               FROM news_posts n JOIN news_projects np ON np.post_id = n.id JOIN projects p ON p.id = np.project_id
              WHERE {pn} AND {PUBLIC_PROJECT} GROUP BY p.id, p.name, p.sort_order
              ORDER BY p.sort_order IS NULL, p.sort_order, latest DESC"
        ),
        &[],
    )
    .await?;
    let general = first(&c.db, &format!("SELECT count(*) AS n FROM news_posts n WHERE {pn} AND NOT {HAS_LINKS}"), &[]).await?.map(|r| r.i("n")).unwrap_or(0);
    let total = first(&c.db, &format!("SELECT count(*) AS n FROM news_posts n WHERE {pn}"), &[]).await?.map(|r| r.i("n")).unwrap_or(0);
    let mut out: Vec<Value> = groups.iter().map(|r| json!({ "projectId": r.s("project_id"), "projectName": r.s("project_name"), "count": r.i("count") })).collect();
    if general > 0 {
        out.push(json!({ "projectId": null, "projectName": "Tin chung", "count": general }));
    }
    json_ok(&json!({ "total": total, "groups": out }))
}

pub async fn detail(c: &mut Ctx, slug: &str) -> ApiResult<Response> {
    let pn = public_news();
    // Link hiện tại của bài, hoặc link cũ (trước khi đổi tiêu đề / bỏ mã cuối link) → trang web chuyển 301 về link hiện tại
    let Some(r) = first(
        &c.db,
        &format!(
            "SELECT {} FROM {FROM} WHERE (n.slug = ? OR n.id = (SELECT post_id FROM news_slug_redirects WHERE slug = ?)) AND {pn}
              ORDER BY n.slug = ? DESC LIMIT 1",
            columns(true)
        ),
        &p![slug, slug, slug],
    )
    .await?
    else {
        return not_found("Không tìm thấy bài viết");
    };
    let ids: Vec<String> = r.j("projects", json!([])).as_array().map(|a| a.iter().filter_map(|p| p["id"].as_str().map(String::from)).collect()).unwrap_or_default();
    let related = if ids.is_empty() {
        query(&c.db, &format!("SELECT {} FROM {FROM} WHERE {pn} AND n.id <> ? AND NOT {HAS_LINKS} ORDER BY n.published_at DESC LIMIT 4", columns(true)), &p![r.s("id")]).await?
    } else {
        let mut params = p![r.s("id")];
        params.extend(ids.iter().map(P::from));
        query(
            &c.db,
            &format!(
                "SELECT {} FROM {FROM} WHERE {pn} AND n.id <> ? AND EXISTS (SELECT 1 FROM news_projects np WHERE np.post_id = n.id AND np.project_id IN ({}))
                  ORDER BY n.published_at DESC LIMIT 4",
                columns(true),
                placeholders(ids.len())
            ),
            &params,
        )
        .await?
    };
    let mut v = to_summary(&r);
    v["content"] = json!(r.s("content"));
    v["coverLargeUrl"] = json!(r.os("cover_image_id").map(|i| image_url(&i, false)));
    v["related"] = json!(related.iter().map(to_summary).collect::<Vec<_>>());
    json_ok(&v)
}

pub async fn record_view(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy bài viết");
    }
    let pn = public_news();
    if storage::dedupe(c, "news", id, VIEW_DEDUPE_MS).await? {
        exec(&c.db, &format!("UPDATE news_posts AS n SET view_count = view_count + 1 WHERE n.id = ? AND {pn}"), &p![id]).await?;
    }
    match first(&c.db, &format!("SELECT n.view_count FROM news_posts n WHERE n.id = ? AND {pn}"), &p![id]).await? {
        Some(r) => json_ok(&json!({ "viewCount": r.i("view_count") })),
        None => not_found("Không tìm thấy bài viết"),
    }
}

pub async fn image(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy ảnh");
    }
    let pn = public_news();
    let Some(r) = first(
        &c.db,
        &format!(
            "SELECT i.post_id, (SELECT json_group_array(np.project_id) FROM news_projects np WHERE np.post_id = n.id) AS project_ids,
                    ({pn}) AS is_public
               FROM news_images i JOIN news_posts n ON n.id = i.post_id WHERE i.id = ?"
        ),
        &p![id],
    )
    .await?
    else {
        return not_found("Không tìm thấy ảnh");
    };
    let is_public = r.b("is_public");
    if !is_public {
        let Some(u) = c.user.clone().filter(|u| crate::auth::has_permission(&u.role, "news.manage")) else { return not_found("Không tìm thấy ảnh") };
        let pids: Vec<String> = serde_json::from_value(r.j("project_ids", json!([]))).unwrap_or_default();
        if !c.in_scope(&u, &pids).await? {
            return not_found("Không tìm thấy ảnh");
        }
    }
    let key = image_key(&r.s("post_id"), id, c.q("size") == Some("thumb"));
    storage::serve(
        c,
        Serve { key: &key, mime: "", cache: if is_public { "public, max-age=86400" } else { "private, no-store" }, download_name: None, inline: false },
        "Không tìm thấy ảnh",
    )
    .await
}

// ---------------------------------------------------------------- Quản trị

async fn scope_sql(c: &Ctx, u: &crate::auth::AuthUser, params: &mut Vec<P>) -> ApiResult<String> {
    match c.scope(u).await? {
        None => Ok("1 = 1".into()),
        Some(s) if s.is_empty() => Ok(format!("NOT {HAS_LINKS}")),
        Some(s) => {
            params.extend(s.iter().map(P::from));
            Ok(format!(
                "NOT EXISTS (SELECT 1 FROM news_projects np WHERE np.post_id = n.id AND np.project_id NOT IN ({}))",
                placeholders(s.len())
            ))
        }
    }
}

pub async fn admin_list(c: &mut Ctx) -> ApiResult<Response> {
    let u = c.require("news.manage")?;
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
            where_.push("EXISTS (SELECT 1 FROM news_projects np WHERE np.post_id = n.id AND np.project_id = ?)".into());
            params.push(pid.to_lowercase().into());
        }
        None => {}
    }
    match c.q("status") {
        Some(s) if ["draft", "published", "archived"].contains(&s) => {
            where_.push("n.status = ?".into());
            params.push(s.into());
        }
        Some(_) => return bad("status không hợp lệ"),
        None => where_.push("n.status <> 'archived'".into()),
    }
    if let Some(q) = c.q("q").map(str::trim).filter(|s| !s.is_empty()) {
        where_.push("n.title LIKE ? ESCAPE '\\'".into());
        params.push(like_pattern(q).into());
    }
    let w = where_.join(" AND ");
    let total = first(&c.db, &format!("SELECT count(*) AS n FROM {FROM} WHERE {w}"), &params).await?.map(|r| r.i("n")).unwrap_or(0);
    params.extend(p![limit, offset]);
    let rows = query(&c.db, &format!("SELECT {} FROM {FROM} WHERE {w} ORDER BY n.updated_at DESC LIMIT ? OFFSET ?", columns(false)), &params).await?;
    json_ok(&page(rows.iter().map(to_admin).collect(), total, limit, offset))
}

async fn load(c: &Ctx, u: &crate::auth::AuthUser, id: &str) -> ApiResult<Value> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy bài viết");
    }
    let Some(r) = first(&c.db, &format!("SELECT {} FROM {FROM} WHERE n.id = ?", columns(false)), &p![id]).await? else {
        return not_found("Không tìm thấy bài viết");
    };
    let pids: Vec<String> = r.j("projects", json!([])).as_array().map(|a| a.iter().filter_map(|p| p["id"].as_str().map(String::from)).collect()).unwrap_or_default();
    if !c.in_scope(u, &pids).await? {
        return not_found("Không tìm thấy bài viết");
    }
    Ok(r)
}

pub async fn admin_get(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("news.manage")?;
    json_ok(&to_admin(&load(c, &u, id).await?))
}

struct Input {
    title: Option<String>,
    summary: Option<Option<String>>,
    content: Option<String>,
    project_ids: Option<Vec<String>>,
    cover: Option<Option<String>>,
    featured: Option<bool>,
}

fn read_input(b: &Value, creating: bool) -> ApiResult<Input> {
    let title = opt_str(b, "title")?.flatten();
    if creating || b.get("title").is_some() {
        let n = title.as_deref().unwrap_or("").trim().chars().count();
        if !(5..=255).contains(&n) {
            return bad("Tiêu đề phải từ 5 đến 255 ký tự");
        }
    }
    let summary = opt_str(b, "summary")?;
    if summary.as_ref().and_then(|s| s.as_ref()).map(|s| s.chars().count() > 600).unwrap_or(false) {
        return bad("Tóm tắt tối đa 600 ký tự");
    }
    let content = opt_str(b, "content")?.map(|s| s.unwrap_or_default());
    if content.as_ref().map(|s| s.chars().count() > MAX_CONTENT_CHARS).unwrap_or(false) {
        return bad("Nội dung tối đa 100.000 ký tự");
    }
    let project_ids = read_project_ids(b)?;
    let cover = opt_str(b, "coverImageId")?;
    if let Some(Some(c)) = &cover {
        if !is_uuid(c) {
            return bad("coverImageId không hợp lệ");
        }
    }
    let featured = opt_bool(b, "featured").map_err(|_| ApiError::BadRequest("featured phải là true/false".into()))?;
    Ok(Input { title, summary, content, project_ids, cover, featured })
}

/// projectIds: mảng uuid (≤ 50), không trùng.
pub fn read_project_ids(b: &Value) -> ApiResult<Option<Vec<String>>> {
    match b.get("projectIds") {
        None => Ok(None),
        Some(Value::Array(a)) if a.len() <= 50 => {
            let mut out: Vec<String> = vec![];
            for x in a {
                let Some(s) = x.as_str().filter(|s| is_uuid(s)) else { return bad("projectIds không hợp lệ") };
                let s = s.to_lowercase();
                if !out.contains(&s) {
                    out.push(s);
                }
            }
            Ok(Some(out))
        }
        _ => bad("projectIds không hợp lệ"),
    }
}

pub async fn create(c: &mut Ctx) -> ApiResult<Response> {
    let u = c.require("news.manage")?;
    let b = c.body().await?;
    let v = read_input(&b, true)?;
    let pids = v.project_ids.clone().unwrap_or_default();
    for pid in &pids {
        c.assert_access(&u, pid).await?;
    }
    let title = v.title.unwrap().trim().to_string();
    let id = new_id();
    let slug = unique_slug(c, &title, &id).await?;
    let now = now_iso();
    let mut stmts = vec![("DELETE FROM news_slug_redirects WHERE slug = ?".to_string(), p![&slug]), (
        "INSERT INTO news_posts (id, slug, title, summary, content, featured, created_by, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
            .to_string(),
        p![&id, slug, &title, v.summary.flatten().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()), v.content.unwrap_or_default(),
           v.featured.unwrap_or(false), &u.id, &u.id, &now, &now],
    )];
    for pid in &pids {
        stmts.push(("INSERT INTO news_projects (post_id, project_id) VALUES (?, ?)".into(), p![&id, pid]));
    }
    stmts.push(c.audit_stmt(Some(&u.id), "news.create", "news", Some(&id), json!({ "title": title, "projectIds": pids })));
    batch(&c.db, stmts).await?;
    json_status(&to_admin(&load(c, &u, &id).await?), 201)
}

pub async fn update(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("news.manage")?;
    let row = load(c, &u, id).await?;
    let b = c.body().await?;
    let v = read_input(&b, false)?;
    if let Some(pids) = &v.project_ids {
        for pid in pids {
            c.assert_access(&u, pid).await?;
        }
    }
    if let Some(Some(cover)) = &v.cover {
        if first(&c.db, "SELECT 1 AS ok FROM news_images WHERE id = ? AND post_id = ?", &p![cover, id]).await?.is_none() {
            return bad("Ảnh bìa phải là ảnh đã tải lên cho bài này");
        }
    }
    let mut sets = vec![];
    let mut params: Vec<P> = vec![];
    // Đổi tiêu đề → đổi link theo; link cũ lưu lại để chuyển 301
    let mut slug_stmts = vec![];
    if let Some(t) = &v.title {
        sets.push("title = ?");
        params.push(t.trim().into());
        let old = row.s("slug");
        let new = unique_slug(c, t.trim(), id).await?;
        if new != old {
            sets.push("slug = ?");
            params.push(new.clone().into());
            slug_stmts.push(("DELETE FROM news_slug_redirects WHERE slug = ?".to_string(), p![&new]));
            slug_stmts.push(("INSERT OR REPLACE INTO news_slug_redirects (slug, post_id, created_at) VALUES (?, ?, ?)".to_string(), p![&old, id, now_iso()]));
        }
    }
    if let Some(s) = &v.summary {
        sets.push("summary = ?");
        params.push(s.as_ref().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).into());
    }
    if let Some(s) = &v.content {
        sets.push("content = ?");
        params.push(s.into());
    }
    if let Some(s) = &v.cover {
        sets.push("cover_image_id = ?");
        params.push(s.clone().into());
    }
    if let Some(f) = v.featured {
        sets.push("featured = ?");
        params.push(f.into());
    }
    if sets.is_empty() && v.project_ids.is_none() {
        return json_ok(&to_admin(&row));
    }
    let fields: Vec<&String> = b.as_object().map(|o| o.keys().collect()).unwrap_or_default();
    params.extend(p![&u.id, now_iso(), id]);
    let mut stmts = slug_stmts;
    stmts.push((format!("UPDATE news_posts SET {}updated_by = ?, updated_at = ? WHERE id = ?", sets.iter().map(|s| format!("{s}, ")).collect::<String>()), params));
    if let Some(pids) = &v.project_ids {
        stmts.push(("DELETE FROM news_projects WHERE post_id = ?".into(), p![id]));
        for pid in pids {
            stmts.push(("INSERT INTO news_projects (post_id, project_id) VALUES (?, ?)".into(), p![id, pid]));
        }
    }
    stmts.push(c.audit_stmt(Some(&u.id), "news.update", "news", Some(id), json!({ "fields": fields })));
    batch(&c.db, stmts).await?;
    json_ok(&to_admin(&load(c, &u, id).await?))
}

pub async fn set_status(c: &mut Ctx, id: &str, status: &str) -> ApiResult<Response> {
    let u = c.require("news.publish")?;
    let row = load(c, &u, id).await?;
    if status == "published" {
        if row.s("title").trim().chars().count() < 5 {
            return bad("Bài cần có tiêu đề");
        }
        if row.s("content").trim().is_empty() {
            return bad("Bài chưa có nội dung");
        }
    }
    let now = now_iso();
    let action = match status {
        "published" => "news.publish",
        "archived" => "news.archive",
        _ if row.s("status") == "archived" => "news.restore",
        _ => "news.unpublish",
    };
    batch(
        &c.db,
        vec![
            (
                "UPDATE news_posts SET status = ?, updated_by = ?, updated_at = ?,
                   published_at = CASE WHEN ? = 'published' THEN COALESCE(published_at, ?) ELSE published_at END WHERE id = ?"
                    .into(),
                p![status, &u.id, &now, status, &now, id],
            ),
            c.audit_stmt(Some(&u.id), action, "news", Some(id), json!({ "title": row.s("title") })),
        ],
    )
    .await?;
    json_ok(&to_admin(&load(c, &u, id).await?))
}

/// Ảnh của bài. Trình duyệt quản trị đã xoay đúng chiều, xoá EXIF và thu nhỏ (≤ 1600 px, WebP) trước khi gửi:
/// trường "file" = bản hiển thị, "thumb" = ảnh nhỏ 640×360 (không có thì dùng bản hiển thị).
pub async fn upload_image(c: &mut Ctx, post_id: &str) -> ApiResult<Response> {
    let u = c.require("news.manage")?;
    load(c, &u, post_id).await?;
    let form = storage::read_form(c).await?;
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
    let id = new_id();
    let size = display.len();
    storage::put(&c.bucket, &image_key(post_id, &id, false), display.clone(), mime).await?;
    storage::put(&c.bucket, &image_key(post_id, &id, true), thumb.unwrap_or(display), thumb_mime).await?;
    batch(
        &c.db,
        vec![
            (
                "INSERT INTO news_images (id, post_id, width, height, size_bytes, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)".into(),
                p![&id, post_id, w, h, size, &u.id, now_iso()],
            ),
            c.audit_stmt(Some(&u.id), "news.image", "news", Some(post_id), json!({ "imageId": id })),
        ],
    )
    .await?;
    json_status(&json!({ "id": id, "url": image_url(&id, false), "thumbUrl": image_url(&id, true), "width": w, "height": h }), 201)
}
