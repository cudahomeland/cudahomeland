//! 3D/360: mô hình GLB / 3D Tiles, khối công trình, ảnh panorama 360.
//! Ảnh panorama: trình duyệt quản trị đọc GPS/hướng (EXIF/XMP), tạo bản hiển thị (≤ 4096×2048, đã xoá EXIF)
//! và ảnh nhỏ 640×320 rồi gửi kèm file gốc (trường "file", "display", "thumb").
use serde_json::{json, Map, Value};
use worker::Response;

use crate::auth::{has_permission, AuthUser};
use crate::core::*;
use crate::p;
use crate::storage::{self, Magic, Serve};
use crate::util::normalize_key;

const MAX_MODEL_MB: f64 = 100.0;
const MAX_PANORAMA_MB: f64 = 60.0;
const MAX_PIXELS: u64 = 140_000_000;
const MAX_BUILDINGS: usize = 5000;
const PUBLIC_PROJECT: &str = "p.status = 'published' AND p.visibility = 'public'";
pub const SCENE_ACTIONS: [&str; 5] = ["submit", "publish", "unpublish", "archive", "restore"];

fn next_status(action: &str) -> &'static str {
    match action {
        "submit" => "review",
        "publish" => "published",
        "archive" => "archived",
        _ => "draft",
    }
}

/// scene.manage soạn và gửi duyệt; scene.publish công bố / gỡ / khôi phục.
fn transition_deny(user: &AuthUser, status: &str, action: &str) -> Option<String> {
    let manage = has_permission(&user.role, "scene.manage");
    let publish = has_permission(&user.role, "scene.publish");
    let r = |m: &str| Some(m.to_string());
    match action {
        "submit" if !manage => r("Không có quyền gửi duyệt"),
        "submit" => (status != "draft").then(|| "Chỉ gửi duyệt được mục đang ở trạng thái Nháp".into()),
        "publish" if !publish => r("Không có quyền công bố"),
        "publish" => match status {
            "draft" | "review" => None,
            "published" => r("Đã công bố rồi"),
            _ => r("Đã lưu trữ"),
        },
        "unpublish" if !publish => r("Không có quyền gỡ công bố"),
        "unpublish" => (status != "published").then(|| "Chưa công bố".into()),
        "archive" if status == "archived" => r("Đã lưu trữ"),
        "archive" => (!(if status == "published" { publish } else { manage || publish })).then(|| "Không có quyền lưu trữ mục này".into()),
        "restore" if !publish => r("Không có quyền khôi phục"),
        "restore" => (status != "archived").then(|| "Mục này chưa bị lưu trữ".into()),
        _ => r("Thao tác không hợp lệ"),
    }
}

fn throw_deny<T>(d: String) -> ApiResult<T> {
    if d.starts_with("Không có quyền") { forbidden(d) } else { conflict(d) }
}

fn assert_can_edit(user: &AuthUser, status: &str) -> ApiResult<()> {
    if status == "archived" {
        return conflict("Đã lưu trữ – khôi phục trước khi sửa");
    }
    let manage = has_permission(&user.role, "scene.manage");
    let publish = has_permission(&user.role, "scene.publish");
    if !manage && !publish {
        return forbidden("Không có quyền sửa mô hình 3D / panorama");
    }
    if status == "published" && !publish {
        return forbidden("Đang công bố – cần quyền công bố để sửa (hoặc gỡ công bố trước)");
    }
    Ok(())
}

async fn assert_links(c: &Ctx, project_id: &str, property_id: Option<&str>, parcel_id: Option<&str>) -> ApiResult<()> {
    if let Some(pid) = property_id {
        if first(&c.db, "SELECT 1 AS x FROM properties WHERE id = ? AND project_id = ? AND status <> 'archived'", &p![pid, project_id]).await?.is_none() {
            return bad("Sản phẩm liên kết không thuộc dự án này");
        }
    }
    if let Some(pid) = parcel_id {
        if first(&c.db, "SELECT 1 AS x FROM parcels WHERE id = ? AND project_id = ? AND archived_at IS NULL", &p![pid, project_id]).await?.is_none() {
            return bad("Lô liên kết không thuộc dự án này");
        }
    }
    Ok(())
}

async fn assert_public_project(c: &Ctx, id: &str) -> ApiResult<()> {
    if !is_uuid(id) || first(&c.db, &format!("SELECT 1 AS x FROM projects p WHERE p.id = ? AND {PUBLIC_PROJECT}"), &p![id]).await?.is_none() {
        return not_found("Không tìm thấy dự án");
    }
    Ok(())
}

/// URL 3D Tiles: https, trỏ tới .json, không chứa thông tin đăng nhập (không tải thử – tránh SSRF).
fn check_tileset_url(raw: &str) -> ApiResult<String> {
    let u = url::Url::parse(raw.trim()).map_err(|_| ApiError::BadRequest("URL 3D Tiles không hợp lệ".into()))?;
    if u.scheme() != "https" {
        return bad("URL 3D Tiles phải dùng https://");
    }
    if !u.username().is_empty() || u.password().is_some() {
        return bad("URL không được chứa tên đăng nhập/mật khẩu");
    }
    if !u.path().to_lowercase().ends_with(".json") {
        return bad("URL 3D Tiles phải trỏ tới file tileset.json");
    }
    Ok(u.to_string())
}

// ================================================================ Khối công trình

fn read_positive(attrs: &Map<String, Value>, keys: &[&str]) -> Option<f64> {
    for (k, v) in attrs {
        if !keys.contains(&normalize_key(k).as_str()) {
            continue;
        }
        let n = match v {
            Value::Number(n) => n.as_f64(),
            other => {
                let raw = match other {
                    Value::String(s) => s.clone(),
                    o => o.to_string(),
                };
                raw.replacen(',', ".", 1).chars().filter(|c| c.is_ascii_digit() || *c == '.').collect::<String>().parse().ok()
            }
        };
        if let Some(n) = n.filter(|n| n.is_finite() && *n > 0.0) {
            return Some(n);
        }
    }
    None
}

/// Chiều cao dựng khối (m): "Chiều cao" → "Số tầng" × 3,6 m → số tầng mặc định theo loại. Giới hạn 300 m.
fn building_height(property_type: &str, attrs: &Value) -> f64 {
    let empty = Map::new();
    let a = attrs.as_object().unwrap_or(&empty);
    if let Some(h) = read_positive(a, &["chieu_cao", "chieu_cao_m", "height", "height_m"]) {
        return h.min(300.0);
    }
    let def = match property_type {
        "townhouse" => 4.0,
        "villa" => 3.0,
        "shophouse" => 5.0,
        "office" => 8.0,
        _ => 0.0,
    };
    let floors = read_positive(a, &["so_tang", "tang", "floors", "floor_count", "storeys", "stories"]).unwrap_or(def);
    (floors.round() * 3.6).min(300.0)
}

