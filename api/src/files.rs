//! Bản vẽ tải lên (DXF/DWG/PDF/JPG/PNG) cho căn chỉnh toạ độ.
//!
//! Workers không chạy được tiến trình nền đọc file (libvips, pdf.js, dxf-parser) như GIS worker cũ, nên việc xử lý
//! chuyển sang trình duyệt quản trị (dùng lại mã đọc DXF/PDF của GIS worker):
//! - Trình duyệt đọc file → gửi kết quả (metadata, ảnh hiển thị, ảnh nhỏ, ảnh trang PDF, hình học CAD source.geojson)
//!   cùng lúc tải file gốc, hoặc sau đó qua POST /admin/files/:id/artifacts.
//! - File ở trạng thái "queued" = chờ trình duyệt xử lý (khi tải lên chưa kèm kết quả, xử lý lại, đổi trang PDF).
//! - Tile ảnh quy hoạch đã căn chỉnh do trình duyệt dựng khi công bố rồi tải lên (POST /admin/layers/:id/tiles).
use serde_json::{json, Map, Value};
use worker::Response;

use crate::auth::has_permission;
use crate::core::*;
use crate::p;
use crate::storage::{self, Magic, Serve};
use crate::util::content_disposition;

const MAX_UPLOAD_MB: f64 = 100.0;
const MAX_ARTIFACT_MB: f64 = 90.0;
const MAX_TILES_PER_REQUEST: usize = 300;
const FILE_STATUSES_FROM_CLIENT: [&str; 4] = ["ready", "failed", "unsupported", "rejected"];

const FILE_COLUMNS: &str = "f.id, f.project_id, f.lineage_id, f.version, f.original_name, f.storage_key, f.file_type, f.mime_type,
  f.size_bytes, f.checksum, f.status, f.scan_status, f.metadata, f.error, f.pdf_page, f.uploaded_by, u.email AS uploaded_by_email,
  f.created_at, f.processed_at";
const FILE_FROM: &str = "map_files f LEFT JOIN users u ON u.id = f.uploaded_by";

pub fn sibling_key(original: &str, name: &str) -> String {
    match original.rfind('/') {
        Some(i) => format!("{}/{name}", &original[..i]),
        None => name.to_string(),
    }
}

pub fn is_raster(t: &str) -> bool {
    matches!(t, "jpg" | "png" | "pdf")
}

fn display_name(file_type: &str) -> &'static str {
    if file_type == "jpg" { "display.jpg" } else { "display.png" }
}

pub fn to_map_file(r: &Value) -> Value {
    json!({
        "id": r.s("id"), "projectId": r.s("project_id"), "lineageId": r.s("lineage_id"), "version": r.i("version"),
        "originalName": r.s("original_name"), "fileType": r.s("file_type"), "mimeType": r.os("mime_type"), "sizeBytes": r.i("size_bytes"),
        "checksum": r.s("checksum"), "status": r.s("status"), "scanStatus": r.s("scan_status"), "metadata": r.j("metadata", json!({})),
        "error": r.os("error"), "pdfPage": r.i("pdf_page"), "uploadedBy": r.os("uploaded_by"), "uploadedByEmail": r.os("uploaded_by_email"),
        "createdAt": r.s("created_at"), "processedAt": r.os("processed_at"),
    })
}

pub async fn load_scoped(c: &Ctx, id: &str) -> ApiResult<Value> {
    let nf = || ApiError::NotFound("Không tìm thấy file".into());
    if !is_uuid(id) {
        return Err(nf());
    }
    let u = c.user()?.clone();
    let r = first(&c.db, &format!("SELECT {FILE_COLUMNS} FROM {FILE_FROM} WHERE f.id = ?"), &p![id]).await?.ok_or_else(nf)?;
    c.assert_access(&u, &r.s("project_id")).await.map_err(|_| nf())?;
    Ok(r)
}

async fn reload(c: &Ctx, id: &str) -> ApiResult<Value> {
    first(&c.db, &format!("SELECT {FILE_COLUMNS} FROM {FILE_FROM} WHERE f.id = ?"), &p![id]).await?.ok_or_else(|| ApiError::NotFound("Không tìm thấy file".into()))
}

pub async fn list(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    if !is_uuid(project_id) {
        return bad("Validation failed (uuid is expected)");
    }
    c.assert_access(&u, project_id).await?;
    let rows = query(&c.db, &format!("SELECT {FILE_COLUMNS} FROM {FILE_FROM} WHERE f.project_id = ? ORDER BY f.created_at DESC LIMIT 500"), &p![project_id]).await?;
    json_ok(&rows.iter().map(to_map_file).collect::<Vec<_>>())
}

pub async fn get(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    c.require("project.read")?;
    json_ok(&to_map_file(&load_scoped(c, id).await?))
}

fn type_of_ext(ext: &str) -> Option<(&'static str, Magic, &'static str)> {
    Some(match ext {
        "dxf" => ("dxf", Magic::Dxf, "image/vnd.dxf"),
        "dwg" => ("dwg", Magic::Dwg, "image/vnd.dwg"),
        "jpg" | "jpeg" => ("jpg", Magic::Jpg, "image/jpeg"),
        "png" => ("png", Magic::Png, "image/png"),
        "pdf" => ("pdf", Magic::Pdf, "application/pdf"),
        _ => return None,
    })
}

/// Metadata do trình duyệt gửi: chỉ giữ khoá đã biết, giới hạn kích thước.
fn clean_metadata(raw: &str) -> ApiResult<Value> {
    if raw.len() > 512 * 1024 {
        return bad("Metadata quá lớn");
    }
    let v: Value = serde_json::from_str(raw).map_err(|_| ApiError::BadRequest("Metadata không phải JSON".into()))?;
    let Some(o) = v.as_object() else { return bad("Metadata phải là object") };
    const KEYS: [&str; 18] = [
        "kind", "width", "height", "displayWidth", "displayHeight", "format", "pages", "page", "pageThumbs", "pageSizePt", "dpi", "extent",
        "units", "dxfVersion", "layers", "entityCounts", "skipped", "featureCount",
    ];
    let mut out = Map::new();
    for k in KEYS {
        if let Some(x) = o.get(k) {
            out.insert(k.into(), x.clone());
        }
    }
    if let Some(w) = o.get("warnings").and_then(Value::as_array) {
        out.insert("warnings".into(), json!(w.iter().filter_map(Value::as_str).take(50).map(|s| s.chars().take(500).collect::<String>()).collect::<Vec<_>>()));
    }
    for k in ["width", "height", "displayWidth", "displayHeight", "pages", "page", "pageThumbs", "dpi", "featureCount"] {
        if let Some(x) = out.get(k) {
            if !x.as_f64().map(|n| n >= 0.0 && n <= 1e9).unwrap_or(false) {
                return bad(format!("Metadata {k} không hợp lệ"));
            }
        }
    }
    if let Some(e) = out.get("extent").filter(|e| !e.is_null()) {
        let ok = e.as_array().map(|a| a.len() == 4 && a.iter().all(|n| n.as_f64().map(f64::is_finite).unwrap_or(false))).unwrap_or(false);
        if !ok {
            return bad("Metadata extent không hợp lệ");
        }
    }
    if let Some(l) = out.get("layers").and_then(Value::as_array) {
        if l.len() > 5000 {
            return bad("Quá nhiều layer CAD");
        }
    }
    Ok(Value::Object(out))
}

