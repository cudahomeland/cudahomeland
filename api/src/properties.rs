//! Sản phẩm (căn/lô): tìm kiếm & bản đồ công khai, chi tiết, lượt xem; quản trị: tạo/sửa, quy trình duyệt, hàng loạt.
use geo::{BooleanOps, Geometry, MultiPolygon};
use serde_json::{json, Map, Value};
use worker::Response;

use crate::auth::{has_permission, own_properties_only, AuthUser};
use crate::core::*;
use crate::geom::{self, BBox};
use crate::p;
use crate::storage;
use crate::util::{like_pattern, slugify};

/// Tên dùng làm link: tiêu đề, không có thì "<loại> <mã>".
fn slug_name(r: &Value) -> String {
    match r.os("title").filter(|t| !t.trim().is_empty()) {
        Some(t) => t,
        None => format!("{} {}", crate::property_import::property_type_label(&r.s("property_type")), r.s("code")),
    }
}

/// Đường dẫn /san-pham/<slug>: cột slug (đặt khi công bố, VD "lien-ke-a1-2-dien-tich-95m2-gia-8ti");
/// sản phẩm chưa có slug dùng dạng cũ "<tên-không-dấu>-<8 ký tự đầu id>" (vẫn mở được, tự chuyển sang link mới).
pub fn property_slug(r: &Value) -> String {
    if let Some(s) = r.os("slug").filter(|s| !s.is_empty()) {
        return s;
    }
    let id = r.s("id");
    format!("{}-{}", slugify(&slug_name(r)), id.get(..8).unwrap_or(&id))
}

/// Đặt slug cho sản phẩm chưa có (khi công bố): tên không dấu, trùng thì thêm -2, -3…
pub async fn ensure_slugs(c: &Ctx, ids: &[String]) -> ApiResult<()> {
    for id in ids {
        let Some(r) = first(&c.db, "SELECT id, title, property_type, code FROM properties WHERE id = ? AND slug IS NULL", &p![id]).await? else {
            continue;
        };
        let base = slugify(&slug_name(&r));
        for i in 1..1000 {
            let s = if i == 1 { base.clone() } else { format!("{base}-{i}") };
            // tránh trùng dạng link cũ "…-<8 ký tự hex>" và dạng id ngắn
            if is_short_id(&s) || is_short_id(s.rsplit('-').next().unwrap_or("")) && s.contains('-') {
                continue;
            }
            if first(&c.db, "SELECT 1 AS x FROM properties WHERE slug = ?", &p![&s]).await?.is_none() {
                exec(&c.db, "UPDATE properties SET slug = ? WHERE id = ? AND slug IS NULL", &p![&s, id]).await?;
                break;
            }
        }
    }
    Ok(())
}