pub async fn buildings(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    assert_public_project(c, project_id).await?;
    let rows = query(
        &c.db,
        "SELECT pr.id, pr.code, pr.sale_status, pr.property_type, pr.attributes, COALESCE(pr.footprint, pc.geometry) AS geometry
           FROM properties pr LEFT JOIN parcels pc ON pc.id = pr.parcel_id
          WHERE pr.project_id = ? AND pr.status = 'published' AND pr.visibility = 'public' AND COALESCE(pr.footprint, pc.geometry) IS NOT NULL
          ORDER BY pr.code LIMIT ?",
        &p![project_id, MAX_BUILDINGS + 1],
    )
    .await?;
    let features: Vec<Value> = rows
        .iter()
        .take(MAX_BUILDINGS)
        .map(|r| {
            let h = building_height(&r.s("property_type"), &r.j("attributes", json!({})));
            json!({ "type": "Feature", "id": r.s("id"), "geometry": r.j("geometry", Value::Null),
                    "properties": { "id": r.s("id"), "code": r.s("code"), "saleStatus": r.s("sale_status"), "propertyType": r.s("property_type"), "height": num(h) } })
        })
        .collect();
    json_ok(&json!({ "type": "FeatureCollection", "truncated": rows.len() > MAX_BUILDINGS, "features": features }))
}

// ================================================================ Mô hình 3D

const M_COLUMNS: &str = "m.id, m.project_id, m.title, m.description, m.model_type, m.storage_key, m.url, m.original_name, m.size_bytes,
  m.checksum, m.info, m.longitude, m.latitude, m.height, m.heading, m.pitch, m.roll, m.scale, m.property_id,
  pr.code AS property_code, m.parcel_id, m.version, m.is_visible, m.status, m.visibility, m.published_at, m.updated_at";
const M_FROM: &str = "models_3d m LEFT JOIN properties pr ON pr.id = m.property_id";

fn model_key(project_id: &str, id: &str, version: i64) -> String {
    format!("projects/{project_id}/models/{id}/v{version}.glb")
}

fn model_public(r: &Value) -> Value {
    let url = if r.s("model_type") == "glb" { format!("/api/v1/models-3d/{}/file?v={}", r.s("id"), r.i("version")) } else { r.s("url") };
    json!({
        "id": r.s("id"), "projectId": r.s("project_id"), "title": r.s("title"), "description": r.os("description"), "modelType": r.s("model_type"),
        "url": url, "longitude": r.of("longitude"), "latitude": r.of("latitude"), "height": num(r.f("height")), "heading": num(r.f("heading")),
        "pitch": num(r.f("pitch")), "roll": num(r.f("roll")), "scale": num(r.f("scale")), "propertyId": r.os("property_id"),
        "propertyCode": r.os("property_code"), "isVisible": r.b("is_visible"), "version": r.i("version"),
    })
}

fn model_admin(r: &Value) -> Value {
    let mut v = model_public(r);
    let o = v.as_object_mut().unwrap();
    o.insert("status".into(), json!(r.s("status")));
    o.insert("visibility".into(), json!(r.s("visibility")));
    o.insert("originalName".into(), json!(r.os("original_name")));
    o.insert("sizeBytes".into(), json!(r.oi("size_bytes")));
    o.insert("info".into(), r.j("info", json!({})));
    o.insert("parcelId".into(), json!(r.os("parcel_id")));
    o.insert("publishedAt".into(), json!(r.os("published_at")));
    o.insert("updatedAt".into(), json!(r.s("updated_at")));
    v
}

pub async fn models_public(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    assert_public_project(c, project_id).await?;
    let rows = query(&c.db, &format!("SELECT {M_COLUMNS} FROM {M_FROM} WHERE m.project_id = ? AND m.status = 'published' AND m.visibility = 'public' ORDER BY m.title"), &p![project_id]).await?;
    let public_props: Vec<String> = query(&c.db, "SELECT id FROM properties WHERE project_id = ? AND status = 'published' AND visibility = 'public'", &p![project_id])
        .await?
        .iter()
        .map(|r| r.s("id"))
        .collect();
    let out: Vec<Value> = rows
        .iter()
        .map(|r| {
            let mut m = model_public(r);
            if let Some(pid) = r.os("property_id") {
                if !public_props.contains(&pid) {
                    m["propertyId"] = Value::Null;
                    m["propertyCode"] = Value::Null;
                }
            }
            m
        })
        .collect();
    json_ok(&out)
}

pub async fn model_file(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let nf = "Không tìm thấy mô hình";
    if !is_uuid(id) {
        return not_found(nf);
    }
    let Some(r) = first(
        &c.db,
        &format!("SELECT {M_COLUMNS}, (m.status = 'published' AND m.visibility = 'public' AND {PUBLIC_PROJECT}) AS is_public
                    FROM {M_FROM} JOIN projects p ON p.id = m.project_id WHERE m.id = ? AND m.model_type = 'glb'"),
        &p![id],
    )
    .await?
    else {
        return not_found(nf);
    };
    let is_public = r.b("is_public");
    if !is_public {
        let Some(u) = c.user.clone() else { return not_found(nf) };
        if !has_permission(&u.role, "project.read") || (r.s("status") == "archived" && !has_permission(&u.role, "scene.manage")) {
            return not_found(nf);
        }
        if c.assert_access(&u, &r.s("project_id")).await.is_err() {
            return not_found(nf);
        }
    }
    let etag = format!("\"{}\"", r.s("checksum"));
    if is_public && c.req.headers().get("if-none-match").ok().flatten().as_deref() == Some(etag.as_str()) {
        let resp = Response::empty()?.with_status(304);
        return with_headers(resp, &[("ETag", &etag), ("Cache-Control", "public, max-age=86400")]);
    }
    let key = r.s("storage_key");
    let mut resp = storage::serve(
        c,
        Serve { key: &key, mime: "model/gltf-binary", cache: if is_public { "public, max-age=86400" } else { "private, no-store" }, download_name: None, inline: false },
        nf,
    )
    .await?;
    resp.headers_mut().set("ETag", &etag)?;
    Ok(resp)
}

async fn model_scoped(c: &Ctx, u: &AuthUser, id: &str) -> ApiResult<Value> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy mô hình");
    }
    let Some(r) = first(&c.db, &format!("SELECT {M_COLUMNS} FROM {M_FROM} WHERE m.id = ?"), &p![id]).await? else {
        return not_found("Không tìm thấy mô hình");
    };
    if c.assert_access(u, &r.s("project_id")).await.is_err() {
        return not_found("Không tìm thấy mô hình");
    }
    Ok(r)
}

async fn model_detail(c: &Ctx, u: &AuthUser, id: &str) -> ApiResult<Value> {
    let r = model_scoped(c, u, id).await?;
    let files = query(
        &c.db,
        "SELECT f.version, f.original_name, f.size_bytes, f.checksum, f.uploaded_at, u.email FROM model_3d_files f LEFT JOIN users u ON u.id = f.uploaded_by
          WHERE f.model_id = ? ORDER BY f.version DESC",
        &p![id],
    )
    .await?;
    let mut v = model_admin(&r);
    v["files"] = json!(files
        .iter()
        .map(|f| json!({ "version": f.i("version"), "originalName": f.s("original_name"), "sizeBytes": f.i("size_bytes"), "checksum": f.s("checksum"),
                         "uploadedAt": f.s("uploaded_at"), "uploadedBy": f.os("email") }))
        .collect::<Vec<_>>());
    Ok(v)
}

