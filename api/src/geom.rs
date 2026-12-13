//! Hình học thay cho PostGIS: đọc/ghi GeoJSON, khung bao, đơn giản hoá, cắt theo vùng, diện tích, khoảng cách.
use geo::{
    BooleanOps, BoundingRect, Buffer, Contains, Coord, GeodesicArea, Geometry, GeometryCollection, Intersects, LineString,
    MultiLineString, MultiPoint, MultiPolygon, Point, Polygon, Rect, Simplify,
};
use serde_json::{json, Value};

use crate::core::{bad, ApiResult};

pub type BBox = [f64; 4];

/// Đọc bbox "minLng,minLat,maxLng,maxLat". Trả None nếu không hợp lệ.
pub fn parse_bbox(input: Option<&str>) -> Option<BBox> {
    let parts: Vec<f64> = input?.split(',').map(|s| s.trim().parse::<f64>()).collect::<Result<_, _>>().ok()?;
    if parts.len() != 4 || parts.iter().any(|n| !n.is_finite()) {
        return None;
    }
    let [a, b, c, d] = [parts[0], parts[1], parts[2], parts[3]];
    if a < -180.0 || c > 180.0 || b < -90.0 || d > 90.0 || a >= c || b >= d {
        return None;
    }
    Some([a, b, c, d])
}

pub fn require_bbox(input: Option<&str>) -> ApiResult<BBox> {
    match parse_bbox(input) {
        Some(b) => Ok(b),
        None => bad("Tham số bbox phải có dạng minLng,minLat,maxLng,maxLat (WGS84)"),
    }
}

pub fn optional_bbox(input: Option<&str>) -> ApiResult<Option<BBox>> {
    match input {
        None | Some("") => Ok(None),
        some => require_bbox(some).map(Some),
    }
}

/// Sai số đơn giản hoá (độ) theo zoom: khoảng 1 pixel màn hình.
pub fn tolerance_for(zoom: Option<&str>) -> f64 {
    let z = zoom.and_then(|s| s.parse::<f64>().ok()).filter(|z| z.is_finite()).unwrap_or(22.0).clamp(0.0, 22.0);
    360.0 / (256.0 * 2f64.powf(z))
}

// ---------------------------------------------------------------- GeoJSON <-> geo

fn coord(v: &Value) -> Option<Coord<f64>> {
    let a = v.as_array()?;
    let x = a.first()?.as_f64()?;
    let y = a.get(1)?.as_f64()?;
    (x.is_finite() && y.is_finite()).then_some(Coord { x, y })
}

fn line(v: &Value) -> Option<LineString<f64>> {
    Some(LineString(v.as_array()?.iter().map(coord).collect::<Option<Vec<_>>>()?))
}

fn polygon(v: &Value) -> Option<Polygon<f64>> {
    let rings: Vec<LineString<f64>> = v.as_array()?.iter().map(line).collect::<Option<_>>()?;
    let mut it = rings.into_iter();
    let ext = it.next()?;
    Some(Polygon::new(ext, it.collect()))
}

/// GeoJSON geometry → geo::Geometry. None nếu sai cấu trúc.
pub fn from_geojson(v: &Value) -> Option<Geometry<f64>> {
    let t = v.get("type")?.as_str()?;
    if t == "GeometryCollection" {
        let gs = v.get("geometries")?.as_array()?.iter().map(from_geojson).collect::<Option<Vec<_>>>()?;
        return Some(Geometry::GeometryCollection(GeometryCollection(gs)));
    }
    let c = v.get("coordinates")?;
    Some(match t {
        "Point" => Geometry::Point(Point(coord(c)?)),
        "MultiPoint" => Geometry::MultiPoint(MultiPoint(c.as_array()?.iter().map(|p| coord(p).map(Point)).collect::<Option<_>>()?)),
        "LineString" => Geometry::LineString(line(c)?),
        "MultiLineString" => Geometry::MultiLineString(MultiLineString(c.as_array()?.iter().map(line).collect::<Option<_>>()?)),
        "Polygon" => Geometry::Polygon(polygon(c)?),
        "MultiPolygon" => Geometry::MultiPolygon(MultiPolygon(c.as_array()?.iter().map(polygon).collect::<Option<_>>()?)),
        _ => return None,
    })
}

