//! API công khai: dự án, ranh giới, lớp bản đồ, đối tượng, ô vector, danh mục Quy hoạch.
use std::cell::RefCell;
use std::collections::HashMap;

use geo::MultiPolygon;
use serde_json::{json, Value};
use worker::Response;

use crate::core::*;
use crate::geom::{self, BBox};
use crate::mvt;
use crate::p;
use crate::util::like_pattern;

pub const PUBLIC_FILTER: &str = "p.visibility = 'public' AND p.status = 'published'";
pub const PROJECT_ONLY: &str = "p.kind = 'project'";
pub const PUBLIC_LAYER_FILTER: &str = "l.visibility = 'public' AND l.status = 'published'";
const COLUMNS: &str = "p.id, p.code, p.name, p.province, p.project_type, p.description, p.lng, p.lat";

pub fn to_public_project(r: &Value) -> Value {
    let loc = match (r.of("lng"), r.of("lat")) {
        (Some(x), Some(y)) => json!([x, y]),
        _ => Value::Null,
    };
    json!({
        "id": r.s("id"), "code": r.s("code"), "name": r.s("name"), "province": r.os("province"),
        "projectType": r.os("project_type"), "description": r.os("description"), "location": loc,
    })
}

// ---------------------------------------------------------------- Lớp bản đồ (dùng chung công khai + quản trị)

/// Cột lớp + thông tin vùng hiển thị của dự án.
pub const LAYER_SELECT: &str = "SELECT l.*, p.boundary_hash AS p_boundary_hash, p.clip_margin_m AS p_clip_margin_m
  FROM map_layers l JOIN projects p ON p.id = l.project_id";

fn clip_key(r: &Value) -> String {
    match (r.os("p_boundary_hash"), r.oi("p_clip_margin_m")) {
        (Some(h), Some(m)) => format!("{h}-{m}"),
        _ => "all".into(),
    }
}

fn is_internal_image_url(url: &str) -> bool {
    url.strip_prefix("/api/v1/layers/").and_then(|s| s.strip_suffix("/image")).map(is_uuid).unwrap_or(false)
}

pub fn layer_config(r: &Value) -> Value {
    let mut source = r.j("source_config", json!({}));
    if r.s("layer_type") == "image" {
        if let Some(url) = source.get("url").and_then(Value::as_str).map(str::to_string) {
            if is_internal_image_url(&url) {
                source["url"] = json!(format!("{url}?v={}", clip_key(r)));
            }
        }
    }
    let bbox = match (r.of("min_x"), r.of("min_y"), r.of("max_x"), r.of("max_y")) {
        (Some(a), Some(b), Some(c), Some(d)) => json!([a, b, c, d]),
        _ => Value::Null,
    };
    json!({
        "id": r.s("id"), "projectId": r.s("project_id"), "title": r.s("title"), "description": r.os("description"),
        "layerType": r.s("layer_type"), "source": source, "style": r.j("style", json!({})), "legend": r.j("legend", json!([])),
        "opacity": r.f("opacity"), "sortOrder": r.i("sort_order"), "isVisible": r.b("is_visible"), "bbox": bbox,
        "featureCount": r.i("feature_count"),
    })
}

pub fn admin_layer(r: &Value) -> Value {
    let mut v = layer_config(r);
    v["status"] = json!(r.s("status"));
    v["visibility"] = json!(r.s("visibility"));
    v["publishedAt"] = json!(r.os("published_at"));
    v["updatedAt"] = json!(r.s("updated_at"));
    v
}

thread_local! {
    /// Vùng hiển thị đã nới (ranh giới + viền) theo khoá dự án – tính một lần cho mỗi isolate.
    static CLIP_CACHE: RefCell<HashMap<String, Option<MultiPolygon<f64>>>> = RefCell::new(HashMap::new());
}

/// Vùng hiển thị của các lớp thuộc dự án: ranh giới nới thêm clip_margin_m mét. None = không cắt.
pub async fn clip_area(db: &worker::D1Database, project_id: &str) -> ApiResult<Option<MultiPolygon<f64>>> {
    let Some(r) = first(db, "SELECT boundary_hash, clip_margin_m FROM projects WHERE id = ?", &p![project_id]).await? else {
        return Ok(None);
    };
    let (Some(hash), Some(margin)) = (r.os("boundary_hash"), r.oi("clip_margin_m")) else { return Ok(None) };
    let key = format!("{project_id}:{hash}:{margin}");
    if let Some(hit) = CLIP_CACHE.with(|c| c.borrow().get(&key).cloned()) {
        return Ok(hit);
    }
    let b = first(db, "SELECT boundary_geojson FROM projects WHERE id = ?", &p![project_id]).await?;
    let area = b
        .and_then(|b| b.os("boundary_geojson"))
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| geom::from_geojson(&v))
        .and_then(geom::to_multipolygon)
        .map(|mp| geom::buffer_meters(&mp, margin as f64));
    CLIP_CACHE.with(|c| {
        let mut c = c.borrow_mut();
        if c.len() > 64 {
            c.clear();
        }
        c.insert(key, area.clone());
    });
    Ok(area)
}