pub async fn models_admin(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    if !is_uuid(project_id) {
        return bad("Validation failed (uuid is expected)");
    }
    c.assert_access(&u, project_id).await?;
    let rows = query(&c.db, &format!("SELECT {M_COLUMNS} FROM {M_FROM} WHERE m.project_id = ? AND m.status <> 'archived' ORDER BY m.updated_at DESC"), &p![project_id]).await?;
    json_ok(&rows.iter().map(model_admin).collect::<Vec<_>>())
}

pub async fn model_get(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    json_ok(&model_detail(c, &u, id).await?)
}

/// Kiểm tra GLB: header/chunk, glTF 2.0, tự chứa (không tham chiếu file ngoài), extension hỗ trợ.
fn inspect_glb(buf: &[u8]) -> ApiResult<Value> {
    let u32le = |o: usize| u32::from_le_bytes([buf[o], buf[o + 1], buf[o + 2], buf[o + 3]]) as usize;
    if buf.len() < 20 || &buf[..4] != b"glTF" {
        return bad("Không phải file GLB (thiếu chữ ký \"glTF\")");
    }
    let version = u32le(4);
    if version != 2 {
        return bad(format!("Chỉ hỗ trợ GLB phiên bản 2 (file là phiên bản {version})"));
    }
    if u32le(8) != buf.len() {
        return bad("File GLB bị cắt cụt hoặc hỏng (độ dài không khớp)");
    }
    let json_len = u32le(12);
    if u32le(16) != 0x4e4f_534a || 20 + json_len > buf.len() {
        return bad("File GLB hỏng: thiếu phần mô tả JSON");
    }
    let text = String::from_utf8_lossy(&buf[20..20 + json_len]);
    let gltf: Value = serde_json::from_str(text.trim_end_matches(|c: char| c.is_whitespace() || c == '\0'))
        .map_err(|_| ApiError::BadRequest("File GLB hỏng: phần mô tả JSON không đọc được".into()))?;
    let bin_start = 20 + json_len;
    if bin_start < buf.len() && (bin_start + 8 > buf.len() || bin_start + 8 + u32le(bin_start) > buf.len()) {
        return bad("File GLB hỏng: chunk dữ liệu không đầy đủ");
    }
    let asset_version = gltf["asset"]["version"].as_str().unwrap_or("");
    if !asset_version.starts_with("2.") {
        return bad("Chỉ hỗ trợ glTF 2.0");
    }
    let list = |k: &str| gltf.get(k).and_then(Value::as_array).cloned().unwrap_or_default();
    let external: Vec<String> = list("buffers")
        .iter()
        .chain(list("images").iter())
        .filter_map(|x| x.get("uri").and_then(Value::as_str))
        .filter(|u| !u.starts_with("data:"))
        .map(String::from)
        .collect();
    if !external.is_empty() {
        return bad(format!("Mô hình tham chiếu file bên ngoài ({}). Hãy xuất GLB \"nhúng toàn bộ\" (embedded).", external.iter().take(3).cloned().collect::<Vec<_>>().join(", ")));
    }
    const SUPPORTED: [&str; 8] = [
        "KHR_draco_mesh_compression", "KHR_mesh_quantization", "KHR_texture_basisu", "KHR_texture_transform", "KHR_materials_unlit",
        "EXT_meshopt_compression", "EXT_texture_webp", "KHR_materials_pbrSpecularGlossiness",
    ];
    let unsupported: Vec<String> = list("extensionsRequired").iter().filter_map(Value::as_str).filter(|e| !SUPPORTED.contains(e)).map(String::from).collect();
    if !unsupported.is_empty() {
        return bad(format!("Mô hình yêu cầu extension chưa hỗ trợ: {}", unsupported.join(", ")));
    }
    let accessors = list("accessors");
    let mut triangles: u64 = 0;
    let mut bounds: Option<[f64; 6]> = None;
    for mesh in list("meshes") {
        for p in mesh.get("primitives").and_then(Value::as_array).cloned().unwrap_or_default() {
            if p.get("mode").and_then(Value::as_u64).map(|m| m != 4).unwrap_or(false) {
                continue;
            }
            let acc = |i: Option<u64>| i.and_then(|i| accessors.get(i as usize));
            let idx = acc(p.get("indices").and_then(Value::as_u64)).and_then(|a| a["count"].as_u64());
            let pos = acc(p["attributes"].get("POSITION").and_then(Value::as_u64));
            triangles += idx.or_else(|| pos.and_then(|a| a["count"].as_u64())).unwrap_or(0) / 3;
            if let Some(a) = pos {
                let mn: Vec<f64> = a["min"].as_array().map(|v| v.iter().filter_map(Value::as_f64).collect()).unwrap_or_default();
                let mx: Vec<f64> = a["max"].as_array().map(|v| v.iter().filter_map(Value::as_f64).collect()).unwrap_or_default();
                if mn.len() == 3 && mx.len() == 3 {
                    bounds = Some(match bounds {
                        None => [mn[0], mn[1], mn[2], mx[0], mx[1], mx[2]],
                        Some(b) => [b[0].min(mn[0]), b[1].min(mn[1]), b[2].min(mn[2]), b[3].max(mx[0]), b[4].max(mx[1]), b[5].max(mx[2])],
                    });
                }
            }
        }
    }
    Ok(json!({
        "version": asset_version, "generator": gltf["asset"]["generator"].as_str().map(|s| s.chars().take(200).collect::<String>()),
        "meshes": list("meshes").len(), "nodes": list("nodes").len(), "materials": list("materials").len(), "textures": list("textures").len(),
        "images": list("images").len(), "triangles": triangles,
        "bounds": bounds.map(|b| b.iter().map(|v| num((v * 1000.0).round() / 1000.0)).collect::<Vec<_>>()),
        "extensionsUsed": list("extensionsUsed").into_iter().take(50).collect::<Vec<_>>(),
    }))
}

async fn read_glb(form: &worker::FormData) -> ApiResult<(String, Vec<u8>, Value, String)> {
    let Some((name, data)) = storage::form_file(form, "file", MAX_MODEL_MB).await? else { return bad("Chưa chọn file (trường \"file\")") };
    match storage::ext_of(&name).as_str() {
        "glb" => {}
        "gltf" => return bad("File .gltf (nhiều file rời) chưa hỗ trợ – hãy xuất thành một file .glb"),
        _ => return bad("Chỉ nhận mô hình .glb (glTF 2.0 nhị phân). 3D Tiles: dùng mục \"Thêm 3D Tiles (URL)\"."),
    }
    if storage::sniff(&data[..data.len().min(16)]) != Some(Magic::Glb) {
        return bad("Nội dung file không phải GLB");
    }
    let info = inspect_glb(&data)?;
    let checksum = crate::auth::sha256_hex(&data);
    Ok((name, data, info, checksum))
}

