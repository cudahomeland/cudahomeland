//! Hạ tầng dùng chung: lỗi API (cùng dạng JSON với NestJS cũ), ngữ cảnh request, truy vấn D1, thời gian, id.
use std::collections::HashMap;

use serde::de::DeserializeOwned;
use serde_json::{json, Map, Value};
use wasm_bindgen::JsValue;
use worker::{Bucket, D1Database, D1PreparedStatement, Env, Headers, Request, Response};

use crate::auth::AuthUser;

// ---------------------------------------------------------------- Lỗi

#[derive(Debug)]
pub enum ApiError {
    BadRequest(String),
    Unauthorized(String),
    Forbidden(String),
    NotFound(String),
    Conflict(String),
    PayloadTooLarge(String),
    TooMany(String, u32),
    Unavailable(String),
    Internal(String),
}

pub type ApiResult<T> = std::result::Result<T, ApiError>;

pub fn bad<T>(msg: impl Into<String>) -> ApiResult<T> {
    Err(ApiError::BadRequest(msg.into()))
}
pub fn not_found<T>(msg: impl Into<String>) -> ApiResult<T> {
    Err(ApiError::NotFound(msg.into()))
}
pub fn forbidden<T>(msg: impl Into<String>) -> ApiResult<T> {
    Err(ApiError::Forbidden(msg.into()))
}
pub fn conflict<T>(msg: impl Into<String>) -> ApiResult<T> {
    Err(ApiError::Conflict(msg.into()))
}

impl From<worker::Error> for ApiError {
    fn from(e: worker::Error) -> Self {
        ApiError::Internal(e.to_string())
    }
}
impl From<serde_json::Error> for ApiError {
    fn from(e: serde_json::Error) -> Self {
        ApiError::BadRequest(format!("Dữ liệu JSON không hợp lệ: {e}"))
    }
}

impl ApiError {
    pub fn status(&self) -> u16 {
        match self {
            ApiError::BadRequest(_) => 400,
            ApiError::Unauthorized(_) => 401,
            ApiError::Forbidden(_) => 403,
            ApiError::NotFound(_) => 404,
            ApiError::Conflict(_) => 409,
            ApiError::PayloadTooLarge(_) => 413,
            ApiError::TooMany(..) => 429,
            ApiError::Unavailable(_) => 503,
            ApiError::Internal(_) => 500,
        }
    }

    pub fn into_response(self) -> Response {
        let status = self.status();
        let (msg, retry) = match self {
            ApiError::TooMany(m, s) => (m, Some(s)),
            ApiError::Internal(m) => {
                worker::console_error!("Lỗi máy chủ: {m}");
                ("Lỗi máy chủ, vui lòng thử lại sau".to_string(), None)
            }
            ApiError::BadRequest(m)
            | ApiError::Unauthorized(m)
            | ApiError::Forbidden(m)
            | ApiError::NotFound(m)
            | ApiError::Conflict(m)
            | ApiError::PayloadTooLarge(m)
            | ApiError::Unavailable(m) => (m, None),
        };
        let error = match status {
            400 => "Bad Request",
            401 => "Unauthorized",
            403 => "Forbidden",
            404 => "Not Found",
            409 => "Conflict",
            413 => "Payload Too Large",
            429 => "Too Many Requests",
            503 => "Service Unavailable",
            _ => "Internal Server Error",
        };
        let body = json!({ "statusCode": status, "message": msg, "error": error });
        let mut r = Response::from_json(&body).unwrap_or_else(|_| Response::empty().unwrap()).with_status(status);
        if let Some(s) = retry {
            let _ = r.headers_mut().set("Retry-After", &s.to_string());
        }
        r
    }
}

// ---------------------------------------------------------------- Phản hồi

pub fn json_ok<T: serde::Serialize>(v: &T) -> ApiResult<Response> {
    Ok(Response::from_json(v)?)
}

pub fn json_status<T: serde::Serialize>(v: &T, status: u16) -> ApiResult<Response> {
    Ok(Response::from_json(v)?.with_status(status))
}

pub fn no_content() -> ApiResult<Response> {
    Ok(Response::empty()?.with_status(204))
}

pub fn with_headers(mut r: Response, pairs: &[(&str, &str)]) -> ApiResult<Response> {
    for (k, v) in pairs {
        r.headers_mut().set(k, v)?;
    }
    Ok(r)
}

// ---------------------------------------------------------------- Ngữ cảnh request

pub struct Ctx {
    pub env: Env,
    pub db: D1Database,
    pub bucket: Bucket,
    pub req: Request,
    pub query: HashMap<String, String>,
    pub ip: Option<String>,
    pub user_agent: Option<String>,
    pub user: Option<AuthUser>,
    pub session_token: Option<String>,
}