/// "fef0319d" (8 ký tự hex đầu của id) – dạng ngắn dùng trong link /san-pham/…
fn is_short_id(s: &str) -> bool {
    s.len() == 8 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub const PROPERTY_TYPES: [&str; 10] =
    ["villa", "townhouse", "apartment", "shophouse", "residential_land", "auction_land", "service_land", "other", "land", "office"];
pub const TRANSACTION_TYPES: [&str; 2] = ["sale", "rent"];
pub const SALE_STATUSES: [&str; 7] = ["upcoming", "available", "reserved", "deposited", "sold", "rented", "unavailable"];
pub const LEGAL_STATUSES: [&str; 6] = ["deposit_contract", "sale_contract", "certificate", "other", "certificate_pending", "investment_approved"];
pub const DIRECTIONS: [&str; 8] = ["east", "west", "south", "north", "northeast", "southeast", "northwest", "southwest"];
/// Gồm cả giá trị cũ (garden, facing_road) để tin đã lưu trước đây vẫn đọc/lọc/lưu được.
pub const LOT_FEATURES: [&str; 6] = ["normal", "slot", "corner", "two_sides", "garden", "facing_road"];
pub const VISIBILITIES: [&str; 3] = ["public", "private", "internal"];
pub const WORKFLOW_STATUSES: [&str; 4] = ["draft", "review", "published", "archived"];

const SHAPES_MIN_ZOOM: f64 = 15.0;
const VIEW_DEDUPE_MS: f64 = 600_000.0;

/// Sản phẩm published + public thuộc dự án published + public.
pub const PUBLIC_PROPERTY: &str = "pr.status = 'published' AND pr.visibility = 'public' AND p.status = 'published' AND p.visibility = 'public'";
/// Giá người xem công khai thấy (ẩn khi price_public = 0) – dùng cả khi lọc/sắp xếp để không lộ giá ẩn.
pub const PUBLIC_PRICE: &str = "CASE WHEN pr.price_public THEN pr.price END";

pub fn columns(public_only: bool) -> String {
    format!(
        "pr.id, pr.project_id, p.name AS project_name, p.code AS project_code, pr.parcel_id, pr.code, pr.title, pr.property_type,
         pr.transaction_type, pr.area_m2, {} AS price, pr.price_public, pr.sale_status, pr.legal_status, pr.road_width_m, pr.direction,
         pr.lot_feature, pr.contact_phone, pr.description, pr.video_url, pr.attributes, pr.status, pr.visibility, pr.lng, pr.lat,
         pc.parcel_code, pc.block,
         (SELECT m.id FROM property_media m WHERE m.property_id = pr.id AND m.kind = 'image' AND m.archived_at IS NULL{}
           ORDER BY m.is_cover DESC, m.sort_order, m.created_at LIMIT 1) AS cover_id,
         (pr.footprint IS NOT NULL) AS has_footprint, pr.published_at, pr.updated_at, pr.created_by, pr.view_count, pr.slug",
        if public_only { PUBLIC_PRICE } else { "pr.price" },
        if public_only { " AND m.visibility = 'public'" } else { "" }
    )
}
pub const FROM: &str = "properties pr JOIN projects p ON p.id = pr.project_id LEFT JOIN parcels pc ON pc.id = pr.parcel_id";

pub fn media_url(id: &str, kind: &str) -> String {
    format!("/api/v1/media/{id}/{kind}")
}

pub fn avatar_url(user_id: &str, updated_at: Option<String>) -> Option<String> {
    updated_at.and_then(|t| iso_to_ms(&t)).map(|ms| format!("/api/v1/users/{user_id}/avatar?v={}", (ms / 1000.0).floor() as i64))
}

pub fn to_summary(r: &Value) -> Value {
    json!({
        "id": r.s("id"), "projectId": r.s("project_id"), "code": r.s("code"), "title": r.os("title"), "propertyType": r.s("property_type"),
        "transactionType": r.s("transaction_type"), "areaM2": onum(r.of("area_m2")), "price": onum(r.of("price")), "saleStatus": r.s("sale_status"),
        "legalStatus": r.os("legal_status"), "roadWidthM": onum(r.of("road_width_m")), "direction": r.os("direction"), "lotFeature": r.os("lot_feature"),
        "contactPhone": r.os("contact_phone"), "location": [r7(r.f("lng")), r7(r.f("lat"))], "parcelCode": r.os("parcel_code"), "block": r.os("block"),
        "coverUrl": r.os("cover_id").map(|i| media_url(&i, "thumb")), "viewCount": r.i("view_count"), "slug": property_slug(r),
    })
}

pub fn to_admin(r: &Value) -> Value {
    let mut v = to_summary(r);
    let o = v.as_object_mut().unwrap();
    o.insert("projectName".into(), json!(r.s("project_name")));
    o.insert("projectCode".into(), json!(r.s("project_code")));
    o.insert("status".into(), json!(r.s("status")));
    o.insert("visibility".into(), json!(r.s("visibility")));
    o.insert("pricePublic".into(), json!(r.b("price_public")));
    o.insert("parcelId".into(), json!(r.os("parcel_id")));
    o.insert("description".into(), json!(r.os("description")));
    o.insert("videoUrl".into(), json!(r.os("video_url")));
    o.insert("attributes".into(), r.j("attributes", json!({})));
    o.insert("hasFootprint".into(), json!(r.b("has_footprint")));
    o.insert("publishedAt".into(), json!(r.os("published_at")));
    o.insert("updatedAt".into(), json!(r.s("updated_at")));
    o.insert("createdBy".into(), json!(r.os("created_by")));
    v
}

pub const MEDIA_COLUMNS: &str = "m.id, m.property_id, m.project_id, m.kind, m.original_name, m.storage_key, m.mime_type, m.size_bytes,
  m.width, m.height, m.caption, m.visibility, m.sort_order, m.is_cover, m.created_at";

pub fn to_media(r: &Value) -> Value {
    let image = r.s("kind") == "image";
    let id = r.s("id");
    json!({
        "id": id, "kind": r.s("kind"), "originalName": r.s("original_name"), "mimeType": r.s("mime_type"), "sizeBytes": r.i("size_bytes"),
        "width": r.oi("width"), "height": r.oi("height"), "caption": r.os("caption"), "visibility": r.s("visibility"),
        "sortOrder": r.i("sort_order"), "isCover": r.b("is_cover"),
        "url": media_url(&id, if image { "display" } else { "file" }), "thumbUrl": image.then(|| media_url(&id, "thumb")),
        "createdAt": r.s("created_at"),
    })
}

// ---------------------------------------------------------------- Bộ lọc

pub struct Filter {
    pub project_id: Option<String>,
    pub bbox: Option<BBox>,
    types: Vec<String>,
    transaction: Option<String>,
    sale: Vec<String>,
    legal: Vec<String>,
    directions: Vec<String>,
    lots: Vec<String>,
    min_price: Option<f64>,
    max_price: Option<f64>,
    min_area: Option<f64>,
    max_area: Option<f64>,
    q: Option<String>,
    statuses: Vec<String>,
    visibility: Option<String>,
    sort: String,
    pub limit: i64,
    pub offset: i64,
}

fn list_of(raw: Option<&str>, allowed: &[&str], name: &str) -> ApiResult<Vec<String>> {
    let Some(raw) = raw.filter(|s| !s.is_empty()) else { return Ok(vec![]) };
    let items: Vec<String> = raw.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    let bad_items: Vec<&String> = items.iter().filter(|s| !allowed.contains(&s.as_str())).collect();
    if !bad_items.is_empty() {
        return bad(format!("{name} không hợp lệ: {}", bad_items.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")));
    }
    Ok(items)
}

fn non_neg(raw: Option<&str>, name: &str) -> ApiResult<Option<f64>> {
    match raw.filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(s) => match s.parse::<f64>() {
            Ok(n) if n.is_finite() && n >= 0.0 => Ok(Some(n)),
            _ => bad(format!("{name} phải là số không âm")),
        },
    }
}

pub fn read_filter(c: &Ctx, admin: bool, def: i64, max: i64) -> ApiResult<Filter> {
    let project_id = c.q("projectId").filter(|s| !s.is_empty()).map(str::to_lowercase);
    if project_id.as_deref().map(|s| !is_uuid(s)).unwrap_or(false) {
        return bad("projectId không hợp lệ");
    }
    let sort = c.q("sort").unwrap_or("code").to_string();
    if !["code", "price_asc", "price_desc", "area_asc", "area_desc", "updated", "views"].contains(&sort.as_str()) {
        return bad("sort không hợp lệ");
    }
    Ok(Filter {
        project_id,
        bbox: geom::optional_bbox(c.q("bbox"))?,
        types: list_of(c.q("type"), &PROPERTY_TYPES, "type")?,
        transaction: list_of(c.q("transaction"), &TRANSACTION_TYPES, "transaction")?.into_iter().next(),
        sale: list_of(c.q("saleStatus"), &SALE_STATUSES, "saleStatus")?,
        legal: list_of(c.q("legalStatus"), &LEGAL_STATUSES, "legalStatus")?,
        directions: list_of(c.q("direction"), &DIRECTIONS, "direction")?,
        lots: list_of(c.q("lotFeature"), &LOT_FEATURES, "lotFeature")?,
        min_price: non_neg(c.q("minPrice"), "minPrice")?,
        max_price: non_neg(c.q("maxPrice"), "maxPrice")?,
        min_area: non_neg(c.q("minArea"), "minArea")?,
        max_area: non_neg(c.q("maxArea"), "maxArea")?,
        q: c.q("q").map(str::trim).filter(|s| !s.is_empty()).map(|s| s.chars().take(100).collect()),
        statuses: if admin { list_of(c.q("status"), &WORKFLOW_STATUSES, "status")? } else { vec![] },
        visibility: if admin { list_of(c.q("visibility"), &VISIBILITIES, "visibility")?.into_iter().next() } else { None },
        sort,
        limit: clamp_limit(c.q("limit"), def, max),
        offset: offset_of(c.q("offset")),
    })
}

/// Mệnh đề WHERE (tham số hoá). public_only: lọc giá theo giá công khai.
pub fn filter_sql(f: &Filter, params: &mut Vec<P>, public_only: bool, with_bbox: bool) -> Vec<String> {
    let mut w = vec![];
    let price = if public_only { format!("({PUBLIC_PRICE})") } else { "pr.price".into() };
    let any = |w: &mut Vec<String>, col: &str, vals: &[String], params: &mut Vec<P>| {
        if !vals.is_empty() {
            w.push(format!("{col} IN ({})", placeholders(vals.len())));
            params.extend(vals.iter().map(P::from));
        }
    };
    if let Some(pid) = &f.project_id {
        w.push("pr.project_id = ?".into());
        params.push(pid.into());
    }
    if let (true, Some(b)) = (with_bbox, f.bbox) {
        w.push("pr.lng BETWEEN ? AND ? AND pr.lat BETWEEN ? AND ?".into());
        params.extend(p![b[0], b[2], b[1], b[3]]);
    }
    any(&mut w, "pr.property_type", &f.types, params);
    if let Some(t) = &f.transaction {
        w.push("pr.transaction_type = ?".into());
        params.push(t.into());
    }
    any(&mut w, "pr.sale_status", &f.sale, params);
    any(&mut w, "pr.legal_status", &f.legal, params);
    any(&mut w, "pr.direction", &f.directions, params);
    any(&mut w, "pr.lot_feature", &f.lots, params);
    for (v, op, col) in [(f.min_price, ">=", &price), (f.max_price, "<=", &price)] {
        if let Some(v) = v {
            w.push(format!("{col} {op} ?"));
            params.push(v.into());
        }
    }
    for (v, op) in [(f.min_area, ">="), (f.max_area, "<=")] {
        if let Some(v) = v {
            w.push(format!("pr.area_m2 {op} ?"));
            params.push(v.into());
        }
    }
    if let Some(q) = &f.q {
        let like = like_pattern(q);
        w.push("(pr.code LIKE ? ESCAPE '\\' OR pr.title LIKE ? ESCAPE '\\' OR pc.parcel_code LIKE ? ESCAPE '\\')".into());
        params.extend([P::from(&like), P::from(&like), P::from(&like)]);
    }
    if !f.statuses.is_empty() {
        any(&mut w, "pr.status", &f.statuses, params);
    } else if !public_only {
        w.push("pr.status <> 'archived'".into());
    }
    if let Some(v) = &f.visibility {
        w.push("pr.visibility = ?".into());
        params.push(v.into());
    }
    w
}

fn order_sql(f: &Filter, public_only: bool) -> String {
    let price = if public_only { format!("({PUBLIC_PRICE})") } else { "pr.price".into() };
    match f.sort.as_str() {
        "price_asc" => format!("{price} IS NULL, {price} ASC, pr.code"),
        "price_desc" => format!("{price} IS NULL, {price} DESC, pr.code"),
        "area_asc" => "pr.area_m2 IS NULL, pr.area_m2 ASC, pr.code".into(),
        "area_desc" => "pr.area_m2 IS NULL, pr.area_m2 DESC, pr.code".into(),
        "updated" => "pr.updated_at DESC, pr.code".into(),
        "views" => "pr.view_count DESC, pr.code".into(),
        _ => "pr.code".into(),
    }
}

async fn paged(c: &Ctx, where_: &[String], params: Vec<P>, f: &Filter, public_only: bool) -> ApiResult<(Vec<Value>, i64)> {
    let w = if where_.is_empty() { "1 = 1".to_string() } else { where_.join(" AND ") };
    let total = first(&c.db, &format!("SELECT count(*) AS n FROM {FROM} WHERE {w}"), &params).await?.map(|r| r.i("n")).unwrap_or(0);
    let mut lp = params;
    lp.extend(p![f.limit, f.offset]);
    let rows = query(
        &c.db,
        &format!("SELECT {} FROM {FROM} WHERE {w} ORDER BY {} LIMIT ? OFFSET ?", columns(public_only), order_sql(f, public_only)),
        &lp,
    )
    .await?;
    Ok((rows, total))
}

/// Điều kiện hình (vùng riêng, nếu không thì hình lô) giao với khung nhìn.
const SHAPE_BBOX: &str = "((pr.footprint IS NOT NULL AND pr.fp_max_x >= ? AND pr.fp_min_x <= ? AND pr.fp_max_y >= ? AND pr.fp_min_y <= ?)
  OR (pr.footprint IS NULL AND pc.id IS NOT NULL AND pc.max_x >= ? AND pc.min_x <= ? AND pc.max_y >= ? AND pc.min_y <= ?))";
fn shape_bbox_params(b: BBox) -> Vec<P> {
    p![b[0], b[2], b[1], b[3], b[0], b[2], b[1], b[3]]
}

// ---------------------------------------------------------------- Công khai

pub async fn search(c: &mut Ctx) -> ApiResult<Response> {
    let f = read_filter(c, false, 20, 100)?;
    let mut params = vec![];
    let mut w = vec![PUBLIC_PROPERTY.to_string()];
    w.extend(filter_sql(&f, &mut params, true, true));
    let (rows, total) = paged(c, &w, params, &f, true).await?;
    json_ok(&page(rows.iter().map(to_summary).collect(), total, f.limit, f.offset))
}

pub async fn map_points(c: &mut Ctx) -> ApiResult<Response> {
    let mut f = read_filter(c, false, 5000, 10000)?;
    f.bbox = Some(geom::require_bbox(c.q("bbox"))?);
    let mut params = vec![];
    let mut w = vec![PUBLIC_PROPERTY.to_string()];
    w.extend(filter_sql(&f, &mut params, true, true));
    params.push((f.limit + 1).into());
    let rows = query(
        &c.db,
        &format!(
            "SELECT pr.id, pr.code, pr.title, pr.property_type, pr.transaction_type, pr.sale_status, pr.area_m2, {PUBLIC_PRICE} AS price,
                    pr.lng, pr.lat, (pr.footprint IS NOT NULL OR pc.geometry IS NOT NULL) AS has_shape, pr.slug
               FROM {FROM} WHERE {} ORDER BY pr.code LIMIT ?",
            w.join(" AND ")
        ),
        &params,
    )
    .await?;
    let truncated = rows.len() as i64 > f.limit;
    let features: Vec<Value> = rows
        .iter()
        .take(f.limit as usize)
        .map(|r| {
            json!({
                "type": "Feature", "id": r.s("id"), "geometry": { "type": "Point", "coordinates": [r7(r.f("lng")), r7(r.f("lat"))] },
                "properties": {
                    "id": r.s("id"), "code": r.s("code"), "title": r.os("title"), "propertyType": r.s("property_type"),
                    "transactionType": r.s("transaction_type"), "saleStatus": r.s("sale_status"), "areaM2": onum(r.of("area_m2")),
                    "price": onum(r.of("price")), "hasShape": r.b("has_shape"), "slug": property_slug(r),
                },
            })
        })
        .collect();
    json_ok(&json!({ "type": "FeatureCollection", "truncated": truncated, "features": features }))
}

pub async fn shapes(c: &mut Ctx) -> ApiResult<Response> {
    let f = read_filter(c, false, 3000, 5000)?;
    let bbox = geom::require_bbox(c.q("bbox"))?;
    let zoom: f64 = c.q("zoom").and_then(|z| z.parse().ok()).unwrap_or(f64::NAN);
    if !(zoom >= SHAPES_MIN_ZOOM) {
        return json_ok(&json!({ "type": "FeatureCollection", "features": [], "truncated": false }));
    }
    let mut params = vec![];
    let mut w = vec![PUBLIC_PROPERTY.to_string()];
    w.extend(filter_sql(&f, &mut params, true, false));
    w.push(SHAPE_BBOX.into());
    params.extend(shape_bbox_params(bbox));
    params.push((f.limit + 1).into());
    let rows = query(
        &c.db,
        &format!("SELECT pr.id, pr.code, pr.sale_status, COALESCE(pr.footprint, pc.geometry) AS geometry FROM {FROM} WHERE {} LIMIT ?", w.join(" AND ")),
        &params,
    )
    .await?;
    let truncated = rows.len() as i64 > f.limit;
    let features: Vec<Value> = rows
        .iter()
        .take(f.limit as usize)
        .map(|r| json!({ "type": "Feature", "id": r.s("id"), "geometry": r.j("geometry", Value::Null),
                         "properties": { "id": r.s("id"), "code": r.s("code"), "saleStatus": r.s("sale_status") } }))
        .collect();
    json_ok(&json!({ "type": "FeatureCollection", "truncated": truncated, "features": features }))
}

pub async fn record_view(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy sản phẩm");
    }
    let sel = format!("SELECT pr.view_count FROM properties pr JOIN projects p ON p.id = pr.project_id WHERE pr.id = ? AND {PUBLIC_PROPERTY}");
    if first(&c.db, &sel, &p![id]).await?.is_none() {
        return not_found("Không tìm thấy sản phẩm");
    }
    if storage::dedupe(c, "prop", id, VIEW_DEDUPE_MS).await? {
        exec(&c.db, "UPDATE properties SET view_count = view_count + 1 WHERE id = ?", &p![id]).await?;
    }
    let r = first(&c.db, &sel, &p![id]).await?.unwrap_or_default();
    json_ok(&json!({ "viewCount": r.i("view_count") }))
}