pub async fn model_upload(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("scene.manage")?;
    if !is_uuid(project_id) {
        return bad("Validation failed (uuid is expected)");
    }
    c.assert_access(&u, project_id).await?;
    let form = storage::read_form(c).await?;
    let (name, data, info, checksum) = read_glb(&form).await?;
    let visibility = storage::form_text(&form, "visibility").filter(|s| !s.is_empty()).unwrap_or_else(|| "public".into());
    if !crate::properties::VISIBILITIES.contains(&visibility.as_str()) {
        return bad("visibility không hợp lệ");
    }
    // Đặt tại tâm dự án (điểm trong ranh giới, nếu không thì vị trí dự án)
    let pr = first(&c.db, "SELECT lng, lat, boundary_geojson FROM projects WHERE id = ?", &p![project_id]).await?.unwrap_or_default();
    let center = pr
        .os("boundary_geojson")
        .and_then(|_| crate::geom::from_geojson(&pr.j("boundary_geojson", Value::Null)))
        .and_then(|g| crate::geom::interior_point(&g))
        .or_else(|| Some([pr.of("lng")?, pr.of("lat")?]));
    let Some(center) = center else { return bad("Dự án chưa có vị trí/ranh giới – hãy đặt vị trí dự án trước") };
    let id = new_id();
    let key = model_key(project_id, &id, 1);
    let title = storage::form_text(&form, "title")
        .map(|s| s.trim().chars().take(255).collect::<String>())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| name.trim_end_matches(".glb").trim_end_matches(".GLB").to_string());
    let size = data.len();
    storage::put(&c.bucket, &key, data, "model/gltf-binary").await?;
    let now = now_iso();
    batch(
        &c.db,
        vec![
            (
                "INSERT INTO models_3d (id, project_id, title, model_type, storage_key, original_name, size_bytes, checksum, scan_status, info,
                   longitude, latitude, visibility, created_by, updated_by, created_at, updated_at)
                 VALUES (?, ?, ?, 'glb', ?, ?, ?, ?, 'skipped', ?, ?, ?, ?, ?, ?, ?, ?)"
                    .into(),
                p![&id, project_id, &title, &key, &name, size, &checksum, info.to_string(), center[0], center[1], &visibility, &u.id, &u.id, &now, &now],
            ),
            (
                "INSERT INTO model_3d_files (id, model_id, version, storage_key, original_name, size_bytes, checksum, uploaded_by, uploaded_at)
                 VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)"
                    .into(),
                p![new_id(), &id, &key, &name, size, &checksum, &u.id, &now],
            ),
            c.audit_stmt(Some(&u.id), "model.create", "project", Some(project_id),
                json!({ "modelId": id, "title": title, "name": name, "size": size, "sha256": checksum, "triangles": info["triangles"], "scan": "skipped" })),
        ],
    )
    .await?;
    json_status(&model_detail(c, &u, &id).await?, 201)
}

pub async fn model_replace_file(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("scene.manage")?;
    let r = model_scoped(c, &u, id).await?;
    assert_can_edit(&u, &r.s("status"))?;
    if r.s("model_type") != "glb" {
        return bad("Chỉ thay file cho mô hình GLB");
    }
    if r.s("status") == "published" {
        return conflict("Mô hình đang công bố – gỡ công bố trước khi thay file");
    }
    let form = storage::read_form(c).await?;
    let (name, data, info, checksum) = read_glb(&form).await?;
    let version = r.i("version") + 1;
    let project_id = r.s("project_id");
    let key = model_key(&project_id, id, version);
    let size = data.len();
    storage::put(&c.bucket, &key, data, "model/gltf-binary").await?;
    let now = now_iso();
    batch(
        &c.db,
        vec![
            (
                "UPDATE models_3d SET storage_key = ?, original_name = ?, size_bytes = ?, checksum = ?, scan_status = 'skipped', info = ?, version = ?,
                   updated_by = ?, updated_at = ? WHERE id = ?"
                    .into(),
                p![&key, &name, size, &checksum, info.to_string(), version, &u.id, &now, id],
            ),
            (
                "INSERT INTO model_3d_files (id, model_id, version, storage_key, original_name, size_bytes, checksum, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)".into(),
                p![new_id(), id, version, &key, &name, size, &checksum, &u.id, &now],
            ),
            c.audit_stmt(Some(&u.id), "model.file", "project", Some(&project_id), json!({ "modelId": id, "version": version, "name": name, "size": size, "sha256": checksum })),
        ],
    )
    .await?;
    json_status(&model_detail(c, &u, id).await?, 201)
}

/// Trường sửa được (body JSON) → (cột, giá trị), kèm kiểm tra.
fn model_fields(b: &Value) -> ApiResult<Vec<(&'static str, &'static str, Value)>> {
    let mut out = vec![];
    let num_in = |k: &str, min: f64, max: f64| -> ApiResult<Option<Value>> {
        match b.get(k) {
            None => Ok(None),
            Some(Value::Number(n)) if n.as_f64().map(|v| v >= min && v <= max).unwrap_or(false) => Ok(Some(json!(n.as_f64()))),
            Some(Value::Null) if k == "longitude" || k == "latitude" => Ok(Some(Value::Null)),
            _ => bad(format!("{k} phải là số từ {min} đến {max}")),
        }
    };
    if let Some(t) = b.get("title") {
        let s = t.as_str().map(str::trim).unwrap_or("");
        if s.is_empty() || s.chars().count() > 255 {
            return bad("Tên không được để trống");
        }
        out.push(("title", "title", json!(s)));
    }
    if let Some(d) = opt_str(b, "description")? {
        out.push(("description", "description", json!(d.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()))));
    }
    for (k, min, max) in [("longitude", -180.0, 180.0), ("latitude", -90.0, 90.0), ("height", -500.0, 9000.0), ("heading", -360.0, 360.0),
                          ("pitch", -90.0, 90.0), ("roll", -90.0, 90.0), ("scale", 0.001, 1000.0)] {
        if let Some(v) = num_in(k, min, max)? {
            let col: &'static str = match k { "longitude" => "longitude", "latitude" => "latitude", "height" => "height", "heading" => "heading", "pitch" => "pitch", "roll" => "roll", _ => "scale" };
            out.push((col, col, v));
        }
    }
    for (k, col) in [("propertyId", "property_id"), ("parcelId", "parcel_id")] {
        match b.get(k) {
            None => {}
            Some(Value::Null) => out.push((if k == "propertyId" { "propertyId" } else { "parcelId" }, col, Value::Null)),
            Some(Value::String(s)) if is_uuid(s) => out.push((if k == "propertyId" { "propertyId" } else { "parcelId" }, col, json!(s.to_lowercase()))),
            _ => return bad(format!("{k} không hợp lệ")),
        }
    }
    match b.get("visibility") {
        None => {}
        Some(Value::String(s)) if crate::properties::VISIBILITIES.contains(&s.as_str()) => out.push(("visibility", "visibility", json!(s))),
        _ => return bad("visibility không hợp lệ"),
    }
    if let Some(v) = opt_bool(b, "isVisible")? {
        out.push(("isVisible", "is_visible", json!(v)));
    }
    match b.get("url") {
        None => {}
        Some(Value::String(s)) if s.len() <= 2000 => out.push(("url", "url", json!(s))),
        _ => return bad("url không hợp lệ"),
    }
    Ok(out)
}

