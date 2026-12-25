//! Vietnam Real Estate GIS – REST API /api/v1 trên Cloudflare Workers (Rust + D1 + R2).
//! Cùng đường dẫn và dạng JSON với API NestJS cũ để giao diện dùng lại được.
use worker::*;

pub mod admin_layers;
pub mod admin_projects;
pub mod analysis;
pub mod auth;
pub mod contacts;
pub mod core;
pub mod documents;
pub mod files;
pub mod geom;
pub mod georef;
pub mod highrise;
pub mod media;
pub mod mvt;
pub mod news;
pub mod parcels;
pub mod projects;
pub mod properties;
pub mod property_import;
pub mod scene;
pub mod settings;
pub mod storage;
pub mod users;
pub mod util;

use crate::core::{ApiError, ApiResult, Ctx};

const WRITE_METHODS: [&str; 4] = ["POST", "PUT", "PATCH", "DELETE"];

#[event(fetch)]
async fn fetch(req: Request, env: Env, _ctx: Context) -> Result<Response> {
    console_error_panic_hook::set_once();
    let method = req.method().to_string();
    let path = req.path();
    let request_id = req.headers().get("x-request-id").ok().flatten().filter(|v| v.len() >= 8 && v.len() <= 64).unwrap_or_else(core::new_id);

    let resp = match handle(req, env, &method, &path).await {
        Ok(r) => r,
        Err(e) => e.into_response(),
    };
    let mut resp = resp;
    let h = resp.headers_mut();
    let _ = h.set("X-Request-Id", &request_id);
    let _ = h.set("X-Content-Type-Options", "nosniff");
    if !h.has("X-Frame-Options").unwrap_or(false) {
        let _ = h.set("X-Frame-Options", "DENY");
    }
    let _ = h.set("Referrer-Policy", "strict-origin-when-cross-origin");
    let _ = h.set("Cross-Origin-Opener-Policy", "same-origin");
    if !h.has("Content-Security-Policy").unwrap_or(false) {
        let _ = h.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    }
    Ok(resp)
}

async fn handle(req: Request, env: Env, method: &str, path: &str) -> ApiResult<Response> {
    let Some(rest) = path.strip_prefix("/api/v1/") else {
        return Err(ApiError::NotFound(format!("Cannot {method} {path}")));
    };
    if method == "OPTIONS" {
        return Ok(Response::empty()?.with_status(204));
    }
    let mut c = Ctx::new(env, req)?;

    // Chống CSRF: request ghi từ trình duyệt phải có Origin hợp lệ (kết hợp cookie SameSite=Lax).
    if WRITE_METHODS.contains(&method) {
        if let Some(origin) = c.req.headers().get("origin").ok().flatten() {
            let host = c.req.url().ok().map(|u| u.origin().ascii_serialization());
            let allowed = c.var("CORS_ORIGIN").unwrap_or_default();
            let ok = Some(origin.clone()) == host || allowed.split(',').map(str::trim).any(|a| a == origin);
            if !ok {
                return Err(ApiError::Forbidden("Origin không hợp lệ".into()));
            }
        }
        rate_limit(&c, method, rest).await?;
    }

    auth::load_session(&mut c).await?;
    let segs: Vec<&str> = rest.trim_end_matches('/').split('/').collect();
    route(&mut c, method, &segs).await
}

/// Giới hạn tần suất ghi theo IP bằng Rate Limiting binding (bỏ qua nếu chưa khai báo).
async fn rate_limit(c: &Ctx, method: &str, path: &str) -> ApiResult<()> {
    let upload = (method == "POST" || method == "PUT")
        && ["files", "media", "models-3d", "panoramas", "import", "images", "avatar", "artifacts", "tiles", "staged", "multipart"].iter().any(|k| path.split('/').any(|s| s == *k));
    let binding = if upload { "UPLOAD_LIMITER" } else { "WRITE_LIMITER" };
    let Ok(limiter) = c.env.rate_limiter(binding) else { return Ok(()) };
    let key = format!("{binding}|{}", c.ip().unwrap_or_default());
    if let Ok(outcome) = limiter.limit(key).await {
        if !outcome.success {
            return Err(ApiError::TooMany("Quá nhiều yêu cầu. Vui lòng thử lại sau 60 giây.".into(), 60));
        }
    }
    Ok(())
}

