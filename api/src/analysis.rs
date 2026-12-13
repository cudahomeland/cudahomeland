//! Phân tích vị trí trên dữ liệu CÔNG KHAI: vùng bán kính quanh một điểm, so sánh dự án.
use serde_json::{json, Value};
use worker::Response;

use crate::core::*;
use crate::geom::{self, distance_m};
use crate::p;

const MAX_RADIUS: f64 = 20_000.0;
const DEFAULT_RADII: [f64; 4] = [500.0, 1000.0, 3000.0, 5000.0];

/// Trung tâm các đô thị lớn – mốc để so sánh vị trí (toạ độ gần đúng).
const CITY_CENTERS: [(&str, [f64; 2]); 13] = [
    ("Trung tâm Hà Nội (Hồ Hoàn Kiếm)", [105.8524, 21.0288]),
    ("Trung tâm TP. Hồ Chí Minh (Chợ Bến Thành)", [106.6981, 10.7725]),
    ("Trung tâm Đà Nẵng (Cầu Rồng)", [108.2272, 16.0612]),
    ("Trung tâm Hải Phòng (Nhà hát Lớn)", [106.6823, 20.8584]),
    ("Trung tâm Cần Thơ (Bến Ninh Kiều)", [105.7880, 10.0339]),
    ("Trung tâm Nha Trang (Tháp Trầm Hương)", [109.1967, 12.2388]),
    ("Trung tâm Huế (Cầu Trường Tiền)", [107.5873, 16.4690]),
    ("Trung tâm Hạ Long (Quảng trường 30/10)", [107.0784, 20.9523]),
    ("Trung tâm Vũng Tàu (Bãi Trước)", [107.0740, 10.3458]),
    ("Trung tâm Quy Nhơn (Quảng trường Nguyễn Tất Thành)", [109.2237, 13.7726]),
    ("Trung tâm Đà Lạt (Hồ Xuân Hương)", [108.4419, 11.9420]),
    ("Trung tâm Biên Hoà", [106.8209, 10.9475]),
    ("Trung tâm Thủ Dầu Một", [106.6519, 10.9804]),
];

fn nearest_city(p: [f64; 2]) -> Option<(&'static str, f64)> {
    CITY_CENTERS.iter().map(|(n, l)| (*n, distance_m(p, *l))).filter(|(_, d)| *d <= 80_000.0).min_by(|a, b| a.1.total_cmp(&b.1))
}

/// Thống kê giá chào bán: sản phẩm bán, có công khai giá, có diện tích.
struct Stats {
    properties: i64,
    available: i64,
    min: Option<f64>,
    max: Option<f64>,
    ppm2_sum: f64,
    ppm2_n: f64,
}

impl Stats {
    fn new() -> Self {
        Stats { properties: 0, available: 0, min: None, max: None, ppm2_sum: 0.0, ppm2_n: 0.0 }
    }
    fn add(&mut self, r: &Value) {
        self.properties += 1;
        if r.s("sale_status") == "available" {
            self.available += 1;
        }
        let price = if r.b("price_public") { r.of("price") } else { None };
        if r.s("transaction_type") == "sale" {
            if let Some(p) = price {
                self.min = Some(self.min.map_or(p, |m| m.min(p)));
                self.max = Some(self.max.map_or(p, |m| m.max(p)));
                if let Some(a) = r.of("area_m2").filter(|a| *a > 0.0) {
                    self.ppm2_sum += p / a;
                    self.ppm2_n += 1.0;
                }
            }
        }
    }
    fn avg(&self) -> Value {
        if self.ppm2_n > 0.0 { json!((self.ppm2_sum / self.ppm2_n).round() as i64) } else { Value::Null }
    }
    fn rd(v: Option<f64>) -> Value {
        v.map(|x| json!(x.round() as i64)).unwrap_or(Value::Null)
    }
}

const PROP_SQL: &str = "SELECT pr.lng, pr.lat, pr.sale_status, pr.transaction_type, pr.price, pr.price_public, pr.area_m2
  FROM properties pr JOIN projects p ON p.id = pr.project_id
 WHERE pr.status = 'published' AND pr.visibility = 'public' AND p.status = 'published' AND p.visibility = 'public'";

