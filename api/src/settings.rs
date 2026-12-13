//! Cài đặt chung (mạng xã hội, thông tin liên hệ).
use serde_json::{json, Map, Value};
use url::Url;
use worker::{Fetch, Method, Request, RequestInit, RequestRedirect, Response};

use crate::core::*;
use crate::p;
use crate::util::{clean_text, is_email, normalize_phone};

const SOCIAL: [(&str, &str, &[&str]); 3] = [
    ("facebook", "Facebook", &["facebook.com", "fb.com", "fb.me"]),
    ("tiktok", "TikTok", &["tiktok.com"]),
    ("youtube", "YouTube", &["youtube.com", "youtu.be"]),
];
const CONTACT_FIELDS: [&str; 7] = ["companyName", "hotline", "email", "zalo", "address", "workingHours", "mapUrl"];
const MAX_URL: usize = 500;

fn contact_label(f: &str) -> &'static str {
    match f {
        "companyName" => "Tên công ty",
        "hotline" => "Hotline",
        "email" => "Email",
        "zalo" => "Zalo",
        "address" => "Địa chỉ",
        "workingHours" => "Giờ làm việc",
        _ => "Bản đồ vị trí",
    }
}

fn normalize_social(net: &str, label: &str, hosts: &[&str], raw: &Value) -> ApiResult<Value> {
    let s = match raw {
        Value::Null => return Ok(Value::Null),
        Value::String(s) => s.trim().to_string(),
        _ => return bad(format!("Đường dẫn {label} không hợp lệ.")),
    };
    if s.is_empty() {
        return Ok(Value::Null);
    }
    if s.len() > MAX_URL {
        return bad(format!("Đường dẫn {label} quá dài."));
    }
    let has_scheme = s.find(':').map(|i| i > 0 && s[..i].chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c))).unwrap_or(false);
    let s = if has_scheme { s } else { format!("https://{}", s.trim_start_matches('/')) };
    let Ok(mut u) = Url::parse(&s) else { return bad(format!("Đường dẫn {label} không hợp lệ.")) };
    if u.scheme() == "http" {
        let _ = u.set_scheme("https");
    }
    let host = u.host_str().unwrap_or("").to_lowercase();
    let ok_host = hosts.iter().any(|h| host == *h || host.ends_with(&format!(".{h}")));
    if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() || u.port().is_some() || !ok_host {
        return bad(format!("Đường dẫn {label} phải là trang {0}, ví dụ https://www.{0}/…", hosts[0]));
    }
    let _ = net;
    Ok(json!(u.to_string()))
}

const MAP_ERR: &str = "Bản đồ vị trí: dán đường dẫn Google Maps (bấm \"Chia sẻ\" trong Google Maps → \"Sao chép đường liên kết\").";

fn is_full_maps(u: &Url) -> bool {
    let h = u.host_str().unwrap_or("");
    (["www.google.com", "google.com"].contains(&h) && u.path().starts_with("/maps")) || h == "maps.google.com"
}
fn is_short_maps(u: &Url) -> bool {
    let h = u.host_str().unwrap_or("");
    h == "maps.app.goo.gl" || (h == "goo.gl" && u.path().starts_with("/maps"))
}

fn parse_maps_url(s: &str) -> ApiResult<Url> {
    let lower = s.to_lowercase();
    let full = if lower.starts_with("http://") || lower.starts_with("https://") { s.to_string() } else { format!("https://{s}") };
    let Ok(mut u) = Url::parse(&full) else { return bad(MAP_ERR) };
    let _ = u.set_scheme("https");
    if !u.username().is_empty() || u.password().is_some() || u.port().is_some() || s.len() > MAX_URL * 4 || !(is_full_maps(&u) || is_short_maps(&u)) {
        return bad(MAP_ERR);
    }
    Ok(u)
}

fn clean_full_maps(mut u: Url) -> ApiResult<String> {
    let q = u.query_pairs().find(|(k, _)| k == "q").map(|(_, v)| v.into_owned());
    u.set_query(None);
    u.set_fragment(None);
    if let Some(q) = q {
        u.query_pairs_mut().append_pair("q", &q);
    }
    let out = u.to_string();
    if out.len() > 1000 {
        return bad("Bản đồ vị trí: đường dẫn quá dài.");
    }
    Ok(out)
}

/// Đường dẫn rút gọn (maps.app.goo.gl) → hỏi Google đường dẫn đầy đủ (tối đa 5 lần chuyển hướng).
async fn resolve_maps_url(raw: &str) -> ApiResult<String> {
    let mut u = parse_maps_url(raw)?;
    let mut i = 0;
    while i < 5 && is_short_maps(&u) {
        let mut init = RequestInit::new();
        init.with_method(Method::Get).with_redirect(RequestRedirect::Manual);
        let req = Request::new_with_init(u.as_str(), &init)?;
        let resp = Fetch::Request(req).send().await.map_err(|_| {
            ApiError::BadRequest("Bản đồ vị trí: không mở được đường dẫn, vui lòng thử lại hoặc dán đường dẫn đầy đủ của Google Maps.".into())
        })?;
        let loc = if (300..400).contains(&resp.status_code()) { resp.headers().get("location").ok().flatten() } else { None };
        let Some(loc) = loc else { return bad("Bản đồ vị trí: đường dẫn rút gọn không còn dùng được.") };
        let next = u.join(&loc).map_err(|_| ApiError::BadRequest(MAP_ERR.into()))?;
        u = parse_maps_url(next.as_str())?;
        i += 1;
    }
    if !is_full_maps(&u) {
        return bad(MAP_ERR);
    }
    clean_full_maps(u)
}