pub async fn model_tileset(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("scene.manage")?;
    if !is_uuid(project_id) {
        return bad("Validation failed (uuid is expected)");
    }
    let b = c.body().await?;
    c.assert_access(&u, project_id).await?;
    if b.get("title").and_then(Value::as_str).map(str::trim).unwrap_or("").is_empty() {
        return bad("Nhập tên mô hình");
    }
    let Some(raw_url) = b.get("url").and_then(Value::as_str).filter(|s| !s.is_empty()) else { return bad("Nhập URL tileset.json") };
    let url = check_tileset_url(raw_url)?;
    let fields = model_fields(&b)?;
    let get = |k: &str| fields.iter().find(|f| f.1 == k).map(|f| f.2.clone());
    assert_links(c, project_id, get("property_id").as_ref().and_then(Value::as_str), get("parcel_id").as_ref().and_then(Value::as_str)).await?;
    let id = new_id();
    let now = now_iso();
    let title = get("title").and_then(|v| v.as_str().map(String::from)).unwrap_or_default();
    let n = |k: &str, d: f64| get(k).and_then(|v| v.as_f64()).unwrap_or(d);
    batch(
        &c.db,
        vec![
            (
                "INSERT INTO models_3d (id, project_id, title, description, model_type, url, longitude, latitude, height, heading, pitch, roll, scale,
                   property_id, parcel_id, visibility, is_visible, created_by, updated_by, created_at, updated_at)
                 VALUES (?, ?, ?, ?, 'tiles3d', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
                    .into(),
                p![&id, project_id, &title, get("description").as_ref(), &url, get("longitude").and_then(|v| v.as_f64()), get("latitude").and_then(|v| v.as_f64()),
                   n("height", 0.0), n("heading", 0.0), n("pitch", 0.0), n("roll", 0.0), n("scale", 1.0), get("property_id").as_ref(), get("parcel_id").as_ref(),
                   get("visibility").and_then(|v| v.as_str().map(String::from)).unwrap_or_else(|| "public".into()),
                   get("is_visible").and_then(|v| v.as_bool()).unwrap_or(true), &u.id, &u.id, &now, &now],
            ),
            c.audit_stmt(Some(&u.id), "model.create", "project", Some(project_id), json!({ "modelId": id, "title": title, "type": "tiles3d", "url": url })),
        ],
    )
    .await?;
    json_status(&model_detail(c, &u, &id).await?, 201)
}

pub async fn model_update(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    let b = c.body().await?;
    let r = model_scoped(c, &u, id).await?;
    assert_can_edit(&u, &r.s("status"))?;
    let mut fields = model_fields(&b)?;
    for f in fields.iter_mut() {
        if f.1 == "url" {
            if r.s("model_type") != "tiles3d" {
                return bad("Mô hình GLB không có URL – dùng \"Thay file\"");
            }
            f.2 = json!(check_tileset_url(f.2.as_str().unwrap_or(""))?);
        }
    }
    if r.s("model_type") == "glb" && fields.iter().any(|f| (f.1 == "longitude" || f.1 == "latitude") && f.2.is_null()) {
        return bad("Mô hình GLB cần toạ độ");
    }
    let get = |k: &str| fields.iter().find(|f| f.1 == k).and_then(|f| f.2.as_str().map(String::from));
    assert_links(c, &r.s("project_id"), get("property_id").as_deref(), get("parcel_id").as_deref()).await?;
    if fields.is_empty() {
        return json_ok(&model_detail(c, &u, id).await?);
    }
    let mut sets: Vec<String> = fields.iter().map(|f| format!("{} = ?", f.1)).collect();
    let mut params: Vec<P> = fields.iter().map(|f| P::from(&f.2)).collect();
    sets.push("updated_by = ?, updated_at = ?".into());
    params.extend(p![&u.id, now_iso(), id]);
    let mut detail = json!({ "modelId": id });
    for f in &fields {
        detail[f.0] = f.2.clone();
    }
    batch(
        &c.db,
        vec![
            (format!("UPDATE models_3d SET {} WHERE id = ?", sets.join(", ")), params),
            c.audit_stmt(Some(&u.id), "model.update", "project", Some(&r.s("project_id")), detail),
        ],
    )
    .await?;
    json_ok(&model_detail(c, &u, id).await?)
}

async fn transition(c: &mut Ctx, table: &str, kind: &str, id: &str, action: &str, row: &Value) -> ApiResult<()> {
    let u = c.user()?.clone();
    if !SCENE_ACTIONS.contains(&action) {
        return not_found("Không tìm thấy thao tác");
    }
    if let Some(d) = transition_deny(&u, &row.s("status"), action) {
        return throw_deny(d);
    }
    let next = next_status(action);
    let now = now_iso();
    // Chỉ đổi nếu trạng thái vẫn như lúc kiểm tra quyền (hai người bấm cùng lúc → người sau nhận 409)
    let n = exec(
        &c.db,
        &format!(
            "UPDATE {table} SET status = ?, updated_by = ?, updated_at = ?,
               published_at = CASE WHEN ? = 'published' THEN ? ELSE published_at END,
               published_by = CASE WHEN ? = 'published' THEN ? ELSE published_by END WHERE id = ? AND status = ?"
        ),
        &p![next, &u.id, &now, next, &now, next, &u.id, id, row.s("status")],
    )
    .await?;
    if n == 0 {
        return conflict("Mục này vừa được người khác đổi trạng thái. Hãy tải lại trang.");
    }
    let key = if kind == "model" { "modelId" } else { "panoramaId" };
    c.audit(Some(&u.id), &format!("{kind}.{action}"), "project", Some(&row.s("project_id")),
        json!({ key: id, "title": row.s("title"), "from": row.s("status"), "to": next })).await
}

pub async fn model_action(c: &mut Ctx, id: &str, action: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    let r = model_scoped(c, &u, id).await?;
    transition(c, "models_3d", "model", id, action, &r).await?;
    json_ok(&model_detail(c, &u, id).await?)
}

// ================================================================ Panorama 360

const PA_COLUMNS: &str = "pa.id, pa.project_id, pa.property_id, pr.code AS property_code,
  (pr.status = 'published' AND pr.visibility = 'public') AS property_public, pa.parcel_id, pa.title, pa.description,
  pa.lng, pa.lat, pa.heading, pa.capture_date, pa.storage_key, pa.original_name, pa.mime_type, pa.size_bytes, pa.width, pa.height,
  pa.display_width, pa.status, pa.visibility, pa.published_at, pa.updated_at";
const PA_FROM: &str = "panoramas pa LEFT JOIN properties pr ON pr.id = pa.property_id";

fn pano_key(project_id: &str, id: &str, name: &str) -> String {
    format!("projects/{project_id}/panoramas/{id}/{name}")
}

fn pano_public(r: &Value, hide_unpublished_property: bool) -> Value {
    let show = !hide_unpublished_property || r.b("property_public");
    let id = r.s("id");
    json!({
        "id": id, "projectId": r.s("project_id"), "title": r.s("title"), "description": r.os("description"),
        "location": [r7(r.f("lng")), r7(r.f("lat"))], "heading": num(r.f("heading")), "captureDate": r.os("capture_date"),
        "propertyId": if show { json!(r.os("property_id")) } else { Value::Null },
        "propertyCode": if show { json!(r.os("property_code")) } else { Value::Null },
        "imageUrl": format!("/api/v1/panoramas/{id}/image"), "thumbUrl": format!("/api/v1/panoramas/{id}/thumb"), "displayWidth": r.i("display_width"),
    })
}