/// Ghi kết quả xử lý (nếu form có): trả về câu lệnh cập nhật bản ghi. None = form không kèm kết quả.
async fn store_artifacts(c: &Ctx, form: &worker::FormData, file: &Value) -> ApiResult<Option<(String, Vec<P>)>> {
    let Some(status) = storage::form_text(form, "status").filter(|s| !s.is_empty()) else { return Ok(None) };
    if !FILE_STATUSES_FROM_CLIENT.contains(&status.as_str()) {
        return bad("status không hợp lệ");
    }
    let id = file.s("id");
    let ftype = file.s("file_type");
    let key = file.s("storage_key");
    let now = now_iso();
    let error = storage::form_text(form, "error").map(|e| e.chars().take(2000).collect::<String>()).filter(|e| !e.is_empty());
    if status != "ready" {
        let msg = error.unwrap_or_else(|| if status == "unsupported" { "Định dạng chưa hỗ trợ xử lý".into() } else { "Không xử lý được file".into() });
        return Ok(Some((
            "UPDATE map_files SET status = ?, error = ?, processed_at = ?, updated_at = ? WHERE id = ?".into(),
            p![&status, msg, &now, &now, &id],
        )));
    }
    let meta = clean_metadata(&storage::form_text(form, "metadata").unwrap_or_else(|| "{}".into()))?;
    // Kết quả lớn đã gửi riêng (PUT /admin/files/:id/staged/:name) → không có trong form
    let staged_s = storage::form_text(form, "staged").unwrap_or_default();
    let staged: Vec<&str> = staged_s.split(',').map(str::trim).filter(|s| !s.is_empty()).collect();
    let img_mime = |b: &[u8]| match storage::sniff(&b[..b.len().min(64)]) {
        Some(Magic::Jpg) => Some("image/jpeg"),
        Some(Magic::Png) => Some("image/png"),
        Some(Magic::Webp) => Some("image/webp"),
        _ => None,
    };
    if let Some((_, thumb)) = storage::form_file(form, "thumb", 5.0).await? {
        let Some(m) = img_mime(&thumb) else { return bad("Ảnh nhỏ không hợp lệ") };
        storage::put(&c.bucket, &sibling_key(&key, "thumb.jpg"), thumb, m).await?;
    }
    if is_raster(&ftype) {
        let (w, h) = (meta["width"].as_f64().unwrap_or(0.0), meta["height"].as_f64().unwrap_or(0.0));
        if w < 1.0 || h < 1.0 {
            return bad("Thiếu kích thước ảnh (metadata width/height)");
        }
        let dkey = sibling_key(&key, display_name(&ftype));
        match storage::form_file(form, "display", MAX_ARTIFACT_MB).await? {
            Some((_, display)) => {
                let Some(m) = img_mime(&display) else { return bad("Ảnh hiển thị không hợp lệ") };
                storage::put(&c.bucket, &dkey, display, m).await?;
            }
            None if staged.contains(&"display") && storage::exists(&c.bucket, &dkey).await?.is_some() => {}
            None => return bad("Thiếu ảnh hiển thị (trường \"display\")"),
        }
        if ftype == "pdf" {
            // Ảnh trang PDF độ phân giải đầy đủ (dùng dựng tile) + ảnh nhỏ từng trang để chọn trang
            if let Some((_, rendered)) = storage::form_file(form, "rendered", MAX_ARTIFACT_MB).await? {
                let Some(m) = img_mime(&rendered) else { return bad("Ảnh trang PDF không hợp lệ") };
                storage::put(&c.bucket, &sibling_key(&key, "rendered.png"), rendered, m).await?;
            }
            let n = meta["pageThumbs"].as_u64().unwrap_or(0).min(200);
            for i in 1..=n {
                if let Some((_, pg)) = storage::form_file(form, &format!("page-{i}"), 2.0).await? {
                    if let Some(m) = img_mime(&pg) {
                        storage::put(&c.bucket, &sibling_key(&key, &format!("pages/{i}.jpg")), pg, m).await?;
                    }
                }
            }
        }
    } else if ftype == "dxf" {
        let skey = sibling_key(&key, "source.geojson");
        let src = match storage::form_file(form, "source", MAX_ARTIFACT_MB).await? {
            Some((_, src)) => src,
            None if staged.contains(&"source") && storage::exists(&c.bucket, &skey).await?.is_some() => vec![],
            None => return bad("Thiếu hình học CAD (trường \"source\")"),
        };
        if !src.is_empty() {
            let head = String::from_utf8_lossy(&src[..src.len().min(200)]).to_string();
            if !head.trim_start().starts_with('{') || !head.contains("FeatureCollection") {
                return bad("source phải là GeoJSON FeatureCollection");
            }
            storage::put(&c.bucket, &skey, src, "application/geo+json").await?;
        }
    }
    Ok(Some((
        "UPDATE map_files SET status = 'ready', scan_status = 'skipped', metadata = ?, error = NULL, processed_at = ?, updated_at = ? WHERE id = ?".into(),
        p![meta.to_string(), &now, &now, &id],
    )))
}

pub async fn upload(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    if !is_uuid(project_id) {
        return bad("Validation failed (uuid is expected)");
    }
    c.assert_access(&u, project_id).await?;
    let form = storage::read_form(c).await?;
    let Some((name, data)) = storage::form_file(&form, "file", MAX_UPLOAD_MB).await? else { return bad("Chưa chọn file (trường \"file\")") };
    let Some((ftype, magic, mime)) = type_of_ext(&storage::ext_of(&name)) else { return bad("Chỉ nhận file DXF, DWG, PDF, JPG hoặc PNG") };
    if data.is_empty() {
        return bad("File rỗng");
    }
    check_magic(&data[..data.len().min(4096)], ftype, magic)?;
    let checksum = crate::auth::sha256_hex(&data);
    let size = data.len();
    let replaces = storage::form_text(&form, "replacesFileId").filter(|s| !s.is_empty());
    let (lineage, version) = lineage_of(c, project_id, replaces.as_deref()).await?;
    let id = new_id();
    let key = format!("projects/{project_id}/files/{id}/original.{ftype}");
    storage::put(&c.bucket, &key, data, mime).await?;
    let up = NewFile { id: &id, project_id, key: &key, name: &name, ftype, mime, checksum: &checksum, size: size as u64, lineage, version, replaces };
    register(c, &u, up, Some(&form)).await
}

