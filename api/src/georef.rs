//! Căn chỉnh (georeference) bản vẽ CAD/ảnh bằng điểm khống chế – bản Rust của map-core/georef.ts.
//!
//! Mô hình: toạ độ nguồn → "mặt phẳng nguồn" → phép biến đổi (affine/đồng dạng) → EPSG:3857 → WGS84.
//! Thay proj4: chiếu ngang Mercator (Krüger, chính xác dưới mm) + Helmert 7 tham số (VN-2000 → WGS84).
use serde_json::{json, Value};
use worker::Response;

use crate::admin_layers::insert_feature_stmts;
use crate::core::*;
use crate::files::{is_raster, load_scoped as load_file, sibling_key, to_map_file};
use crate::geom;
use crate::p;
use crate::properties::VISIBILITIES;

pub type XY = [f64; 2];
pub type Affine = [f64; 6];

const R: f64 = 6378137.0;
const MAX_LAT: f64 = 85.05112878;
const MAX_POINTS: usize = 100;
const MAX_PUBLISH_FEATURES: usize = 150_000;
pub const VN2000_TOWGS84: [f64; 7] = [-191.90441429, -39.30318279, -111.45032835, -0.00928836, 0.01975479, -0.00427372, 0.252906278];

pub fn lnglat_to_merc(p: XY) -> XY {
    let la = p[1].clamp(-MAX_LAT, MAX_LAT);
    [R * p[0].to_radians(), R * (std::f64::consts::FRAC_PI_4 + la.to_radians() / 2.0).tan().ln()]
}

pub fn merc_to_lnglat(p: XY) -> XY {
    [(p[0] / R).to_degrees(), (2.0 * (p[1] / R).exp().atan() - std::f64::consts::FRAC_PI_2).to_degrees()]
}

// ================================================================ Hệ toạ độ

#[derive(Clone, Debug)]
pub enum SourceCrs {
    Local,
    Epsg { code: u32, unit_scale: Option<f64> },
    Vn2000 { lon0: f64, zone: u8, towgs84: Option<[f64; 7]>, swap_xy: bool, unit_scale: Option<f64> },
}

impl SourceCrs {
    pub fn to_json(&self) -> Value {
        match self {
            SourceCrs::Local => json!({ "kind": "local" }),
            SourceCrs::Epsg { code, unit_scale } => {
                let mut v = json!({ "kind": "epsg", "code": code });
                if let Some(s) = unit_scale {
                    v["unitScale"] = json!(s);
                }
                v
            }
            SourceCrs::Vn2000 { lon0, zone, towgs84, swap_xy, unit_scale } => {
                let mut v = json!({ "kind": "vn2000", "lon0": lon0, "zone": zone });
                if let Some(t) = towgs84 {
                    v["towgs84"] = json!(t);
                }
                if *swap_xy {
                    v["swapXY"] = json!(true);
                }
                if let Some(s) = unit_scale {
                    v["unitScale"] = json!(s);
                }
                v
            }
        }
    }
}