async fn route(c: &mut Ctx, m: &str, s: &[&str]) -> ApiResult<Response> {
    match (m, s) {
        // ---- sức khoẻ
        ("GET", ["health"]) | ("GET", ["health", "ready"]) => health(c).await,

        // ---- auth
        ("POST", ["auth", "login"]) => auth::login(c).await,
        ("POST", ["auth", "logout"]) => auth::logout(c).await,
        ("GET", ["auth", "me"]) => auth::me(c).await,
        ("POST", ["auth", "password"]) => auth::change_password(c).await,

        // ---- công khai: dự án, bản đồ
        ("GET", ["projects"]) => projects::list(c).await,
        ("GET", ["projects", "boundaries"]) => projects::boundaries(c).await,
        ("GET", ["map", "planning"]) => projects::planning(c).await,
        ("GET", ["projects", id]) => projects::get(c, id).await,
        ("GET", ["projects", id, "map-config"]) => projects::map_config(c, id).await,
        ("GET", ["projects", id, "layers"]) => projects::layers(c, id).await,
        ("GET", ["layers", id, "features"]) => projects::features(c, id).await,
        ("GET", ["layers", id, "vt", z, x, y]) => projects::vector_tile(c, id, z, x, y).await,
        ("GET", ["layers", id, "image"]) => files::layer_image(c, id).await,
        ("GET", ["layers", id, "tiles", z, x, y]) => files::layer_tile(c, id, z, x, y).await,
        ("GET", ["layers", id, "access"]) => files::layer_access(c, id).await,
        ("GET", ["analysis", "radius"]) => analysis::radius(c).await,
        ("GET", ["analysis", "compare"]) => analysis::compare(c).await,
        ("GET", ["site-settings"]) => settings::get_public(c).await,
        ("GET", ["users", id, "avatar"]) => users::public_avatar(c, id).await,

        // ---- công khai: tin tức, tài liệu, liên hệ
        ("GET", ["news"]) => news::list(c).await,
        ("GET", ["news-categories"]) => news::categories(c).await,
        ("GET", ["news", slug]) => news::detail(c, slug).await,
        ("POST", ["news", id, "view"]) => news::record_view(c, id).await,
        ("GET", ["news-images", id]) => news::image(c, id).await,
        ("GET", ["documents"]) => documents::list(c).await,
        ("GET", ["document-groups"]) => documents::groups(c).await,
        ("GET", ["documents", id]) => documents::detail(c, id).await,
        ("GET", ["documents", id, "file"]) => documents::file(c, id, "main").await,
        ("GET", ["documents", id, "files", fid]) => documents::file(c, id, fid).await,
        ("GET", ["documents", id, "bundle"]) => documents::bundle(c, id).await,
        ("POST", ["contact"]) => contacts::create(c).await,

        // ---- công khai: cao tầng
        ("GET", ["highrise"]) => highrise::list_public(c).await,
        ("GET", ["highrise", "buildings", id]) => highrise::detail_public(c, id).await,
        ("GET", ["highrise-images", id]) => highrise::image(c, id).await,

        // ---- công khai: sản phẩm
        ("GET", ["properties"]) => properties::search(c).await,
        ("GET", ["properties", "map"]) => properties::map_points(c).await,
        ("GET", ["properties", "shapes"]) => properties::shapes(c).await,
        ("GET", ["properties", id]) => properties::detail(c, id).await,
        ("POST", ["properties", id, "view"]) => properties::record_view(c, id).await,
        ("GET", ["media", id, kind]) => media::serve(c, id, kind).await,

        // ---- công khai: 3D / 360
        ("GET", ["projects", id, "models-3d"]) => scene::models_public(c, id).await,
        ("GET", ["projects", id, "buildings"]) => scene::buildings(c, id).await,
        ("GET", ["panorama-projects"]) => scene::panorama_projects(c).await,
        ("GET", ["projects", id, "panoramas"]) => scene::panoramas_public(c, id).await,
        ("GET", ["models-3d", id, "file"]) => scene::model_file(c, id).await,
        ("GET", ["panoramas", id]) => scene::panorama_public(c, id).await,
        ("GET", ["panoramas", id, kind]) => scene::panorama_image(c, id, kind).await,

        // ---- quản trị: 3D / 360
        ("GET", ["admin", "projects", id, "models-3d"]) => scene::models_admin(c, id).await,
        ("POST", ["admin", "projects", id, "models-3d"]) => scene::model_upload(c, id).await,
        ("POST", ["admin", "projects", id, "models-3d", "tileset"]) => scene::model_tileset(c, id).await,
        ("GET", ["admin", "models-3d", id]) => scene::model_get(c, id).await,
        ("PATCH", ["admin", "models-3d", id]) => scene::model_update(c, id).await,
        ("POST", ["admin", "models-3d", id, "file"]) => scene::model_replace_file(c, id).await,
        ("POST", ["admin", "models-3d", id, action]) => scene::model_action(c, id, action).await,
        ("GET", ["admin", "projects", id, "panoramas"]) => scene::panoramas_admin(c, id).await,
        ("POST", ["admin", "projects", id, "panoramas"]) => scene::panorama_upload(c, id).await,
        ("GET", ["admin", "panoramas", id]) => scene::panorama_get(c, id).await,
        ("PATCH", ["admin", "panoramas", id]) => scene::panorama_update(c, id).await,
        ("GET", ["admin", "panoramas", id, "original"]) => scene::panorama_original(c, id).await,
        ("POST", ["admin", "panoramas", id, action]) => scene::panorama_action(c, id, action).await,

        // ---- quản trị: sản phẩm, ảnh, lô
        ("GET", ["admin", "properties", "import-template"]) => property_import::template(c).await,
        ("GET", ["admin", "properties"]) => properties::admin_list(c, None).await,
        ("GET", ["admin", "projects", id, "properties"]) => properties::admin_list(c, Some(id)).await,
        ("GET", ["admin", "projects", id, "properties", "map"]) => properties::admin_map(c, id).await,
        ("POST", ["admin", "projects", id, "properties"]) => properties::create(c, id).await,
        ("POST", ["admin", "projects", id, "properties", "bulk"]) => properties::bulk(c, id).await,
        ("POST", ["admin", "projects", id, "properties", "import"]) => property_import::import_csv(c, id).await,
        ("GET", ["admin", "properties", id]) => properties::admin_get(c, id).await,
        ("PATCH", ["admin", "properties", id]) => properties::update(c, id).await,
        ("DELETE", ["admin", "properties", id]) => properties::delete(c, id).await,
        ("POST", ["admin", "properties", id, action @ ("submit" | "publish" | "unpublish" | "archive" | "restore")]) => {
            properties::transition(c, id, action).await
        }
        ("POST", ["admin", "properties", id, "media"]) => media::upload(c, id).await,
        ("PATCH", ["admin", "media", id]) => media::update(c, id).await,
        ("DELETE", ["admin", "media", id]) => media::remove(c, id).await,
        ("GET", ["admin", "media", id, "original"]) => media::original(c, id).await,
        ("GET", ["admin", "projects", id, "parcels"]) => parcels::list(c, id).await,
        ("GET", ["admin", "projects", id, "parcels", "geojson"]) => parcels::geojson(c, id).await,
        ("POST", ["admin", "projects", id, "parcels", "import"]) => parcels::import(c, id).await,
        ("DELETE", ["admin", "parcels", id]) => parcels::archive(c, id).await,

        // ---- quản trị: cao tầng
        ("GET", ["admin", "highrise"]) => highrise::admin_list(c).await,
        ("POST", ["admin", "highrise"]) => highrise::create(c).await,
        ("GET", ["admin", "highrise", id]) => highrise::admin_get(c, id).await,
        ("PATCH", ["admin", "highrise", id]) => highrise::update(c, id).await,
        ("DELETE", ["admin", "highrise", id]) => highrise::delete(c, id).await,
        ("POST", ["admin", "highrise", id, "units", "import"]) => highrise::import_units(c, id).await,
        ("POST", ["admin", "highrise", id, "units", "delete"]) => highrise::delete_units(c, id).await,
        ("POST", ["admin", "highrise", id, "images"]) => highrise::upload_image(c, id).await,
        ("PATCH", ["admin", "highrise-units", id]) => highrise::update_unit(c, id).await,
        ("DELETE", ["admin", "highrise-units", id]) => highrise::delete_unit(c, id).await,
        ("POST", ["admin", "highrise-units", id, "workflow"]) => highrise::unit_workflow(c, id).await,
        ("POST", ["admin", "highrise", id, "units"]) => highrise::create_unit(c, id).await,
        ("PATCH", ["admin", "highrise-images", id]) => highrise::update_image(c, id).await,
        ("DELETE", ["admin", "highrise-images", id]) => highrise::delete_image(c, id).await,

        // ---- quản trị: tin tức
        ("GET", ["admin", "news"]) => news::admin_list(c).await,
        ("POST", ["admin", "news"]) => news::create(c).await,
        ("GET", ["admin", "news", id]) => news::admin_get(c, id).await,
        ("PATCH", ["admin", "news", id]) => news::update(c, id).await,
        ("POST", ["admin", "news", id, "publish"]) => news::set_status(c, id, "published").await,
        ("POST", ["admin", "news", id, "unpublish"]) => news::set_status(c, id, "draft").await,
        ("POST", ["admin", "news", id, "restore"]) => news::set_status(c, id, "draft").await,
        ("POST", ["admin", "news", id, "archive"]) => news::set_status(c, id, "archived").await,
        ("POST", ["admin", "news", id, "images"]) => news::upload_image(c, id).await,

        // ---- quản trị: tài liệu
        ("GET", ["admin", "documents"]) => documents::admin_list(c).await,
        ("POST", ["admin", "documents"]) => documents::create(c).await,
        ("GET", ["admin", "documents", id]) => documents::admin_get(c, id).await,
        ("PATCH", ["admin", "documents", id]) => documents::update(c, id).await,
        ("POST", ["admin", "documents", id, "publish"]) => documents::set_status(c, id, "published").await,
        ("POST", ["admin", "documents", id, "unpublish"]) => documents::set_status(c, id, "draft").await,
        ("POST", ["admin", "documents", id, "restore"]) => documents::set_status(c, id, "draft").await,
        ("POST", ["admin", "documents", id, "archive"]) => documents::set_status(c, id, "archived").await,
        ("POST", ["admin", "documents", id, "move"]) => documents::move_doc(c, id).await,
        ("POST", ["admin", "documents", id, "multipart"]) => documents::multipart_start(c, id).await,
        ("PUT", ["admin", "documents", id, "multipart", uid, part]) => documents::multipart_part(c, id, uid, part).await,
        ("POST", ["admin", "documents", id, "multipart", uid, "complete"]) => documents::multipart_complete(c, id, uid).await,
        ("POST", ["admin", "documents", id, "file"]) => documents::upload_file(c, id).await,
        ("POST", ["admin", "documents", id, "files"]) => documents::add_file(c, id).await,
        ("DELETE", ["admin", "documents", id, "files", fid]) => documents::remove_file(c, id, fid).await,

        // ---- quản trị: liên hệ
        ("GET", ["admin", "contacts"]) => contacts::list(c).await,
        ("PATCH", ["admin", "contacts", id]) => contacts::update(c, id).await,

        // ---- quản trị: dự án
        ("GET", ["admin", "projects"]) => admin_projects::list(c).await,
        ("POST", ["admin", "projects"]) => admin_projects::create(c).await,
        ("GET", ["admin", "projects", id]) => admin_projects::get(c, id).await,
        ("PATCH", ["admin", "projects", id]) => admin_projects::update(c, id).await,
        ("POST", ["admin", "projects", id, "purge"]) => admin_projects::purge(c, id).await,
        ("DELETE", ["admin", "projects", id]) => admin_projects::archive(c, id).await,

        // ---- quản trị: lớp bản đồ, ranh giới
        ("GET", ["admin", "projects", id, "layers"]) => admin_layers::list(c, id).await,
        ("POST", ["admin", "projects", id, "layers"]) => admin_layers::create(c, id).await,
        ("GET", ["admin", "projects", id, "boundary"]) => admin_layers::get_boundary(c, id).await,
        ("PUT", ["admin", "projects", id, "boundary"]) => admin_layers::set_boundary(c, id).await,
        ("PUT", ["admin", "projects", id, "layer-clip"]) => admin_layers::set_layer_clip(c, id).await,
        ("GET", ["admin", "layers", "tile-queue"]) => files::tile_queue(c).await,
        ("GET", ["admin", "layers", id]) => admin_layers::get(c, id).await,
        ("PATCH", ["admin", "layers", id]) => admin_layers::update(c, id).await,
        ("POST", ["admin", "layers", id, "publish"]) => admin_layers::publish(c, id).await,
        ("DELETE", ["admin", "layers", id]) => admin_layers::archive(c, id).await,
        ("GET", ["admin", "layers", id, "features"]) => admin_layers::features(c, id).await,
        ("PUT", ["admin", "layers", id, "features"]) => admin_layers::replace_features(c, id).await,

        // ---- quản trị: bản vẽ + căn chỉnh toạ độ
        ("POST", ["admin", "projects", id, "files"]) => files::upload(c, id).await,
        ("PUT", ["admin", "projects", id, "files", "raw"]) => files::upload_raw(c, id).await,
        ("PUT", ["admin", "files", id, "staged", name]) => files::stage_artifact(c, id, name).await,
        ("POST", ["admin", "projects", id, "files", "multipart"]) => files::multipart_start(c, id).await,
        ("PUT", ["admin", "projects", id, "files", "multipart", fid, part]) => files::multipart_part(c, id, fid, part).await,
        ("POST", ["admin", "projects", id, "files", "multipart", fid, "complete"]) => files::multipart_complete(c, id, fid).await,
        ("POST", ["admin", "files", id, "staged", name, "multipart"]) => files::staged_multipart_start(c, id, name).await,
        ("PUT", ["admin", "files", id, "staged", name, "multipart", part]) => files::staged_multipart_part(c, id, name, part).await,
        ("POST", ["admin", "files", id, "staged", name, "multipart", "complete"]) => files::staged_multipart_complete(c, id, name).await,
        ("GET", ["admin", "projects", id, "files"]) => files::list(c, id).await,
        ("GET", ["admin", "projects", id, "clip-area"]) => files::clip_area(c, id).await,
        ("GET", ["admin", "files", "queue"]) => files::queue(c).await,
        ("GET", ["admin", "files", id]) => files::get(c, id).await,
        ("POST", ["admin", "files", id, "retry"]) => files::retry(c, id).await,
        ("POST", ["admin", "files", id, "claim"]) => files::claim(c, id).await,
        ("POST", ["admin", "files", id, "artifacts"]) => files::artifacts(c, id).await,
        ("GET", ["admin", "files", id, "original"]) => files::original_for_processing(c, id).await,
        ("DELETE", ["admin", "files", id]) => files::remove(c, id).await,
        ("GET", ["admin", "files", id, "pages", n]) => files::pdf_page_thumb(c, id, n).await,
        ("POST", ["admin", "files", id, "pdf-page"]) => files::set_pdf_page(c, id).await,
        ("GET", ["admin", "files", id, kind @ ("preview" | "thumb" | "source" | "rendered")]) => files::artifact(c, id, kind).await,
        ("GET", ["admin", "files", id, "download"]) => files::download(c, id).await,
        ("POST", ["admin", "layers", id, "tiles"]) => files::upload_tiles(c, id).await,
        ("POST", ["admin", "files", id, "georeference"]) => georef::create(c, id).await,
        ("GET", ["admin", "files", id, "georeference"]) => georef::list_for_file(c, id).await,
        ("GET", ["admin", "georeference", id]) => georef::get(c, id).await,
        ("PATCH", ["admin", "georeference", id]) => georef::update(c, id).await,
        ("POST", ["admin", "georeference", id, "control-points"]) => georef::set_control_points(c, id).await,
        ("POST", ["admin", "georeference", id, "preview"]) => georef::preview(c, id).await,
        ("POST", ["admin", "georeference", id, "submit"]) => georef::submit(c, id).await,
        ("POST", ["admin", "georeference", id, "reject"]) => georef::reject(c, id).await,
        ("POST", ["admin", "georeference", id, "approve"]) => georef::approve(c, id).await,
        ("POST", ["admin", "georeference", id, "rollback"]) => georef::rollback(c, id).await,

        // ---- quản trị: người dùng
        ("GET", ["admin", "users"]) => users::list(c).await,
        ("POST", ["admin", "users"]) => users::create(c).await,
        ("PATCH", ["admin", "users", id]) => users::update(c, id).await,
        ("DELETE", ["admin", "users", id]) => users::delete(c, id).await,
        ("PUT", ["admin", "users", id, "projects"]) => users::set_projects(c, id).await,
        ("POST", ["admin", "users", id, "avatar"]) => users::set_avatar(c, id).await,
        ("DELETE", ["admin", "users", id, "avatar"]) => users::remove_avatar(c, id).await,

        // ---- quản trị
        ("GET", ["admin", "audit-logs"]) => auth::audit_list(c).await,
        ("GET", ["admin", "site-settings"]) => settings::get_admin(c).await,
        ("PATCH", ["admin", "site-settings"]) => settings::update(c).await,

        _ => Err(ApiError::NotFound(format!("Cannot {m} /api/v1/{}", s.join("/")))),
    }
}

async fn health(c: &mut Ctx) -> ApiResult<Response> {
    let up = core::first(&c.db, "SELECT 1 AS ok", &[]).await.is_ok();
    let body = serde_json::json!({
        "status": if up { "ok" } else { "degraded" }, "database": if up { "up" } else { "down" },
        "time": core::now_iso(), "version": c.var("APP_VERSION"),
    });
    Ok(Response::from_json(&body)?.with_status(if up { 200 } else { 503 }))
}