/// Tải file gốc dạng thô (PUT, thân yêu cầu = nội dung file) – dùng cho bản vẽ lớn: ghi luồng thẳng vào R2,
/// Worker không đọc file vào bộ nhớ. Trình duyệt gửi kèm ?name=…&sha256=… (mã băm do trình duyệt tính, dùng phát hiện trùng).
/// File ở trạng thái "chờ xử lý"; kết quả xử lý gửi sau qua /admin/files/:id/staged/:name + /admin/files/:id/artifacts.
pub async fn upload_raw(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    if !is_uuid(project_id) {
        return bad("Validation failed (uuid is expected)");
    }
    c.assert_access(&u, project_id).await?;
    let name = storage::safe_name(c.q("name").unwrap_or(""));
    let Some((ftype, magic, mime)) = type_of_ext(&storage::ext_of(&name)) else { return bad("Chỉ nhận file DXF, DWG, PDF, JPG hoặc PNG") };
    let Some(checksum) = c.q("sha256").filter(|s| s.len() == 64 && s.chars().all(|ch| ch.is_ascii_hexdigit())).map(str::to_lowercase) else {
        return bad("Thiếu mã kiểm tra sha256");
    };
    let replaces = c.q("replacesFileId").filter(|s| !s.is_empty()).map(String::from);
    let (lineage, version) = lineage_of(c, project_id, replaces.as_deref()).await?;
    let id = new_id();
    let key = original_key(project_id, &id, ftype);
    let size = storage::put_request_body(c, &key, mime, MAX_UPLOAD_MB).await?;
    let head = storage::head_bytes(&c.bucket, &key, 4096).await?;
    if let Err(e) = check_magic(&head, ftype, magic) {
        let _ = c.bucket.delete(&key).await;
        return Err(e);
    }
    let up = NewFile { id: &id, project_id, key: &key, name: &name, ftype, mime, checksum: &checksum, size, lineage, version, replaces };
    register(c, &u, up, None).await
}

// ---------------------------------------------------------------- Tải theo từng phần (R2 multipart)
//
// Một yêu cầu 78 MB (kể cả gửi thô, ghi luồng) vẫn bị cắt giữa chừng trên production ("Không kết nối được máy chủ API"
// ở ~40%). File lớn được chia phần ~8 MB: mỗi phần là một yêu cầu ngắn, lỗi thì trình duyệt gửi lại đúng phần đó.
// Khoá R2 luôn do máy chủ dựng từ tham số đã kiểm tra quyền (không nhận khoá từ trình duyệt).

/// Mỗi phần tối đa (R2: mọi phần trừ phần cuối phải bằng nhau và ≥ 5 MiB)
const PART_MAX_MB: f64 = 16.0;
const MAX_PARTS: u16 = 64;

fn original_key(project_id: &str, file_id: &str, ftype: &str) -> String {
    format!("projects/{project_id}/files/{file_id}/original.{ftype}")
}

/// Kiểm tra quyền + tên file → (loại, magic, mime, khoá R2) cho file gốc tải theo phần.
async fn original_target(c: &mut Ctx, project_id: &str, file_id: &str, name: &str) -> ApiResult<(crate::auth::AuthUser, &'static str, Magic, &'static str, String)> {
    let u = c.require("layer.manage")?;
    if !is_uuid(project_id) || !is_uuid(file_id) {
        return bad("Validation failed (uuid is expected)");
    }
    c.assert_access(&u, project_id).await?;
    let Some((ftype, magic, mime)) = type_of_ext(&storage::ext_of(name)) else { return bad("Chỉ nhận file DXF, DWG, PDF, JPG hoặc PNG") };
    let key = original_key(project_id, file_id, ftype);
    Ok((u, ftype, magic, mime, key))
}

/// Khoá R2 + content-type của một kết quả xử lý lớn (file phải đang chờ xử lý).
async fn staged_target(c: &mut Ctx, id: &str, name: &str) -> ApiResult<(String, &'static str)> {
    c.require("layer.manage")?;
    let row = load_scoped(c, id).await?;
    if row.s("status") != "queued" && row.s("status") != "processing" {
        return conflict("File không ở trạng thái chờ xử lý");
    }
    let ftype = row.s("file_type");
    let (dest, ct) = match name {
        "rendered" if ftype == "pdf" => ("rendered.png", ""),
        "display" if is_raster(&ftype) => (display_name(&ftype), ""),
        "source" if ftype == "dxf" => ("source.geojson", "application/geo+json"),
        _ => return not_found("Không có loại kết quả này"),
    };
    Ok((sibling_key(&row.s("storage_key"), dest), ct))
}

pub(crate) fn parse_parts(body: &Value) -> ApiResult<Vec<worker::UploadedPart>> {
    let Some(arr) = body["parts"].as_array().filter(|a| !a.is_empty() && a.len() <= MAX_PARTS as usize) else { return bad("Danh sách phần không hợp lệ") };
    arr.iter()
        .map(|p| match (p["part"].as_u64(), p["etag"].as_str()) {
            (Some(n), Some(e)) if (1..=MAX_PARTS as u64).contains(&n) && !e.is_empty() && e.len() < 200 => Ok(worker::UploadedPart::new(n as u16, e.to_string())),
            _ => bad("Danh sách phần không hợp lệ"),
        })
        .collect()
}

pub(crate) fn part_number(s: &str) -> ApiResult<u16> {
    s.parse::<u16>().ok().filter(|n| (1..=MAX_PARTS).contains(n)).ok_or_else(|| ApiError::BadRequest("Số thứ tự phần không hợp lệ".into()))
}

pub(crate) fn upload_id_q(c: &Ctx) -> ApiResult<String> {
    c.q("uploadId").filter(|s| !s.is_empty() && s.len() < 1024).map(String::from).ok_or_else(|| ApiError::BadRequest("Thiếu uploadId".into()))
}

/// POST /admin/projects/:id/files/multipart  {name} → {fileId, uploadId}
pub async fn multipart_start(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let body = c.body().await?;
    let name = storage::safe_name(body["name"].as_str().unwrap_or(""));
    let file_id = new_id();
    let (_, _, _, mime, key) = original_target(c, project_id, &file_id, &name).await?;
    let up = c.bucket.create_multipart_upload(key).http_metadata(worker::HttpMetadata { content_type: Some(mime.into()), ..Default::default() }).execute().await?;
    json_status(&json!({ "fileId": file_id, "uploadId": up.upload_id().await }), 201)
}

/// PUT /admin/projects/:id/files/multipart/:fileId/:part?uploadId=&name=  (thân = dữ liệu phần)
pub async fn multipart_part(c: &mut Ctx, project_id: &str, file_id: &str, part: &str) -> ApiResult<Response> {
    let n = part_number(part)?;
    let upload_id = upload_id_q(c)?;
    let name = storage::safe_name(c.q("name").unwrap_or(""));
    let (_, _, _, _, key) = original_target(c, project_id, file_id, &name).await?;
    put_part(c, &key, &upload_id, n).await
}