pub async fn detail(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let sel = format!("SELECT {}, COALESCE(pr.footprint, pc.geometry) AS shape FROM {FROM} WHERE", columns(true));
    // id dạng "xxxxxxxx-…": mọi id có 8 ký tự đầu này nằm giữa "xxxxxxxx" và "xxxxxxxx." ('.' > '-') → dùng được chỉ mục khoá chính
    let by_short = |short: String| {
        let sel = sel.clone();
        let db = &c.db;
        async move { first(db, &format!("{sel} pr.id > ?1 AND pr.id < ?1 || '.' AND {PUBLIC_PROPERTY} ORDER BY pr.published_at LIMIT 1"), &p![&short]).await }
    };
    let key = id.to_lowercase();
    let found = if is_uuid(id) {
        first(&c.db, &format!("{sel} pr.id = ? AND {PUBLIC_PROPERTY}"), &p![id]).await?
    } else if let Some(r) = first(&c.db, &format!("{sel} pr.slug = ? AND {PUBLIC_PROPERTY}"), &p![&key]).await? {
        Some(r)
    } else if is_short_id(&key) {
        by_short(key.clone()).await?
    } else if let Some(short) = key.rsplit('-').next().filter(|t| is_short_id(t) && key.contains('-')) {
        // link cũ "<tên>-<8 ký tự đầu id>"
        by_short(short.to_string()).await?
    } else {
        None
    };
    let Some(mut r) = found else {
        return not_found("Không tìm thấy sản phẩm");
    };
    if r.os("slug").is_none() {
        // công bố trước khi có cột slug → đặt ngay lần đầu có người xem
        ensure_slugs(c, &[r.s("id")]).await?;
        if let Some(s) = first(&c.db, "SELECT slug FROM properties WHERE id = ?", &p![r.s("id")]).await?.and_then(|x| x.os("slug")) {
            r["slug"] = json!(s);
        }
    }
    let full_id = r.s("id");
    let id = full_id.as_str();
    let media = query(
        &c.db,
        &format!(
            "SELECT {MEDIA_COLUMNS} FROM property_media m WHERE m.property_id = ? AND m.archived_at IS NULL AND m.visibility = 'public'
              ORDER BY m.is_cover DESC, m.sort_order, m.created_at"
        ),
        &p![id],
    )
    .await?;
    let panoramas = query(
        &c.db,
        "SELECT id, title FROM panoramas WHERE property_id = ? AND status = 'published' AND visibility = 'public' ORDER BY title LIMIT 50",
        &p![id],
    )
    .await?;
    let agent = match r.os("created_by") {
        Some(uid) => first(&c.db, "SELECT id, full_name, phone, avatar_updated_at FROM users WHERE id = ? AND is_active = 1 AND role <> 'CUSTOMER'", &p![uid]).await?,
        None => None,
    };
    let mut v = to_summary(&r);
    let o = v.as_object_mut().unwrap();
    o.insert("description".into(), json!(r.os("description")));
    o.insert("videoUrl".into(), json!(r.os("video_url")));
    o.insert("attributes".into(), r.j("attributes", json!({})));
    o.insert("projectName".into(), json!(r.s("project_name")));
    o.insert("shape".into(), r.j("shape", Value::Null));
    o.insert("media".into(), json!(media.iter().map(to_media).collect::<Vec<_>>()));
    o.insert("publishedAt".into(), json!(r.os("published_at")));
    o.insert(
        "panoramas".into(),
        json!(panoramas.iter().map(|p| json!({ "id": p.s("id"), "title": p.s("title"), "thumbUrl": format!("/api/v1/panoramas/{}/thumb", p.s("id")) })).collect::<Vec<_>>()),
    );
    o.insert(
        "agent".into(),
        agent.map(|a| json!({ "name": a.s("full_name"), "phone": a.os("phone"), "avatarUrl": avatar_url(&a.s("id"), a.os("avatar_updated_at")) })).unwrap_or(Value::Null),
    );
    json_ok(&v)
}

// ---------------------------------------------------------------- Dữ liệu nhập (form / hàng loạt / file)

