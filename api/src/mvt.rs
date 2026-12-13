//! Mã hoá ô bản đồ vector (Mapbox Vector Tile 2.1) – thay ST_AsMVT/ST_AsMVTGeom của PostGIS.
use geo::{BooleanOps, Coord, Geometry, LineString, MultiLineString, MultiPolygon, Polygon, Rect, Simplify};
use serde_json::Value;
use std::collections::HashMap;

const EXTENT: f64 = 4096.0;
const BUFFER: f64 = 64.0;
const ORIGIN: f64 = 20037508.342789244;

/// Lon/lat → Web Mercator (m).
pub fn merc(c: Coord<f64>) -> Coord<f64> {
    let lat = c.y.clamp(-85.05112878, 85.05112878);
    Coord { x: c.x * ORIGIN / 180.0, y: ((90.0 + lat) * std::f64::consts::PI / 360.0).tan().ln() * ORIGIN / std::f64::consts::PI }
}

/// Khung bao (lon/lat) của ô z/x/y, nới thêm `margin` (tỉ lệ của cạnh ô).
pub fn tile_bbox(z: u32, x: u32, y: u32, margin: f64) -> [f64; 4] {
    let n = 2f64.powi(z as i32);
    let lon = |x: f64| x / n * 360.0 - 180.0;
    let lat = |y: f64| (std::f64::consts::PI * (1.0 - 2.0 * y / n)).sinh().atan().to_degrees();
    let (x, y) = (x as f64, y as f64);
    [lon(x - margin), lat(y + 1.0 + margin).max(-85.06), lon(x + 1.0 + margin), lat(y - margin).min(85.06)]
}

/// Kiểm tra z/x/y hợp lệ (z 0–22); y có thể kèm đuôi ".pbf".
pub fn parse_tile(z: &str, x: &str, y: &str) -> Option<(u32, u32, u32)> {
    let y = y.trim_end_matches(".pbf").trim_end_matches(".PBF");
    let p = |s: &str| (s.len() <= 8 && !s.is_empty() && s.chars().all(|c| c.is_ascii_digit())).then(|| s.parse::<u32>().ok()).flatten();
    let (z, x, y) = (p(z)?, p(x)?, p(y)?);
    if z > 22 {
        return None;
    }
    let max = 1u64 << z;
    ((x as u64) < max && (y as u64) < max).then_some((z, x, y))
}

// ---------------------------------------------------------------- protobuf tối giản

fn varint(buf: &mut Vec<u8>, mut v: u64) {
    loop {
        let b = (v & 0x7f) as u8;
        v >>= 7;
        if v == 0 {
            buf.push(b);
            break;
        }
        buf.push(b | 0x80);
    }
}
fn key(buf: &mut Vec<u8>, field: u32, wire: u32) {
    varint(buf, ((field << 3) | wire) as u64);
}
fn bytes_field(buf: &mut Vec<u8>, field: u32, data: &[u8]) {
    key(buf, field, 2);
    varint(buf, data.len() as u64);
    buf.extend_from_slice(data);
}
fn zigzag(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}

#[derive(PartialEq, Eq, Hash, Clone)]
enum Val {
    S(String),
    D(u64), // bit của f64
    I(i64),
    B(bool),
}

struct Layer {
    keys: Vec<String>,
    key_idx: HashMap<String, u32>,
    vals: Vec<Val>,
    val_idx: HashMap<Val, u32>,
    features: Vec<Vec<u8>>,
}

impl Layer {
    fn key(&mut self, k: &str) -> u32 {
        if let Some(i) = self.key_idx.get(k) {
            return *i;
        }
        let i = self.keys.len() as u32;
        self.keys.push(k.to_string());
        self.key_idx.insert(k.to_string(), i);
        i
    }
    fn val(&mut self, v: Val) -> u32 {
        if let Some(i) = self.val_idx.get(&v) {
            return *i;
        }
        let i = self.vals.len() as u32;
        self.vals.push(v.clone());
        self.val_idx.insert(v, i);
        i
    }
}

/// Bộ dựng ô: cho các đối tượng (lon/lat) vào, nhận về bytes MVT (một lớp "features").
pub struct TileBuilder {
    z: u32,
    x: u32,
    y: u32,
    layer: Layer,
}

impl TileBuilder {
    pub fn new(z: u32, x: u32, y: u32) -> Self {
        TileBuilder { z, x, y, layer: Layer { keys: vec![], key_idx: HashMap::new(), vals: vec![], val_idx: HashMap::new(), features: vec![] } }
    }