/// POST /admin/projects/:id/files/multipart/:fileId/complete {uploadId, name, sha256, parts, replacesFileId?}
pub async fn multipart_complete(c: &mut Ctx, project_id: &str, file_id: &str) -> ApiResult<Response> {
    let body = c.body().await?;
    let name = storage::safe_name(body["name"].as_str().unwrap_or(""));
    let (u, ftype, magic, mime, key) = original_target(c, project_id, file_id, &name).await?;
    let Some(upload_id) = body["uploadId"].as_str().filter(|s| !s.is_empty()) else { return bad("Thiếu uploadId") };
    let Some(checksum) = body["sha256"].as_str().filter(|s| s.len() == 64 && s.chars().all(|ch| ch.is_ascii_hexdigit())).map(str::to_lowercase) else {
        return bad("Thiếu mã kiểm tra sha256");
    };
    if first(&c.db, "SELECT id FROM map_files WHERE id = ?", &p![file_id]).await?.is_some() {
        return conflict("File đã được tạo");
    }
    let parts = parse_parts(&body)?;
    let replaces = body["replacesFileId"].as_str().filter(|s| !s.is_empty()).map(String::from);
    let (lineage, version) = lineage_of(c, project_id, replaces.as_deref()).await?;
    let obj = c.bucket.resume_multipart_upload(key.clone(), upload_id)?.complete(parts).await
        .map_err(|e| ApiError::BadRequest(format!("Không ghép được các phần file đã tải ({e})")))?;
    let size = obj.size() as u64;
    let head = storage::head_bytes(&c.bucket, &key, 4096).await?;
    if let Err(e) = check_magic(&head, ftype, magic) {
        let _ = c.bucket.delete(&key).await;
        return Err(e);
    }
    if size as f64 > MAX_UPLOAD_MB * 1024.0 * 1024.0 {
        let _ = c.bucket.delete(&key).await;
        return Err(ApiError::PayloadTooLarge(format!("File quá lớn (tối đa {MAX_UPLOAD_MB} MB)")));
    }
    let up = NewFile { id: file_id, project_id, key: &key, name: &name, ftype, mime, checksum: &checksum, size, lineage, version, replaces };
    register(c, &u, up, None).await
}

/// POST /admin/files/:id/staged/:name/multipart → {uploadId}
pub async fn staged_multipart_start(c: &mut Ctx, id: &str, name: &str) -> ApiResult<Response> {
    let (key, ct) = staged_target(c, id, name).await?;
    let ct = if ct.is_empty() { staged_image_type(c)? } else { ct };
    let up = c.bucket.create_multipart_upload(key).http_metadata(worker::HttpMetadata { content_type: Some(ct.into()), ..Default::default() }).execute().await?;
    json_status(&json!({ "uploadId": up.upload_id().await }), 201)
}

/// PUT /admin/files/:id/staged/:name/multipart/:part?uploadId=
pub async fn staged_multipart_part(c: &mut Ctx, id: &str, name: &str, part: &str) -> ApiResult<Response> {
    let n = part_number(part)?;
    let upload_id = upload_id_q(c)?;
    let (key, _) = staged_target(c, id, name).await?;
    put_part(c, &key, &upload_id, n).await
}

/// POST /admin/files/:id/staged/:name/multipart/complete {uploadId, parts}
pub async fn staged_multipart_complete(c: &mut Ctx, id: &str, name: &str) -> ApiResult<Response> {
    let body = c.body().await?;
    let (key, _) = staged_target(c, id, name).await?;
    let Some(upload_id) = body["uploadId"].as_str().filter(|s| !s.is_empty()) else { return bad("Thiếu uploadId") };
    let parts = parse_parts(&body)?;
    c.bucket.resume_multipart_upload(key.clone(), upload_id)?.complete(parts).await
        .map_err(|e| ApiError::BadRequest(format!("Không ghép được các phần file đã tải ({e})")))?;
    check_staged(c, &key, name).await?;
    json_ok(&json!({ "staged": name }))
}

/// Content-Type ảnh kết quả do trình duyệt khai (PNG/JPEG/WebP); nội dung được kiểm tra lại sau khi ghi.
fn staged_image_type(c: &Ctx) -> ApiResult<&'static str> {
    let ct = c.req.headers().get("content-type").ok().flatten().unwrap_or_default();
    let ct = c.q("type").map(String::from).unwrap_or(ct);
    match ct.split(';').next().unwrap_or("").trim() {
        "image/png" => Ok("image/png"),
        "image/jpeg" => Ok("image/jpeg"),
        "image/webp" => Ok("image/webp"),
        _ => bad("Ảnh phải là PNG, JPEG hoặc WebP"),
    }
}

pub(crate) async fn put_part(c: &mut Ctx, key: &str, upload_id: &str, n: u16) -> ApiResult<Response> {
    let (_, stream) = storage::request_body_stream(c, PART_MAX_MB)?;
    let part = c.bucket.resume_multipart_upload(key.to_string(), upload_id.to_string())?
        .upload_part(n, worker::Data::ReadableStream(stream)).await
        .map_err(|e| ApiError::BadRequest(format!("Không lưu được phần {n} ({e})")))?;
    json_ok(&json!({ "part": part.part_number(), "etag": part.etag() }))
}

/// Kết quả vừa ghi phải đúng định dạng (ảnh PNG/JPEG/WebP hoặc GeoJSON), sai thì xoá.
async fn check_staged(c: &Ctx, key: &str, name: &str) -> ApiResult<()> {
    let head = storage::head_bytes(&c.bucket, key, 200).await?;
    let ok = if name == "source" {
        let h = String::from_utf8_lossy(&head);
        h.trim_start().starts_with('{') && h.contains("FeatureCollection")
    } else {
        matches!(storage::sniff(&head[..head.len().min(64)]), Some(Magic::Jpg | Magic::Png | Magic::Webp))
    };
    if !ok {
        let _ = c.bucket.delete(key).await;
        return bad("Nội dung kết quả xử lý không hợp lệ");
    }
    Ok(())
}

fn check_magic(head: &[u8], ftype: &str, magic: Magic) -> ApiResult<()> {
    let real = storage::sniff(head);
    if real != Some(magic) {
        let seen = real.map(|m| format!(" (nhận diện là {})", format!("{m:?}").to_uppercase())).unwrap_or_default();
        return bad(format!("Nội dung file không phải {}{seen} – có thể file bị đổi đuôi hoặc hỏng", ftype.to_uppercase()));
    }
    Ok(())
}