impl Ctx {
    pub fn new(env: Env, req: Request) -> worker::Result<Self> {
        let db = env.d1("DB")?;
        let bucket = env.bucket("FILES")?;
        let url = req.url()?;
        let query = url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
        let h = req.headers();
        let ip = h.get("cf-connecting-ip").ok().flatten().or_else(|| {
            h.get("x-forwarded-for").ok().flatten().and_then(|v| v.split(',').next().map(|s| s.trim().to_string()))
        });
        let user_agent = h.get("user-agent").ok().flatten();
        let session_token = cookie(h, crate::auth::SESSION_COOKIE);
        Ok(Ctx { env, db, bucket, req, query, ip, user_agent, user: None, session_token })
    }

    /// Tham số query (chuỗi rỗng coi như không có).
    pub fn q(&self, k: &str) -> Option<&str> {
        self.query.get(k).map(|s| s.as_str()).filter(|s| !s.is_empty())
    }

    pub fn var(&self, k: &str) -> Option<String> {
        self.env.var(k).ok().map(|v| v.to_string()).filter(|s| !s.is_empty())
    }

    pub fn ip(&self) -> Option<String> {
        self.ip.clone()
    }

    /// Định danh người xem (IP + trình duyệt) dùng chống đếm trùng lượt xem.
    pub fn viewer(&self) -> String {
        let ua: String = self.user_agent.clone().unwrap_or_default().chars().take(200).collect();
        format!("{}|{}", self.ip.clone().unwrap_or_else(|| "-".into()), ua)
    }

    /// Đọc body JSON thành object (rỗng → {}).
    pub async fn body(&mut self) -> ApiResult<Value> {
        let text = self.req.text().await.map_err(|_| ApiError::BadRequest("Không đọc được dữ liệu gửi lên".into()))?;
        if text.trim().is_empty() {
            return Ok(Value::Object(Map::new()));
        }
        if text.len() > 15 * 1024 * 1024 {
            return Err(ApiError::PayloadTooLarge("Dữ liệu gửi lên quá lớn (tối đa 15 MB)".into()));
        }
        let v: Value = serde_json::from_str(&text)?;
        if !v.is_object() {
            return bad("Dữ liệu phải là object JSON");
        }
        Ok(v)
    }

    pub async fn body_as<T: DeserializeOwned>(&mut self) -> ApiResult<T> {
        let v = self.body().await?;
        serde_json::from_value(v).map_err(|e| ApiError::BadRequest(format!("Dữ liệu không hợp lệ: {e}")))
    }
}

pub fn cookie(h: &Headers, name: &str) -> Option<String> {
    let raw = h.get("cookie").ok().flatten()?;
    raw.split(';').find_map(|kv| {
        let (k, v) = kv.trim().split_once('=')?;
        (k == name).then(|| v.to_string())
    })
}

// ---------------------------------------------------------------- Thời gian, id

pub fn now_iso() -> String {
    js_sys::Date::new_0().to_iso_string().into()
}

pub fn now_ms() -> f64 {
    js_sys::Date::now()
}

/// Thời điểm cách hiện tại `ms` mili giây (âm = quá khứ), dạng ISO.
pub fn iso_offset(ms: f64) -> String {
    js_sys::Date::new(&JsValue::from_f64(js_sys::Date::now() + ms)).to_iso_string().into()
}

pub fn iso_to_ms(s: &str) -> Option<f64> {
    let d = js_sys::Date::new(&JsValue::from_str(s));
    let t = d.get_time();
    t.is_finite().then_some(t)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.chars().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == '-',
            _ => c.is_ascii_hexdigit(),
        })
}

pub fn random_bytes(n: usize) -> Vec<u8> {
    let mut b = vec![0u8; n];
    getrandom::fill(&mut b).expect("random");
    b
}

// ---------------------------------------------------------------- Tham số truy vấn D1

/// Giá trị bind cho câu lệnh D1.
#[derive(Clone, Debug)]
pub enum P {
    S(String),
    F(f64),
    N,
}

impl P {
    pub fn js(&self) -> JsValue {
        match self {
            P::S(s) => JsValue::from_str(s),
            P::F(f) => JsValue::from_f64(*f),
            P::N => JsValue::NULL,
        }
    }
}