fn pano_admin(r: &Value) -> Value {
    let mut v = pano_public(r, false);
    let o = v.as_object_mut().unwrap();
    o.insert("status".into(), json!(r.s("status")));
    o.insert("visibility".into(), json!(r.s("visibility")));
    o.insert("parcelId".into(), json!(r.os("parcel_id")));
    o.insert("originalName".into(), json!(r.s("original_name")));
    o.insert("width".into(), json!(r.i("width")));
    o.insert("height".into(), json!(r.i("height")));
    o.insert("sizeBytes".into(), json!(r.i("size_bytes")));
    o.insert("publishedAt".into(), json!(r.os("published_at")));
    o.insert("updatedAt".into(), json!(r.s("updated_at")));
    v
}

fn bearing_deg(a: [f64; 2], b: [f64; 2]) -> f64 {
    let (la1, la2, dl) = (a[1].to_radians(), b[1].to_radians(), (b[0] - a[0]).to_radians());
    let y = dl.sin() * la2.cos();
    let x = la1.cos() * la2.sin() - la1.sin() * la2.cos() * dl.cos();
    (y.atan2(x).to_degrees() + 360.0) % 360.0
}
fn wrap180(d: f64) -> f64 {
    (d + 180.0).rem_euclid(360.0) - 180.0
}

/// Mũi tên chuyển điểm tới panorama lân cận (≤ 300 m), gộp các điểm gần cùng hướng (< 12°), tối đa 8.
fn panorama_links(cur: &Value, others: &[Value]) -> Vec<Value> {
    let loc = |v: &Value| [v["location"][0].as_f64().unwrap_or(0.0), v["location"][1].as_f64().unwrap_or(0.0)];
    let c = loc(cur);
    let heading = cur["heading"].as_f64().unwrap_or(0.0);
    let mut cands: Vec<(f64, &Value)> = others
        .iter()
        .filter(|o| o["id"] != cur["id"])
        .map(|o| (crate::geom::distance_m(c, loc(o)), o))
        .filter(|(d, _)| *d <= 300.0 && *d > 0.5)
        .collect();
    cands.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut out: Vec<(f64, Value)> = vec![];
    for (d, o) in cands {
        let b = bearing_deg(c, loc(o));
        if out.iter().any(|(lb, _)| wrap180(lb - b).abs() < 12.0) {
            continue;
        }
        out.push((b, json!({ "id": o["id"], "title": o["title"], "yaw": wrap180(b - heading).to_radians(), "distance": d.round() as i64 })));
        if out.len() >= 8 {
            break;
        }
    }
    out.into_iter().map(|(_, v)| v).collect()
}

async fn nearby(c: &Ctx, r: &Value, extra: &str) -> ApiResult<Vec<Value>> {
    let b = crate::geom::expand_point(r.f("lng"), r.f("lat"), 400.0);
    query(
        &c.db,
        &format!("SELECT {PA_COLUMNS} FROM {PA_FROM} WHERE pa.project_id = ? AND pa.id <> ? AND {extra}
                    AND pa.lng BETWEEN ? AND ? AND pa.lat BETWEEN ? AND ?"),
        &p![r.s("project_id"), r.s("id"), b[0], b[2], b[1], b[3]],
    )
    .await
}

pub async fn panoramas_public(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    assert_public_project(c, project_id).await?;
    let rows = query(&c.db, &format!("SELECT {PA_COLUMNS} FROM {PA_FROM} WHERE pa.project_id = ? AND pa.status = 'published' AND pa.visibility = 'public' ORDER BY pa.title LIMIT 2000"), &p![project_id]).await?;
    json_ok(&rows.iter().map(|r| pano_public(r, true)).collect::<Vec<_>>())
}

pub async fn panorama_projects(c: &mut Ctx) -> ApiResult<Response> {
    let rows = query(
        &c.db,
        &format!(
            "SELECT p.id, p.name, p.province, count(*) AS n,
                    (SELECT x.id FROM panoramas x WHERE x.project_id = p.id AND x.status = 'published' AND x.visibility = 'public' ORDER BY x.title, x.id LIMIT 1) AS first
               FROM panoramas pa JOIN projects p ON p.id = pa.project_id
              WHERE {PUBLIC_PROJECT} AND pa.status = 'published' AND pa.visibility = 'public'
              GROUP BY p.id ORDER BY p.name LIMIT 500"
        ),
        &[],
    )
    .await?;
    let out: Vec<Value> = rows
        .iter()
        .map(|r| json!({ "projectId": r.s("id"), "projectName": r.s("name"), "province": r.os("province"), "count": r.i("n"),
                         "panoramaId": r.s("first"), "thumbUrl": format!("/api/v1/panoramas/{}/thumb", r.s("first")) }))
        .collect();
    json_ok(&out)
}

pub async fn panorama_public(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy panorama");
    }
    let Some(r) = first(
        &c.db,
        &format!("SELECT {PA_COLUMNS}, p.name AS project_name FROM {PA_FROM} JOIN projects p ON p.id = pa.project_id
                   WHERE pa.id = ? AND pa.status = 'published' AND pa.visibility = 'public' AND {PUBLIC_PROJECT}"),
        &p![id],
    )
    .await?
    else {
        return not_found("Không tìm thấy panorama");
    };
    let others: Vec<Value> = nearby(c, &r, "pa.status = 'published' AND pa.visibility = 'public'").await?.iter().map(|o| pano_public(o, true)).collect();
    let mut cur = pano_public(&r, true);
    cur["links"] = json!(panorama_links(&cur, &others));
    cur["projectName"] = json!(r.s("project_name"));
    json_ok(&cur)
}

pub async fn panorama_image(c: &mut Ctx, id: &str, kind: &str) -> ApiResult<Response> {
    let nf = "Không tìm thấy panorama";
    if !is_uuid(id) || (kind != "image" && kind != "thumb") {
        return not_found(nf);
    }
    let Some(r) = first(
        &c.db,
        &format!("SELECT pa.project_id, (pa.status = 'published' AND pa.visibility = 'public' AND {PUBLIC_PROJECT}) AS is_public
                    FROM panoramas pa JOIN projects p ON p.id = pa.project_id WHERE pa.id = ?"),
        &p![id],
    )
    .await?
    else {
        return not_found(nf);
    };
    let is_public = r.b("is_public");
    if !is_public {
        let Some(u) = c.user.clone().filter(|u| has_permission(&u.role, "project.read")) else { return not_found(nf) };
        if c.assert_access(&u, &r.s("project_id")).await.is_err() {
            return not_found(nf);
        }
    }
    let key = pano_key(&r.s("project_id"), id, if kind == "image" { "display.jpg" } else { "thumb.jpg" });
    storage::serve(c, Serve { key: &key, mime: "", cache: if is_public { "public, max-age=3600" } else { "private, no-store" }, download_name: None, inline: false }, nf).await
}

async fn pano_scoped(c: &Ctx, u: &AuthUser, id: &str) -> ApiResult<Value> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy panorama");
    }
    let Some(r) = first(&c.db, &format!("SELECT {PA_COLUMNS} FROM {PA_FROM} WHERE pa.id = ?"), &p![id]).await? else {
        return not_found("Không tìm thấy panorama");
    };
    if c.assert_access(u, &r.s("project_id")).await.is_err() {
        return not_found("Không tìm thấy panorama");
    }
    Ok(r)
}