/// Dòng phiên bản khi tải lên thay cho một file cũ (lineage + số phiên bản kế tiếp).
async fn lineage_of(c: &mut Ctx, project_id: &str, prev_id: Option<&str>) -> ApiResult<(Option<String>, i64)> {
    let Some(prev_id) = prev_id else { return Ok((None, 1)) };
    let prev = load_scoped(c, prev_id).await?;
    if prev.s("project_id") != project_id {
        return bad("File được thay thế thuộc dự án khác");
    }
    let l = prev.s("lineage_id");
    let v = first(&c.db, "SELECT MAX(version) AS v FROM map_files WHERE lineage_id = ?", &p![&l]).await?.map(|r| r.i("v")).unwrap_or(0) + 1;
    Ok((Some(l), v))
}

struct NewFile<'a> {
    id: &'a str,
    project_id: &'a str,
    key: &'a str,
    name: &'a str,
    ftype: &'static str,
    mime: &'static str,
    checksum: &'a str,
    size: u64,
    lineage: Option<String>,
    version: i64,
    replaces: Option<String>,
}

/// Ghi bản ghi file vừa lưu vào R2 (+ kết quả xử lý nếu form có), nhật ký; lỗi → xoá các object đã ghi.
async fn register(c: &mut Ctx, u: &crate::auth::AuthUser, f: NewFile<'_>, form: Option<&worker::FormData>) -> ApiResult<Response> {
    let (id, project_id, ftype) = (f.id.to_string(), f.project_id, f.ftype);
    let now = now_iso();
    let row = json!({ "id": id, "file_type": ftype, "storage_key": f.key });
    let mut stmts = vec![
        (
            "INSERT INTO map_files (id, project_id, lineage_id, version, original_name, storage_key, file_type, mime_type, checksum, size_bytes,
               status, uploaded_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)"
                .into(),
            p![&id, project_id, f.lineage.clone().unwrap_or(id.clone()), f.version, f.name, f.key, ftype, f.mime, f.checksum, f.size as i64, &u.id, &now, &now],
        ),
        c.audit_stmt(Some(&u.id), "file.upload", "project", Some(project_id),
            json!({ "fileId": id, "name": f.name, "type": ftype, "size": f.size, "sha256": f.checksum, "version": f.version, "replaces": f.replaces })),
    ];
    // DWG: chưa đọc được trên trình duyệt → đánh dấu chưa hỗ trợ ngay
    if ftype == "dwg" {
        stmts.push((
            "UPDATE map_files SET status = 'unsupported', error = ?, processed_at = ? WHERE id = ?".into(),
            p!["File DWG chưa đọc được trực tiếp – hãy lưu (Save As) thành DXF trong AutoCAD rồi tải lên lại", &now, &id],
        ));
    } else if let Some(form) = form {
        if let Some(s) = store_artifacts(c, form, &row).await? {
            stmts.push(s);
        }
    }
    if let Err(e) = batch(&c.db, stmts).await {
        let _ = storage::delete_prefix(&c.bucket, &format!("projects/{project_id}/files/{id}/")).await;
        return Err(e);
    }
    let dup = first(&c.db, "SELECT id, original_name FROM map_files WHERE project_id = ? AND checksum = ? AND id <> ? LIMIT 1", &p![project_id, f.checksum, &id]).await?;
    let mut v = to_map_file(&reload(c, &id).await?);
    v["duplicateOf"] = dup.map(|d| json!({ "id": d.s("id"), "name": d.s("original_name") })).unwrap_or(Value::Null);
    json_status(&v, 201)
}

/// Gửi riêng một kết quả xử lý lớn (PUT, thân = dữ liệu thô) trước khi gọi /artifacts với staged=<tên,…>.
pub async fn stage_artifact(c: &mut Ctx, id: &str, name: &str) -> ApiResult<Response> {
    let (key, ct) = staged_target(c, id, name).await?;
    let ct = if ct.is_empty() { staged_image_type(c)? } else { ct };
    storage::put_request_body(c, &key, ct, MAX_ARTIFACT_MB).await?;
    check_staged(c, &key, name).await?;
    json_ok(&json!({ "staged": name }))
}

/// Hàng đợi: file đang chờ trình duyệt xử lý (hoặc đang xử lý nhưng bỏ dở quá 10 phút), trong các dự án được phép.
pub async fn queue(c: &mut Ctx) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    let stale = js_sys::Date::new_0();
    stale.set_time(stale.get_time() - 10.0 * 60.0 * 1000.0);
    let stale = stale.to_iso_string().as_string().unwrap_or_default();
    let mut sql = format!(
        "SELECT {FILE_COLUMNS} FROM {FILE_FROM} WHERE (f.status = 'queued' OR (f.status = 'processing' AND (f.locked_at IS NULL OR f.locked_at < ?)))
           AND f.file_type <> 'dwg' AND f.attempts < 3"
    );
    let mut params: Vec<P> = p![stale];
    if let Some(ids) = c.scope(&u).await? {
        if ids.is_empty() {
            return json_ok(&json!([]));
        }
        sql.push_str(" AND f.project_id IN (SELECT value FROM json_each(?))");
        params.push(P::from(serde_json::to_string(&ids).unwrap_or_default()));
    }
    sql.push_str(" ORDER BY f.created_at LIMIT 10");
    let rows = query(&c.db, &sql, &params).await?;
    json_ok(&rows.iter().map(to_map_file).collect::<Vec<_>>())
}

/// Nhận xử lý một file (khoá 10 phút) – tránh hai tab quản trị cùng xử lý một file.
pub async fn claim(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    c.require("layer.manage")?;
    let row = load_scoped(c, id).await?;
    let now = now_iso();
    let stale = js_sys::Date::new_0();
    stale.set_time(stale.get_time() - 10.0 * 60.0 * 1000.0);
    let stale = stale.to_iso_string().as_string().unwrap_or_default();
    let n = exec(
        &c.db,
        "UPDATE map_files SET status = 'processing', locked_at = ?, attempts = attempts + 1, updated_at = ?
          WHERE id = ? AND (status = 'queued' OR (status = 'processing' AND (locked_at IS NULL OR locked_at < ?)))",
        &p![&now, &now, id, stale],
    )
    .await?;
    if n == 0 {
        return conflict("File đang được xử lý ở nơi khác");
    }
    let _ = row;
    json_ok(&to_map_file(&reload(c, id).await?))
}

/// Kết quả xử lý file trên trình duyệt (cho file "queued": vừa tải lên, xử lý lại, đổi trang PDF).
pub async fn artifacts(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    let row = load_scoped(c, id).await?;
    if row.s("status") != "queued" && row.s("status") != "processing" {
        return conflict("File không ở trạng thái chờ xử lý");
    }
    let form = storage::read_form(c).await?;
    let Some(stmt) = store_artifacts(c, &form, &row).await? else { return bad("Thiếu status") };
    batch(&c.db, vec![stmt, c.audit_stmt(Some(&u.id), "file.processed", "project", Some(&row.s("project_id")), json!({ "fileId": id }))]).await?;
    json_ok(&to_map_file(&reload(c, id).await?))
}