fn rd(v: f64) -> Value {
    json!((v * 1e7).round() / 1e7)
}
fn c2j(c: &Coord<f64>) -> Value {
    json!([rd(c.x), rd(c.y)])
}
fn ls2j(l: &LineString<f64>) -> Value {
    Value::Array(l.0.iter().map(c2j).collect())
}
fn poly2j(p: &Polygon<f64>) -> Value {
    let mut rings = vec![ls2j(p.exterior())];
    rings.extend(p.interiors().iter().map(ls2j));
    Value::Array(rings)
}

/// geo::Geometry → GeoJSON (7 chữ số thập phân, như ST_AsGeoJSON(g, 7)).
pub fn to_geojson(g: &Geometry<f64>) -> Value {
    match g {
        Geometry::Point(p) => json!({ "type": "Point", "coordinates": c2j(&p.0) }),
        Geometry::MultiPoint(m) => json!({ "type": "MultiPoint", "coordinates": m.0.iter().map(|p| c2j(&p.0)).collect::<Vec<_>>() }),
        Geometry::LineString(l) => json!({ "type": "LineString", "coordinates": ls2j(l) }),
        Geometry::MultiLineString(m) => json!({ "type": "MultiLineString", "coordinates": m.0.iter().map(ls2j).collect::<Vec<_>>() }),
        Geometry::Polygon(p) => json!({ "type": "Polygon", "coordinates": poly2j(p) }),
        Geometry::MultiPolygon(m) => json!({ "type": "MultiPolygon", "coordinates": m.0.iter().map(poly2j).collect::<Vec<_>>() }),
        Geometry::GeometryCollection(c) => json!({ "type": "GeometryCollection", "geometries": c.0.iter().map(to_geojson).collect::<Vec<_>>() }),
        Geometry::Line(l) => json!({ "type": "LineString", "coordinates": [c2j(&l.start), c2j(&l.end)] }),
        Geometry::Rect(r) => to_geojson(&Geometry::Polygon(r.to_polygon())),
        Geometry::Triangle(t) => to_geojson(&Geometry::Polygon(t.to_polygon())),
    }
}

pub fn bbox_of(g: &Geometry<f64>) -> Option<BBox> {
    let r: Rect<f64> = g.bounding_rect()?;
    Some([r.min().x, r.min().y, r.max().x, r.max().y])
}

pub fn geom_type(g: &Geometry<f64>) -> &'static str {
    match g {
        Geometry::Point(_) => "Point",
        Geometry::MultiPoint(_) => "MultiPoint",
        Geometry::LineString(_) | Geometry::Line(_) => "LineString",
        Geometry::MultiLineString(_) => "MultiLineString",
        Geometry::Polygon(_) | Geometry::Rect(_) | Geometry::Triangle(_) => "Polygon",
        Geometry::MultiPolygon(_) => "MultiPolygon",
        Geometry::GeometryCollection(_) => "GeometryCollection",
    }
}

/// Kiểm tra hình hợp lệ ở mức cần thiết (thay ST_IsValid): toạ độ WGS84, vòng khép kín đủ điểm, đường ≥ 2 điểm.
pub fn validity_error(g: &Geometry<f64>) -> Option<String> {
    fn ring_ok(l: &LineString<f64>) -> bool {
        l.0.len() >= 4 && l.0.first() == l.0.last()
    }
    fn coords_ok(g: &Geometry<f64>) -> bool {
        use geo::CoordsIter;
        g.coords_iter().all(|c| c.x.abs() <= 180.0 && c.y.abs() <= 90.0)
    }
    if !coords_ok(g) {
        return Some("Toạ độ nằm ngoài phạm vi WGS84 (kinh độ ±180, vĩ độ ±90)".into());
    }
    let poly_ok = |p: &Polygon<f64>| ring_ok(p.exterior()) && p.interiors().iter().all(ring_ok);
    let ok = match g {
        Geometry::LineString(l) => l.0.len() >= 2,
        Geometry::MultiLineString(m) => !m.0.is_empty() && m.0.iter().all(|l| l.0.len() >= 2),
        Geometry::Polygon(p) => poly_ok(p),
        Geometry::MultiPolygon(m) => !m.0.is_empty() && m.0.iter().all(poly_ok),
        Geometry::MultiPoint(m) => !m.0.is_empty(),
        Geometry::GeometryCollection(c) => c.0.iter().all(|g| validity_error(g).is_none()),
        _ => true,
    };
    (!ok).then(|| "Hình học không hợp lệ (vòng phải khép kín, ≥ 4 điểm; đường ≥ 2 điểm)".into())
}

