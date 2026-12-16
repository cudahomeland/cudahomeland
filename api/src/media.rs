//! Ảnh / tài liệu PDF của sản phẩm.
//! Workers không có thư viện xử lý ảnh: trang quản trị xoay đúng chiều, xoá EXIF và tạo bản hiển thị (≤ 1600 px)
//! + ảnh nhỏ (≤ 480 px) ngay trong trình duyệt rồi gửi kèm file gốc (trường "display", "thumb", "file").
use serde_json::{json, Value};
use worker::Response;

use crate::auth::AuthUser;
use crate::core::*;
use crate::p;
use crate::properties::{can_see, deny_reason, load_scoped as load_property, to_media, MEDIA_COLUMNS};
use crate::storage::{self, Magic, Serve};

const MAX_MEDIA_MB: f64 = 20.0;
const MAX_MEDIA_PER_PROPERTY: i64 = 30;

/// Khoá R2 giữ nguyên dạng của hệ thống cũ (display.jpg/thumb.jpg) – kiểu thật (JPEG/WebP) lưu trong metadata.
fn media_key(project_id: &str, id: &str, name: &str) -> String {
    format!("projects/{project_id}/media/{id}/{name}")
}

async fn load_scoped(c: &Ctx, user: &AuthUser, id: &str) -> ApiResult<Value> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy file");
    }
    let Some(m) = first(
        &c.db,
        &format!("SELECT {MEDIA_COLUMNS}, pr.status AS property_status, pr.created_by FROM property_media m JOIN properties pr ON pr.id = m.property_id WHERE m.id = ? AND m.archived_at IS NULL"),
        &p![id],
    )
    .await?
    else {
        return not_found("Không tìm thấy file");
    };
    if c.assert_access(user, &m.s("project_id")).await.is_err() || !can_see(user, m.os("created_by").as_deref()) {
        return not_found("Không tìm thấy file");
    }
    Ok(m)
}

/// Ảnh/tài liệu của sản phẩm đang công bố cũng là nội dung công khai → cần quyền như sửa thông tin.
fn assert_can_edit(user: &AuthUser, property_status: &str) -> ApiResult<()> {
    match deny_reason(user, Some(property_status), &["media".into()]) {
        Some(d) if property_status == "archived" => conflict(d),
        Some(d) => forbidden(d),
        None => Ok(()),
    }
}

fn image_mime(b: &[u8]) -> Option<&'static str> {
    match storage::sniff(&b[..b.len().min(64)]) {
        Some(Magic::Jpg) => Some("image/jpeg"),
        Some(Magic::Png) => Some("image/png"),
        Some(Magic::Webp) => Some("image/webp"),
        _ => None,
    }
}