    /// Mercator (m) → toạ độ ô (0..4096).
    fn to_tile(&self, c: Coord<f64>) -> Coord<f64> {
        let size = 2.0 * ORIGIN / 2f64.powi(self.z as i32);
        let x0 = -ORIGIN + self.x as f64 * size;
        let y0 = ORIGIN - self.y as f64 * size;
        Coord { x: (c.x - x0) / size * EXTENT, y: (y0 - c.y) / size * EXTENT }
    }

    pub fn add(&mut self, g: &Geometry<f64>, props: &Value) {
        use geo::MapCoords;
        // Đổi sang toạ độ ô, đơn giản hoá ~0.5 px, cắt theo ô + viền 64.
        let tg = g.map_coords(|c| self.to_tile(merc(c)));
        let clip = Rect::new(Coord { x: -BUFFER, y: -BUFFER }, Coord { x: EXTENT + BUFFER, y: EXTENT + BUFFER }).to_polygon();
        let clip = MultiPolygon(vec![clip]);
        let mut geoms: Vec<(u32, Vec<u32>)> = vec![];
        collect(&tg, &clip, &mut geoms);
        for (gtype, cmds) in geoms {
            if cmds.is_empty() {
                continue;
            }
            let mut f = vec![];
            // tags
            let mut tags = vec![];
            if let Value::Object(m) = props {
                for (k, v) in m {
                    let val = match v {
                        Value::String(s) => Val::S(s.clone()),
                        Value::Bool(b) => Val::B(*b),
                        Value::Number(n) => {
                            if let Some(i) = n.as_i64() { Val::I(i) } else { Val::D(n.as_f64().unwrap_or(0.0).to_bits()) }
                        }
                        Value::Null => continue,
                        other => Val::S(other.to_string()),
                    };
                    tags.push(self.layer.key(k));
                    tags.push(self.layer.val(val));
                }
            }
            if !tags.is_empty() {
                let mut packed = vec![];
                for t in tags {
                    varint(&mut packed, t as u64);
                }
                bytes_field(&mut f, 2, &packed);
            }
            key(&mut f, 3, 0);
            varint(&mut f, gtype as u64);
            let mut packed = vec![];
            for c in cmds {
                varint(&mut packed, c as u64);
            }
            bytes_field(&mut f, 4, &packed);
            self.layer.features.push(f);
        }
    }

    pub fn is_empty(&self) -> bool {
        self.layer.features.is_empty()
    }

    pub fn finish(self) -> Vec<u8> {
        if self.layer.features.is_empty() {
            return vec![];
        }
        let mut l = vec![];
        bytes_field(&mut l, 1, b"features");
        for f in &self.layer.features {
            bytes_field(&mut l, 2, f);
        }
        for k in &self.layer.keys {
            bytes_field(&mut l, 3, k.as_bytes());
        }
        for v in &self.layer.vals {
            let mut vb = vec![];
            match v {
                Val::S(s) => bytes_field(&mut vb, 1, s.as_bytes()),
                Val::D(bits) => {
                    key(&mut vb, 3, 1);
                    vb.extend_from_slice(&f64::from_bits(*bits).to_le_bytes());
                }
                Val::I(i) => {
                    key(&mut vb, 6, 0);
                    varint(&mut vb, zigzag(*i));
                }
                Val::B(b) => {
                    key(&mut vb, 7, 0);
                    varint(&mut vb, *b as u64);
                }
            }
            bytes_field(&mut l, 4, &vb);
        }
        key(&mut l, 5, 0);
        varint(&mut l, EXTENT as u64);
        key(&mut l, 15, 0);
        varint(&mut l, 2);
        let mut tile = vec![];
        bytes_field(&mut tile, 3, &l);
        tile
    }
}

struct Cursor {
    x: i64,
    y: i64,
}

fn cmd(id: u32, count: u32) -> u32 {
    (id & 0x7) | (count << 3)
}

fn encode_line(cur: &mut Cursor, pts: &[(i64, i64)], close: bool, out: &mut Vec<u32>) {
    if pts.is_empty() {
        return;
    }
    out.push(cmd(1, 1));
    out.push(zigzag(pts[0].0 - cur.x) as u32);
    out.push(zigzag(pts[0].1 - cur.y) as u32);
    cur.x = pts[0].0;
    cur.y = pts[0].1;
    let rest = &pts[1..];
    if !rest.is_empty() {
        out.push(cmd(2, rest.len() as u32));
        for p in rest {
            out.push(zigzag(p.0 - cur.x) as u32);
            out.push(zigzag(p.1 - cur.y) as u32);
            cur.x = p.0;
            cur.y = p.1;
        }
    }
    if close {
        out.push(cmd(7, 1));
    }
}