impl From<&str> for P {
    fn from(v: &str) -> Self {
        P::S(v.to_string())
    }
}
impl From<String> for P {
    fn from(v: String) -> Self {
        P::S(v)
    }
}
impl From<&String> for P {
    fn from(v: &String) -> Self {
        P::S(v.clone())
    }
}
impl From<f64> for P {
    fn from(v: f64) -> Self {
        P::F(v)
    }
}
impl From<i64> for P {
    fn from(v: i64) -> Self {
        P::F(v as f64)
    }
}
impl From<i32> for P {
    fn from(v: i32) -> Self {
        P::F(v as f64)
    }
}
impl From<u32> for P {
    fn from(v: u32) -> Self {
        P::F(v as f64)
    }
}
impl From<usize> for P {
    fn from(v: usize) -> Self {
        P::F(v as f64)
    }
}
impl From<bool> for P {
    fn from(v: bool) -> Self {
        P::F(if v { 1.0 } else { 0.0 })
    }
}
impl<T: Into<P>> From<Option<T>> for P {
    fn from(v: Option<T>) -> Self {
        v.map(Into::into).unwrap_or(P::N)
    }
}
impl From<&Value> for P {
    fn from(v: &Value) -> Self {
        match v {
            Value::Null => P::N,
            Value::String(s) => P::S(s.clone()),
            Value::Number(n) => P::F(n.as_f64().unwrap_or(0.0)),
            Value::Bool(b) => (*b).into(),
            other => P::S(other.to_string()),
        }
    }
}

#[macro_export]
macro_rules! p {
    () => { Vec::<$crate::core::P>::new() };
    ($($x:expr),+ $(,)?) => { vec![$($crate::core::P::from($x)),+] };
}

pub fn stmt(db: &D1Database, sql: &str, params: &[P]) -> ApiResult<D1PreparedStatement> {
    let args: Vec<JsValue> = params.iter().map(P::js).collect();
    db.prepare(sql).bind(&args).map_err(|e| ApiError::Internal(format!("bind: {e} – {sql}")))
}

fn db_err(e: worker::Error, sql: &str) -> ApiError {
    let m = e.to_string();
    if m.contains("UNIQUE constraint failed") {
        return ApiError::Conflict("Dữ liệu bị trùng (mã đã tồn tại)".into());
    }
    if m.contains("CHECK constraint failed") {
        return ApiError::BadRequest("Dữ liệu không hợp lệ (vi phạm ràng buộc)".into());
    }
    if m.contains("FOREIGN KEY constraint failed") {
        return ApiError::BadRequest("Dữ liệu tham chiếu không tồn tại hoặc đang được dùng".into());
    }
    ApiError::Internal(format!("D1: {m} – {}", sql.chars().take(300).collect::<String>()))
}

pub async fn query(db: &D1Database, sql: &str, params: &[P]) -> ApiResult<Vec<Value>> {
    let s = stmt(db, sql, params)?;
    let r = s.all().await.map_err(|e| db_err(e, sql))?;
    r.results::<Value>().map_err(|e| db_err(e, sql))
}

pub async fn first(db: &D1Database, sql: &str, params: &[P]) -> ApiResult<Option<Value>> {
    Ok(query(db, sql, params).await?.into_iter().next())
}

/// Chạy câu lệnh ghi; trả về số dòng bị ảnh hưởng.
pub async fn exec(db: &D1Database, sql: &str, params: &[P]) -> ApiResult<usize> {
    let s = stmt(db, sql, params)?;
    let r = s.run().await.map_err(|e| db_err(e, sql))?;
    Ok(r.meta().ok().flatten().and_then(|m| m.changes).unwrap_or(0))
}

/// Nhiều câu lệnh trong MỘT giao dịch (D1 batch là nguyên tử).
pub async fn batch(db: &D1Database, stmts: Vec<(String, Vec<P>)>) -> ApiResult<()> {
    if stmts.is_empty() {
        return Ok(());
    }
    // D1 giới hạn số câu lệnh trong một batch; chia nhỏ khi quá lớn (mất tính nguyên tử giữa các phần).
    for chunk in stmts.chunks(500) {
        let mut list = vec![];
        for (sql, p) in chunk {
            list.push(stmt(db, sql, p)?);
        }
        let first_sql = chunk[0].0.clone();
        db.batch(list).await.map_err(|e| db_err(e, &first_sql))?;
    }
    Ok(())
}

/// Chuỗi "?, ?, ?" cho mệnh đề IN.
pub fn placeholders(n: usize) -> String {
    vec!["?"; n].join(", ")
}

// ---------------------------------------------------------------- Đọc dòng D1 (JSON động)