pub const SIMPLE_COLS: [&str; 17] = [
    "code", "title", "property_type", "transaction_type", "area_m2", "price", "price_public", "sale_status", "legal_status", "road_width_m",
    "direction", "lot_feature", "description", "contact_phone", "visibility", "parcel_id", "video_url",
];
const TRACKED: [&str; 15] = [
    "code", "property_type", "transaction_type", "area_m2", "price", "price_public", "sale_status", "legal_status", "road_width_m", "direction",
    "lot_feature", "contact_phone", "visibility", "status", "parcel_id",
];

/// Dữ liệu đã chuẩn hoá theo tên cột (không có trong `vals` = không đổi; Value::Null = xoá).
#[derive(Default, Clone)]
pub struct PropInput {
    pub vals: Vec<(&'static str, Value)>,
    pub attributes: Option<Value>,
    pub location: Option<[f64; 2]>,
    pub footprint: Option<Option<MultiPolygon<f64>>>,
}

impl PropInput {
    pub fn get(&self, c: &str) -> Option<&Value> {
        self.vals.iter().find(|(k, _)| *k == c).map(|(_, v)| v)
    }
    pub fn set(&mut self, c: &'static str, v: Value) {
        self.vals.retain(|(k, _)| *k != c);
        self.vals.push((c, v));
    }
    pub fn str_of(&self, c: &str) -> Option<String> {
        self.get(c).and_then(|v| v.as_str()).map(String::from)
    }
}

/// Số điện thoại: bỏ dấu cách/chấm/gạch/ngoặc; "" → None; sai → 400.
pub fn normalize_contact_phone(raw: &str) -> ApiResult<Option<String>> {
    let v: String = raw.chars().filter(|c| !(c.is_whitespace() || ".-()".contains(*c))).collect();
    if v.is_empty() {
        return Ok(None);
    }
    let digits = v.strip_prefix('+').unwrap_or(&v);
    let rest = digits.strip_prefix("84").or_else(|| if v.starts_with('+') { None } else { v.strip_prefix('0') });
    let ok = rest.map(|r| (8..=10).contains(&r.len()) && r.chars().all(|c| c.is_ascii_digit())).unwrap_or(false);
    if !ok {
        let shown: String = raw.trim().chars().take(30).collect();
        return bad(format!("Số điện thoại liên hệ \"{shown}\" không hợp lệ (ví dụ: 0988 221 987)"));
    }
    Ok(Some(v))
}

/// GeoJSON (FeatureCollection / Feature / Geometry) chỉ gồm Polygon/MultiPolygon → gộp thành MultiPolygon.
pub fn read_polygons(input: &Value) -> ApiResult<MultiPolygon<f64>> {
    let geoms: Vec<&Value> = match input.get("type").and_then(Value::as_str) {
        Some("FeatureCollection") => input.get("features").and_then(Value::as_array).ok_or_else(|| ApiError::BadRequest("FeatureCollection thiếu mảng features".into()))?
            .iter().map(|f| f.get("geometry").unwrap_or(&Value::Null)).collect(),
        Some("Feature") => vec![input.get("geometry").unwrap_or(&Value::Null)],
        Some(_) => vec![input],
        None => return bad("Dữ liệu phải là GeoJSON (FeatureCollection, Feature hoặc Geometry)"),
    };
    if geoms.is_empty() {
        return bad("GeoJSON không có đối tượng nào");
    }
    let mut out: Option<MultiPolygon<f64>> = None;
    for (i, g) in geoms.iter().enumerate() {
        let t = g.get("type").and_then(Value::as_str).unwrap_or("?");
        if t != "Polygon" && t != "MultiPolygon" {
            return bad(format!("Đối tượng #{}: loại hình học \"{t}\" không được hỗ trợ", i + 1));
        }
        let (geom, _) = geom::parse_geometry(g)?;
        let mp = geom::to_multipolygon(geom).ok_or_else(|| ApiError::BadRequest("Hình học không hợp lệ".into()))?;
        out = Some(match out {
            None => mp,
            Some(acc) => acc.union(&mp),
        });
    }
    out.filter(|m| !m.0.is_empty()).ok_or_else(|| ApiError::BadRequest("Hình học rỗng".into()))
}

fn enum_field(b: &Value, key: &str, allowed: &[&str], nullable: bool) -> ApiResult<Option<Value>> {
    match b.get(key) {
        None => Ok(None),
        Some(Value::Null) if nullable => Ok(Some(Value::Null)),
        Some(Value::String(s)) if allowed.contains(&s.as_str()) => Ok(Some(json!(s))),
        Some(_) => bad(format!("{key} không hợp lệ")),
    }
}

fn num_field(b: &Value, key: &str, min: f64, max: f64) -> ApiResult<Option<Value>> {
    match b.get(key) {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(Value::Null)),
        Some(Value::Number(n)) => {
            let v = n.as_f64().unwrap_or(f64::NAN);
            if v >= min && v <= max { Ok(Some(json!(v))) } else { bad(format!("{key} phải từ {min} đến {max}")) }
        }
        Some(_) => bad(format!("{key} phải là số")),
    }
}

fn str_field(b: &Value, key: &str, max: usize, nullable: bool) -> ApiResult<Option<Value>> {
    match b.get(key) {
        None => Ok(None),
        Some(Value::Null) if nullable => Ok(Some(Value::Null)),
        Some(Value::String(s)) if s.chars().count() <= max => Ok(Some(json!(s))),
        Some(Value::String(_)) => bad(format!("{key} tối đa {max} ký tự")),
        Some(_) => bad(format!("{key} phải là chuỗi")),
    }
}

/// Link video YouTube hợp lệ: http(s), máy chủ youtube.com / youtu.be / youtube-nocookie.com, có mã video.
fn is_youtube_url(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("https://").or_else(|| s.strip_prefix("http://")) else { return false };
    if s.chars().any(|c| c.is_whitespace() || c == '"' || c == '<' || c == '>') {
        return false;
    }
    let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
    let host = host.trim_start_matches("www.").trim_start_matches("m.").to_ascii_lowercase();
    match host.as_str() {
        "youtu.be" => !path.is_empty(),
        "youtube.com" | "youtube-nocookie.com" | "music.youtube.com" => {
            path.starts_with("watch?") && path.contains("v=")
                || ["shorts/", "live/", "embed/"].iter().any(|p| path.len() > p.len() && path.starts_with(p))
        }
        _ => false,
    }
}

/// Body JSON (camelCase) → PropInput.
pub fn from_body(b: &Value) -> ApiResult<PropInput> {
    let mut i = PropInput::default();
    if let Some(v) = str_field(b, "code", 100, false)? {
        let s = v.as_str().unwrap().trim().to_string();
        if s.is_empty() {
            return bad("Mã sản phẩm không được để trống");
        }
        i.set("code", json!(s));
    }
    let trim_null = |v: Value| match v {
        Value::String(s) if !s.trim().is_empty() => json!(s.trim()),
        _ => Value::Null,
    };
    if let Some(v) = str_field(b, "title", 255, true)? {
        i.set("title", trim_null(v));
    }
    if let Some(v) = enum_field(b, "propertyType", &PROPERTY_TYPES, false)? {
        i.set("property_type", v);
    }
    if let Some(v) = enum_field(b, "transactionType", &TRANSACTION_TYPES, false)? {
        i.set("transaction_type", v);
    }
    if let Some(v) = num_field(b, "areaM2", 0.01, 100_000_000.0)? {
        i.set("area_m2", v);
    }
    if let Some(v) = num_field(b, "price", 0.0, 1e15)? {
        i.set("price", v);
    }
    if let Some(v) = opt_bool(b, "pricePublic")? {
        i.set("price_public", json!(v));
    }
    if let Some(v) = num_field(b, "roadWidthM", 0.1, 500.0)? {
        i.set("road_width_m", v);
    }
    if let Some(v) = enum_field(b, "direction", &DIRECTIONS, true)? {
        i.set("direction", v);
    }
    if let Some(v) = enum_field(b, "lotFeature", &LOT_FEATURES, true)? {
        i.set("lot_feature", v);
    }
    if let Some(v) = enum_field(b, "saleStatus", &SALE_STATUSES, false)? {
        i.set("sale_status", v);
    }
    if let Some(v) = enum_field(b, "legalStatus", &LEGAL_STATUSES, true)? {
        i.set("legal_status", v);
    }
    if let Some(v) = str_field(b, "description", 5000, true)? {
        i.set("description", trim_null(v));
    }
    if let Some(v) = str_field(b, "contactPhone", 30, true)? {
        i.set("contact_phone", match v.as_str() {
            Some(s) => json!(normalize_contact_phone(s)?),
            None => Value::Null,
        });
    }
    if let Some(v) = str_field(b, "videoUrl", 500, true)? {
        i.set("video_url", match v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) if is_youtube_url(s) => json!(s),
            Some(_) => return bad("Link video phải là link YouTube (youtube.com/watch?v=…, youtu.be/…, youtube.com/shorts/…)"),
            None => Value::Null,
        });
    }
    if let Some(v) = enum_field(b, "visibility", &VISIBILITIES, false)? {
        i.set("visibility", v);
    }
    match b.get("parcelId") {
        None => {}
        Some(Value::Null) => i.set("parcel_id", Value::Null),
        Some(Value::String(s)) if is_uuid(s) => i.set("parcel_id", json!(s.to_lowercase())),
        Some(_) => return bad("parcelId không hợp lệ"),
    }
    match b.get("attributes") {
        None => {}
        Some(Value::Object(m)) => {
            if m.len() > 30 {
                return bad("Tối đa 30 thuộc tính phụ");
            }
            for (k, v) in m {
                let ok = k.chars().count() <= 60
                    && matches!(v, Value::Null | Value::String(_) | Value::Number(_) | Value::Bool(_))
                    && v.as_str().map(|s| s.chars().count()).unwrap_or(v.to_string().len()) <= 500;
                if !ok {
                    let kk: String = k.chars().take(60).collect();
                    return bad(format!("Thuộc tính \"{kk}\" không hợp lệ (chỉ nhận chữ/số, tối đa 500 ký tự)"));
                }
            }
            i.attributes = Some(Value::Object(m.clone()));
        }
        Some(_) => return bad("attributes phải là object"),
    }
    match b.get("location") {
        None => {}
        Some(Value::Array(a)) if a.len() == 2 && a.iter().all(Value::is_number) => {
            i.location = Some([a[0].as_f64().unwrap(), a[1].as_f64().unwrap()]);
        }
        Some(_) => return bad("location phải là [kinh độ, vĩ độ]"),
    }
    match b.get("footprint") {
        None => {}
        Some(Value::Null) => i.footprint = Some(None),
        Some(v) => i.footprint = Some(Some(read_polygons(v)?)),
    }
    Ok(i)
}