fn round_pts(l: &LineString<f64>) -> Vec<(i64, i64)> {
    let mut v: Vec<(i64, i64)> = vec![];
    for c in &l.0 {
        let p = (c.x.round() as i64, c.y.round() as i64);
        if v.last() != Some(&p) {
            v.push(p);
        }
    }
    v
}

fn ring_area(p: &[(i64, i64)]) -> i64 {
    let mut s = 0i64;
    for i in 0..p.len() {
        let j = (i + 1) % p.len();
        s += p[i].0 * p[j].1 - p[j].0 * p[i].1;
    }
    s
}

fn polygon_cmds(cur: &mut Cursor, p: &Polygon<f64>, out: &mut Vec<u32>) {
    let mut rings = vec![(p.exterior(), true)];
    rings.extend(p.interiors().iter().map(|r| (r, false)));
    for (r, exterior) in rings {
        let mut pts = round_pts(r);
        if pts.len() > 1 && pts.first() == pts.last() {
            pts.pop();
        }
        if pts.len() < 3 {
            if exterior {
                return;
            }
            continue;
        }
        let a = ring_area(&pts);
        if a == 0 {
            continue;
        }
        // MVT (trục y hướng xuống): vòng ngoài có diện tích dương, vòng trong âm
        if (exterior && a < 0) || (!exterior && a > 0) {
            pts.reverse();
        }
        encode_line(cur, &pts, true, out);
    }
}

fn collect(g: &Geometry<f64>, clip: &MultiPolygon<f64>, out: &mut Vec<(u32, Vec<u32>)>) {
    let mut cur = Cursor { x: 0, y: 0 };
    match g {
        Geometry::Point(p) => {
            let (x, y) = (p.x().round() as i64, p.y().round() as i64);
            if x < -(BUFFER as i64) || y < -(BUFFER as i64) || x > (EXTENT + BUFFER) as i64 || y > (EXTENT + BUFFER) as i64 {
                return;
            }
            out.push((1, vec![cmd(1, 1), zigzag(x) as u32, zigzag(y) as u32]));
        }
        Geometry::MultiPoint(m) => {
            let pts: Vec<(i64, i64)> = m
                .0
                .iter()
                .map(|p| (p.x().round() as i64, p.y().round() as i64))
                .filter(|(x, y)| *x >= -(BUFFER as i64) && *y >= -(BUFFER as i64) && *x <= (EXTENT + BUFFER) as i64 && *y <= (EXTENT + BUFFER) as i64)
                .collect();
            if pts.is_empty() {
                return;
            }
            let mut c = vec![cmd(1, pts.len() as u32)];
            for p in pts {
                c.push(zigzag(p.0 - cur.x) as u32);
                c.push(zigzag(p.1 - cur.y) as u32);
                cur.x = p.0;
                cur.y = p.1;
            }
            out.push((1, c));
        }
        Geometry::LineString(_) | Geometry::MultiLineString(_) => {
            let mls = match g {
                Geometry::LineString(l) => MultiLineString(vec![l.clone()]),
                Geometry::MultiLineString(m) => m.clone(),
                _ => unreachable!(),
            };
            let clipped = clip.clip(&mls.simplify(0.5), false);
            let mut c = vec![];
            for l in &clipped.0 {
                let pts = round_pts(l);
                if pts.len() >= 2 {
                    encode_line(&mut cur, &pts, false, &mut c);
                }
            }
            if !c.is_empty() {
                out.push((2, c));
            }
        }
        Geometry::Polygon(_) | Geometry::MultiPolygon(_) => {
            let mp = match g {
                Geometry::Polygon(p) => MultiPolygon(vec![p.clone()]),
                Geometry::MultiPolygon(m) => m.clone(),
                _ => unreachable!(),
            };
            let clipped = clip.intersection(&mp.simplify(0.5));
            let mut c = vec![];
            for p in &clipped.0 {
                polygon_cmds(&mut cur, p, &mut c);
            }
            if !c.is_empty() {
                out.push((3, c));
            }
        }
        Geometry::GeometryCollection(gc) => {
            for g in &gc.0 {
                collect(g, clip, out);
            }
        }
        other => {
            let g: Geometry<f64> = match other {
                Geometry::Line(l) => Geometry::LineString(LineString(vec![l.start, l.end])),
                Geometry::Rect(r) => Geometry::Polygon(r.to_polygon()),
                Geometry::Triangle(t) => Geometry::Polygon(t.to_polygon()),
                _ => return,
            };
            collect(&g, clip, out);
        }
    }
}