/// Polygon / MultiPolygon → MultiPolygon (giống ST_Multi). Loại khác → None.
pub fn to_multipolygon(g: Geometry<f64>) -> Option<MultiPolygon<f64>> {
    match g {
        Geometry::Polygon(p) => Some(MultiPolygon(vec![p])),
        Geometry::MultiPolygon(m) => Some(m),
        Geometry::GeometryCollection(c) => {
            let mut out = vec![];
            for g in c.0 {
                out.extend(to_multipolygon(g)?.0);
            }
            (!out.is_empty()).then(|| MultiPolygon(out))
        }
        _ => None,
    }
}

pub fn simplify(g: &Geometry<f64>, tol: f64) -> Geometry<f64> {
    if tol <= 0.0 {
        return g.clone();
    }
    match g {
        Geometry::LineString(l) => {
            let s = l.simplify(tol);
            if s.0.len() >= 2 { Geometry::LineString(s) } else { g.clone() }
        }
        Geometry::MultiLineString(m) => Geometry::MultiLineString(m.simplify(tol)),
        Geometry::Polygon(p) => {
            let s = p.simplify(tol);
            if s.exterior().0.len() >= 4 { Geometry::Polygon(s) } else { g.clone() }
        }
        Geometry::MultiPolygon(m) => {
            let s = m.simplify(tol);
            if s.0.iter().all(|p| p.exterior().0.len() >= 4) { Geometry::MultiPolygon(s) } else { g.clone() }
        }
        Geometry::GeometryCollection(c) => Geometry::GeometryCollection(GeometryCollection(c.0.iter().map(|g| simplify(g, tol)).collect())),
        _ => g.clone(),
    }
}

// ---------------------------------------------------------------- Mét <-> độ (phép chiếu cục bộ)

const M_PER_DEG: f64 = 111_320.0;

/// Nới vùng (lon/lat) thêm `meters` mét – thay ST_Buffer(geography). Chiếu cục bộ quanh tâm vùng.
pub fn buffer_meters(mp: &MultiPolygon<f64>, meters: f64) -> MultiPolygon<f64> {
    if meters <= 0.0 {
        return mp.clone();
    }
    let Some(r) = mp.bounding_rect() else { return mp.clone() };
    let lat0 = ((r.min().y + r.max().y) / 2.0).to_radians();
    let kx = M_PER_DEG * lat0.cos().max(0.01);
    let ky = M_PER_DEG;
    use geo::MapCoords;
    let projected = mp.map_coords(|c| Coord { x: c.x * kx, y: c.y * ky });
    projected.buffer(meters).map_coords(|c| Coord { x: c.x / kx, y: c.y / ky })
}