fn normalize_contact(f: &str, raw: &Value) -> ApiResult<Value> {
    let s = match raw {
        Value::Null => return Ok(Value::Null),
        Value::String(s) => clean_text(s),
        _ => return bad(format!("{} không hợp lệ.", contact_label(f))),
    };
    if s.is_empty() {
        return Ok(Value::Null);
    }
    match f {
        "hotline" => normalize_phone(&s, 8).map(|p| json!(p)).ok_or_else(|| ApiError::BadRequest("Hotline phải là số điện thoại, VD: 0983 072 038.".into())),
        "email" => {
            if s.len() > 200 || !is_email(&s) {
                return bad("Email không hợp lệ.");
            }
            Ok(json!(s.to_lowercase()))
        }
        "zalo" => {
            if let Some(p) = normalize_phone(&s, 8) {
                return Ok(json!(p));
            }
            let full = if s.to_lowercase().starts_with("http") { s.clone() } else { format!("https://{s}") };
            let ok = Url::parse(&full).ok().filter(|u| {
                let h = u.host_str().unwrap_or("").to_lowercase();
                (h == "zalo.me" || h == "www.zalo.me") && u.username().is_empty() && u.password().is_none() && u.port().is_none()
            });
            match ok {
                Some(mut u) => {
                    let _ = u.set_scheme("https");
                    Ok(json!(u.to_string()))
                }
                None => bad("Zalo: nhập số điện thoại Zalo hoặc đường dẫn https://zalo.me/…"),
            }
        }
        "mapUrl" => {
            let u = parse_maps_url(&s)?;
            Ok(json!(if is_full_maps(&u) { clean_full_maps(u)? } else { u.to_string() }))
        }
        _ => {
            let max = match f {
                "companyName" | "workingHours" => 150,
                "address" => 300,
                _ => 200,
            };
            if s.chars().count() > max {
                return bad(format!("{} quá dài (tối đa {max} ký tự).", contact_label(f)));
            }
            Ok(json!(s))
        }
    }
}

pub async fn read(c: &Ctx) -> ApiResult<Value> {
    let rows = query(&c.db, "SELECT key, value FROM site_settings WHERE key IN ('social', 'contact')", &[]).await?;
    let get = |k: &str| rows.iter().find(|r| r.s("key") == k).map(|r| r.j("value", json!({}))).unwrap_or(json!({}));
    let (sv, cv) = (get("social"), get("contact"));
    let mut social = Map::new();
    for (net, _, _) in SOCIAL {
        social.insert(net.into(), sv.get(net).filter(|v| v.is_string()).cloned().unwrap_or(Value::Null));
    }
    let mut contact = Map::new();
    for f in CONTACT_FIELDS {
        contact.insert(f.into(), cv.get(f).filter(|v| v.is_string()).cloned().unwrap_or(Value::Null));
    }
    Ok(json!({ "social": social, "contact": contact }))
}

pub async fn get_public(c: &mut Ctx) -> ApiResult<Response> {
    let v = read(c).await?;
    with_headers(Response::from_json(&v)?, &[("Cache-Control", "public, max-age=60")])
}

pub async fn get_admin(c: &mut Ctx) -> ApiResult<Response> {
    c.require("settings.manage")?;
    json_ok(&read(c).await?)
}

pub async fn update(c: &mut Ctx) -> ApiResult<Response> {
    let u = c.require("settings.manage")?;
    let body = c.body().await?;
    let current = read(c).await?;
    let mut changes: Vec<(&str, Value)> = vec![];

    if let Some(input) = body.get("social") {
        let Some(obj) = input.as_object() else { return bad("Dữ liệu mạng xã hội không hợp lệ.") };
        let extra: Vec<&String> = obj.keys().filter(|k| !SOCIAL.iter().any(|(n, _, _)| n == k)).collect();
        if !extra.is_empty() {
            return bad(format!("Không hỗ trợ kênh: {}.", extra.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")));
        }
        let mut next = current["social"].clone();
        for (net, label, hosts) in SOCIAL {
            if let Some(v) = obj.get(net) {
                next[net] = normalize_social(net, label, hosts, v)?;
            }
        }
        changes.push(("social", next));
    }
    if let Some(input) = body.get("contact") {
        let Some(obj) = input.as_object() else { return bad("Dữ liệu liên hệ không hợp lệ.") };
        let extra: Vec<&String> = obj.keys().filter(|k| !CONTACT_FIELDS.contains(&k.as_str())).collect();
        if !extra.is_empty() {
            return bad(format!("Không hỗ trợ mục: {}.", extra.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")));
        }
        let mut next = current["contact"].clone();
        for f in CONTACT_FIELDS {
            if let Some(v) = obj.get(f) {
                next[f] = normalize_contact(f, v)?;
            }
        }
        if let Some(m) = next["mapUrl"].as_str().map(str::to_string) {
            if Some(m.as_str()) != current["contact"]["mapUrl"].as_str() && Url::parse(&m).map(|u| is_short_maps(&u)).unwrap_or(false) {
                next["mapUrl"] = json!(resolve_maps_url(&m).await?);
            }
        }
        changes.push(("contact", next));
    }
    if changes.is_empty() {
        return json_ok(&current);
    }
    let now = now_iso();
    let mut stmts: Vec<(String, Vec<P>)> = changes
        .iter()
        .map(|(k, v)| {
            (
                "INSERT INTO site_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
                 ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at"
                    .to_string(),
                p![*k, v.to_string(), &u.id, &now],
            )
        })
        .collect();
    let detail: Map<String, Value> = changes.iter().map(|(k, v)| (k.to_string(), v.clone())).collect();
    stmts.push(c.audit_stmt(Some(&u.id), "settings.update", "site_settings", None, Value::Object(detail)));
    batch(&c.db, stmts).await?;
    json_ok(&read(c).await?)
}