/// Đối tượng của một lớp trong vùng nhìn: lọc theo khung bao (chỉ mục), cắt theo vùng hiển thị, đơn giản hoá.
pub async fn features_in(
    db: &worker::D1Database,
    layer_id: &str,
    project_id: &str,
    b: BBox,
    tol: f64,
    limit: i64,
    clip: bool,
) -> ApiResult<Value> {
    let area = if clip { clip_area(db, project_id).await? } else { None };
    let mut out = vec![];
    let mut offset = 0i64;
    let chunk = 500i64;
    // Đọc theo từng phần cho tới khi đủ limit+1 đối tượng còn lại sau khi cắt.
    'outer: loop {
        let rows = query(
            db,
            "SELECT id, geometry, properties FROM map_features
              WHERE layer_id = ? AND max_x >= ? AND min_x <= ? AND max_y >= ? AND min_y <= ? LIMIT ? OFFSET ?",
            &p![layer_id, b[0], b[2], b[1], b[3], chunk, offset],
        )
        .await?;
        let n = rows.len() as i64;
        for r in rows {
            let Some(g) = serde_json::from_str::<Value>(&r.s("geometry")).ok().and_then(|v| geom::from_geojson(&v)) else { continue };
            let g = match &area {
                None => g,
                Some(a) => {
                    if geom::covered_by(&g, a) {
                        g
                    } else {
                        match geom::clip(&g, a) {
                            Some(c) => c,
                            None => continue,
                        }
                    }
                }
            };
            let g = geom::simplify(&g, tol);
            out.push(json!({ "type": "Feature", "id": r.s("id"), "geometry": geom::to_geojson(&g), "properties": r.j("properties", json!({})) }));
            if out.len() as i64 > limit {
                break 'outer;
            }
        }
        if n < chunk {
            break;
        }
        offset += chunk;
    }
    let truncated = out.len() as i64 > limit;
    out.truncate(limit as usize);
    Ok(json!({ "type": "FeatureCollection", "truncated": truncated, "features": out }))
}

// ---------------------------------------------------------------- Endpoint công khai

pub async fn list(c: &mut Ctx) -> ApiResult<Response> {
    let mut where_ = vec![PUBLIC_FILTER.to_string(), PROJECT_ONLY.to_string()];
    let mut params: Vec<P> = vec![];
    if let Some(prov) = c.q("province") {
        where_.push("p.province = ?".into());
        params.push(prov.into());
    }
    if let Some(q) = c.q("q").map(|s| s.trim().chars().take(120).collect::<String>()).filter(|s| !s.is_empty()) {
        let like = like_pattern(&q);
        where_.push("(p.name LIKE ? ESCAPE '\\' OR p.code LIKE ? ESCAPE '\\' OR p.province LIKE ? ESCAPE '\\')".into());
        params.extend([P::from(&like), P::from(&like), P::from(&like)]);
    }
    if let Some(b) = geom::optional_bbox(c.q("bbox"))? {
        where_.push("((p.lng BETWEEN ? AND ? AND p.lat BETWEEN ? AND ?) OR (p.max_x >= ? AND p.min_x <= ? AND p.max_y >= ? AND p.min_y <= ?))".into());
        params.extend(p![b[0], b[2], b[1], b[3], b[0], b[2], b[1], b[3]]);
    }
    let limit = clamp_limit(c.q("limit"), 500, 2000);
    params.push(limit.into());
    // Thứ tự ưu tiên; cùng mức: dự án có nhiều sản phẩm đang rao bán công khai lên trước, rồi theo tên
    let sql = format!(
        "SELECT {COLUMNS} FROM projects p WHERE {}
          ORDER BY p.sort_order IS NULL, p.sort_order,
                   (SELECT count(*) FROM properties pr WHERE pr.project_id = p.id AND pr.status = 'published' AND pr.visibility = 'public'
                      AND pr.sale_status IN ('upcoming','available','reserved')) DESC, p.name
          LIMIT ?",
        where_.join(" AND ")
    );
    let rows = query(&c.db, &sql, &params).await?;
    json_ok(&rows.iter().map(to_public_project).collect::<Vec<_>>())
}