/// So sánh giá trị (số với số, bool ~ 0/1, null).
fn norm(v: &Value) -> Value {
    match v {
        Value::Bool(b) => json!(if *b { 1.0 } else { 0.0 }),
        Value::Number(n) => json!(n.as_f64().unwrap_or(0.0)),
        other => other.clone(),
    }
}
pub fn same(a: &Value, b: &Value) -> bool {
    norm(a) == norm(b)
}

/// Các cột thực sự thay đổi so với bản ghi hiện tại.
pub fn changed_columns(row: &Value, input: &PropInput) -> Vec<String> {
    let mut out = vec![];
    for c in SIMPLE_COLS {
        if let Some(v) = input.get(c) {
            if !same(v, &row.v(c)) {
                out.push(c.to_string());
            }
        }
    }
    if let Some(a) = &input.attributes {
        if *a != row.j("attributes", json!({})) {
            out.push("attributes".into());
        }
    }
    if let Some([lng, lat]) = input.location {
        if (lng - row.f("lng")).abs() > 1e-9 || (lat - row.f("lat")).abs() > 1e-9 {
            out.push("location".into());
        }
    }
    if let Some(fp) = &input.footprint {
        if !(fp.is_none() && !row.b("has_footprint")) {
            out.push("footprint".into());
        }
    }
    out
}

/// Quyền theo trường: thông tin cần property.manage (+ publish nếu đang công bố); trạng thái bán: property.status / publish / manage khi chưa công bố.
pub fn deny_reason(user: &AuthUser, row_status: Option<&str>, changed: &[String]) -> Option<String> {
    let manage = has_permission(&user.role, "property.manage");
    let status = has_permission(&user.role, "property.status");
    let publish = has_permission(&user.role, "property.publish");
    let Some(s) = row_status else { return (!manage).then(|| "Không có quyền tạo sản phẩm".into()) };
    if s == "archived" {
        return Some("Sản phẩm đã lưu trữ – khôi phục trước khi sửa".into());
    }
    let published = s == "published";
    if changed.iter().any(|c| c != "sale_status") {
        if !manage {
            return Some("Bạn chỉ được cập nhật trạng thái bán của sản phẩm".into());
        }
        // Không có quyền công bố (Kinh doanh) vẫn sửa được tin đang công bố: tin tự về "Chờ duyệt" (xem needs_review)
    }
    if changed.iter().any(|c| c == "sale_status") && !(status || publish || (manage && !published)) {
        return Some("Không có quyền đổi trạng thái bán của sản phẩm đang công bố".into());
    }
    None
}

/** Người không có quyền công bố sửa nội dung tin đang công bố → tin tạm ẩn, chờ người có quyền duyệt lại. */
pub fn needs_review(user: &AuthUser, status: &str) -> bool {
    status == "published" && has_permission(&user.role, "property.manage") && !has_permission(&user.role, "property.publish")
}

/** Đưa tin đang công bố về "Chờ duyệt" sau khi Kinh doanh sửa ảnh/tài liệu (sửa thông tin dùng transition_stmts). */
pub fn resubmit_stmts(c: &Ctx, user: &AuthUser, property_id: &str, project_id: &str, what: &str) -> Vec<(String, Vec<P>)> {
    vec![
        (
            "UPDATE properties SET status = 'review', updated_by = ?, updated_at = ? WHERE id = ? AND status = 'published'".to_string(),
            p![&user.id, now_iso(), property_id],
        ),
        (
            "INSERT INTO property_history (id, property_id, field, old_value, new_value, changed_by, source, note, changed_at)
             VALUES (?, ?, 'status', 'published', 'review', ?, 'manual', ?, ?)"
                .to_string(),
            p![new_id(), property_id, &user.id, format!("Sửa {what} khi đang công bố – chờ duyệt lại"), now_iso()],
        ),
        c.audit_stmt(Some(&user.id), "property.resubmit", "project", Some(project_id), json!({ "propertyId": property_id, "reason": what })),
    ]
}

/** Xoá hẳn: quản trị (property.delete) xoá mọi tin; người có quyền đăng tin (Kinh doanh…) xoá tin do chính mình đăng. */
pub fn delete_deny(user: &AuthUser, created_by: Option<&str>) -> Option<String> {
    if has_permission(&user.role, "property.delete") {
        None
    } else if !has_permission(&user.role, "property.manage") {
        Some("Không có quyền xoá sản phẩm".into())
    } else if created_by != Some(user.id.as_str()) {
        Some("Không có quyền xoá tin của người khác – chỉ xoá được tin do bạn đăng".into())
    } else {
        None
    }
}

pub fn can_see(user: &AuthUser, created_by: Option<&str>) -> bool {
    !own_properties_only(&user.role) || created_by == Some(user.id.as_str())
}

fn owner_sql(user: &AuthUser, params: &mut Vec<P>, w: &mut Vec<String>) {
    if own_properties_only(&user.role) {
        w.push("pr.created_by = ?".into());
        params.push((&user.id).into());
    }
}

pub async fn load_row(c: &Ctx, id: &str) -> ApiResult<Value> {
    match first(&c.db, &format!("SELECT {} FROM {FROM} WHERE pr.id = ?", columns(false)), &p![id]).await? {
        Some(r) => Ok(r),
        None => not_found("Không tìm thấy sản phẩm"),
    }
}

pub async fn load_scoped(c: &Ctx, user: &AuthUser, id: &str) -> ApiResult<Value> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy sản phẩm");
    }
    let r = load_row(c, id).await?;
    if c.assert_access(user, &r.s("project_id")).await.is_err() || !can_see(user, r.os("created_by").as_deref()) {
        return not_found("Không tìm thấy sản phẩm");
    }
    Ok(r)
}

/// Hình lô: điểm nằm trong lô + diện tích.
pub async fn parcel_info(c: &Ctx, project_id: &str, parcel_id: &str) -> ApiResult<([f64; 2], Option<f64>)> {
    let Some(p) = first(&c.db, "SELECT geometry, area_m2 FROM parcels WHERE id = ? AND project_id = ? AND archived_at IS NULL", &p![parcel_id, project_id]).await? else {
        return bad("Lô không tồn tại trong dự án này");
    };
    let g = geom::from_geojson(&p.j("geometry", Value::Null)).ok_or_else(|| ApiError::BadRequest("Hình lô không hợp lệ".into()))?;
    let pt = geom::interior_point(&g).ok_or_else(|| ApiError::BadRequest("Hình lô rỗng".into()))?;
    Ok((pt, p.of("area_m2")))
}