/// File gốc để trình duyệt xử lý (chỉ khi đang chờ xử lý; không ghi nhật ký tải xuống).
pub async fn original_for_processing(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    c.require("layer.manage")?;
    let row = load_scoped(c, id).await?;
    if row.s("status") != "queued" && row.s("status") != "processing" {
        return conflict("File không ở trạng thái chờ xử lý");
    }
    let key = row.s("storage_key");
    storage::serve(c, Serve { key: &key, mime: "application/octet-stream", cache: "private, no-store", download_name: None, inline: false }, "Không tìm thấy file").await
}

pub async fn retry(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    let row = load_scoped(c, id).await?;
    if row.s("status") != "failed" && row.s("status") != "unsupported" {
        return conflict("Chỉ xử lý lại được file đang lỗi");
    }
    if row.s("file_type") == "dwg" {
        return conflict("File DWG chưa đọc được – hãy lưu thành DXF rồi tải lên lại");
    }
    let now = now_iso();
    batch(
        &c.db,
        vec![
            ("UPDATE map_files SET status = 'queued', attempts = 0, error = NULL, updated_at = ? WHERE id = ?".into(), p![&now, id]),
            c.audit_stmt(Some(&u.id), "file.retry", "project", Some(&row.s("project_id")), json!({ "fileId": id })),
        ],
    )
    .await?;
    json_ok(&to_map_file(&reload(c, id).await?))
}

/// Xoá vĩnh viễn một phiên bản bản vẽ cùng các lần căn chỉnh và lớp chưa công bố tạo từ nó.
pub async fn remove(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    let row = load_scoped(c, id).await?;
    if row.s("status") == "processing" {
        return conflict("Bản vẽ đang được xử lý – đợi xử lý xong rồi xoá");
    }
    let layers = query(
        &c.db,
        "SELECT id, title, status FROM map_layers WHERE file_id = ?1 OR georef_job_id IN (SELECT id FROM georeference_jobs WHERE file_id = ?1)",
        &p![id],
    )
    .await?;
    let live: Vec<String> = layers.iter().filter(|l| l.s("status") == "published").map(|l| format!("\"{}\"", l.s("title"))).collect();
    if !live.is_empty() {
        return conflict(format!(
            "Bản vẽ đang dùng cho lớp đã công bố: {}. Gỡ lớp đó khỏi bản đồ (Lưu trữ ở mục Lớp bản đồ) rồi xoá bản vẽ.",
            live.join(", ")
        ));
    }
    let jobs = first(&c.db, "SELECT count(*) AS n FROM georeference_jobs WHERE file_id = ?", &p![id]).await?.map(|r| r.i("n")).unwrap_or(0);
    let mut stmts: Vec<(String, Vec<P>)> = vec![];
    for l in &layers {
        let lid = l.s("id");
        stmts.push(("UPDATE georeference_jobs SET layer_id = NULL WHERE layer_id = ?".into(), p![&lid]));
        stmts.push(("UPDATE map_layers SET georef_job_id = NULL WHERE id = ?".into(), p![&lid]));
    }
    stmts.push(("UPDATE georeference_jobs SET layer_id = NULL WHERE file_id = ?".into(), p![id]));
    for l in &layers {
        stmts.push(("DELETE FROM map_features WHERE layer_id = ?".into(), p![l.s("id")]));
        stmts.push(("DELETE FROM map_layers WHERE id = ?".into(), p![l.s("id")]));
    }
    stmts.push(("DELETE FROM georeference_jobs WHERE file_id = ?".into(), p![id]));
    stmts.push(("DELETE FROM map_files WHERE id = ?".into(), p![id]));
    stmts.push(c.audit_stmt(Some(&u.id), "file.delete", "project", Some(&row.s("project_id")),
        json!({ "fileId": id, "name": row.s("original_name"), "version": row.i("version"), "layers": layers.len(), "jobs": jobs })));
    batch(&c.db, stmts).await?;
    let key = row.s("storage_key");
    let _ = storage::delete_prefix(&c.bucket, &sibling_key(&key, "")).await;
    json_ok(&json!({ "id": id, "layers": layers.len(), "jobs": jobs }))
}

pub async fn pdf_page_thumb(c: &mut Ctx, id: &str, n: &str) -> ApiResult<Response> {
    c.require("project.read")?;
    let row = load_scoped(c, id).await?;
    let max = row.j("metadata", json!({}))["pageThumbs"].as_i64().unwrap_or(0);
    let n: i64 = n.parse().unwrap_or(0);
    if row.s("file_type") != "pdf" || n < 1 || n > max {
        return not_found("Không có ảnh trang này");
    }
    let key = sibling_key(&row.s("storage_key"), &format!("pages/{n}.jpg"));
    storage::serve(c, Serve { key: &key, mime: "", cache: "private, max-age=300", download_name: None, inline: false }, "Không có ảnh trang này").await
}

/// Đổi trang PDF dùng làm bản vẽ (chỉ khi chưa có lần căn chỉnh nào). Trình duyệt chuyển lại trang mới thành ảnh.
pub async fn set_pdf_page(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    let b = c.body().await?;
    let row = load_scoped(c, id).await?;
    if row.s("file_type") != "pdf" {
        return bad("Chỉ chọn trang được với bản vẽ PDF");
    }
    if !matches!(row.s("status").as_str(), "ready" | "failed" | "rejected") {
        return conflict("Bản vẽ đang được xử lý, vui lòng chờ");
    }
    let pages = row.j("metadata", json!({}))["pages"].as_i64();
    let page = b.get("page").and_then(Value::as_i64).filter(|p| *p >= 1 && *p <= 100_000 && pages.map(|m| *p <= m).unwrap_or(true));
    let Some(page) = page else { return bad(format!("Số trang phải từ 1 đến {}", pages.map(|p| p.to_string()).unwrap_or("…".into()))) };
    let n = first(&c.db, "SELECT count(*) AS n FROM georeference_jobs WHERE file_id = ?", &p![id]).await?.map(|r| r.i("n")).unwrap_or(0);
    if n > 0 {
        return conflict("Bản vẽ đã có lần căn chỉnh theo trang hiện tại. Muốn dùng trang khác, hãy tải lại file PDF bằng nút \"Phiên bản mới\".");
    }
    let now = now_iso();
    batch(
        &c.db,
        vec![
            ("UPDATE map_files SET pdf_page = ?, status = 'queued', attempts = 0, error = NULL, updated_at = ? WHERE id = ?".into(), p![page, &now, id]),
            c.audit_stmt(Some(&u.id), "file.pdf_page", "project", Some(&row.s("project_id")), json!({ "fileId": id, "page": page })),
        ],
    )
    .await?;
    json_ok(&to_map_file(&reload(c, id).await?))
}