fn as_num(v: Option<&Value>) -> Option<f64> {
    match v? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

/// Kiểm tra hệ toạ độ nguồn. Không tự đoán tham số VN-2000: kinh tuyến trục và múi chiếu bắt buộc.
pub fn validate_source_crs(raw: &Value) -> Result<SourceCrs, Vec<String>> {
    let mut errors = vec![];
    let Some(o) = raw.as_object() else { return Err(vec!["Thiếu hệ toạ độ nguồn".into()]) };
    let unit_scale = match o.get("unitScale") {
        None => None,
        Some(v) => match as_num(Some(v)) {
            Some(s) if s > 0.0 && s <= 1000.0 => Some(s),
            _ => {
                errors.push("Hệ số đơn vị phải > 0 (VD: 0.001 nếu bản vẽ tính bằng mm)".into());
                None
            }
        },
    };
    let out = match o.get("kind").and_then(Value::as_str) {
        Some("local") => SourceCrs::Local,
        Some("epsg") => {
            let code = as_num(o.get("code")).unwrap_or(0.0);
            if ![4326.0, 3857.0, 32648.0, 32649.0].contains(&code) {
                errors.push("Mã EPSG chưa hỗ trợ (chỉ 4326, 3857, 32648, 32649)".into());
            }
            SourceCrs::Epsg { code: code as u32, unit_scale }
        }
        Some("vn2000") => {
            let lon0 = as_num(o.get("lon0")).unwrap_or(f64::NAN);
            let zone = as_num(o.get("zone")).unwrap_or(0.0);
            if !(102.0..=110.0).contains(&lon0) {
                errors.push("Kinh tuyến trục VN-2000 phải khai báo rõ, trong khoảng 102°–110°".into());
            }
            if zone != 3.0 && zone != 6.0 {
                errors.push("Múi chiếu VN-2000 phải là 3° hoặc 6°".into());
            }
            let towgs84 = match o.get("towgs84") {
                None => None,
                Some(t) => {
                    let v: Option<Vec<f64>> = t.as_array().filter(|a| a.len() == 7).and_then(|a| a.iter().map(|x| as_num(Some(x)).filter(|n| n.is_finite())).collect());
                    match v {
                        Some(v) => Some([v[0], v[1], v[2], v[3], v[4], v[5], v[6]]),
                        None => {
                            errors.push("Bộ tham số towgs84 phải gồm 7 số".into());
                            None
                        }
                    }
                }
            };
            SourceCrs::Vn2000 { lon0, zone: zone as u8, towgs84, swap_xy: o.get("swapXY") == Some(&json!(true)), unit_scale }
        }
        _ => return Err(vec!["Loại hệ toạ độ không hợp lệ".into()]),
    };
    if errors.is_empty() { Ok(out) } else { Err(errors) }
}

fn read_crs(v: &Value) -> SourceCrs {
    validate_source_crs(v).unwrap_or(SourceCrs::Local)
}

// ---- Chiếu ngang Mercator (Krüger, n⁴) trên ellipsoid WGS84: (E, N) → (kinh độ, vĩ độ)
const WGS84_A: f64 = 6378137.0;
const WGS84_F: f64 = 1.0 / 298.257223563;

fn tmerc_inverse(e: f64, n_: f64, lon0: f64, k0: f64, x0: f64) -> XY {
    let n = WGS84_F / (2.0 - WGS84_F);
    let (n2, n3, n4) = (n * n, n * n * n, n * n * n * n);
    let a = WGS84_A / (1.0 + n) * (1.0 + n2 / 4.0 + n4 / 64.0);
    let beta = [
        n / 2.0 - 2.0 * n2 / 3.0 + 37.0 * n3 / 96.0 - n4 / 360.0,
        n2 / 48.0 + n3 / 15.0 - 437.0 * n4 / 1440.0,
        17.0 * n3 / 480.0 - 37.0 * n4 / 840.0,
        4397.0 * n4 / 161280.0,
    ];
    let delta = [
        2.0 * n - 2.0 * n2 / 3.0 - 2.0 * n3 + 116.0 * n4 / 45.0,
        7.0 * n2 / 3.0 - 8.0 * n3 / 5.0 - 227.0 * n4 / 45.0,
        56.0 * n3 / 15.0 - 136.0 * n4 / 35.0,
        4279.0 * n4 / 630.0,
    ];
    let xi0 = n_ / (k0 * a);
    let eta0 = (e - x0) / (k0 * a);
    let (mut xi, mut eta) = (xi0, eta0);
    for (j, b) in beta.iter().enumerate() {
        let k = 2.0 * (j as f64 + 1.0);
        xi -= b * (k * xi0).sin() * (k * eta0).cosh();
        eta -= b * (k * xi0).cos() * (k * eta0).sinh();
    }
    let chi = (xi.sin() / eta.cosh()).asin();
    let mut phi = chi;
    for (j, d) in delta.iter().enumerate() {
        phi += d * (2.0 * (j as f64 + 1.0) * chi).sin();
    }
    let lam = lon0.to_radians() + eta.sinh().atan2(xi.cos());
    [lam.to_degrees(), phi.to_degrees()]
}

/// Dịch chuyển datum Helmert 7 tham số (quy ước vector vị trí như proj4 towgs84), cả hai ellipsoid WGS84.
fn helmert_to_wgs84(p: XY, t: &[f64; 7]) -> XY {
    let e2 = WGS84_F * (2.0 - WGS84_F);
    let (lam, phi) = (p[0].to_radians(), p[1].to_radians());
    let nn = WGS84_A / (1.0 - e2 * phi.sin().powi(2)).sqrt();
    let (x, y, z) = (nn * phi.cos() * lam.cos(), nn * phi.cos() * lam.sin(), nn * (1.0 - e2) * phi.sin());
    let sec = std::f64::consts::PI / (180.0 * 3600.0);
    let (rx, ry, rz, m) = (t[3] * sec, t[4] * sec, t[5] * sec, 1.0 + t[6] / 1e6);
    let x2 = m * (x - rz * y + ry * z) + t[0];
    let y2 = m * (rz * x + y - rx * z) + t[1];
    let z2 = m * (-ry * x + rx * y + z) + t[2];
    // Địa tâm → trắc địa (lặp)
    let pr = (x2 * x2 + y2 * y2).sqrt();
    let lam2 = y2.atan2(x2);
    let mut phi2 = z2.atan2(pr * (1.0 - e2));
    for _ in 0..8 {
        let n2 = WGS84_A / (1.0 - e2 * phi2.sin().powi(2)).sqrt();
        let h = pr / phi2.cos() - n2;
        phi2 = z2.atan2(pr * (1.0 - e2 * n2 / (n2 + h)));
    }
    [lam2.to_degrees(), phi2.to_degrees()]
}

/// Toạ độ nguồn → mặt phẳng nguồn.
pub fn plane_project(crs: &SourceCrs, image: bool, p: XY) -> XY {
    match crs {
        SourceCrs::Local => if image { [p[0], -p[1]] } else { p },
        SourceCrs::Epsg { code: 4326, .. } => lnglat_to_merc(p),
        SourceCrs::Epsg { code: 3857, unit_scale } => {
            let s = unit_scale.unwrap_or(1.0);
            [p[0] * s, p[1] * s]
        }
        SourceCrs::Epsg { code, unit_scale } => {
            let s = unit_scale.unwrap_or(1.0);
            let zone = if *code == 32648 { 48.0 } else { 49.0 };
            lnglat_to_merc(tmerc_inverse(p[0] * s, p[1] * s, zone * 6.0 - 183.0, 0.9996, 500000.0))
        }
        SourceCrs::Vn2000 { lon0, zone, towgs84, swap_xy, unit_scale } => {
            let s = unit_scale.unwrap_or(1.0);
            let (e, n) = if *swap_xy { (p[1] * s, p[0] * s) } else { (p[0] * s, p[1] * s) };
            let k0 = if *zone == 3 { 0.9999 } else { 0.9996 };
            let ll = tmerc_inverse(e, n, *lon0, k0, 500000.0);
            lnglat_to_merc(helmert_to_wgs84(ll, towgs84.as_ref().unwrap_or(&VN2000_TOWGS84)))
        }
    }
}

// ================================================================ Phép biến đổi

fn min_points(t: &str) -> usize {
    match t {
        "similarity" => 2,
        "affine" => 3,
        _ => 0,
    }
}

pub fn apply_affine(t: &Affine, p: XY) -> XY {
    [t[0] * p[0] + t[1] * p[1] + t[2], t[3] * p[0] + t[4] * p[1] + t[5]]
}

/// Bình phương tối thiểu. None nếu suy biến (điểm trùng nhau / thẳng hàng).
pub fn fit_transform(t: &str, src: &[XY], dst: &[XY]) -> Option<Affine> {
    if t == "none" {
        return Some([1.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
    }
    let n = src.len();
    if n < min_points(t) || n == 0 {
        return None;
    }
    let nf = n as f64;
    let mx = src.iter().map(|p| p[0]).sum::<f64>() / nf;
    let my = src.iter().map(|p| p[1]).sum::<f64>() / nf;
    let gx = dst.iter().map(|p| p[0]).sum::<f64>() / nf;
    let gy = dst.iter().map(|p| p[1]).sum::<f64>() / nf;
    let (mut sxx, mut syy, mut sxy, mut sx_x, mut sy_x, mut sx_y, mut sy_y) = (0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
    for i in 0..n {
        let (x, y, xx, yy) = (src[i][0] - mx, src[i][1] - my, dst[i][0] - gx, dst[i][1] - gy);
        sxx += x * x;
        syy += y * y;
        sxy += x * y;
        sx_x += x * xx;
        sy_x += y * xx;
        sx_y += x * yy;
        sy_y += y * yy;
    }
    if t == "similarity" {
        let d = sxx + syy;
        if d <= 1e-12 {
            return None;
        }
        let a = (sx_x + sy_y) / d;
        let b = (sx_y - sy_x) / d;
        return Some([a, -b, gx - a * mx + b * my, b, a, gy - b * mx - a * my]);
    }
    let det = sxx * syy - sxy * sxy;
    if det.abs() <= 1e-9 * (sxx * syy).max(1e-12) {
        return None;
    }
    let a = (sx_x * syy - sy_x * sxy) / det;
    let b = (sy_x * sxx - sx_x * sxy) / det;
    let d2 = (sx_y * syy - sy_y * sxy) / det;
    let e = (sy_y * sxx - sx_y * sxy) / det;
    Some([a, b, gx - a * mx - b * my, d2, e, gy - d2 * mx - e * my])
}

fn hull_area(pts: &[XY]) -> f64 {
    if pts.len() < 3 {
        return 0.0;
    }
    let mut p = pts.to_vec();
    p.sort_by(|a, b| a[0].partial_cmp(&b[0]).unwrap().then(a[1].partial_cmp(&b[1]).unwrap()));
    let cross = |o: XY, a: XY, b: XY| (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    let mut lower: Vec<XY> = vec![];
    for q in &p {
        while lower.len() >= 2 && cross(lower[lower.len() - 2], lower[lower.len() - 1], *q) <= 0.0 {
            lower.pop();
        }
        lower.push(*q);
    }
    let mut upper: Vec<XY> = vec![];
    for q in p.iter().rev() {
        while upper.len() >= 2 && cross(upper[upper.len() - 2], upper[upper.len() - 1], *q) <= 0.0 {
            upper.pop();
        }
        upper.push(*q);
    }
    lower.pop();
    upper.pop();
    let h: Vec<XY> = lower.into_iter().chain(upper).collect();
    let mut s = 0.0;
    for i in 0..h.len() {
        let (a, b) = (h[i], h[(i + 1) % h.len()]);
        s += a[0] * b[1] - b[0] * a[1];
    }
    s.abs() / 2.0
}

fn spread_ratio(pts: &[XY]) -> f64 {
    let n = pts.len() as f64;
    let mx = pts.iter().map(|p| p[0]).sum::<f64>() / n;
    let my = pts.iter().map(|p| p[1]).sum::<f64>() / n;
    let (mut a, mut b, mut c) = (0.0, 0.0, 0.0);
    for p in pts {
        a += (p[0] - mx).powi(2);
        b += (p[0] - mx) * (p[1] - my);
        c += (p[1] - my).powi(2);
    }
    let (tr, det) = (a + c, a * c - b * b);
    let disc = (tr * tr / 4.0 - det).max(0.0).sqrt();
    let (l1, l2) = (tr / 2.0 + disc, tr / 2.0 - disc);
    if l1 <= 0.0 { 0.0 } else { (l2.max(0.0) / l1).sqrt() }
}

fn rd(v: f64, d: i32) -> f64 {
    let k = 10f64.powi(d);
    (v * k).round() / k
}

#[derive(Clone)]
pub struct ControlPoint {
    pub id: String,
    pub src: XY,
    pub dst: XY,
    pub enabled: bool,
}

fn read_points(v: &Value) -> Vec<ControlPoint> {
    v.as_array()
        .map(|a| {
            a.iter()
                .filter_map(|p| {
                    let pair = |k: &str| -> Option<XY> {
                        let a = p.get(k)?.as_array()?;
                        Some([a.first()?.as_f64()?, a.get(1)?.as_f64()?])
                    };
                    Some(ControlPoint { id: p.get("id")?.as_str()?.to_string(), src: pair("src")?, dst: pair("dst")?, enabled: p.get("enabled") != Some(&json!(false)) })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn points_json(pts: &[ControlPoint]) -> Value {
    json!(pts.iter().map(|p| json!({ "id": p.id, "src": p.src, "dst": p.dst, "enabled": p.enabled })).collect::<Vec<_>>())
}

/// Tính phép biến đổi, sai số từng điểm, sai số tổng hợp và cảnh báo (giống map-core computeGeoref).
pub fn compute(points: &[ControlPoint], t: &str, crs: &SourceCrs, image: bool, extent: Option<[f64; 4]>, tolerance: Option<f64>) -> (Value, Option<Affine>) {
    let mut errors: Vec<String> = vec![];
    let mut warnings: Vec<String> = vec![];
    let fail = |errors: Vec<String>| (json!({ "ok": false, "params": null, "residuals": [], "rmseM": null, "errors": errors, "warnings": [] }), None);
    if matches!(crs, SourceCrs::Local) && t == "none" {
        return fail(vec!["Toạ độ cục bộ không có hệ quy chiếu – cần chọn phép biến đổi affine hoặc đồng dạng".into()]);
    }
    if image && !matches!(crs, SourceCrs::Local) {
        return fail(vec!["Ảnh JPG/PNG dùng toạ độ pixel – hệ toạ độ nguồn phải là \"cục bộ\"".into()]);
    }
    let pts: Vec<&ControlPoint> = points.iter().filter(|p| p.enabled).collect();
    for p in &pts {
        let ok = p.src.iter().chain(p.dst.iter()).all(|v| v.is_finite()) && p.dst[0].abs() <= 180.0 && p.dst[1].abs() <= 85.0;
        if !ok {
            return fail(vec![format!("Điểm {}: toạ độ không hợp lệ", p.id)]);
        }
    }
    let min = min_points(t);
    if pts.len() < min {
        return fail(vec![format!("Cần ít nhất {min} điểm khống chế đang bật (hiện có {})", pts.len())]);
    }
    let plane: Vec<XY> = pts.iter().map(|p| plane_project(crs, image, p.src)).collect();
    if !plane.iter().all(|q| q[0].is_finite() && q[1].is_finite()) {
        return fail(vec!["Không đổi được toạ độ nguồn theo hệ đã chọn – kiểm tra lại hệ toạ độ/đơn vị".into()]);
    }
    let dst: Vec<XY> = pts.iter().map(|p| lnglat_to_merc(p.dst)).collect();
    let Some(params) = fit_transform(t, &plane, &dst) else {
        return fail(vec!["Không tính được phép biến đổi: các điểm trùng nhau hoặc thẳng hàng".into()]);
    };
    let mut residuals: Vec<Value> = pts
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let q = apply_affine(&params, plane[i]);
            let k = p.dst[1].to_radians().cos();
            let (dx, dy) = ((q[0] - dst[i][0]) * k, (q[1] - dst[i][1]) * k);
            json!({ "id": p.id, "dx": rd(dx, 3), "dy": rd(dy, 3), "m": rd(dx.hypot(dy), 3), "outlier": false })
        })
        .collect();
    let rmse = (!residuals.is_empty()).then(|| (residuals.iter().map(|r| r["m"].as_f64().unwrap().powi(2)).sum::<f64>() / residuals.len() as f64).sqrt());
    let redundancy = pts.len() as i64 - min as i64;
    if t != "none" {
        if redundancy == 0 {
            warnings.push(format!("Chỉ có đúng {min} điểm – không có điểm dư nên sai số luôn bằng 0 và không kiểm chứng được. Nên dùng từ {} điểm.", min + 2));
        } else if redundancy == 1 {
            warnings.push(format!("Nên dùng từ {} điểm để phát hiện điểm sai.", min + 2));
        }
    } else if pts.is_empty() {
        warnings.push("Chưa có điểm kiểm tra – nên đặt vài điểm đã biết để kiểm chứng hệ toạ độ.".into());
    }
    if rmse.is_some() && redundancy >= 2 && t != "none" {
        // Kiểm tra chéo bỏ-một-điểm: lộ ra điểm sai bị "che" bởi phép biến đổi đã kéo lệch theo nó
        let loo: Vec<f64> = (0..pts.len())
            .map(|i| {
                let ps: Vec<XY> = plane.iter().enumerate().filter(|(j, _)| *j != i).map(|(_, p)| *p).collect();
                let ds: Vec<XY> = dst.iter().enumerate().filter(|(j, _)| *j != i).map(|(_, p)| *p).collect();
                match fit_transform(t, &ps, &ds) {
                    None => 0.0,
                    Some(tt) => {
                        let q = apply_affine(&tt, plane[i]);
                        (q[0] - dst[i][0]).hypot(q[1] - dst[i][1]) * pts[i].dst[1].to_radians().cos()
                    }
                }
            })
            .collect();
        let mut sorted = loo.clone();
        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let med = sorted[(sorted.len() - 1) / 2];
        let mut bad = vec![];
        for (i, m) in loo.iter().enumerate() {
            if *m > 3.0 * med && *m > 1.0 {
                residuals[i]["outlier"] = json!(true);
                bad.push(pts[i].id.clone());
            }
        }
        if !bad.is_empty() {
            warnings.push(format!("Điểm có sai số lớn bất thường: {} – kiểm tra lại vị trí hoặc tạm tắt điểm.", bad.join(", ")));
        }
    }
    if pts.len() >= 3 {
        let src: Vec<XY> = pts.iter().map(|p| p.src).collect();
        if spread_ratio(&src) < 0.1 {
            warnings.push("Các điểm gần như thẳng hàng – hướng vuông góc không được kiểm soát.".into());
        }
        if let Some(ex) = extent.filter(|e| e[2] > e[0] && e[3] > e[1]) {
            let cover = hull_area(&src) / ((ex[2] - ex[0]) * (ex[3] - ex[1]));
            if cover < 0.15 {
                warnings.push(format!("Các điểm chỉ bao phủ khoảng {}% bản vẽ – vùng ngoài sẽ kém chính xác. Nên rải điểm ra các góc.", (cover * 100.0).round()));
            }
        }
    } else if t != "none" && pts.len() == 2 {
        warnings.push("Phép đồng dạng với 2 điểm không kiểm soát được biến dạng.".into());
    }
    if let (Some(tol), Some(r)) = (tolerance, rmse) {
        if r > tol {
            warnings.push(format!("Sai số tổng hợp {} m vượt ngưỡng {tol} m đã đặt.", rd(r, 2)));
        }
    }
    let mut out = json!({ "ok": true, "params": params, "residuals": residuals, "rmseM": rmse.map(|r| rd(r, 3)), "errors": errors.drain(..).collect::<Vec<String>>() });
    if t != "none" {
        let [a, b, _, d, e, _] = params;
        let lat_mid = pts.iter().map(|p| p.dst[1]).sum::<f64>() / pts.len() as f64;
        let k = lat_mid.to_radians().cos();
        let (sx, sy) = (a.hypot(d), b.hypot(e));
        let det = a * e - b * d;
        let aniso = rd((sx / sy - 1.0).abs() * 100.0, 2);
        let cos_ang = (a * b + d * e) / (sx * sy);
        let shear = rd((90.0 - cos_ang.clamp(-1.0, 1.0).acos().to_degrees()).abs(), 2);
        out["scale"] = json!(rd(det.abs().sqrt() * k, 6));
        out["rotationDeg"] = json!(rd(d.atan2(a).to_degrees(), 2));
        out["anisotropyPct"] = json!(aniso);
        out["shearDeg"] = json!(shear);
        if det < 0.0 {
            warnings.push("Phép biến đổi làm lật bản vẽ (đối xứng gương) – có thể đã chọn nhầm cặp điểm.".into());
        }
        if t == "affine" && (aniso > 5.0 || shear > 2.0) {
            warnings.push(format!("Biến dạng lớn: lệch tỉ lệ X/Y {aniso}%, góc xiên {shear}° – kiểm tra điểm hoặc thử phép đồng dạng."));
        }
    }
    out["warnings"] = json!(warnings);
    (out, Some(params))
}

pub fn source_to_lnglat(params: &Affine, crs: &SourceCrs, image: bool, p: XY) -> XY {
    merc_to_lnglat(apply_affine(params, plane_project(crs, image, p)))
}

fn r8(v: f64) -> f64 {
    (v * 1e8).round() / 1e8
}

/// 4 góc ảnh [TL, TR, BR, BL] theo [kinh độ, vĩ độ].
pub fn image_corners(params: &Affine, w: f64, h: f64) -> Vec<XY> {
    [[0.0, 0.0], [w, 0.0], [w, h], [0.0, h]]
        .iter()
        .map(|c| {
            let ll = source_to_lnglat(params, &SourceCrs::Local, true, *c);
            [r8(ll[0]), r8(ll[1])]
        })
        .collect()
}

/// Áp phép đổi toạ độ lên hình học GeoJSON (bản sao).
fn transform_geometry(g: &Value, f: &dyn Fn(XY) -> XY) -> Option<Value> {
    fn map(c: &Value, depth: u8, f: &dyn Fn(XY) -> XY) -> Option<Value> {
        if depth == 0 {
            let a = c.as_array()?;
            let ll = f([a.first()?.as_f64()?, a.get(1)?.as_f64()?]);
            return Some(json!([r8(ll[0]), r8(ll[1])]));
        }
        Some(Value::Array(c.as_array()?.iter().map(|x| map(x, depth - 1, f)).collect::<Option<Vec<_>>>()?))
    }
    let t = g.get("type")?.as_str()?;
    if t == "GeometryCollection" {
        let gs = g.get("geometries")?.as_array()?.iter().map(|x| transform_geometry(x, f)).collect::<Option<Vec<_>>>()?;
        return Some(json!({ "type": t, "geometries": gs }));
    }
    let depth = match t {
        "Point" => 0,
        "MultiPoint" | "LineString" => 1,
        "MultiLineString" | "Polygon" => 2,
        "MultiPolygon" => 3,
        _ => return None,
    };
    Some(json!({ "type": t, "coordinates": map(g.get("coordinates")?, depth, f)? }))
}

// ================================================================ Phiên căn chỉnh

const JOB_SELECT: &str = "SELECT j.*, cu.email AS created_by_email, ru.email AS reviewed_by_email
  FROM georeference_jobs j LEFT JOIN users cu ON cu.id = j.created_by LEFT JOIN users ru ON ru.id = j.reviewed_by";

fn extent_of(file: &Value) -> Option<[f64; 4]> {
    let m = file.j("metadata", json!({}));
    if is_raster(&file.s("file_type")) {
        let (w, h) = (m["width"].as_f64()?, m["height"].as_f64()?);
        Some([0.0, 0.0, w, h])
    } else {
        let e = m["extent"].as_array()?;
        Some([e.first()?.as_f64()?, e.get(1)?.as_f64()?, e.get(2)?.as_f64()?, e.get(3)?.as_f64()?])
    }
}

fn compute_job(job: &Value, file: &Value) -> (Value, Option<Affine>) {
    let opts = job.j("options", json!({}));
    compute(
        &read_points(&job.j("control_points", json!([]))),
        &job.s("transform_type"),
        &read_crs(&job.j("source_crs", json!({ "kind": "local" }))),
        is_raster(&file.s("file_type")),
        extent_of(file),
        opts["toleranceM"].as_f64(),
    )
}

fn view(job: &Value, file: &Value) -> Value {
    let (result, _) = compute_job(job, file);
    json!({
        "id": job.s("id"), "fileId": job.s("file_id"), "projectId": job.s("project_id"), "version": job.i("version"), "status": job.s("status"),
        "sourceCrs": job.j("source_crs", json!({ "kind": "local" })), "targetCrs": job.s("target_crs"), "transformType": job.s("transform_type"),
        "controlPoints": job.j("control_points", json!([])), "result": result, "options": job.j("options", json!({})),
        "reviewNote": job.os("review_note"), "layerId": job.os("layer_id"), "createdBy": job.os("created_by"), "createdByEmail": job.os("created_by_email"),
        "submittedAt": job.os("submitted_at"), "reviewedBy": job.os("reviewed_by"), "reviewedByEmail": job.os("reviewed_by_email"),
        "reviewedAt": job.os("reviewed_at"), "createdAt": job.s("created_at"), "updatedAt": job.s("updated_at"),
    })
}

async fn load_row(c: &Ctx, id: &str) -> ApiResult<Value> {
    if !is_uuid(id) {
        return not_found("Không tìm thấy phiên căn chỉnh");
    }
    first(&c.db, &format!("{JOB_SELECT} WHERE j.id = ?"), &p![id]).await?.ok_or_else(|| ApiError::NotFound("Không tìm thấy phiên căn chỉnh".into()))
}

async fn load_scoped(c: &Ctx, id: &str) -> ApiResult<(Value, Value)> {
    let job = load_row(c, id).await?;
    let file = load_file(c, &job.s("file_id")).await.map_err(|_| ApiError::NotFound("Không tìm thấy phiên căn chỉnh".into()))?;
    Ok((job, file))
}

/// Câu lệnh lưu trạng thái + kết quả tính toán (để tra cứu/kiểm toán về sau).
fn save_stmt(id: &str, crs: &Value, t: &str, points: &Value, options: &Value, file: &Value) -> ((String, Vec<P>), Value) {
    let job = json!({ "control_points": points.to_string(), "transform_type": t, "source_crs": crs.to_string(), "options": options.to_string() });
    let (r, params) = compute_job(&job, file);
    let mut warnings: Vec<Value> = r["errors"].as_array().cloned().unwrap_or_default();
    warnings.extend(r["warnings"].as_array().cloned().unwrap_or_default());
    (
        (
            "UPDATE georeference_jobs SET source_crs = ?, transform_type = ?, control_points = ?, options = ?, transform = ?, residuals = ?, rmse_m = ?,
               warnings = ?, updated_at = ? WHERE id = ?"
                .into(),
            p![crs.to_string(), t, points.to_string(), options.to_string(), params.map(|p| json!(p).to_string()), r["residuals"].to_string(),
               r["rmseM"].as_f64(), json!(warnings).to_string(), now_iso(), id],
        ),
        r,
    )
}

fn assert_draft(job: &Value) -> ApiResult<()> {
    if job.s("status") != "draft" {
        return conflict("Chỉ sửa được phiên căn chỉnh ở trạng thái Nháp");
    }
    Ok(())
}

pub async fn list_for_file(c: &mut Ctx, file_id: &str) -> ApiResult<Response> {
    c.require("project.read")?;
    let file = load_file(c, file_id).await?;
    let rows = query(&c.db, &format!("{JOB_SELECT} WHERE j.file_id = ? ORDER BY j.version DESC"), &p![file_id]).await?;
    json_ok(&rows.iter().map(|r| view(r, &file)).collect::<Vec<_>>())
}

pub async fn get(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    c.require("project.read")?;
    let (job, file) = load_scoped(c, id).await?;
    json_ok(&json!({ "job": view(&job, &file), "file": to_map_file(&file) }))
}

fn plain(v: Option<&Value>, max: usize) -> Result<Option<String>, ()> {
    match v {
        None => Ok(None),
        Some(Value::String(s)) if s.chars().count() <= max && !s.contains(['<', '>']) => Ok(Some(s.trim().to_string())),
        _ => Err(()),
    }
}

fn is_hex(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit())
}

/// Tuỳ chọn công bố (whitelist khoá).
fn clean_options(raw: &Value, layer_names: Option<Vec<String>>) -> ApiResult<serde_json::Map<String, Value>> {
    let Some(o) = raw.as_object() else { return bad("options phải là object") };
    let mut out = serde_json::Map::new();
    match plain(o.get("layerTitle"), 255) {
        Ok(None) => {}
        Ok(Some(t)) if !t.is_empty() => {
            out.insert("layerTitle".into(), json!(t));
        }
        _ => return bad("Tên lớp không hợp lệ (≤ 255 ký tự, không chứa < >)"),
    }
    if let Some(v) = o.get("visibility") {
        if !v.as_str().map(|s| VISIBILITIES.contains(&s)).unwrap_or(false) {
            return bad("Hiển thị không hợp lệ");
        }
        out.insert("visibility".into(), v.clone());
    }
    if let Some(v) = o.get("color") {
        let Some(s) = v.as_str().filter(|s| is_hex(s)) else { return bad("Màu phải có dạng #rrggbb") };
        out.insert("color".into(), json!(s.to_lowercase()));
    }
    if let Some(v) = o.get("opacity") {
        let Some(n) = as_num(Some(v)).filter(|n| (0.0..=1.0).contains(n)) else { return bad("Độ trong suốt phải 0–1") };
        out.insert("opacity".into(), json!(n));
    }
    if let Some(v) = o.get("toleranceM").filter(|v| !v.is_null()) {
        let Some(n) = as_num(Some(v)).filter(|n| *n > 0.0 && *n <= 1000.0) else { return bad("Ngưỡng sai số phải trong khoảng 0–1000 m") };
        out.insert("toleranceM".into(), json!(n));
    }
    if let Some(v) = o.get("cadLayers") {
        let Some(list) = v.as_array().and_then(|a| a.iter().map(|x| x.as_str().map(String::from)).collect::<Option<Vec<_>>>()) else {
            return bad("cadLayers phải là danh sách tên layer");
        };
        if let Some(names) = &layer_names {
            let unknown: Vec<&String> = list.iter().filter(|x| !names.contains(x)).take(5).collect();
            if !unknown.is_empty() {
                return bad(format!("Layer CAD không tồn tại: {}", unknown.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")));
            }
        }
        let mut uniq: Vec<String> = vec![];
        for s in list {
            if !uniq.contains(&s) {
                uniq.push(s);
            }
        }
        out.insert("cadLayers".into(), json!(uniq));
    }
    Ok(out)
}

fn clean_points(raw: &Value, file: &Value) -> ApiResult<Vec<ControlPoint>> {
    let Some(arr) = raw.as_array() else { return bad("points phải là mảng") };
    if arr.len() > MAX_POINTS {
        return bad(format!("Tối đa {MAX_POINTS} điểm khống chế"));
    }
    let m = file.j("metadata", json!({}));
    let (w, h) = (m["width"].as_f64(), m["height"].as_f64());
    let mut ids: Vec<String> = vec![];
    let mut out = vec![];
    for (i, p) in arr.iter().enumerate() {
        let id = match p.get("id") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Number(n)) => n.to_string(),
            _ => String::new(),
        };
        if !(1..=12).contains(&id.len()) || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') || ids.contains(&id) {
            return bad(format!("Điểm #{}: mã điểm không hợp lệ hoặc bị trùng", i + 1));
        }
        ids.push(id.clone());
        let pair = |k: &str| -> Option<XY> {
            let a = p.get(k)?.as_array().filter(|a| a.len() == 2)?;
            let (x, y) = (a[0].as_f64()?, a[1].as_f64()?);
            (x.is_finite() && y.is_finite()).then_some([x, y])
        };
        let (Some(src), Some(dst)) = (pair("src"), pair("dst")) else { return bad(format!("Điểm {id}: thiếu toạ độ nguồn hoặc toạ độ bản đồ")) };
        if dst[0].abs() > 180.0 || dst[1].abs() > 85.0 {
            return bad(format!("Điểm {id}: toạ độ bản đồ ngoài phạm vi"));
        }
        if let (Some(w), Some(h)) = (w, h) {
            if src[0] < -1.0 || src[1] < -1.0 || src[0] > w + 1.0 || src[1] > h + 1.0 {
                return bad(format!("Điểm {id}: nằm ngoài ảnh"));
            }
        }
        out.push(ControlPoint { id, src, dst, enabled: p.get("enabled") != Some(&json!(false)) });
    }
    Ok(out)
}

fn check_transform(v: Option<&Value>) -> ApiResult<Option<String>> {
    match v {
        None => Ok(None),
        Some(Value::String(s)) if ["none", "similarity", "affine"].contains(&s.as_str()) => Ok(Some(s.clone())),
        _ => bad("transformType không hợp lệ"),
    }
}

pub async fn create(c: &mut Ctx, file_id: &str) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    let b = c.body().await.unwrap_or(json!({}));
    let file = load_file(c, file_id).await?;
    if file.s("status") != "ready" {
        return conflict("File chưa xử lý xong hoặc bị lỗi – chưa căn chỉnh được");
    }
    let image = is_raster(&file.s("file_type"));
    let base = file.s("original_name");
    let base = base.rsplit_once('.').map(|(a, _)| a.to_string()).unwrap_or(base);
    let owner_kind = first(&c.db, "SELECT kind FROM projects WHERE id = ?", &p![file.s("project_id")]).await?.map(|r| r.s("kind")).unwrap_or_default();
    let mut points = json!([]);
    let mut t = check_transform(b.get("transformType"))?.unwrap_or_else(|| "affine".into());
    let mut crs = json!({ "kind": "local" });
    let mut options = json!({
        "layerTitle": base.chars().take(255).collect::<String>(), "visibility": if owner_kind == "planning" { "public" } else { "private" },
        "color": "#e11d48", "opacity": if image { 0.8 } else { 1.0 },
    });
    let copy_from = b.get("copyFromJobId").and_then(Value::as_str).map(String::from);
    if let Some(src_id) = &copy_from {
        if !is_uuid(src_id) {
            return bad("copyFromJobId không hợp lệ");
        }
        let (sj, sf) = load_scoped(c, src_id).await?;
        if sf.s("lineage_id") != file.s("lineage_id") || sf.s("file_type") != file.s("file_type") {
            return bad("Chỉ sao chép được từ phiên căn chỉnh của cùng bản vẽ");
        }
        points = sj.j("control_points", json!([]));
        t = sj.s("transform_type");
        crs = sj.j("source_crs", json!({ "kind": "local" }));
        options = sj.j("options", json!({}));
    }
    if let Some(sc) = b.get("sourceCrs") {
        crs = validate_source_crs(sc).map_err(|e| ApiError::BadRequest(e.join("; ")))?.to_json();
    }
    if image && crs["kind"] != "local" {
        return bad("Bản vẽ dạng ảnh (JPG/PNG/PDF) chỉ dùng toạ độ cục bộ (pixel)");
    }
    let v = first(&c.db, "SELECT COALESCE(MAX(version), 0) + 1 AS v FROM georeference_jobs WHERE file_id = ?", &p![file_id]).await?.map(|r| r.i("v")).unwrap_or(1);
    let id = new_id();
    let now = now_iso();
    let (save, _) = save_stmt(&id, &crs, &t, &points, &options, &file);
    batch(
        &c.db,
        vec![
            ("INSERT INTO georeference_jobs (id, file_id, project_id, version, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)".into(),
             p![&id, file_id, file.s("project_id"), v, &u.id, &now, &now]),
            save,
            c.audit_stmt(Some(&u.id), "georef.create", "project", Some(&file.s("project_id")), json!({ "jobId": id, "fileId": file_id, "version": v, "copyFrom": copy_from })),
        ],
    )
    .await
    .map_err(|e| if format!("{e:?}").contains("UNIQUE") { ApiError::Conflict("Vừa có người tạo phiên căn chỉnh khác – hãy thử lại".into()) } else { e })?;
    json_status(&view(&load_row(c, &id).await?, &file), 201)
}

pub async fn update(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    let b = c.body().await?;
    let (job, file) = load_scoped(c, id).await?;
    assert_draft(&job)?;
    let mut crs = job.j("source_crs", json!({ "kind": "local" }));
    let mut t = job.s("transform_type");
    let mut options = job.j("options", json!({}));
    if let Some(sc) = b.get("sourceCrs") {
        let v = validate_source_crs(sc).map_err(|e| ApiError::BadRequest(e.join("; ")))?;
        if is_raster(&file.s("file_type")) && !matches!(v, SourceCrs::Local) {
            return bad("Bản vẽ dạng ảnh (JPG/PNG/PDF) chỉ dùng toạ độ cục bộ (pixel)");
        }
        crs = v.to_json();
    }
    if let Some(tt) = check_transform(b.get("transformType"))? {
        t = tt;
    }
    if let Some(o) = b.get("options") {
        let names: Option<Vec<String>> = file.j("metadata", json!({}))["layers"]
            .as_array()
            .map(|a| a.iter().filter_map(|l| l["name"].as_str().map(String::from)).collect());
        let clean = clean_options(o, names)?;
        let obj = options.as_object_mut().ok_or_else(|| ApiError::BadRequest("options".into()))?;
        for (k, v) in clean {
            obj.insert(k, v);
        }
    }
    let (save, _) = save_stmt(id, &crs, &t, &job.j("control_points", json!([])), &options, &file);
    let mut detail = b.clone();
    detail["jobId"] = json!(id);
    batch(&c.db, vec![save, c.audit_stmt(Some(&u.id), "georef.update", "project", Some(&job.s("project_id")), detail)]).await?;
    json_ok(&view(&load_row(c, id).await?, &file))
}

pub async fn set_control_points(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    let b = c.body().await?;
    let (job, file) = load_scoped(c, id).await?;
    assert_draft(&job)?;
    let points = clean_points(b.get("points").unwrap_or(&Value::Null), &file)?;
    let pj = points_json(&points);
    let (save, r) = save_stmt(id, &job.j("source_crs", json!({ "kind": "local" })), &job.s("transform_type"), &pj, &job.j("options", json!({})), &file);
    batch(
        &c.db,
        vec![
            save,
            c.audit_stmt(Some(&u.id), "georef.control_points", "project", Some(&job.s("project_id")),
                json!({ "jobId": id, "count": points.len(), "enabled": points.iter().filter(|p| p.enabled).count(), "rmseM": r["rmseM"] })),
        ],
    )
    .await?;
    json_ok(&view(&load_row(c, id).await?, &file))
}

/// Xem trước: kết quả + 4 góc (ảnh) hoặc khung bản vẽ CAD đã căn chỉnh.
pub async fn preview(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    c.require("project.read")?;
    let (job, file) = load_scoped(c, id).await?;
    let (result, params) = compute_job(&job, &file);
    let Some(params) = params.filter(|_| result["ok"] == json!(true)) else { return json_ok(&json!({ "result": result, "corners": null })) };
    let m = file.j("metadata", json!({}));
    let corners: Option<Vec<XY>> = if is_raster(&file.s("file_type")) {
        Some(image_corners(&params, m["width"].as_f64().unwrap_or(0.0), m["height"].as_f64().unwrap_or(0.0)))
    } else {
        let crs = read_crs(&job.j("source_crs", json!({})));
        extent_of(&file).map(|e| [[e[0], e[3]], [e[2], e[3]], [e[2], e[1]], [e[0], e[1]]].iter().map(|p| source_to_lnglat(&params, &crs, false, *p)).collect())
    };
    json_ok(&json!({ "result": result, "corners": corners }))
}

pub async fn submit(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("layer.manage")?;
    let (job, file) = load_scoped(c, id).await?;
    assert_draft(&job)?;
    let (r, _) = compute_job(&job, &file);
    if r["ok"] != json!(true) {
        let errs: Vec<String> = r["errors"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
        return bad(format!("Chưa gửi duyệt được: {}", errs.join("; ")));
    }
    let t = job.s("transform_type");
    if t != "none" && read_points(&job.j("control_points", json!([]))).iter().filter(|p| p.enabled).count() < min_points(&t) {
        return bad("Chưa đủ điểm khống chế");
    }
    if job.j("options", json!({}))["layerTitle"].as_str().map(str::is_empty).unwrap_or(true) {
        return bad("Chưa đặt tên lớp");
    }
    let now = now_iso();
    let n = exec(
        &c.db,
        "UPDATE georeference_jobs SET status = 'review', submitted_by = ?, submitted_at = ?, review_note = NULL, updated_at = ? WHERE id = ? AND status = 'draft'",
        &p![&u.id, &now, &now, id],
    )
    .await?;
    if n == 0 {
        return conflict("Mục này vừa được người khác đổi trạng thái. Hãy tải lại trang.");
    }
    c.audit(Some(&u.id), "georef.submit", "project", Some(&job.s("project_id")),
        json!({ "jobId": id, "rmseM": r["rmseM"], "warnings": r["warnings"].as_array().map(Vec::len).unwrap_or(0) })).await?;
    json_ok(&view(&load_row(c, id).await?, &file))
}

pub async fn reject(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("layer.publish")?;
    let b = c.body().await.unwrap_or(json!({}));
    let note = match b.get("note") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.chars().count() <= 1000 => Some(s.clone()),
        _ => return bad("Ghi chú tối đa 1000 ký tự"),
    };
    let (job, file) = load_scoped(c, id).await?;
    if job.s("status") != "review" {
        return conflict("Chỉ trả lại được phiên đang chờ duyệt");
    }
    let now = now_iso();
    let n = exec(
        &c.db,
        "UPDATE georeference_jobs SET status = 'draft', review_note = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND status = 'review'",
        &p![note.clone(), &u.id, &now, &now, id],
    )
    .await?;
    if n == 0 {
        return conflict("Mục này vừa được người khác đổi trạng thái. Hãy tải lại trang.");
    }
    c.audit(Some(&u.id), "georef.reject", "project", Some(&job.s("project_id")), json!({ "jobId": id, "note": note })).await?;
    json_ok(&view(&load_row(c, id).await?, &file))
}

/// Các phiên đang công bố của cùng bản vẽ (mọi phiên bản file trong lineage) → câu lệnh chuyển "superseded" + lưu trữ lớp.
async fn supersede_stmts(c: &Ctx, lineage: &str, except: &str, user_id: &str) -> ApiResult<(Vec<(String, Vec<P>)>, Vec<String>)> {
    let rows = query(
        &c.db,
        "SELECT j.id, j.layer_id FROM georeference_jobs j JOIN map_files f ON f.id = j.file_id WHERE f.lineage_id = ? AND j.status = 'published' AND j.id <> ?",
        &p![lineage, except],
    )
    .await?;
    let now = now_iso();
    let mut stmts = vec![];
    for r in &rows {
        stmts.push(("UPDATE georeference_jobs SET status = 'superseded', updated_at = ? WHERE id = ?".into(), p![&now, r.s("id")]));
        if let Some(l) = r.os("layer_id") {
            stmts.push(("UPDATE map_layers SET status = 'archived', updated_by = ?, updated_at = ? WHERE id = ?".into(), p![user_id, &now, l]));
        }
    }
    Ok((stmts, rows.iter().map(|r| r.s("id")).collect()))
}

/// Duyệt & công bố: tạo LỚP MỚI; phiên đang công bố trước đó của cùng bản vẽ chuyển "superseded" (lớp cũ lưu trữ, vẫn khôi phục được).
pub async fn approve(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("layer.publish")?;
    let (job, file) = load_scoped(c, id).await?;
    if job.s("status") != "review" {
        return conflict("Chỉ duyệt được phiên đang chờ duyệt");
    }
    let (r, params) = compute_job(&job, &file);
    let Some(params) = params.filter(|_| r["ok"] == json!(true)) else {
        let errs: Vec<String> = r["errors"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
        return bad(format!("Không công bố được: {}", errs.join("; ")));
    };
    let image = is_raster(&file.s("file_type"));
    let o = job.j("options", json!({}));
    let layer_id = new_id();
    let project_id = job.s("project_id");
    let now = now_iso();
    let color = o["color"].as_str().unwrap_or("#e11d48").to_string();
    let title = o["layerTitle"].as_str().map(String::from).unwrap_or_else(|| file.s("original_name"));
    let m = file.j("metadata", json!({}));

    // Hình học lớp
    let mut feature_rows: Vec<(String, Value, Value, geom::BBox)> = vec![];
    let (source, style, legend, extent): (Value, Value, Value, Option<(Value, geom::BBox)>) = if image {
        let corners = image_corners(&params, m["width"].as_f64().unwrap_or(0.0), m["height"].as_f64().unwrap_or(0.0));
        let xs: Vec<f64> = corners.iter().map(|c| c[0]).collect();
        let ys: Vec<f64> = corners.iter().map(|c| c[1]).collect();
        let bb = [xs.iter().cloned().fold(f64::MAX, f64::min), ys.iter().cloned().fold(f64::MAX, f64::min), xs.iter().cloned().fold(f64::MIN, f64::max), ys.iter().cloned().fold(f64::MIN, f64::max)];
        let ring: Vec<XY> = corners.iter().cloned().chain(std::iter::once(corners[0])).collect();
        (
            json!({ "url": format!("/api/v1/layers/{layer_id}/image"), "coordinates": corners }),
            json!({}),
            json!([]),
            Some((json!({ "type": "Polygon", "coordinates": [ring] }), bb)),
        )
    } else {
        // Đọc hình học CAD đã trích (source.geojson), lọc layer, đổi sang WGS84
        let key = sibling_key(&file.s("storage_key"), "source.geojson");
        let Some(raw) = crate::storage::get_bytes(&c.bucket, &key).await? else { return bad("Không có dữ liệu hình học của bản vẽ – hãy xử lý lại file") };
        let fc: Value = serde_json::from_slice(&raw).map_err(|_| ApiError::BadRequest("Dữ liệu hình học bản vẽ hỏng – hãy xử lý lại file".into()))?;
        drop(raw);
        let only: Option<Vec<String>> = o["cadLayers"].as_array().filter(|a| !a.is_empty()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect());
        let crs = read_crs(&job.j("source_crs", json!({})));
        let f = |p: XY| source_to_lnglat(&params, &crs, false, p);
        let empty = vec![];
        let feats = fc["features"].as_array().unwrap_or(&empty);
        let picked: Vec<&Value> = feats
            .iter()
            .filter(|x| x["geometry"].is_object())
            .filter(|x| only.as_ref().map(|o| o.contains(&x["properties"]["layer"].as_str().map(String::from).unwrap_or_else(|| x["properties"]["layer"].to_string()))).unwrap_or(true))
            .collect();
        if picked.is_empty() {
            return bad("Không có đối tượng nào trong các layer CAD đã chọn");
        }
        if picked.len() > MAX_PUBLISH_FEATURES {
            return bad(format!("Có {} đối tượng, vượt giới hạn {MAX_PUBLISH_FEATURES} – hãy bỏ bớt layer CAD (VD: kích thước, ghi chú)", picked.len()));
        }
        let mut ext: Option<geom::BBox> = None;
        for x in picked {
            let Some(g) = transform_geometry(&x["geometry"], &f) else { continue };
            let Some(gg) = geom::from_geojson(&g) else { continue };
            let Some(bb) = geom::bbox_of(&gg) else { continue };
            if bb[0] < -180.0 || bb[2] > 180.0 || bb[1] < -85.0 || bb[3] > 85.0 {
                return bad("Toạ độ sau căn chỉnh nằm ngoài phạm vi – kiểm tra lại hệ toạ độ nguồn");
            }
            ext = Some(match ext {
                None => bb,
                Some(a) => [a[0].min(bb[0]), a[1].min(bb[1]), a[2].max(bb[2]), a[3].max(bb[3])],
            });
            let mut props = json!({ "layer": x["properties"]["layer"], "type": x["properties"]["type"] });
            if let Some(t) = x["properties"].get("text").filter(|t| !t.is_null() && *t != "") {
                props["text"] = t.clone();
            }
            feature_rows.push((geom::geom_type(&gg).to_string(), g, props, bb));
        }
        let lbl: String = title.chars().take(80).collect::<String>().replace(['<', '>'], "");
        (
            json!({}),
            json!({ "color": color, "fillOpacity": 0.12, "lineWidth": 1.5, "circleRadius": 3 }),
            json!([{ "label": lbl, "color": color }]),
            ext.map(|b| (json!({ "type": "Polygon", "coordinates": [[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]] }), b)),
        )
    };

    let (mut stmts, superseded) = supersede_stmts(c, &file.s("lineage_id"), id, &u.id).await?;
    // Chỉ duyệt nếu phiên vẫn đang chờ duyệt (hai người duyệt cùng lúc → người sau nhận 409, batch huỷ)
    stmts.insert(0, (
        "UPDATE georeference_jobs SET status = 'published', layer_id = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND status = 'review'".into(),
        p![&layer_id, &u.id, &now, &now, id],
    ));
    let next = first(&c.db, "SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM map_layers WHERE project_id = ?", &p![&project_id]).await?.map(|r| r.i("n")).unwrap_or(10);
    let (ext_json, bb) = match &extent {
        Some((g, b)) => (Some(g.to_string()), Some(*b)),
        None => (None, None),
    };
    stmts.push((
        "INSERT INTO map_layers (id, project_id, file_id, georef_job_id, title, description, layer_type, source_config, style, legend, opacity, sort_order,
           is_visible, visibility, status, published_at, published_by, created_by, updated_by, extent_geojson, min_x, min_y, max_x, max_y, feature_count,
           created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'published', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE (SELECT layer_id FROM georeference_jobs WHERE id = ?) = ?"
            .into(),
        p![&layer_id, &project_id, file.s("id"), id, &title,
           format!("Căn chỉnh từ \"{}\" (phiên bản file {}, lần căn chỉnh {})", file.s("original_name"), file.i("version"), job.i("version")),
           if image { "image" } else { "geojson" }, source.to_string(), style.to_string(), legend.to_string(),
           o["opacity"].as_f64().unwrap_or(if image { 0.8 } else { 1.0 }), next, o["visibility"].as_str().unwrap_or("private"),
           &now, &u.id, job.os("created_by"), &u.id, ext_json, bb.map(|b| b[0]), bb.map(|b| b[1]), bb.map(|b| b[2]), bb.map(|b| b[3]),
           feature_rows.len(), &now, &now, id, &layer_id],
    ));
    let rows: Vec<(&str, &Value, &Value, geom::BBox)> = feature_rows.iter().map(|(t, g, p, b)| (t.as_str(), g, p, *b)).collect();
    stmts.extend(insert_feature_stmts(&layer_id, &rows, &now));
    stmts.push(c.audit_stmt(Some(&u.id), "georef.approve", "project", Some(&project_id),
        json!({ "jobId": id, "layerId": layer_id, "fileId": file.s("id"), "rmseM": r["rmseM"], "features": (!image).then_some(feature_rows.len()), "superseded": superseded })));
    // Kiểm tra trạng thái trước khi ghi (D1 không khoá hàng; batch là một giao dịch)
    if first(&c.db, "SELECT 1 AS x FROM georeference_jobs WHERE id = ? AND status = 'review'", &p![id]).await?.is_none() {
        return conflict("Phiên đã được xử lý bởi người khác");
    }
    batch(&c.db, stmts).await?;
    if first(&c.db, "SELECT 1 AS x FROM map_layers WHERE id = ?", &p![&layer_id]).await?.is_none() {
        return conflict("Phiên đã được xử lý bởi người khác");
    }
    json_ok(&view(&load_row(c, id).await?, &file))
}

/// Quay lại một phiên bản đã công bố trước đây.
pub async fn rollback(c: &mut Ctx, id: &str) -> ApiResult<Response> {
    let u = c.require("layer.publish")?;
    let (job, file) = load_scoped(c, id).await?;
    let Some(layer) = job.os("layer_id").filter(|_| job.s("status") == "superseded") else {
        return conflict("Chỉ khôi phục được phiên bản đã từng công bố");
    };
    let (mut stmts, replaced) = supersede_stmts(c, &file.s("lineage_id"), id, &u.id).await?;
    let now = now_iso();
    stmts.push(("UPDATE map_layers SET status = 'published', published_at = ?, published_by = ?, updated_by = ?, updated_at = ? WHERE id = ?".into(),
                p![&now, &u.id, &u.id, &now, &layer]));
    stmts.push(("UPDATE georeference_jobs SET status = 'published', updated_at = ? WHERE id = ?".into(), p![&now, id]));
    stmts.push(c.audit_stmt(Some(&u.id), "georef.rollback", "project", Some(&job.s("project_id")), json!({ "jobId": id, "layerId": layer, "replaced": replaced })));
    batch(&c.db, stmts).await?;
    json_ok(&view(&load_row(c, id).await?, &file))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utm_inverse_matches_known_point() {
        // Hà Nội ~ (105.85, 21.03) ở UTM 48N: E ≈ 588 455, N ≈ 2 325 640
        let ll = tmerc_inverse(588455.0, 2325640.0, 105.0, 0.9996, 500000.0);
        assert!((ll[0] - 105.85).abs() < 0.01 && (ll[1] - 21.03).abs() < 0.01, "{ll:?}");
    }

    #[test]
    fn affine_fit_recovers_transform() {
        let src = [[0.0, 0.0], [100.0, 0.0], [0.0, 100.0], [100.0, 100.0]];
        let t: Affine = [2.0, 0.5, 10.0, -0.3, 1.5, 20.0];
        let dst: Vec<XY> = src.iter().map(|p| apply_affine(&t, *p)).collect();
        let f = fit_transform("affine", &src, &dst).unwrap();
        for (a, b) in f.iter().zip(t.iter()) {
            assert!((a - b).abs() < 1e-9);
        }
    }
}