/// Kiểm tra trước khi ghi; trả điểm/diện tích lô nếu cần lấy từ lô.
pub async fn validate_input(c: &Ctx, project_id: &str, input: &PropInput, creating: bool) -> ApiResult<Option<([f64; 2], Option<f64>)>> {
    if let Some([lng, lat]) = input.location {
        if !((-180.0..=180.0).contains(&lng) && (-90.0..=90.0).contains(&lat)) {
            return bad("Vị trí phải là [kinh độ, vĩ độ] WGS84 (toạ độ VN-2000/mét cần chuyển đổi trước)");
        }
    }
    let parcel = match input.str_of("parcel_id") {
        Some(pid) => Some(parcel_info(c, project_id, &pid).await?),
        None => None,
    };
    if creating && input.location.is_none() && parcel.is_none() {
        return bad("Cần chọn vị trí trên bản đồ hoặc gắn sản phẩm với một lô");
    }
    Ok(parcel)
}

/// Cặp (cột, giá trị) sẽ ghi. `only`: chỉ các cột đã đổi.
fn assignments(input: &PropInput, parcel: Option<&([f64; 2], Option<f64>)>, only: Option<&[String]>) -> Vec<(String, P)> {
    let want = |c: &str| only.map(|o| o.iter().any(|x| x == c)).unwrap_or(true);
    let mut out: Vec<(String, P)> = vec![];
    for (k, v) in &input.vals {
        if want(k) {
            out.push((k.to_string(), P::from(v)));
        }
    }
    if let (Some(a), true) = (&input.attributes, want("attributes")) {
        out.push(("attributes".into(), a.to_string().into()));
    }
    if let (Some([lng, lat]), true) = (input.location, want("location")) {
        out.push(("lng".into(), lng.into()));
        out.push(("lat".into(), lat.into()));
    } else if let (Some((pt, _)), true) = (parcel, want("parcel_id")) {
        // Gắn/đổi lô mà không chỉ định vị trí → điểm nằm trong lô
        out.push(("lng".into(), pt[0].into()));
        out.push(("lat".into(), pt[1].into()));
    }
    if let (Some(fp), true) = (&input.footprint, want("footprint")) {
        match fp {
            None => {
                for col in ["footprint", "fp_min_x", "fp_min_y", "fp_max_x", "fp_max_y"] {
                    out.push((col.into(), P::N));
                }
            }
            Some(mp) => {
                let g = Geometry::MultiPolygon(mp.clone());
                let b = geom::bbox_of(&g).unwrap_or([0.0; 4]);
                out.push(("footprint".into(), geom::to_geojson(&g).to_string().into()));
                for (col, v) in ["fp_min_x", "fp_min_y", "fp_max_x", "fp_max_y"].iter().zip(b) {
                    out.push((col.to_string(), v.into()));
                }
            }
        }
    }
    out
}

fn fmt_val(v: &Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::Bool(b) => Some(b.to_string()),
        Value::Number(n) => Some(num(n.as_f64().unwrap_or(0.0)).to_string()),
        Value::String(s) => Some(s.clone()),
        other => Some(other.to_string()),
    }
}

/// Câu lệnh ghi lịch sử cho các trường theo dõi đã đổi.
pub fn history_stmts(id: &str, before: &Value, after: &Map<String, Value>, user: &AuthUser, source: &str, note: Option<&str>) -> Vec<(String, Vec<P>)> {
    let now = now_iso();
    let mut out = vec![];
    for f in TRACKED {
        let Some(a) = after.get(f) else { continue };
        let mut b = before.v(f);
        if f == "price_public" && !b.is_null() {
            b = json!(before.b(f));
        }
        if same(a, &b) {
            continue;
        }
        out.push((
            "INSERT INTO property_history (id, property_id, field, old_value, new_value, source, note, changed_by, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)".into(),
            p![new_id(), id, f, fmt_val(&b), fmt_val(a), source, note, &user.id, &now],
        ));
    }
    out
}

const CODE_PREFIX: [(&str, &str); 10] = [
    ("villa", "BT"), ("townhouse", "LK"), ("apartment", "CH"), ("shophouse", "KI"), ("residential_land", "TC"),
    ("auction_land", "DG"), ("service_land", "DV"), ("other", "SP"), ("land", "DN"), ("office", "VP"),
];

/// Mã tự sinh: <tiền tố theo loại>-<số 4 chữ số> trong dự án (CH-0001...).
pub async fn next_code(c: &Ctx, project_id: &str, property_type: Option<&str>) -> ApiResult<String> {
    let prefix = CODE_PREFIX.iter().find(|(t, _)| Some(*t) == property_type.or(Some("other"))).map(|(_, p)| *p).unwrap_or("SP");
    let rows = query(&c.db, "SELECT code FROM properties WHERE project_id = ? AND code LIKE ?", &p![project_id, format!("{prefix}-%")]).await?;
    let n = rows
        .iter()
        .filter_map(|r| {
            let code = r.s("code");
            let rest = code.get(prefix.len() + 1..)?.to_string();
            (code.starts_with(&format!("{prefix}-")) && !rest.is_empty() && rest.len() <= 9 && rest.chars().all(|c| c.is_ascii_digit()))
                .then(|| rest.parse::<u64>().ok())
                .flatten()
        })
        .max()
        .unwrap_or(0);
    Ok(format!("{prefix}-{:04}", n + 1))
}

/// Câu lệnh tạo sản phẩm Nháp (đã validate). Trả về (id, câu lệnh).
pub fn insert_stmts(project_id: &str, input: &PropInput, parcel: Option<&([f64; 2], Option<f64>)>, user: &AuthUser, source: &str) -> (String, Vec<(String, Vec<P>)>) {
    let id = new_id();
    let now = now_iso();
    let mut a = assignments(input, parcel, None);
    if input.get("area_m2").is_none() {
        if let Some((_, Some(area))) = parcel {
            a.push(("area_m2".into(), (*area).into()));
        }
    }
    let mut cols = vec!["id", "project_id", "created_by", "updated_by", "status", "created_at", "updated_at"].into_iter().map(String::from).collect::<Vec<_>>();
    let mut vals = p![&id, project_id, &user.id, &user.id, "draft", &now, &now];
    for (c, v) in a {
        cols.push(c);
        vals.push(v);
    }
    let mut stmts = vec![(format!("INSERT INTO properties ({}) VALUES ({})", cols.join(", "), placeholders(vals.len())), vals)];
    let mut after = Map::new();
    after.insert("sale_status".into(), input.get("sale_status").cloned().unwrap_or(json!("available")));
    if let Some(p) = input.get("price").filter(|v| !v.is_null()) {
        after.insert("price".into(), p.clone());
    }
    after.insert("status".into(), json!("draft"));
    stmts.extend(history_stmts(&id, &json!({}), &after, user, source, None));
    (id, stmts)
}

/// Câu lệnh cập nhật các cột đã đổi + lịch sử.
pub fn update_stmts(row: &Value, input: &PropInput, parcel: Option<&([f64; 2], Option<f64>)>, changed: &[String], user: &AuthUser, source: &str, note: Option<&str>) -> Vec<(String, Vec<P>)> {
    if changed.is_empty() {
        return vec![];
    }
    let a = assignments(input, parcel, Some(changed));
    let id = row.s("id");
    let mut sets: Vec<String> = a.iter().map(|(c, _)| format!("{c} = ?")).collect();
    let mut params: Vec<P> = a.into_iter().map(|(_, v)| v).collect();
    sets.push("updated_by = ?".into());
    sets.push("updated_at = ?".into());
    params.extend(p![&user.id, now_iso(), &id]);
    let mut stmts = vec![(format!("UPDATE properties SET {} WHERE id = ?", sets.join(", ")), params)];
    let after: Map<String, Value> = input.vals.iter().map(|(k, v)| (k.to_string(), v.clone())).collect();
    stmts.extend(history_stmts(&id, row, &after, user, source, note));
    stmts
}

// ---------------------------------------------------------------- Quản trị: đọc

pub async fn admin_list(c: &mut Ctx, project_id: Option<&str>) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    let mut f = read_filter(c, true, 50, 500)?;
    if let Some(pid) = project_id {
        if !is_uuid(pid) {
            return bad("Validation failed (uuid is expected)");
        }
        f.project_id = Some(pid.to_lowercase());
    }
    let mut params = vec![];
    let mut w = filter_sql(&f, &mut params, false, true);
    if let Some(pid) = &f.project_id {
        c.assert_access(&u, pid).await?;
    } else {
        w.push("p.status <> 'archived'".into());
        match c.scope(&u).await? {
            None => {}
            Some(s) if s.is_empty() => return json_ok(&page(vec![], 0, f.limit, f.offset)),
            Some(s) => {
                w.push(format!("pr.project_id IN ({})", placeholders(s.len())));
                params.extend(s.iter().map(P::from));
            }
        }
    }
    owner_sql(&u, &mut params, &mut w);
    let (rows, total) = paged(c, &w, params, &f, false).await?;
    json_ok(&page(rows.iter().map(to_admin).collect(), total, f.limit, f.offset))
}