pub async fn get_public_row(c: &Ctx, id: &str) -> ApiResult<Value> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy dự án");
    }
    let sql = format!("SELECT {COLUMNS} FROM projects p WHERE {PUBLIC_FILTER} AND {PROJECT_ONLY} AND p.id = ?");
    match first(&c.db, &sql, &p![id]).await? {
        Some(r) => Ok(r),
        None => not_found("Không tìm thấy dự án"),
    }
}

pub async fn get(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    json_ok(&to_public_project(&get_public_row(c, id).await?))
}

pub async fn boundaries(c: &mut Ctx) -> ApiResult<Response> {
    let b = geom::require_bbox(c.q("bbox"))?;
    let tol = geom::tolerance_for(c.q("zoom"));
    let sql = format!(
        "SELECT p.id, p.code, p.name, p.boundary_geojson FROM projects p
          WHERE {PUBLIC_FILTER} AND {PROJECT_ONLY} AND p.boundary_geojson IS NOT NULL
            AND p.max_x >= ? AND p.min_x <= ? AND p.max_y >= ? AND p.min_y <= ? LIMIT 1000"
    );
    let rows = query(&c.db, &sql, &p![b[0], b[2], b[1], b[3]]).await?;
    let features: Vec<Value> = rows
        .iter()
        .filter_map(|r| {
            let g = geom::from_geojson(&serde_json::from_str(&r.s("boundary_geojson")).ok()?)?;
            let id = r.s("id");
            Some(json!({ "type": "Feature", "id": id, "geometry": geom::to_geojson(&geom::simplify(&g, tol)),
                "properties": { "id": id, "code": r.s("code"), "name": r.s("name") } }))
        })
        .collect();
    json_ok(&json!({ "type": "FeatureCollection", "features": features }))
}

pub async fn map_config(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let project = get_public_row(c, id).await?;
    let b = first(&c.db, "SELECT boundary_geojson, min_x, min_y, max_x, max_y FROM projects WHERE id = ?", &p![id]).await?.unwrap_or_default();
    let layers = query(&c.db, &format!("{LAYER_SELECT} WHERE l.project_id = ? AND {PUBLIC_LAYER_FILTER} ORDER BY l.sort_order, l.title"), &p![id]).await?;
    let bbox = match (b.of("min_x"), b.of("min_y"), b.of("max_x"), b.of("max_y")) {
        (Some(a), Some(bb), Some(cc), Some(d)) => json!([a, bb, cc, d]),
        _ => Value::Null,
    };
    json_ok(&json!({
        "project": to_public_project(&project),
        "bbox": bbox,
        "boundary": b.j("boundary_geojson", Value::Null),
        "layers": layers.iter().map(layer_config).collect::<Vec<_>>(),
    }))
}

pub async fn layers(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    get_public_row(c, id).await?;
    let layers = query(&c.db, &format!("{LAYER_SELECT} WHERE l.project_id = ? AND {PUBLIC_LAYER_FILTER} ORDER BY l.sort_order, l.title"), &p![id]).await?;
    json_ok(&layers.iter().map(layer_config).collect::<Vec<_>>())
}

pub async fn planning(c: &mut Ctx) -> ApiResult<Response> {
    let sql = format!(
        "{LAYER_SELECT} WHERE p.kind = 'planning' AND {PUBLIC_FILTER} AND {PUBLIC_LAYER_FILTER}
          ORDER BY COALESCE(CAST(json_extract(p.metadata, '$.sortOrder') AS INTEGER), 1000), p.name, l.sort_order DESC, l.title LIMIT 200"
    );
    let sql = sql.replacen("SELECT l.*,", "SELECT l.*, p.name AS cat_name, p.description AS cat_description,", 1);
    let rows = query(&c.db, &sql, &[]).await?;
    let mut cats: Vec<Value> = vec![];
    for r in &rows {
        let pid = r.s("project_id");
        match cats.iter_mut().find(|c| c["id"] == json!(pid)) {
            Some(cat) => cat["layers"].as_array_mut().unwrap().push(layer_config(r)),
            None => cats.push(json!({ "id": pid, "name": r.s("cat_name"), "description": r.os("cat_description"), "layers": [layer_config(r)] })),
        }
    }
    json_ok(&cats)
}