async fn pano_detail(c: &Ctx, u: &AuthUser, id: &str) -> ApiResult<Value> {
    let r = pano_scoped(c, u, id).await?;
    let others: Vec<Value> = nearby(c, &r, "pa.status <> 'archived'").await?.iter().map(pano_admin).collect();
    let mut cur = pano_admin(&r);
    cur["links"] = json!(panorama_links(&cur, &others));
    Ok(cur)
}

pub async fn panoramas_admin(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    if !is_uuid(project_id) {
        return bad("Validation failed (uuid is expected)");
    }
    c.assert_access(&u, project_id).await?;
    let rows = query(&c.db, &format!("SELECT {PA_COLUMNS} FROM {PA_FROM} WHERE pa.project_id = ? AND pa.status <> 'archived' ORDER BY pa.updated_at DESC LIMIT 2000"), &p![project_id]).await?;
    json_ok(&rows.iter().map(pano_admin).collect::<Vec<_>>())
}

pub async fn panorama_get(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    json_ok(&pano_detail(c, &u, id).await?)
}

fn is_date(s: &str) -> bool {
    s.len() == 10 && s.chars().enumerate().all(|(i, ch)| if i == 4 || i == 7 { ch == '-' } else { ch.is_ascii_digit() })
}

fn parse_num_str(s: &str) -> Option<f64> {
    let body = s.strip_prefix('-').unwrap_or(s);
    let ok = !body.is_empty() && body.split_once('.').map_or(body.chars().all(|c| c.is_ascii_digit()), |(a, b)| {
        !a.is_empty() && !b.is_empty() && a.chars().all(|c| c.is_ascii_digit()) && b.chars().all(|c| c.is_ascii_digit())
    });
    ok.then(|| s.parse().ok()).flatten()
}

/// Ảnh panorama equirectangular (2:1). Vị trí: nhập tay / GPS trong ảnh (trình duyệt đọc sẵn) → vị trí sản phẩm liên kết.
pub async fn panorama_upload(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("scene.manage")?;
    if !is_uuid(project_id) {
        return bad("Validation failed (uuid is expected)");
    }
    c.assert_access(&u, project_id).await?;
    let form = storage::read_form(c).await?;
    let Some((name, data)) = storage::form_file(&form, "file", MAX_PANORAMA_MB).await? else { return bad("Chưa chọn file (trường \"file\")") };
    let (expected, mime) = match storage::ext_of(&name).as_str() {
        "jpg" | "jpeg" => (Magic::Jpg, "image/jpeg"),
        "png" => (Magic::Png, "image/png"),
        "webp" => (Magic::Webp, "image/webp"),
        _ => return bad("Chỉ nhận ảnh panorama JPG, PNG hoặc WebP"),
    };
    if storage::sniff(&data[..data.len().min(4096)]) != Some(expected) {
        return bad(format!("Nội dung file không phải {}", mime.trim_start_matches("image/").to_uppercase()));
    }
    let text = |k: &str| storage::form_text(&form, k).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let Some((w0, h0)) = storage::image_size(&data) else { return bad("Ảnh hỏng hoặc quá lớn (tối đa khoảng 16384×8192 điểm ảnh)") };
    // Ảnh xoay 90° theo EXIF: trình duyệt gửi kích thước sau khi xoay
    let dim = |k: &str| text(k).and_then(|s| s.parse::<u32>().ok()).filter(|n| *n > 0);
    let (width, height) = (dim("width").unwrap_or(w0), dim("height").unwrap_or(h0));
    if (width as u64) * (height as u64) > MAX_PIXELS {
        return bad("Ảnh quá lớn (tối đa khoảng 16384×8192 điểm ảnh)");
    }
    let ratio = width as f64 / height as f64;
    if !(1.9..=2.1).contains(&ratio) {
        return bad(format!("Ảnh {width}×{height} không phải panorama 360 (cần tỉ lệ 2:1, ví dụ 8000×4000). Ảnh toàn cảnh một phần hoặc ảnh 6 mặt (cubemap) chưa được hỗ trợ."));
    }
    if width < 2000 {
        return bad(format!("Ảnh quá nhỏ ({width} px). Panorama cần rộng tối thiểu 2000 px, khuyến nghị ≥ 6000 px."));
    }
    let property_id = text("propertyId");
    if property_id.as_deref().map(|p| !is_uuid(p)).unwrap_or(false) {
        return bad("propertyId không hợp lệ");
    }
    assert_links(c, project_id, property_id.as_deref(), None).await?;
    let (lng_s, lat_s) = (text("longitude"), text("latitude"));
    let mut location: Option<[f64; 2]> = None;
    let mut source = "manual";
    if lng_s.is_some() || lat_s.is_some() {
        let lng = lng_s.as_deref().and_then(parse_num_str).unwrap_or(f64::NAN);
        let lat = lat_s.as_deref().and_then(parse_num_str).unwrap_or(f64::NAN);
        if !(lng.abs() <= 180.0 && lat.abs() <= 90.0) {
            return bad("Cần nhập đủ kinh độ và vĩ độ hợp lệ (WGS84)");
        }
        location = Some([lng, lat]);
    }
    if location.is_none() {
        // GPS trong ảnh do trình duyệt đọc (trường exifLongitude/exifLatitude)
        let (a, b) = (text("exifLongitude").as_deref().and_then(parse_num_str), text("exifLatitude").as_deref().and_then(parse_num_str));
        if let (Some(lng), Some(lat)) = (a, b) {
            if lng.abs() <= 180.0 && lat.abs() <= 90.0 && (lng != 0.0 || lat != 0.0) {
                location = Some([r7(lng), r7(lat)]);
                source = "exif";
            }
        }
    }
    if location.is_none() {
        if let Some(pid) = &property_id {
            if let Some(p) = first(&c.db, "SELECT lng, lat FROM properties WHERE id = ?", &p![pid]).await? {
                location = Some([p.f("lng"), p.f("lat")]);
                source = "property";
            }
        }
    }
    let Some(location) = location else { return bad("Ảnh không có toạ độ GPS – hãy chọn vị trí trên bản đồ hoặc gắn với một sản phẩm") };
    let heading = text("heading")
        .map(|h| parse_num_str(&h).ok_or_else(|| ApiError::BadRequest("Hướng không hợp lệ".into())))
        .transpose()?
        .or_else(|| text("exifHeading").as_deref().and_then(parse_num_str))
        .map(|h| h.rem_euclid(360.0))
        .unwrap_or(0.0);
    let capture_date = match text("captureDate") {
        Some(d) if is_date(&d) => Some(d),
        Some(_) => return bad("Ngày chụp phải dạng YYYY-MM-DD"),
        None => text("exifDate").filter(|d| is_date(d)),
    };
    let visibility = text("visibility").unwrap_or_else(|| "public".into());
    if !crate::properties::VISIBILITIES.contains(&visibility.as_str()) {
        return bad("visibility không hợp lệ");
    }
    let display = storage::form_file(&form, "display", MAX_PANORAMA_MB).await?;
    let thumb = storage::form_file(&form, "thumb", MAX_PANORAMA_MB).await?;
    let (Some((_, display)), Some((_, thumb))) = (display, thumb) else { return bad("Thiếu ảnh hiển thị – hãy tải lại trang quản trị rồi thử lại") };
    let img_mime = |b: &[u8]| match storage::sniff(&b[..b.len().min(64)]) {
        Some(Magic::Jpg) => Some("image/jpeg"),
        Some(Magic::Webp) => Some("image/webp"),
        Some(Magic::Png) => Some("image/png"),
        _ => None,
    };
    let (Some(dm), Some(tm)) = (img_mime(&display), img_mime(&thumb)) else { return bad("Ảnh hiển thị không hợp lệ") };
    let display_width = storage::image_size(&display).map(|(w, _)| w).unwrap_or_else(|| (width / 2 * 2).min(4096));

    let id = new_id();
    storage::put(&c.bucket, &pano_key(project_id, &id, "display.jpg"), display, dm).await?;
    storage::put(&c.bucket, &pano_key(project_id, &id, "thumb.jpg"), thumb, tm).await?;
    let ext = match expected {
        Magic::Png => "png",
        Magic::Webp => "webp",
        _ => "jpg",
    };
    let key = pano_key(project_id, &id, &format!("original.{ext}"));
    let checksum = crate::auth::sha256_hex(&data);
    let size = data.len();
    storage::put(&c.bucket, &key, data, mime).await?;
    let title = text("title").map(|s| s.chars().take(255).collect::<String>()).unwrap_or_else(|| name.rsplit_once('.').map(|(b, _)| b.to_string()).unwrap_or(name.clone()));
    let now = now_iso();
    batch(
        &c.db,
        vec![
            (
                "INSERT INTO panoramas (id, project_id, property_id, title, lng, lat, heading, capture_date, storage_key, original_name, mime_type,
                   size_bytes, checksum, width, height, display_width, scan_status, visibility, uploaded_by, updated_by, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'skipped', ?, ?, ?, ?, ?)"
                    .into(),
                p![&id, project_id, property_id, &title, location[0], location[1], heading, capture_date, &key, &name, mime, size, &checksum,
                   width, height, display_width, &visibility, &u.id, &u.id, &now, &now],
            ),
            c.audit_stmt(Some(&u.id), "panorama.upload", "project", Some(project_id),
                json!({ "panoramaId": id, "title": title, "name": name, "size": size, "sha256": checksum, "width": width, "height": height,
                        "locationSource": source, "scan": "skipped" })),
        ],
    )
    .await?;
    let r = first(&c.db, &format!("SELECT {PA_COLUMNS} FROM {PA_FROM} WHERE pa.id = ?"), &p![&id]).await?.unwrap_or_default();
    json_status(&pano_admin(&r), 201)
}