async fn history(c: &Ctx, id: &str) -> ApiResult<Vec<Value>> {
    let rows = query(
        &c.db,
        "SELECT h.id, h.field, h.old_value, h.new_value, h.source, h.note, h.changed_by, u.email, h.changed_at
           FROM property_history h LEFT JOIN users u ON u.id = h.changed_by WHERE h.property_id = ? ORDER BY h.changed_at DESC, h.field LIMIT 200",
        &p![id],
    )
    .await?;
    Ok(rows
        .iter()
        .map(|h| json!({ "id": h.s("id"), "field": h.s("field"), "oldValue": h.os("old_value"), "newValue": h.os("new_value"),
                         "source": h.s("source"), "note": h.os("note"), "changedBy": h.os("changed_by"), "changedByEmail": h.os("email"),
                         "changedAt": h.s("changed_at") }))
        .collect())
}

async fn admin_detail(c: &Ctx, r: &Value) -> ApiResult<Value> {
    let id = r.s("id");
    let shape = first(&c.db, "SELECT COALESCE(pr.footprint, pc.geometry) AS shape FROM properties pr LEFT JOIN parcels pc ON pc.id = pr.parcel_id WHERE pr.id = ?", &p![&id])
        .await?
        .map(|s| s.j("shape", Value::Null))
        .unwrap_or(Value::Null);
    let media = query(
        &c.db,
        &format!("SELECT {MEDIA_COLUMNS} FROM property_media m WHERE m.property_id = ? AND m.archived_at IS NULL ORDER BY m.is_cover DESC, m.sort_order, m.created_at"),
        &p![&id],
    )
    .await?;
    let mut v = to_admin(r);
    v["shape"] = shape;
    v["media"] = json!(media.iter().map(to_media).collect::<Vec<_>>());
    v["history"] = json!(history(c, &id).await?);
    Ok(v)
}

pub async fn admin_get(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    let r = load_scoped(c, &u, id).await?;
    json_ok(&admin_detail(c, &r).await?)
}

pub async fn admin_map(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    if !is_uuid(project_id) {
        return bad("Validation failed (uuid is expected)");
    }
    c.assert_access(&u, project_id).await?;
    let b = geom::require_bbox(c.q("bbox"))?;
    const LIMIT: usize = 5000;
    let mut params = p![project_id, b[0], b[2], b[1], b[3]];
    let mut w = vec!["pr.project_id = ?".to_string(), "pr.status <> 'archived'".into(), "pr.lng BETWEEN ? AND ? AND pr.lat BETWEEN ? AND ?".into()];
    owner_sql(&u, &mut params, &mut w);
    params.push((LIMIT + 1).into());
    let rows = query(
        &c.db,
        &format!(
            "SELECT pr.id, pr.code, pr.sale_status, pr.status, pr.lng, pr.lat, COALESCE(pr.footprint, pc.geometry) AS shape
               FROM properties pr LEFT JOIN parcels pc ON pc.id = pr.parcel_id WHERE {} ORDER BY pr.code LIMIT ?",
            w.join(" AND ")
        ),
        &params,
    )
    .await?;
    let mut features = vec![];
    for r in rows.iter().take(LIMIT) {
        let props = json!({ "id": r.s("id"), "code": r.s("code"), "saleStatus": r.s("sale_status"), "status": r.s("status") });
        let mut pt = props.clone();
        pt["kind"] = json!("point");
        features.push(json!({ "type": "Feature", "geometry": { "type": "Point", "coordinates": [r7(r.f("lng")), r7(r.f("lat"))] }, "properties": pt }));
        let shape = r.j("shape", Value::Null);
        if !shape.is_null() {
            let mut sp = props;
            sp["kind"] = json!("shape");
            features.push(json!({ "type": "Feature", "geometry": shape, "properties": sp }));
        }
    }
    json_ok(&json!({ "type": "FeatureCollection", "features": features, "truncated": rows.len() > LIMIT }))
}

// ---------------------------------------------------------------- Quản trị: ghi

pub async fn create(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("property.manage")?;
    if !is_uuid(project_id) {
        return bad("Validation failed (uuid is expected)");
    }
    let b = c.body().await?;
    let mut input = from_body(&b)?;
    c.assert_access(&u, project_id).await?;
    if let Some(d) = deny_reason(&u, None, &[]) {
        return forbidden(d);
    }
    // Mặc định Công khai: sản phẩm chỉ hiện ra ngoài sau khi được công bố.
    if input.get("visibility").is_none() {
        input.set("visibility", json!("public"));
    }
    if input.get("code").is_none() {
        let code = next_code(c, project_id, input.str_of("property_type").as_deref()).await?;
        input.set("code", json!(code));
    }
    let parcel = validate_input(c, project_id, &input, true).await?;
    let (id, mut stmts) = insert_stmts(project_id, &input, parcel.as_ref(), &u, "manual");
    stmts.push(c.audit_stmt(Some(&u.id), "property.create", "project", Some(project_id), json!({ "propertyId": id, "code": input.str_of("code") })));
    batch(&c.db, stmts).await.map_err(map_code_conflict)?;
    json_status(&to_admin(&load_row(c, &id).await?), 201)
}

pub fn map_code_conflict(e: ApiError) -> ApiError {
    match e {
        ApiError::Conflict(_) => ApiError::Conflict("Mã sản phẩm đã tồn tại trong dự án".into()),
        other => other,
    }
}

pub async fn update(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    let b = c.body().await?;
    let input = from_body(&b)?;
    let note = match b.get("note") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.chars().count() <= 500 => Some(s.clone()),
        _ => return bad("note tối đa 500 ký tự"),
    };
    let row = load_scoped(c, &u, id).await?;
    let changed = changed_columns(&row, &input);
    if let Some(d) = deny_reason(&u, Some(&row.s("status")), &changed) {
        return if row.s("status") == "archived" { conflict(d) } else { forbidden(d) };
    }
    if changed.is_empty() {
        return json_ok(&to_admin(&row));
    }
    let parcel = validate_input(c, &row.s("project_id"), &input, false).await?;
    let mut stmts = update_stmts(&row, &input, parcel.as_ref(), &changed, &u, "manual", note.as_deref());
    // Kinh doanh sửa nội dung tin đang công bố → tạm ẩn, chờ Super Admin / Admin duyệt lại (đổi trạng thái bán thì không)
    let resubmit = needs_review(&u, &row.s("status")) && changed.iter().any(|c| c != "sale_status");
    if resubmit {
        stmts.extend(transition_stmts(&row, "submit", &u, "manual", Some("Sửa khi đang công bố – chờ duyệt lại")));
    }
    let mut detail = json!({ "propertyId": id, "code": row.s("code"), "fields": changed, "resubmitted": resubmit });
    if let Some(n) = &note {
        detail["note"] = json!(n);
    }
    stmts.push(c.audit_stmt(Some(&u.id), "property.update", "project", Some(&row.s("project_id")), detail));
    batch(&c.db, stmts).await.map_err(map_code_conflict)?;
    json_ok(&to_admin(&load_row(c, id).await?))
}

fn transition_deny(user: &AuthUser, s: &str, action: &str) -> Option<String> {
    let manage = has_permission(&user.role, "property.manage");
    let publish = has_permission(&user.role, "property.publish");
    let r = |m: &str| Some(m.to_string());
    match action {
        "submit" if !manage => r("Không có quyền gửi duyệt"),
        "submit" => (s != "draft").then(|| "Chỉ gửi duyệt được sản phẩm đang ở trạng thái Nháp".into()),
        "publish" if !publish => r("Không có quyền công bố"),
        "publish" => match s {
            "draft" | "review" => None,
            "published" => r("Sản phẩm đã công bố"),
            _ => r("Sản phẩm đã lưu trữ"),
        },
        "unpublish" if !publish => r("Không có quyền gỡ công bố"),
        "unpublish" => (s != "published").then(|| "Sản phẩm chưa công bố".into()),
        "archive" if s == "archived" => r("Sản phẩm đã lưu trữ"),
        "archive" => (!(if s == "published" { publish } else { manage || publish })).then(|| "Không có quyền lưu trữ sản phẩm này".into()),
        "restore" if !publish => r("Không có quyền khôi phục"),
        "restore" => (s != "archived").then(|| "Sản phẩm chưa bị lưu trữ".into()),
        _ => r("Thao tác không hợp lệ"),
    }
}

fn transition_stmts(row: &Value, action: &str, user: &AuthUser, source: &str, note: Option<&str>) -> Vec<(String, Vec<P>)> {
    let to = match action {
        "submit" => "review",
        "publish" => "published",
        "archive" => "archived",
        _ => "draft",
    };
    let now = now_iso();
    let mut stmts = vec![(
        "UPDATE properties SET status = ?, updated_by = ?, updated_at = ?,
           published_at = CASE WHEN ? = 'published' THEN ? ELSE published_at END,
           published_by = CASE WHEN ? = 'published' THEN ? ELSE published_by END WHERE id = ?"
            .to_string(),
        p![to, &user.id, &now, to, &now, to, &user.id, row.s("id")],
    )];
    let mut after = Map::new();
    after.insert("status".into(), json!(to));
    stmts.extend(history_stmts(&row.s("id"), row, &after, user, source, note));
    stmts
}