pub async fn radius(c: &mut Ctx) -> ApiResult<Response> {
    let (Some(lng), Some(lat)) = (c.q("lng"), c.q("lat")) else { return bad("Thiếu toạ độ lng, lat") };
    let (lng, lat) = (lng.parse::<f64>().unwrap_or(f64::NAN), lat.parse::<f64>().unwrap_or(f64::NAN));
    if !lng.is_finite() || !lat.is_finite() || lng.abs() > 180.0 || lat.abs() > 85.0 {
        return bad("Toạ độ không hợp lệ");
    }
    let radii: Vec<f64> = match c.q("radii") {
        Some(s) => s.split(',').map(|x| x.trim().parse::<f64>().unwrap_or(f64::NAN)).collect(),
        None => DEFAULT_RADII.to_vec(),
    };
    if radii.is_empty() || radii.len() > 6 || radii.iter().any(|r| !r.is_finite() || *r < 50.0 || *r > MAX_RADIUS) {
        return bad(format!("Bán kính phải từ 50 m đến {} km (tối đa 6 vùng)", MAX_RADIUS / 1000.0));
    }
    let mut sorted: Vec<f64> = radii.iter().map(|r| r.round()).collect();
    sorted.sort_by(f64::total_cmp);
    sorted.dedup();
    let max_r = *sorted.last().unwrap();
    let b = geom::expand_point(lng, lat, max_r);
    let center = [lng, lat];

    let props = query(&c.db, &format!("{PROP_SQL} AND pr.lng BETWEEN ? AND ? AND pr.lat BETWEEN ? AND ?"), &p![b[0], b[2], b[1], b[3]]).await?;
    let projects = query(
        &c.db,
        "SELECT p.id, p.code, p.name, p.lng, p.lat FROM projects p
          WHERE p.visibility = 'public' AND p.status = 'published' AND p.lng BETWEEN ? AND ? AND p.lat BETWEEN ? AND ?",
        &p![b[0], b[2], b[1], b[3]],
    )
    .await?;
    let prop_d: Vec<(f64, &Value)> = props.iter().map(|r| (distance_m(center, [r.f("lng"), r.f("lat")]), r)).collect();
    let mut proj_d: Vec<(f64, &Value)> = projects.iter().map(|r| (distance_m(center, [r.f("lng"), r.f("lat")]), r)).collect();

    let zones: Vec<Value> = sorted
        .iter()
        .map(|&radius| {
            let mut s = Stats::new();
            for (d, r) in &prop_d {
                if *d <= radius {
                    s.add(r);
                }
            }
            json!({
                "radiusM": radius as i64, "projects": proj_d.iter().filter(|(d, _)| *d <= radius).count(),
                "properties": s.properties, "available": s.available, "minPrice": Stats::rd(s.min), "maxPrice": Stats::rd(s.max),
                "avgPricePerM2": s.avg(),
            })
        })
        .collect();
    proj_d.retain(|(d, _)| *d <= max_r);
    proj_d.sort_by(|a, b| a.0.total_cmp(&b.0));
    let nearby: Vec<Value> = proj_d
        .iter()
        .take(30)
        .map(|(d, r)| json!({ "id": r.s("id"), "code": r.s("code"), "name": r.s("name"), "distanceM": d.round() as i64 }))
        .collect();
    json_ok(&json!({ "center": [lng, lat], "zones": zones, "nearbyProjects": nearby }))
}

pub async fn compare(c: &mut Ctx) -> ApiResult<Response> {
    let mut ids: Vec<String> = vec![];
    for x in c.q("ids").unwrap_or("").split(',') {
        let x = x.trim().to_lowercase();
        if !x.is_empty() && !ids.contains(&x) {
            ids.push(x);
        }
    }
    if ids.len() < 2 || ids.len() > 4 {
        return bad("Chọn từ 2 đến 4 dự án để so sánh");
    }
    if ids.iter().any(|x| !is_uuid(x)) {
        return bad("Mã dự án không hợp lệ");
    }
    let params: Vec<P> = ids.iter().map(P::from).collect();
    let rows = query(
        &c.db,
        &format!(
            "SELECT id, code, name, province, project_type, lng, lat, boundary_geojson FROM projects p
              WHERE p.id IN ({}) AND p.visibility = 'public' AND p.status = 'published'",
            placeholders(ids.len())
        ),
        &params,
    )
    .await?;
    if rows.len() != ids.len() {
        return not_found("Có dự án không tồn tại hoặc chưa công khai");
    }
    let props = query(
        &c.db,
        &format!(
            "SELECT pr.project_id, pr.sale_status, pr.transaction_type, pr.price, pr.price_public, pr.area_m2 FROM properties pr
              WHERE pr.project_id IN ({}) AND pr.status = 'published' AND pr.visibility = 'public'",
            placeholders(ids.len())
        ),
        &params,
    )
    .await?;
    let all_public = query(&c.db, "SELECT id, lng, lat FROM projects WHERE visibility = 'public' AND status = 'published' AND lng IS NOT NULL", &[]).await?;

    let mut out = vec![];
    for id in &ids {
        let r = rows.iter().find(|r| &r.s("id") == id).unwrap();
        let loc = match (r.of("lng"), r.of("lat")) {
            (Some(x), Some(y)) => Some([x, y]),
            _ => None,
        };
        let mut s = Stats::new();
        for pr in props.iter().filter(|p| &p.s("project_id") == id) {
            s.add(pr);
        }
        let area_ha = r
            .os("boundary_geojson")
            .and_then(|g| serde_json::from_str::<Value>(&g).ok())
            .and_then(|v| geom::from_geojson(&v))
            .map(|g| (geom::area_m2(&g) / 10_000.0 * 100.0).round() / 100.0);
        let near3 = loc
            .map(|l| all_public.iter().filter(|q| &q.s("id") != id && distance_m(l, [q.f("lng"), q.f("lat")]) <= 3000.0).count())
            .unwrap_or(0);
        let landmark = loc.and_then(nearest_city).map(|(n, d)| json!({ "name": n, "distanceM": d.round() as i64 }));
        out.push(json!({
            "id": id, "code": r.s("code"), "name": r.s("name"), "province": r.os("province"), "projectType": r.os("project_type"),
            "location": loc, "areaHa": area_ha, "properties": s.properties, "available": s.available,
            "minPrice": Stats::rd(s.min), "maxPrice": Stats::rd(s.max), "avgPricePerM2": s.avg(),
            "projectsWithin3km": near3, "landmark": landmark,
        }));
    }
    let mut distances = vec![];
    for i in 0..out.len() {
        for j in i + 1..out.len() {
            if let (Some(a), Some(b)) = (out[i]["location"].as_array(), out[j]["location"].as_array()) {
                let d = distance_m([a[0].as_f64().unwrap(), a[1].as_f64().unwrap()], [b[0].as_f64().unwrap(), b[1].as_f64().unwrap()]);
                distances.push(json!({ "a": out[i]["id"], "b": out[j]["id"], "distanceM": d.round() as i64 }));
            }
        }
    }
    json_ok(&json!({ "projects": out, "distances": distances }))
}