pub trait RowExt {
    fn s(&self, k: &str) -> String;
    fn os(&self, k: &str) -> Option<String>;
    fn f(&self, k: &str) -> f64;
    fn of(&self, k: &str) -> Option<f64>;
    fn i(&self, k: &str) -> i64;
    fn oi(&self, k: &str) -> Option<i64>;
    fn b(&self, k: &str) -> bool;
    /// Cột TEXT chứa JSON → Value (lỗi/NULL → giá trị mặc định).
    fn j(&self, k: &str, default: Value) -> Value;
    fn v(&self, k: &str) -> Value;
}

impl RowExt for Value {
    fn s(&self, k: &str) -> String {
        self.os(k).unwrap_or_default()
    }
    fn os(&self, k: &str) -> Option<String> {
        match self.get(k)? {
            Value::String(s) => Some(s.clone()),
            Value::Null => None,
            Value::Number(n) => Some(n.to_string()),
            other => Some(other.to_string()),
        }
    }
    fn f(&self, k: &str) -> f64 {
        self.of(k).unwrap_or(0.0)
    }
    fn of(&self, k: &str) -> Option<f64> {
        match self.get(k)? {
            Value::Number(n) => n.as_f64(),
            Value::String(s) => s.parse().ok(),
            Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
            _ => None,
        }
    }
    fn i(&self, k: &str) -> i64 {
        self.oi(k).unwrap_or(0)
    }
    fn oi(&self, k: &str) -> Option<i64> {
        self.of(k).map(|f| f.round() as i64)
    }
    fn b(&self, k: &str) -> bool {
        match self.get(k) {
            Some(Value::Bool(b)) => *b,
            Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0) != 0.0,
            Some(Value::String(s)) => s == "1" || s == "true",
            _ => false,
        }
    }
    fn j(&self, k: &str, default: Value) -> Value {
        match self.get(k) {
            Some(Value::String(s)) => serde_json::from_str(s).unwrap_or(default),
            Some(Value::Null) | None => default,
            Some(v) => v.clone(),
        }
    }
    fn v(&self, k: &str) -> Value {
        self.get(k).cloned().unwrap_or(Value::Null)
    }
}

/// Số dạng JSON: số nguyên hiện không có ".0" (giống JSON của NestJS).
pub fn num(v: f64) -> Value {
    if v.fract() == 0.0 && v.abs() < 9.0e15 {
        json!(v as i64)
    } else {
        json!(v)
    }
}

pub fn onum(v: Option<f64>) -> Value {
    v.map(num).unwrap_or(Value::Null)
}

/// Làm tròn toạ độ 7 chữ số thập phân (~1 cm).
pub fn r7(v: f64) -> f64 {
    (v * 1e7).round() / 1e7
}

// ---------------------------------------------------------------- Phân trang

pub fn clamp_limit(raw: Option<&str>, def: i64, max: i64) -> i64 {
    match raw.and_then(|s| s.parse::<f64>().ok()) {
        Some(n) if n.fract() == 0.0 && n > 0.0 => (n as i64).min(max),
        _ => def,
    }
}

pub fn offset_of(raw: Option<&str>) -> i64 {
    raw.and_then(|s| s.parse::<f64>().ok()).filter(|n| n.is_finite() && *n >= 0.0).map(|n| (n as i64).min(100_000)).unwrap_or(0)
}

pub fn page(items: Vec<Value>, total: i64, limit: i64, offset: i64) -> Value {
    json!({ "items": items, "total": total, "limit": limit, "offset": offset })
}

// ---------------------------------------------------------------- Kiểm tra body

pub fn opt_str(body: &Value, k: &str) -> ApiResult<Option<Option<String>>> {
    match body.get(k) {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(Value::String(s)) => Ok(Some(Some(s.clone()))),
        Some(_) => bad(format!("{k} phải là chuỗi")),
    }
}

pub fn opt_num(body: &Value, k: &str) -> ApiResult<Option<Option<f64>>> {
    match body.get(k) {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(Value::Number(n)) => Ok(Some(n.as_f64())),
        Some(Value::String(s)) if s.trim().is_empty() => Ok(Some(None)),
        Some(Value::String(s)) => s.trim().parse::<f64>().map(|f| Some(Some(f))).map_err(|_| ApiError::BadRequest(format!("{k} phải là số"))),
        Some(_) => bad(format!("{k} phải là số")),
    }
}

pub fn opt_bool(body: &Value, k: &str) -> ApiResult<Option<bool>> {
    match body.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(_) => bad(format!("{k} phải là true/false")),
    }
}

pub fn req_str(body: &Value, k: &str) -> ApiResult<String> {
    match body.get(k) {
        Some(Value::String(s)) => Ok(s.clone()),
        _ => bad(format!("Thiếu {k}")),
    }
}