pub async fn upload(c: &mut Ctx, property_id: &str) -> ApiResult<Response> {
    let u = c.require("property.manage")?;
    let prop = load_property(c, &u, property_id).await?;
    assert_can_edit(&u, &prop.s("status"))?;
    let form = storage::read_form(c).await?;
    let Some((name, data)) = storage::form_file(&form, "file", MAX_MEDIA_MB).await? else { return bad("Chưa chọn file (trường \"file\")") };
    let ext = storage::ext_of(&name);
    let (kind_ext, mime) = match ext.as_str() {
        "jpg" | "jpeg" => ("jpg", "image/jpeg"),
        "png" => ("png", "image/png"),
        "webp" => ("webp", "image/webp"),
        "pdf" => ("pdf", "application/pdf"),
        _ => return bad("Chỉ nhận ảnh JPG, PNG, WebP hoặc tài liệu PDF"),
    };
    let expected = match kind_ext {
        "jpg" => Magic::Jpg,
        "png" => Magic::Png,
        "webp" => Magic::Webp,
        _ => Magic::Pdf,
    };
    let real = storage::sniff(&data[..data.len().min(4096)]);
    if real != Some(expected) {
        return bad(format!("Nội dung file không phải {}", kind_ext.to_uppercase()));
    }
    let n = first(&c.db, "SELECT count(*) AS n FROM property_media WHERE property_id = ? AND archived_at IS NULL", &p![property_id]).await?.map(|r| r.i("n")).unwrap_or(0);
    if n >= MAX_MEDIA_PER_PROPERTY {
        return bad(format!("Mỗi sản phẩm tối đa {MAX_MEDIA_PER_PROPERTY} ảnh/tài liệu"));
    }
    let caption = storage::form_text(&form, "caption").map(|s| s.trim().chars().take(255).collect::<String>()).filter(|s| !s.is_empty());
    let kind = if kind_ext == "pdf" { "document" } else { "image" };
    let visibility = match storage::form_text(&form, "visibility").filter(|s| !s.is_empty()) {
        Some(v) if crate::properties::VISIBILITIES.contains(&v.as_str()) => v,
        Some(_) => return bad("visibility không hợp lệ"),
        None => if kind == "image" { "public".into() } else { "private".into() },
    };
    let id = new_id();
    let project_id = prop.s("project_id");
    let (mut width, mut height): (Option<u32>, Option<u32>) = (None, None);
    if kind == "image" {
        let display = storage::form_file(&form, "display", MAX_MEDIA_MB).await?;
        let thumb = storage::form_file(&form, "thumb", MAX_MEDIA_MB).await?;
        let (Some((_, display)), Some((_, thumb))) = (display, thumb) else {
            return bad("Thiếu ảnh đã thu nhỏ – hãy tải lại trang quản trị rồi thử lại");
        };
        let (Some(dm), Some(tm)) = (image_mime(&display), image_mime(&thumb)) else { return bad("Ảnh thu nhỏ không hợp lệ") };
        let Some((w, h)) = storage::image_size(&data) else { return bad("Ảnh bị hỏng hoặc quá lớn (tối đa 100 triệu điểm ảnh)") };
        if (w as u64) * (h as u64) > 100_000_000 {
            return bad("Ảnh bị hỏng hoặc quá lớn (tối đa 100 triệu điểm ảnh)");
        }
        // Kích thước sau khi xoay theo EXIF: trình duyệt gửi kèm (đã xoay), nếu không thì lấy theo ảnh gốc.
        let num = |k: &str| storage::form_text(&form, k).and_then(|s| s.parse::<u32>().ok()).filter(|n| *n > 0 && *n <= 100_000);
        width = num("width").or(Some(w));
        height = num("height").or(Some(h));
        storage::put(&c.bucket, &media_key(&project_id, &id, "display.jpg"), display, dm).await?;
        storage::put(&c.bucket, &media_key(&project_id, &id, "thumb.jpg"), thumb, tm).await?;
    }
    let key = media_key(&project_id, &id, &format!("original.{kind_ext}"));
    let checksum = crate::auth::sha256_hex(&data);
    let size = data.len();
    storage::put(&c.bucket, &key, data, mime).await?;
    let has_cover = first(&c.db, "SELECT 1 AS x FROM property_media WHERE property_id = ? AND kind = 'image' AND archived_at IS NULL LIMIT 1", &p![property_id]).await?.is_some();
    let resubmit = if crate::properties::needs_review(&u, &prop.s("status")) {
        crate::properties::resubmit_stmts(c, &u, property_id, &project_id, "ảnh/tài liệu")
    } else {
        vec![]
    };
    batch(
        &c.db,
        [vec![
            (
                "INSERT INTO property_media (id, property_id, project_id, kind, original_name, storage_key, mime_type, size_bytes, checksum,
                   width, height, caption, visibility, is_cover, sort_order, scan_status, uploaded_by, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 10 FROM property_media WHERE property_id = ?), 'skipped', ?, ?)"
                    .into(),
                p![&id, property_id, &project_id, kind, &name, &key, mime, size, &checksum, width, height, caption, &visibility,
                   kind == "image" && !has_cover, property_id, &u.id, now_iso()],
            ),
            c.audit_stmt(
                Some(&u.id),
                "media.upload",
                "project",
                Some(&project_id),
                json!({ "propertyId": property_id, "code": prop.s("code"), "mediaId": id, "name": name, "kind": kind, "size": size,
                        "sha256": checksum, "visibility": visibility, "scan": "skipped" }),
            ),
        ], resubmit].concat(),
    )
    .await?;
    let m = first(&c.db, &format!("SELECT {MEDIA_COLUMNS} FROM property_media m WHERE m.id = ?"), &p![&id]).await?.unwrap_or_default();
    json_status(&to_media(&m), 201)
}

pub async fn update(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("property.manage")?;
    let b = c.body().await?;
    let m = load_scoped(c, &u, id).await?;
    assert_can_edit(&u, &m.s("property_status"))?;
    let caption = opt_str(&b, "caption")?;
    if caption.as_ref().and_then(|c| c.as_ref()).map(|s| s.chars().count() > 255).unwrap_or(false) {
        return bad("caption tối đa 255 ký tự");
    }
    let visibility = match b.get("visibility") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if crate::properties::VISIBILITIES.contains(&s.as_str()) => Some(s.clone()),
        _ => return bad("visibility không hợp lệ"),
    };
    let sort = match b.get("sortOrder") {
        None | Some(Value::Null) => None,
        Some(v) => match v.as_i64() {
            Some(n) if (-10000..=10000).contains(&n) => Some(n),
            _ => return bad("sortOrder phải là số nguyên từ -10000 đến 10000"),
        },
    };
    let is_cover = opt_bool(&b, "isCover")?;
    if is_cover == Some(true) && m.s("kind") != "image" {
        return bad("Chỉ ảnh mới đặt làm ảnh đại diện được");
    }
    let mut stmts = vec![];
    if is_cover == Some(true) {
        stmts.push(("UPDATE property_media SET is_cover = 0 WHERE property_id = ?".to_string(), p![m.s("property_id")]));
    }
    stmts.push((
        "UPDATE property_media SET caption = CASE WHEN ? THEN ? ELSE caption END, visibility = COALESCE(?, visibility),
           sort_order = COALESCE(?, sort_order), is_cover = COALESCE(?, is_cover) WHERE id = ?"
            .into(),
        p![caption.is_some(), caption.clone().flatten().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()), visibility, sort, is_cover, id],
    ));
    let mut detail = json!({ "propertyId": m.s("property_id"), "mediaId": id });
    for k in ["caption", "visibility", "sortOrder", "isCover"] {
        if let Some(v) = b.get(k) {
            detail[k] = v.clone();
        }
    }
    stmts.push(c.audit_stmt(Some(&u.id), "media.update", "project", Some(&m.s("project_id")), detail));
    if crate::properties::needs_review(&u, &m.s("property_status")) {
        stmts.extend(crate::properties::resubmit_stmts(c, &u, &m.s("property_id"), &m.s("project_id"), "ảnh/tài liệu"));
    }
    batch(&c.db, stmts).await?;
    let r = first(&c.db, &format!("SELECT {MEDIA_COLUMNS} FROM property_media m WHERE m.id = ?"), &p![id]).await?.unwrap_or_default();
    json_ok(&to_media(&r))
}