pub async fn artifact(c: &mut Ctx, id: &str, kind: &str) -> ApiResult<Response> {
    c.require("project.read")?;
    let row = load_scoped(c, id).await?;
    let ftype = row.s("file_type");
    if row.s("status") != "ready" {
        return not_found(if kind == "preview" { "Không có ảnh xem trước" } else { "File chưa xử lý xong" });
    }
    let (name, mime, nf) = match kind {
        "preview" if is_raster(&ftype) => (display_name(&ftype), "", "Không có ảnh xem trước"),
        "preview" => return not_found("Không có ảnh xem trước"),
        "thumb" => ("thumb.jpg", "", "Không có dữ liệu"),
        // Ảnh độ phân giải đầy đủ để dựng tile: trang PDF đã render, hoặc chính ảnh gốc JPG/PNG
        "rendered" if ftype == "pdf" => ("rendered.png", "image/png", "Không có ảnh"),
        "rendered" if is_raster(&ftype) => {
            let key = row.s("storage_key");
            let mime = if ftype == "jpg" { "image/jpeg" } else { "image/png" };
            return storage::serve(c, Serve { key: &key, mime, cache: "private, max-age=300", download_name: None, inline: false }, "Không có ảnh").await;
        }
        "rendered" => return not_found("Không có ảnh"),
        _ => ("source.geojson", "application/json", "Không có dữ liệu"),
    };
    let key = sibling_key(&row.s("storage_key"), name);
    storage::serve(c, Serve { key: &key, mime, cache: "private, max-age=300", download_name: None, inline: false }, nf).await
}

pub async fn download(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    let row = load_scoped(c, id).await?;
    if row.s("status") == "rejected" {
        return conflict("File đã bị từ chối (không an toàn/không hợp lệ) – không cho tải xuống");
    }
    c.audit(Some(&u.id), "file.download", "project", Some(&row.s("project_id")), json!({ "fileId": id, "name": row.s("original_name") })).await?;
    let (key, name) = (row.s("storage_key"), row.s("original_name"));
    let mut resp = storage::serve(c, Serve { key: &key, mime: "application/octet-stream", cache: "no-store", download_name: Some(&name), inline: false }, "Không tìm thấy file").await?;
    resp.headers_mut().set("Content-Disposition", &content_disposition(&name, false))?;
    Ok(resp)
}

// ================================================================ Ảnh + tile lớp quy hoạch

const LAYER_IMAGE_SQL: &str = "SELECT f.storage_key, f.file_type, f.status, l.project_id, l.source_config,
    p.boundary_hash, p.clip_margin_m,
    (l.status = 'published' AND l.visibility = 'public' AND p.status = 'published' AND p.visibility = 'public') AS is_public
  FROM map_layers l JOIN map_files f ON f.id = l.file_id JOIN projects p ON p.id = l.project_id
 WHERE l.id = ? AND l.layer_type = 'image'";

/// Khoá vùng hiển thị (ranh giới + viền) – đổi khi sửa ranh giới/viền để không dùng tile cũ.
fn clip_key(r: &Value) -> String {
    match (r.os("boundary_hash"), r.oi("clip_margin_m")) {
        (Some(h), Some(m)) => format!("{h}-{m}"),
        _ => "all".into(),
    }
}

async fn layer_image_row(c: &Ctx, layer_id: &str) -> ApiResult<Value> {
    let nf = || ApiError::NotFound("Không tìm thấy ảnh".into());
    if !is_uuid(layer_id) {
        return Err(nf());
    }
    let r = first(&c.db, LAYER_IMAGE_SQL, &p![layer_id]).await?.ok_or_else(nf)?;
    if !r.b("is_public") {
        let u = c.user.clone().filter(|u| has_permission(&u.role, "project.read")).ok_or_else(nf)?;
        c.assert_access(&u, &r.s("project_id")).await.map_err(|_| nf())?;
    }
    if r.s("status") != "ready" || !is_raster(&r.s("file_type")) {
        return Err(nf());
    }
    Ok(r)
}

pub async fn layer_image(c: &mut Ctx, layer_id: &str) -> ApiResult<Response> {
    let r = layer_image_row(c, layer_id).await?;
    let key = sibling_key(&r.s("storage_key"), display_name(&r.s("file_type")));
    let cache = if r.b("is_public") { "public, max-age=3600" } else { "private, no-store" };
    storage::serve(c, Serve { key: &key, mime: "", cache, download_name: None, inline: false }, "Không tìm thấy ảnh").await
}

fn tile_key(storage_key: &str, layer_id: &str, clip: &str, z: u32, x: u32, y: u32) -> String {
    sibling_key(storage_key, &format!("tiles-{}-{clip}/{z}/{x}/{y}.webp", layer_id.to_lowercase()))
}

/// Tile 256 px (Web Mercator, WebP) do trình duyệt dựng khi công bố. Không có tile → 204 (ô trống).
pub async fn layer_tile(c: &mut Ctx, layer_id: &str, z: &str, x: &str, y: &str) -> ApiResult<Response> {
    let Some((z, x, y)) = crate::mvt::parse_tile(z, x, y) else { return not_found("Không tìm thấy ảnh") };
    let r = layer_image_row(c, layer_id).await?;
    let key = tile_key(&r.s("storage_key"), layer_id, &clip_key(&r), z, x, y);
    let public = r.b("is_public");
    // URL tile có ?v=<khoá vùng cắt> → nội dung cố định: trình duyệt giữ 7 ngày, biên Cloudflare (proxy website) giữ lâu hơn
    let cache = if public { TILE_CACHE } else { "private, no-store" };
    // Một lượt GET R2 (không HEAD trước) – mỗi ô bản đồ cần nhanh nhất có thể
    if let Some(obj) = c.bucket.get(&key).execute().await? {
        if let Some(body) = obj.body() {
            let etag = obj.http_etag();
            let size = obj.size().to_string();
            let resp = Response::from_body(body.response_body()?)?;
            return with_headers(resp, &[
                ("Content-Type", "image/webp"), ("Content-Length", &size), ("Cache-Control", cache),
                ("ETag", &etag), ("X-Content-Type-Options", "nosniff"),
            ]);
        }
    }
    // Ô trống: chỉ cache lâu khi bộ tile đã dựng xong (đang dựng → ô có thể sắp có ảnh)
    let done = storage::exists(&c.bucket, &tiles_done_key(&r.s("storage_key"), layer_id, &clip_key(&r))).await?.is_some();
    let empty_cache = if !public { "private, no-store" } else if done { TILE_CACHE } else { "public, max-age=30" };
    with_headers(Response::empty()?.with_status(204), &[("Cache-Control", empty_cache), ("X-Content-Type-Options", "nosniff")])
}

const TILE_CACHE: &str = "public, max-age=604800, stale-while-revalidate=86400";