/// Cắt hình theo vùng hiển thị (giữ nguyên loại hình: điểm/đường/vùng). None = nằm ngoài hoàn toàn.
pub fn clip(g: &Geometry<f64>, area: &MultiPolygon<f64>) -> Option<Geometry<f64>> {
    match g {
        Geometry::Point(p) => area.contains(p).then(|| g.clone()),
        Geometry::MultiPoint(m) => {
            let pts: Vec<Point<f64>> = m.0.iter().filter(|p| area.intersects(*p)).cloned().collect();
            (!pts.is_empty()).then(|| Geometry::MultiPoint(MultiPoint(pts)))
        }
        Geometry::LineString(l) => {
            let out = area.clip(&MultiLineString(vec![l.clone()]), false);
            if out.0.is_empty() { None } else if out.0.len() == 1 { Some(Geometry::LineString(out.0.into_iter().next().unwrap())) } else { Some(Geometry::MultiLineString(out)) }
        }
        Geometry::MultiLineString(m) => {
            let out = area.clip(m, false);
            (!out.0.is_empty()).then(|| Geometry::MultiLineString(out))
        }
        Geometry::Polygon(p) => {
            let out = area.intersection(&MultiPolygon(vec![p.clone()]));
            if out.0.is_empty() { None } else if out.0.len() == 1 { Some(Geometry::Polygon(out.0.into_iter().next().unwrap())) } else { Some(Geometry::MultiPolygon(out)) }
        }
        Geometry::MultiPolygon(m) => {
            let out = area.intersection(m);
            (!out.0.is_empty()).then(|| Geometry::MultiPolygon(out))
        }
        Geometry::GeometryCollection(c) => {
            let gs: Vec<_> = c.0.iter().filter_map(|g| clip(g, area)).collect();
            (!gs.is_empty()).then(|| Geometry::GeometryCollection(GeometryCollection(gs)))
        }
        other => Some(other.clone()),
    }
}

/// Hình nằm trọn trong vùng (ST_CoveredBy) – kiểm tra nhanh bằng khung bao trước.
pub fn covered_by(g: &Geometry<f64>, area: &MultiPolygon<f64>) -> bool {
    area.contains(g)
}

pub fn intersects_area(g: &Geometry<f64>, area: &MultiPolygon<f64>) -> bool {
    area.intersects(g)
}

/// Diện tích trên mặt cầu (m²) – thay ST_Area(geography).
pub fn area_m2(g: &Geometry<f64>) -> f64 {
    match g {
        Geometry::Polygon(p) => p.geodesic_area_unsigned(),
        Geometry::MultiPolygon(m) => m.geodesic_area_unsigned(),
        Geometry::GeometryCollection(c) => c.0.iter().map(area_m2).sum(),
        _ => 0.0,
    }
}

/// Khoảng cách (m) giữa hai điểm [lng, lat] (haversine).
pub fn distance_m(a: [f64; 2], b: [f64; 2]) -> f64 {
    const R: f64 = 6_371_008.8;
    let d_lat = (b[1] - a[1]).to_radians();
    let d_lng = (b[0] - a[0]).to_radians();
    let h = (d_lat / 2.0).sin().powi(2) + a[1].to_radians().cos() * b[1].to_radians().cos() * (d_lng / 2.0).sin().powi(2);
    2.0 * R * h.sqrt().min(1.0).asin()
}

/// Khung bao gần đúng quanh điểm theo bán kính (m) – dùng lọc thô bằng chỉ mục.
pub fn expand_point(lng: f64, lat: f64, meters: f64) -> BBox {
    let dy = meters / M_PER_DEG;
    let dx = meters / M_PER_DEG / lat.to_radians().cos().max(0.1);
    [lng - dx, lat - dy, lng + dx, lat + dy]
}

pub fn contains_point(area: &MultiPolygon<f64>, lng: f64, lat: f64) -> bool {
    area.contains(&Point::new(lng, lat))
}

/// Tâm khung bao (thay ST_PointOnSurface đơn giản cho vị trí mặc định).
pub fn interior_point(g: &Geometry<f64>) -> Option<[f64; 2]> {
    use geo::InteriorPoint;
    g.interior_point().map(|p| [p.x(), p.y()])
}

/// Chuỗi GeoJSON → (Geometry, bbox). Lỗi → 400 với thông báo.
pub fn parse_geometry(v: &Value) -> ApiResult<(Geometry<f64>, BBox)> {
    let Some(g) = from_geojson(v) else { return bad("Hình học GeoJSON không hợp lệ") };
    if let Some(e) = validity_error(&g) {
        return bad(e);
    }
    let Some(b) = bbox_of(&g) else { return bad("Hình học rỗng") };
    Ok((g, b))
}

/// Mã băm ngắn của ranh giới (khoá vùng hiển thị cho tile ảnh).
pub fn boundary_hash(geojson: &str) -> String {
    crate::auth::sha256_hex(geojson.as_bytes())[..12].to_string()
}