/// Gỡ ảnh/tài liệu (ẩn đi, file gốc vẫn được giữ).
pub async fn remove(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("property.manage")?;
    let m = load_scoped(c, &u, id).await?;
    assert_can_edit(&u, &m.s("property_status"))?;
    let mut stmts = vec![("UPDATE property_media SET archived_at = ?, is_cover = 0 WHERE id = ?".to_string(), p![now_iso(), id])];
    if m.b("is_cover") {
        stmts.push((
            "UPDATE property_media SET is_cover = 1 WHERE id = (SELECT id FROM property_media WHERE property_id = ? AND kind = 'image' AND archived_at IS NULL
               ORDER BY sort_order, created_at LIMIT 1)"
                .into(),
            p![m.s("property_id")],
        ));
    }
    stmts.push(c.audit_stmt(Some(&u.id), "media.delete", "project", Some(&m.s("project_id")),
        json!({ "propertyId": m.s("property_id"), "mediaId": id, "name": m.s("original_name") })));
    if crate::properties::needs_review(&u, &m.s("property_status")) {
        stmts.extend(crate::properties::resubmit_stmts(c, &u, &m.s("property_id"), &m.s("project_id"), "ảnh/tài liệu"));
    }
    batch(&c.db, stmts).await?;
    json_ok(&json!({ "ok": true }))
}

/// Phục vụ ảnh/tài liệu. Công khai khi file public và sản phẩm + dự án công khai đã công bố; ngược lại cần đăng nhập + phạm vi.
pub async fn serve(c: &mut Ctx, id: &str, kind: &str) -> ApiResult<Response> {
    let nf = "Không tìm thấy file";
    if !is_uuid(id) || !["display", "thumb", "file"].contains(&kind) {
        return not_found(nf);
    }
    let Some(m) = first(
        &c.db,
        &format!(
            "SELECT {MEDIA_COLUMNS}, pr.created_by,
                    (m.visibility = 'public' AND pr.status = 'published' AND pr.visibility = 'public' AND p.status = 'published' AND p.visibility = 'public') AS is_public
               FROM property_media m JOIN properties pr ON pr.id = m.property_id JOIN projects p ON p.id = m.project_id
              WHERE m.id = ? AND m.archived_at IS NULL"
        ),
        &p![id],
    )
    .await?
    else {
        return not_found(nf);
    };
    let is_public = m.b("is_public");
    if !is_public {
        let Some(u) = c.user.clone().filter(|u| crate::auth::has_permission(&u.role, "project.read")) else { return not_found(nf) };
        if c.assert_access(&u, &m.s("project_id")).await.is_err() || !can_see(&u, m.os("created_by").as_deref()) {
            return not_found(nf);
        }
    }
    if (kind == "file") != (m.s("kind") == "document") {
        return not_found(nf);
    }
    let key = if kind == "file" { m.s("storage_key") } else { media_key(&m.s("project_id"), id, &format!("{kind}.jpg")) };
    let name = m.s("original_name");
    let mime = if kind == "file" { m.s("mime_type") } else { String::new() };
    storage::serve(
        c,
        Serve {
            key: &key,
            mime: &mime,
            cache: if is_public { "public, max-age=3600" } else { "private, no-store" },
            download_name: (kind == "file").then_some(name.as_str()),
            inline: false,
        },
        nf,
    )
    .await
}

/// File gốc (ảnh gốc còn EXIF) – chỉ người quản lý sản phẩm, có ghi nhật ký.
pub async fn original(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("property.manage")?;
    let m = load_scoped(c, &u, id).await?;
    c.audit(Some(&u.id), "media.download", "project", Some(&m.s("project_id")),
        json!({ "propertyId": m.s("property_id"), "mediaId": id, "name": m.s("original_name") })).await?;
    let (key, mime, name) = (m.s("storage_key"), m.s("mime_type"), m.s("original_name"));
    storage::serve(c, Serve { key: &key, mime: &mime, cache: "private, no-store", download_name: Some(&name), inline: false }, "Không tìm thấy file").await
}