fn tiles_done_key(storage_key: &str, layer_id: &str, clip: &str) -> String {
    sibling_key(storage_key, &format!("tiles-{}-{clip}/done.json", layer_id.to_lowercase()))
}

/// Lớp ảnh chưa có bộ tile cho vùng hiển thị hiện tại (vừa công bố, khôi phục, hoặc dự án đổi ranh giới)
/// → trình duyệt của người quản trị dựng tile rồi gửi lên.
pub async fn tile_queue(c: &mut Ctx) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    let mut sql = "SELECT l.id, l.project_id, l.source_config, f.id AS file_id, f.storage_key, f.file_type, f.metadata, p.boundary_hash, p.clip_margin_m
      FROM map_layers l JOIN map_files f ON f.id = l.file_id JOIN projects p ON p.id = l.project_id
     WHERE l.layer_type = 'image' AND l.status <> 'archived' AND f.status = 'ready'"
        .to_string();
    let mut params: Vec<P> = vec![];
    if let Some(ids) = c.scope(&u).await? {
        if ids.is_empty() {
            return json_ok(&json!([]));
        }
        sql.push_str(" AND l.project_id IN (SELECT value FROM json_each(?))");
        params.push(P::from(serde_json::to_string(&ids).unwrap_or_default()));
    }
    sql.push_str(" ORDER BY l.updated_at DESC LIMIT 50");
    let rows = query(&c.db, &sql, &params).await?;
    let mut out = vec![];
    for r in rows {
        let clip = clip_key(&r);
        if storage::exists(&c.bucket, &tiles_done_key(&r.s("storage_key"), &r.s("id"), &clip)).await?.is_some() {
            continue;
        }
        let m = r.j("metadata", json!({}));
        out.push(json!({
            "layerId": r.s("id"), "projectId": r.s("project_id"), "fileId": r.s("file_id"), "fileType": r.s("file_type"),
            "coordinates": r.j("source_config", json!({}))["coordinates"], "clipKey": clip,
            "width": m["width"], "height": m["height"],
            "imageUrl": format!("/api/v1/admin/files/{}/rendered", r.s("file_id")),
        }));
        if out.len() >= 5 {
            break;
        }
    }
    json_ok(&out)
}
/// Vùng hiển thị của dự án (ranh giới đã nới viền) để trình duyệt cắt tile khi dựng.
pub async fn clip_area(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    if !is_uuid(project_id) {
        return bad("Validation failed (uuid is expected)");
    }
    c.assert_access(&u, project_id).await?;
    let r = first(&c.db, "SELECT boundary_hash, clip_margin_m FROM projects WHERE id = ?", &p![project_id]).await?.unwrap_or_default();
    let area = crate::projects::clip_area(&c.db, project_id).await?;
    json_ok(&json!({
        "clipKey": clip_key(&r),
        "area": area.map(|a| crate::geom::to_geojson(&geo::Geometry::MultiPolygon(a))),
    }))
}

/// Nhận tile đã dựng cho lớp ảnh (trường "z/x/y" → file WebP). Có thể gửi nhiều lần (mỗi lần ≤ 300 tile).
pub async fn upload_tiles(c: &mut Ctx, layer_id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    if !has_permission(&u.role, "layer.publish") && !has_permission(&u.role, "layer.manage") {
        return forbidden("Không có quyền");
    }
    if !is_uuid(layer_id) {
        return not_found("Không tìm thấy lớp");
    }
    let Some(r) = first(&c.db, LAYER_IMAGE_SQL, &p![layer_id]).await? else { return not_found("Không tìm thấy lớp") };
    if c.assert_access(&u, &r.s("project_id")).await.is_err() {
        return not_found("Không tìm thấy lớp");
    }
    let form = storage::read_form(c).await?;
    let clip = clip_key(&r);
    if storage::form_text(&form, "clipKey").as_deref() != Some(clip.as_str()) {
        return conflict("Ranh giới/vùng hiển thị của dự án vừa thay đổi – hãy tải lại trang rồi dựng lại tile");
    }
    let mut n = 0usize;
    // Trường "tiles" liệt kê tên các trường tile ("z/x/y,z/x/y,…")
    let list = storage::form_text(&form, "tiles").unwrap_or_default();
    for k in list.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        let parts: Vec<&str> = k.split('/').collect();
        if parts.len() != 3 {
            continue;
        }
        let Some((z, x, y)) = crate::mvt::parse_tile(parts[0], parts[1], parts[2]) else { return bad(format!("Tile không hợp lệ: {k}")) };
        n += 1;
        if n > MAX_TILES_PER_REQUEST {
            return bad(format!("Tối đa {MAX_TILES_PER_REQUEST} tile mỗi lần gửi"));
        }
        let Some((_, data)) = storage::form_file(&form, k, 1.0).await? else { continue };
        if storage::sniff(&data[..data.len().min(16)]) != Some(Magic::Webp) {
            return bad(format!("Tile {k} không phải WebP"));
        }
        storage::put(&c.bucket, &tile_key(&r.s("storage_key"), layer_id, &clip, z, x, y), data, "image/webp").await?;
    }
    if storage::form_text(&form, "done").as_deref() == Some("1") {
        let marker = json!({ "at": now_iso(), "by": u.id }).to_string().into_bytes();
        storage::put(&c.bucket, &tiles_done_key(&r.s("storage_key"), layer_id, &clip), marker, "application/json").await?;
        // Mức zoom đã dựng → nguồn tile của lớp (MapLibre phóng to tile ở mức cao nhất thay vì hiện ô trống)
        let zr = |k: &str| storage::form_text(&form, k).and_then(|v| v.parse::<i64>().ok()).filter(|z| (0..=24).contains(z));
        if let (Some(minz), Some(maxz)) = (zr("minzoom"), zr("maxzoom")) {
            exec(&c.db, "UPDATE map_layers SET source_config = json_set(source_config, '$.minzoom', ?, '$.maxzoom', ?) WHERE id = ?", &p![minz.min(maxz), maxz, layer_id]).await?;
        }
    }
    json_ok(&json!({ "stored": n, "clipKey": clip }))
}

/// Lớp ảnh còn công khai không (dùng cho proxy website trước khi trả tile đã cache ở biên):
/// 204 = công khai, 404 = không còn công khai/không tồn tại. Không xét phiên đăng nhập.
pub async fn layer_access(c: &mut Ctx, layer_id: &str) -> ApiResult<Response> {
    if !is_uuid(layer_id) {
        return not_found("Không tìm thấy ảnh");
    }
    let public = first(&c.db, LAYER_IMAGE_SQL, &p![layer_id]).await?.map(|r| r.b("is_public") && r.s("status") == "ready").unwrap_or(false);
    if !public {
        return not_found("Không tìm thấy ảnh");
    }
    with_headers(Response::empty()?.with_status(204), &[("Cache-Control", "no-store")])
}