async fn public_geojson_layer(c: &Ctx, id: &str) -> ApiResult<Value> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy lớp");
    }
    let sql = format!(
        "SELECT l.id, l.project_id, l.updated_at, p.updated_at AS p_updated_at FROM map_layers l JOIN projects p ON p.id = l.project_id
          WHERE l.id = ? AND l.layer_type = 'geojson' AND {PUBLIC_LAYER_FILTER} AND {PUBLIC_FILTER}"
    );
    first(&c.db, &sql, &p![id]).await?.ok_or_else(|| ApiError::NotFound("Không tìm thấy lớp".into()))
}

pub async fn features(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let l = public_geojson_layer(c, id).await?;
    let b = geom::require_bbox(c.q("bbox"))?;
    let tol = geom::tolerance_for(c.q("zoom"));
    let limit = clamp_limit(c.q("limit"), 2000, 10000);
    json_ok(&features_in(&c.db, id, &l.s("project_id"), b, tol, limit, true).await?)
}

/// Ô bản đồ vector của lớp GeoJSON công khai – lưu đệm trong Cache API theo phiên bản lớp/dự án.
pub async fn vector_tile(c: &mut Ctx, id: &str, z: &str, x: &str, y: &str) -> ApiResult<Response> {
    let Some((z, x, y)) = mvt::parse_tile(z, x, y) else { return not_found("Không tìm thấy ô bản đồ") };
    let l = public_geojson_layer(c, id).await?;
    let version = format!("{}-{}", l.s("updated_at"), l.s("p_updated_at"));
    let etag = format!("\"{}\"", crate::auth::sha256_hex(version.as_bytes())[..16].to_string());
    let cache_key = format!("https://tile-cache.internal/vt/{id}/{}/{z}/{x}/{y}", &etag[1..17]);
    let cache = worker::Cache::default();
    if let Ok(Some(hit)) = cache.get(&cache_key, false).await {
        return Ok(hit);
    }
    let data = render_tile(&c.db, id, &l.s("project_id"), z, x, y).await?;
    let empty = data.is_empty();
    let mut resp = if empty { Response::empty()?.with_status(204) } else { Response::from_bytes(data)? };
    {
        let h = resp.headers_mut();
        if !empty {
            h.set("Content-Type", "application/vnd.mapbox-vector-tile")?;
        }
        h.set("Cache-Control", "public, max-age=300")?;
        h.set("ETag", &etag)?;
        h.set("X-Content-Type-Options", "nosniff")?;
    }
    if resp.status_code() == 200 {
        if let Ok(copy) = resp.cloned() {
            let _ = cache.put(&cache_key, copy).await;
        }
    }
    Ok(resp)
}

async fn render_tile(db: &worker::D1Database, layer_id: &str, project_id: &str, z: u32, x: u32, y: u32) -> ApiResult<Vec<u8>> {
    let b = mvt::tile_bbox(z, x, y, 64.0 / 4096.0);
    let area = clip_area(db, project_id).await?;
    // bỏ nét nhỏ hơn 1 điểm ảnh khi thu nhỏ (z < 15), như truy vấn PostGIS cũ
    let pxd = 360.0 / (512.0 * 2f64.powi(z as i32));
    let mut tb = mvt::TileBuilder::new(z, x, y);
    let mut offset = 0i64;
    loop {
        let rows = query(
            db,
            "SELECT geom_type, geometry, properties FROM map_features
              WHERE layer_id = ? AND max_x >= ? AND min_x <= ? AND max_y >= ? AND min_y <= ?
                AND (? >= 15 OR geom_type IN ('Point','MultiPoint') OR (max_x - min_x) + (max_y - min_y) > ?)
              LIMIT 1000 OFFSET ?",
            &p![layer_id, b[0], b[2], b[1], b[3], z, pxd, offset],
        )
        .await?;
        let n = rows.len();
        for r in rows {
            let Some(g) = serde_json::from_str::<Value>(&r.s("geometry")).ok().and_then(|v| geom::from_geojson(&v)) else { continue };
            let g = match &area {
                Some(a) if !geom::covered_by(&g, a) => match geom::clip(&g, a) {
                    Some(c) => c,
                    None => continue,
                },
                _ => g,
            };
            tb.add(&g, &r.j("properties", json!({})));
        }
        if n < 1000 || offset > 50_000 {
            break;
        }
        offset += 1000;
    }
    Ok(tb.finish())
}