pub async fn panorama_update(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    let b = c.body().await?;
    let r = pano_scoped(c, &u, id).await?;
    assert_can_edit(&u, &r.s("status"))?;
    let mut sets: Vec<&str> = vec![];
    let mut params: Vec<P> = vec![];
    if let Some(t) = b.get("title") {
        let s = t.as_str().map(str::trim).unwrap_or("");
        if s.is_empty() || s.chars().count() > 255 {
            return bad("Tên không được để trống");
        }
        sets.push("title = ?");
        params.push(s.into());
    }
    if let Some(d) = opt_str(&b, "description")? {
        sets.push("description = ?");
        params.push(d.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).into());
    }
    if let Some(l) = b.get("location") {
        let Some([lng, lat]) = l.as_array().filter(|a| a.len() == 2).and_then(|a| Some([a[0].as_f64()?, a[1].as_f64()?])) else {
            return bad("location phải là [kinh độ, vĩ độ]");
        };
        if lng.abs() > 180.0 || lat.abs() > 90.0 {
            return bad("Toạ độ không hợp lệ (WGS84)");
        }
        sets.push("lng = ?, lat = ?");
        params.extend(p![lng, lat]);
    }
    if let Some(h) = b.get("heading") {
        let Some(h) = h.as_f64().filter(|h| (0.0..360.0).contains(h)) else { return bad("heading phải từ 0 đến 359.999") };
        sets.push("heading = ?");
        params.push(h.into());
    }
    match b.get("captureDate") {
        None => {}
        Some(Value::Null) => {
            sets.push("capture_date = ?");
            params.push(P::N);
        }
        Some(Value::String(s)) if is_date(s) => {
            sets.push("capture_date = ?");
            params.push(s.into());
        }
        _ => return bad("Ngày chụp phải dạng YYYY-MM-DD"),
    }
    let mut links: (Option<String>, Option<String>) = (None, None);
    for (k, col) in [("propertyId", "property_id = ?"), ("parcelId", "parcel_id = ?")] {
        match b.get(k) {
            None => {}
            Some(Value::Null) => {
                sets.push(col);
                params.push(P::N);
            }
            Some(Value::String(s)) if is_uuid(s) => {
                sets.push(col);
                params.push(s.to_lowercase().into());
                if k == "propertyId" { links.0 = Some(s.to_lowercase()) } else { links.1 = Some(s.to_lowercase()) }
            }
            _ => return bad(format!("{k} không hợp lệ")),
        }
    }
    match b.get("visibility") {
        None => {}
        Some(Value::String(s)) if crate::properties::VISIBILITIES.contains(&s.as_str()) => {
            sets.push("visibility = ?");
            params.push(s.into());
        }
        _ => return bad("visibility không hợp lệ"),
    }
    assert_links(c, &r.s("project_id"), links.0.as_deref(), links.1.as_deref()).await?;
    if sets.is_empty() {
        return json_ok(&pano_detail(c, &u, id).await?);
    }
    params.extend(p![&u.id, now_iso(), id]);
    let mut detail = b.clone();
    detail["panoramaId"] = json!(id);
    batch(
        &c.db,
        vec![
            (format!("UPDATE panoramas SET {}, updated_by = ?, updated_at = ? WHERE id = ?", sets.join(", ")), params),
            c.audit_stmt(Some(&u.id), "panorama.update", "project", Some(&r.s("project_id")), detail),
        ],
    )
    .await?;
    json_ok(&pano_detail(c, &u, id).await?)
}

pub async fn panorama_action(c: &mut Ctx, id: &str, action: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    let r = pano_scoped(c, &u, id).await?;
    transition(c, "panoramas", "panorama", id, action, &r).await?;
    json_ok(&pano_detail(c, &u, id).await?)
}

pub async fn panorama_original(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("scene.manage")?;
    let r = pano_scoped(c, &u, id).await?;
    c.audit(Some(&u.id), "panorama.download", "project", Some(&r.s("project_id")), json!({ "panoramaId": id, "name": r.s("original_name") })).await?;
    let (key, mime, name) = (r.s("storage_key"), r.s("mime_type"), r.s("original_name"));
    storage::serve(c, Serve { key: &key, mime: &mime, cache: "private, no-store", download_name: Some(&name), inline: false }, "Không tìm thấy panorama").await
}