pub async fn transition(c: &mut Ctx, id: &str, action: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    let row = load_scoped(c, &u, id).await?;
    if let Some(d) = transition_deny(&u, &row.s("status"), action) {
        return if d.starts_with("Không có quyền") { forbidden(d) } else { conflict(d) };
    }
    let mut stmts = transition_stmts(&row, action, &u, "manual", None);
    stmts.push(c.audit_stmt(
        Some(&u.id),
        &format!("property.{action}"),
        "project",
        Some(&row.s("project_id")),
        json!({ "propertyId": id, "code": row.s("code"), "from": row.s("status") }),
    ));
    batch(&c.db, stmts).await?;
    if action == "publish" {
        ensure_slugs(c, &[row.s("id")]).await?;
    }
    json_ok(&to_admin(&load_row(c, id).await?))
}

/// Xoá hẳn một sản phẩm (DELETE /admin/properties/:id): quản trị xoá mọi tin, người đăng xoá tin của mình (delete_deny).
pub async fn delete(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    let row = load_scoped(c, &u, id).await?;
    if let Some(d) = delete_deny(&u, row.os("created_by").as_deref()) {
        return forbidden(d);
    }
    delete_rows(c, &u, &[&row], "manual").await?;
    json_ok(&json!({ "ok": true, "code": row.s("code") }))
}

/**
 * Xoá hẳn các sản phẩm: lịch sử, ảnh/tài liệu (cả file trên R2), gỡ liên kết mô hình 3D / ảnh 360 (giữ lại các mục đó),
 * rồi xoá dòng sản phẩm. Nhật ký ghi mã, tiêu đề, giá, trạng thái từng sản phẩm để tra cứu sau này.
 */
async fn delete_rows(c: &Ctx, u: &AuthUser, rows: &[&Value], source: &str) -> ApiResult<()> {
    let ids: Vec<String> = rows.iter().map(|r| r.s("id")).collect();
    let mut media: Vec<Value> = vec![];
    let mut stmts = vec![];
    for chunk in ids.chunks(90) {
        let ph = placeholders(chunk.len());
        let params: Vec<P> = chunk.iter().map(P::from).collect();
        media.extend(query(&c.db, &format!("SELECT id, project_id FROM property_media WHERE property_id IN ({ph})"), &params).await?);
        for sql in [
            format!("DELETE FROM property_history WHERE property_id IN ({ph})"),
            format!("DELETE FROM property_media WHERE property_id IN ({ph})"),
            format!("UPDATE models_3d SET property_id = NULL WHERE property_id IN ({ph})"),
            format!("UPDATE panoramas SET property_id = NULL WHERE property_id IN ({ph})"),
            format!("DELETE FROM properties WHERE id IN ({ph})"),
        ] {
            stmts.push((sql, params.clone()));
        }
    }
    let mut by_project: std::collections::BTreeMap<String, Vec<Value>> = Default::default();
    for r in rows {
        by_project.entry(r.s("project_id")).or_default().push(json!({
            "id": r.s("id"), "code": r.s("code"), "title": r.os("title"), "status": r.s("status"),
            "saleStatus": r.os("sale_status"), "price": r.get("price").cloned().unwrap_or(Value::Null),
        }));
    }
    for (project_id, items) in by_project {
        let detail = json!({ "source": source, "count": items.len(), "items": items.into_iter().take(200).collect::<Vec<_>>() });
        stmts.push(c.audit_stmt(Some(&u.id), "property.delete", "project", Some(&project_id), detail));
    }
    batch(&c.db, stmts).await?;
    // File ảnh/tài liệu trên R2: xoá sau khi dữ liệu đã xoá (lỗi ở đây chỉ để lại file mồ côi, không ảnh hưởng dữ liệu)
    for m in media {
        let _ = storage::delete_prefix(&c.bucket, &format!("projects/{}/media/{}/", m.s("project_id"), m.s("id"))).await;
    }
    Ok(())
}

/// Thao tác hàng loạt: áp dụng cho dòng hợp lệ, trả danh sách bị bỏ qua kèm lý do.
pub async fn bulk(c: &mut Ctx, project_id: &str) -> ApiResult<Response> {
    let u = c.require("project.read")?;
    if !is_uuid(project_id) {
        return bad("Validation failed (uuid is expected)");
    }
    let b = c.body().await?;
    let ids: Vec<String> = match b.get("ids") {
        Some(Value::Array(a)) if !a.is_empty() && a.len() <= 1000 => {
            let mut out = vec![];
            for x in a {
                let Some(s) = x.as_str().filter(|s| is_uuid(s)) else { return bad("ids phải là mảng uuid") };
                out.push(s.to_lowercase());
            }
            out
        }
        _ => return bad("ids phải là mảng 1–1000 uuid"),
    };
    let action = b.get("action").and_then(Value::as_str).unwrap_or("");
    if !["submit", "publish", "unpublish", "archive", "restore", "saleStatus", "delete"].contains(&action) {
        return bad("action không hợp lệ");
    }
    let sale_status = b.get("saleStatus").and_then(Value::as_str);
    if let Some(s) = sale_status {
        if !SALE_STATUSES.contains(&s) {
            return bad("saleStatus không hợp lệ");
        }
    }
    if action == "saleStatus" && sale_status.is_none() {
        return bad("Thiếu saleStatus");
    }
    let note = b.get("note").and_then(Value::as_str).map(|s| s.chars().take(500).collect::<String>());
    c.assert_access(&u, project_id).await?;

    let mut rows: Vec<Value> = vec![];
    for chunk in ids.chunks(90) {
        let mut params = p![project_id];
        params.extend(chunk.iter().map(P::from));
        rows.extend(query(&c.db, &format!("SELECT {} FROM {FROM} WHERE pr.project_id = ? AND pr.id IN ({})", columns(false), placeholders(chunk.len())), &params).await?);
    }
    rows.retain(|r| can_see(&u, r.os("created_by").as_deref()));
    rows.sort_by_key(|r| r.s("code"));
    let mut skipped: Vec<Value> = ids
        .iter()
        .filter(|id| !rows.iter().any(|r| r.s("id") == **id))
        .map(|id| json!({ "id": id, "code": null, "reason": "Không thuộc dự án này" }))
        .collect();
    let mut stmts = vec![];
    let mut codes = vec![];
    for r in &rows {
        let reason = if action == "saleStatus" {
            if Some(r.s("sale_status").as_str()) == sale_status {
                Some("Đã ở trạng thái này".to_string())
            } else {
                deny_reason(&u, Some(&r.s("status")), &["sale_status".into()])
            }
        } else if action == "delete" {
            delete_deny(&u, r.os("created_by").as_deref())
        } else {
            transition_deny(&u, &r.s("status"), action)
        };
        if let Some(reason) = reason {
            skipped.push(json!({ "id": r.s("id"), "code": r.s("code"), "reason": reason }));
            continue;
        }
        if action == "delete" {
            // gom lại, xoá một lượt sau vòng lặp
        } else if action == "saleStatus" {
            let mut input = PropInput::default();
            input.set("sale_status", json!(sale_status));
            stmts.extend(update_stmts(r, &input, None, &["sale_status".into()], &u, "bulk", note.as_deref()));
        } else {
            stmts.extend(transition_stmts(r, action, &u, "bulk", note.as_deref()));
        }
        codes.push(r.s("code"));
    }
    if action == "delete" {
        let gone: Vec<&Value> = rows.iter().filter(|r| !skipped.iter().any(|s| s["id"] == json!(r.s("id")))).collect();
        if !gone.is_empty() {
            delete_rows(c, &u, &gone, "bulk").await?;
        }
        return json_ok(&json!({ "done": gone.len(), "skipped": skipped }));
    }
    if !codes.is_empty() {
        stmts.push(c.audit_stmt(
            Some(&u.id),
            "property.bulk",
            "project",
            Some(project_id),
            json!({ "op": action, "saleStatus": sale_status, "count": codes.len(), "codes": codes.iter().take(50).collect::<Vec<_>>() }),
        ));
        batch(&c.db, stmts).await?;
        if action == "publish" {
            let done: Vec<String> = rows.iter().map(|r| r.s("id")).filter(|i| !skipped.iter().any(|s| s["id"] == json!(i))).collect();
            ensure_slugs(c, &done).await?;
        }
    }
    json_ok(&json!({ "done": codes.len(), "skipped": skipped }))
}
