//! Kho file R2: lưu, phục vụ (có Range), nhận dạng định dạng theo byte đầu, gói ZIP dạng luồng, chống đếm trùng.
use futures_util::stream::{self, StreamExt};
use worker::{Bucket, ByteStream, HttpMetadata, Range, Response, ResponseBody};

use crate::core::*;
use crate::p;
use crate::util::content_disposition;

// ---------------------------------------------------------------- Nhận dạng định dạng

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Magic {
    Pdf,
    Ole,
    Zip,
    Jpg,
    Png,
    Webp,
    Dwg,
    Dxf,
    Glb,
}

/// Đọc byte đầu file → định dạng thật (không tin đuôi file).
pub fn sniff(head: &[u8]) -> Option<Magic> {
    let starts = |m: &[u8]| head.len() >= m.len() && &head[..m.len()] == m;
    if starts(b"%PDF-") {
        return Some(Magic::Pdf);
    }
    if starts(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) {
        return Some(Magic::Ole);
    }
    if starts(&[0x50, 0x4b, 0x03, 0x04]) {
        return Some(Magic::Zip);
    }
    if starts(&[0xff, 0xd8, 0xff]) {
        return Some(Magic::Jpg);
    }
    if starts(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) {
        return Some(Magic::Png);
    }
    if head.len() >= 12 && &head[..4] == b"RIFF" && &head[8..12] == b"WEBP" {
        return Some(Magic::Webp);
    }
    if starts(b"glTF") {
        return Some(Magic::Glb);
    }
    if head.len() >= 6 && &head[..2] == b"AC" && head[2..6].iter().all(|c| c.is_ascii_digit()) {
        return Some(Magic::Dwg);
    }
    // DXF dạng chữ: "0\nSECTION" (có thể có khoảng trắng / BOM / chú thích 999 ở đầu)
    let text: String = String::from_utf8_lossy(&head[..head.len().min(2048)]).into_owned();
    let t = text.trim_start_matches('\u{feff}');
    let compact: String = t.split_whitespace().take(6).collect::<Vec<_>>().join(" ");
    if compact.starts_with("0 SECTION") || compact.starts_with("999 ") && t.contains("SECTION") {
        return Some(Magic::Dxf);
    }
    if head.starts_with(b"AutoCAD Binary DXF") {
        return Some(Magic::Dxf);
    }
    None
}

/// Kích thước ảnh (JPG/PNG/WebP) đọc từ header.
pub fn image_size(data: &[u8]) -> Option<(u32, u32)> {
    imagesize::blob_size(data).ok().map(|s| (s.width as u32, s.height as u32))
}

/// Tên file an toàn: bỏ đường dẫn, ký tự điều khiển, giới hạn 200 ký tự.
pub fn safe_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("file");
    let s: String = base.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(200).collect();
    if s.is_empty() || s == "." || s == ".." { "file".into() } else { s }
}

pub fn ext_of(name: &str) -> String {
    name.rsplit_once('.').map(|(_, e)| e.to_lowercase()).filter(|e| e.len() <= 10 && e.chars().all(|c| c.is_ascii_alphanumeric())).unwrap_or_default()
}

// ---------------------------------------------------------------- Lưu / đọc

pub async fn put(bucket: &Bucket, key: &str, data: Vec<u8>, content_type: &str) -> ApiResult<()> {
    bucket
        .put(key, data)
        .http_metadata(HttpMetadata { content_type: Some(content_type.to_string()), ..Default::default() })
        .execute()
        .await?;
    Ok(())
}

pub async fn get_bytes(bucket: &Bucket, key: &str) -> ApiResult<Option<Vec<u8>>> {
    let Some(obj) = bucket.get(key).execute().await? else { return Ok(None) };
    match obj.body() {
        Some(b) => Ok(Some(b.bytes().await?)),
        None => Ok(None),
    }
}

pub async fn exists(bucket: &Bucket, key: &str) -> ApiResult<Option<u64>> {
    Ok(bucket.head(key).await?.map(|o| o.size()))
}

/// Xoá mọi object có tiền tố (vd. "projects/<id>/"). Trả về số object đã xoá.
pub async fn delete_prefix(bucket: &Bucket, prefix: &str) -> ApiResult<usize> {
    let mut n = 0;
    let mut cursor: Option<String> = None;
    loop {
        let mut req = bucket.list().prefix(prefix.to_string()).limit(1000);
        if let Some(cur) = cursor.take() {
            req = req.cursor(cur);
        }
        let page = req.execute().await?;
        for o in page.objects() {
            bucket.delete(o.key()).await?;
            n += 1;
        }
        match (page.truncated(), page.cursor()) {
            (true, Some(c)) => cursor = Some(c),
            _ => break,
        }
    }
    Ok(n)
}

pub struct Serve<'a> {
    pub key: &'a str,
    pub mime: &'a str,
    pub cache: &'a str,
    /// Some(tên) → thêm Content-Disposition (inline = true để xem ngay trên trình duyệt)
    pub download_name: Option<&'a str>,
    pub inline: bool,
}

/// Phục vụ một object R2 (hỗ trợ Range "bytes=a-b" cho trình xem PDF/video). Không có → 404.
pub async fn serve(c: &Ctx, s: Serve<'_>, not_found_msg: &str) -> ApiResult<Response> {
    let range_header = c.req.headers().get("range").ok().flatten();
    let mut range = range_header.as_deref().and_then(parse_range);
    if let Some(r) = range.clone() {
        // R2 báo lỗi (500) với Range vượt kích thước → kiểm trước, trả 416 theo RFC 9110
        let Some(total) = exists(&c.bucket, s.key).await? else { return not_found(not_found_msg) };
        let start = match r {
            Range::OffsetWithLength { offset, .. } | Range::OffsetToEnd { offset } => offset,
            Range::Suffix { suffix } => if suffix == 0 { total } else { 0 },
            _ => 0,
        };
        if total == 0 || start >= total {
            let mut resp = Response::empty()?.with_status(416);
            resp.headers_mut().set("Content-Range", &format!("bytes */{total}"))?;
            resp.headers_mut().set("Accept-Ranges", "bytes")?;
            return Ok(resp);
        }
        // Đoạn kéo dài quá cuối file → cắt về cuối file
        if let Range::OffsetWithLength { offset, length } = r {
            if offset + length > total {
                range = Some(Range::OffsetToEnd { offset });
            }
        }
    }
    let mut get = c.bucket.get(s.key);
    if let Some(r) = &range {
        get = get.range(r.clone());
    }
    let Some(obj) = get.execute().await? else { return not_found(not_found_msg) };
    let size = obj.size();
    // mime rỗng → dùng kiểu đã lưu cùng object
    let mime = if s.mime.is_empty() {
        obj.http_metadata().content_type.unwrap_or_else(|| "application/octet-stream".into())
    } else {
        s.mime.to_string()
    };
    let etag = obj.http_etag();
    let Some(body) = obj.body() else { return not_found(not_found_msg) };
    let mut resp = Response::from_body(body.response_body()?)?;
    let h = resp.headers_mut();
    h.set("Content-Type", &mime)?;
    h.set("Cache-Control", s.cache)?;
    h.set("Accept-Ranges", "bytes")?;
    h.set("X-Content-Type-Options", "nosniff")?;
    h.set("ETag", &etag)?;
    if let Some(name) = s.download_name {
        h.set("Content-Disposition", &content_disposition(name, s.inline))?;
    }
    if s.inline {
        // Xem ngay trong bộ xem của website (trang /tai-lieu/<slug> nhúng PDF bằng <iframe> cùng tên miền):
        // cho phép nhúng từ chính website, vẫn chặn trang ngoài.
        h.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'self'; base-uri 'none'")?;
        h.set("X-Frame-Options", "SAMEORIGIN")?;
    }
    if let Some(r) = range {
        let (start, end) = match r {
            Range::OffsetWithLength { offset, length } => (offset, (offset + length).min(size).saturating_sub(1)),
            Range::OffsetToEnd { offset } => (offset, size.saturating_sub(1)),
            Range::Suffix { suffix } => (size.saturating_sub(suffix), size.saturating_sub(1)),
            _ => (0, size.saturating_sub(1)),
        };
        h.set("Content-Range", &format!("bytes {start}-{end}/{size}"))?;
        h.set("Content-Length", &end.saturating_add(1).saturating_sub(start).to_string())?;
        return Ok(resp.with_status(206));
    }
    h.set("Content-Length", &size.to_string())?;
    Ok(resp)
}

fn parse_range(h: &str) -> Option<Range> {
    let spec = h.strip_prefix("bytes=")?;
    if spec.contains(',') {
        return None;
    }
    let (a, b) = spec.split_once('-')?;
    match (a.trim(), b.trim()) {
        ("", n) => n.parse().ok().map(|suffix| Range::Suffix { suffix }),
        (s, "") => s.parse().ok().map(|offset| Range::OffsetToEnd { offset }),
        (s, e) => {
            let (s, e): (u64, u64) = (s.parse().ok()?, e.parse().ok()?);
            (e >= s).then_some(Range::OffsetWithLength { offset: s, length: e - s + 1 })
        }
    }
}

// ---------------------------------------------------------------- Chống đếm trùng (lượt xem/tải)

/// true nếu `key` chưa được ghi trong `ttl_ms` gần đây (và ghi lại ngay). Định danh người xem được băm, không lưu IP thô.
pub async fn dedupe(c: &Ctx, scope: &str, id: &str, ttl_ms: f64) -> ApiResult<bool> {
    let key = format!("{scope}|{id}|{}", crate::auth::sha256_hex(c.viewer().as_bytes()));
    let cutoff = iso_offset(-ttl_ms);
    exec(&c.db, "DELETE FROM recent_views WHERE key = ? AND created_at < ?", &p![&key, &cutoff]).await?;
    let fresh = exec(&c.db, "INSERT OR IGNORE INTO recent_views (key, created_at) VALUES (?, ?)", &p![&key, now_iso()]).await? > 0;
    if fresh && random_bytes(1)[0] < 3 {
        // dọn dẹp thỉnh thoảng (~1%)
        exec(&c.db, "DELETE FROM recent_views WHERE created_at < ?", &p![iso_offset(-ttl_ms.max(3_600_000.0))]).await?;
    }
    Ok(fresh)
}

// ---------------------------------------------------------------- ZIP dạng luồng (không nén)

pub struct ZipEntry {
    pub name: String,
    pub key: String,
    pub size: u64,
}

/// Tên trùng trong gói → "a.pdf", "a (2).pdf"...
pub fn unique_names(names: &[String]) -> Vec<String> {
    let mut seen: Vec<String> = vec![];
    names
        .iter()
        .map(|n| {
            let mut candidate = n.clone();
            let mut i = 2;
            while seen.iter().any(|s| s.eq_ignore_ascii_case(&candidate)) {
                candidate = match n.rsplit_once('.') {
                    Some((b, e)) => format!("{b} ({i}).{e}"),
                    None => format!("{n} ({i})"),
                };
                i += 1;
            }
            seen.push(candidate.clone());
            candidate
        })
        .collect()
}

fn le16(v: &mut Vec<u8>, x: u16) {
    v.extend_from_slice(&x.to_le_bytes());
}
fn le32(v: &mut Vec<u8>, x: u32) {
    v.extend_from_slice(&x.to_le_bytes());
}

fn local_header(name: &str) -> Vec<u8> {
    let mut h = vec![];
    le32(&mut h, 0x0403_4b50);
    le16(&mut h, 20);
    le16(&mut h, 0x0808); // bit 3: CRC/size ở data descriptor; bit 11: tên UTF-8
    le16(&mut h, 0); // stored
    le16(&mut h, 0);
    le16(&mut h, 0x21); // 1980-01-01
    le32(&mut h, 0);
    le32(&mut h, 0);
    le32(&mut h, 0);
    le16(&mut h, name.len() as u16);
    le16(&mut h, 0);
    h.extend_from_slice(name.as_bytes());
    h
}

/// Tổng dung lượng gói (biết trước → gửi Content-Length).
pub fn zip_size(entries: &[ZipEntry]) -> u64 {
    let mut n = 0u64;
    for e in entries {
        let name = e.name.len() as u64;
        n += 30 + name + e.size + 16 + 46 + name;
    }
    n + 22
}

enum ZState {
    Header(usize),
    Body(usize, ByteStream, crc32fast::Hasher, u64),
    Central,
    Done,
}

/// Luồng ZIP đọc lần lượt từng file từ R2 (CRC tính trong lúc đọc).
pub fn zip_stream(bucket: Bucket, entries: Vec<ZipEntry>) -> impl futures_util::Stream<Item = worker::Result<Vec<u8>>> {
    struct S {
        bucket: Bucket,
        entries: Vec<ZipEntry>,
        offsets: Vec<u64>,
        crcs: Vec<u32>,
        pos: u64,
        state: ZState,
    }
    let init = S { bucket, entries, offsets: vec![], crcs: vec![], pos: 0, state: ZState::Header(0) };
    stream::unfold(init, |mut s| async move {
        loop {
            match std::mem::replace(&mut s.state, ZState::Done) {
                ZState::Header(i) if i < s.entries.len() => {
                    let h = local_header(&s.entries[i].name);
                    s.offsets.push(s.pos);
                    s.pos += h.len() as u64;
                    let obj = match s.bucket.get(&s.entries[i].key).execute().await {
                        Ok(Some(o)) => o,
                        _ => return Some((Err(worker::Error::RustError("Thiếu file trong bộ tài liệu".into())), s)),
                    };
                    let body = match obj.body().map(|b| b.stream()) {
                        Some(Ok(b)) => b,
                        _ => return Some((Err(worker::Error::RustError("Không đọc được file".into())), s)),
                    };
                    s.state = ZState::Body(i, body, crc32fast::Hasher::new(), 0);
                    return Some((Ok(h), s));
                }
                ZState::Header(_) => {
                    s.state = ZState::Central;
                }
                ZState::Body(i, mut body, mut crc, n) => match body.next().await {
                    Some(Ok(chunk)) => {
                        crc.update(&chunk);
                        s.pos += chunk.len() as u64;
                        s.state = ZState::Body(i, body, crc, n + chunk.len() as u64);
                        return Some((Ok(chunk), s));
                    }
                    Some(Err(e)) => return Some((Err(e), s)),
                    None => {
                        let c = crc.finalize();
                        s.crcs.push(c);
                        let mut d = vec![];
                        le32(&mut d, 0x0807_4b50);
                        le32(&mut d, c);
                        le32(&mut d, n as u32);
                        le32(&mut d, n as u32);
                        s.pos += d.len() as u64;
                        s.state = ZState::Header(i + 1);
                        return Some((Ok(d), s));
                    }
                },
                ZState::Central => {
                    let start = s.pos;
                    let mut cd = vec![];
                    for (i, e) in s.entries.iter().enumerate() {
                        le32(&mut cd, 0x0201_4b50);
                        le16(&mut cd, 20);
                        le16(&mut cd, 20);
                        le16(&mut cd, 0x0808);
                        le16(&mut cd, 0);
                        le16(&mut cd, 0);
                        le16(&mut cd, 0x21);
                        le32(&mut cd, s.crcs[i]);
                        le32(&mut cd, e.size as u32);
                        le32(&mut cd, e.size as u32);
                        le16(&mut cd, e.name.len() as u16);
                        le16(&mut cd, 0);
                        le16(&mut cd, 0);
                        le16(&mut cd, 0);
                        le16(&mut cd, 0);
                        le32(&mut cd, 0);
                        le32(&mut cd, s.offsets[i] as u32);
                        cd.extend_from_slice(e.name.as_bytes());
                    }
                    let mut end = vec![];
                    le32(&mut end, 0x0605_4b50);
                    le16(&mut end, 0);
                    le16(&mut end, 0);
                    le16(&mut end, s.entries.len() as u16);
                    le16(&mut end, s.entries.len() as u16);
                    le32(&mut end, cd.len() as u32);
                    le32(&mut end, start as u32);
                    le16(&mut end, 0);
                    cd.extend(end);
                    s.state = ZState::Done;
                    return Some((Ok(cd), s));
                }
                ZState::Done => return None,
            }
        }
    })
}

/// Phản hồi dạng luồng có độ dài biết trước: đi qua FixedLengthStream để Workers giữ header Content-Length
/// (trình duyệt hiện dung lượng + tiến độ tải). Lệch số byte → luồng báo lỗi thay vì gửi file hỏng.
pub fn stream_response<S>(st: S, length: u64) -> ApiResult<Response>
where
    S: futures_util::Stream<Item = worker::Result<Vec<u8>>> + 'static,
{
    use worker::wasm_bindgen::JsCast;
    let resp = Response::from_stream(st)?;
    let ResponseBody::Stream(rs) = resp.body() else { return Ok(resp) };
    let fixed = worker::worker_sys::FixedLengthStream::new_big_int(worker::js_sys::BigInt::from(length)).map_err(worker::Error::from)?;
    let pipe: worker::js_sys::Function =
        worker::js_sys::Reflect::get(rs, &"pipeThrough".into()).map_err(worker::Error::from)?.unchecked_into();
    let out = pipe.call1(rs, &fixed).map_err(worker::Error::from)?;
    Ok(Response::from_body(ResponseBody::Stream(out.unchecked_into()))?)
}

/// Đọc một trường file trong multipart; kiểm tra dung lượng.
pub async fn form_file(form: &worker::FormData, field: &str, max_mb: f64) -> ApiResult<Option<(String, Vec<u8>)>> {
    match form.get(field) {
        Some(worker::FormEntry::File(f)) => {
            if f.size() as f64 > max_mb * 1024.0 * 1024.0 {
                return Err(ApiError::PayloadTooLarge(format!("File quá lớn (tối đa {max_mb} MB)")));
            }
            let bytes = f.bytes().await?;
            if bytes.is_empty() {
                return bad("File rỗng");
            }
            Ok(Some((safe_name(&f.name()), bytes)))
        }
        _ => Ok(None),
    }
}

pub fn form_text(form: &worker::FormData, field: &str) -> Option<String> {
    match form.get(field) {
        Some(worker::FormEntry::Field(s)) => Some(s),
        _ => None,
    }
}

pub async fn read_form(c: &mut Ctx) -> ApiResult<worker::FormData> {
    c.req.form_data().await.map_err(|_| ApiError::BadRequest("Dữ liệu tải lên phải là multipart/form-data".into()))
}

/// Ghi thẳng thân yêu cầu (dữ liệu thô, có Content-Length) vào R2 mà không đọc vào bộ nhớ Worker.
/// File bản vẽ 78 MB gửi kiểu multipart làm Worker vượt giới hạn CPU/bộ nhớ (phải đọc + phân tích cả yêu cầu)
/// → kết nối bị cắt giữa chừng, trình duyệt báo "Không kết nối được máy chủ API".
pub async fn put_request_body(c: &mut Ctx, key: &str, content_type: &str, max_mb: f64) -> ApiResult<u64> {
    let (len, out) = request_body_stream(c, max_mb)?;
    c.bucket
        .put(key, worker::Data::ReadableStream(out))
        .http_metadata(HttpMetadata { content_type: Some(content_type.to_string()), ..Default::default() })
        .execute()
        .await?;
    Ok(len)
}

/// Thân yêu cầu dạng luồng có độ dài biết trước (qua FixedLengthStream) – để ghi R2 (put / upload_part) không đệm.
pub fn request_body_stream(c: &mut Ctx, max_mb: f64) -> ApiResult<(u64, worker::web_sys::ReadableStream)> {
    use worker::wasm_bindgen::JsCast;
    let len: u64 = c
        .req
        .headers()
        .get("content-length")
        .ok()
        .flatten()
        .and_then(|v| v.trim().parse().ok())
        .ok_or_else(|| ApiError::BadRequest("Thiếu Content-Length".into()))?;
    if len == 0 {
        return bad("File rỗng");
    }
    if len as f64 > max_mb * 1024.0 * 1024.0 {
        return Err(ApiError::PayloadTooLarge(format!("File quá lớn (tối đa {max_mb} MB)")));
    }
    let Some(body) = c.req.inner().body() else { return bad("File rỗng") };
    // Qua FixedLengthStream để R2 biết trước độ dài (bắt buộc khi ghi luồng); lệch số byte → lỗi, không ghi file hỏng
    let fixed = worker::worker_sys::FixedLengthStream::new_big_int(worker::js_sys::BigInt::from(len)).map_err(worker::Error::from)?;
    let pipe: worker::js_sys::Function =
        worker::js_sys::Reflect::get(&body, &"pipeThrough".into()).map_err(worker::Error::from)?.unchecked_into();
    let out: worker::web_sys::ReadableStream = pipe.call1(&body, &fixed).map_err(worker::Error::from)?.unchecked_into();
    Ok((len, out))
}

/// `n` byte đầu của object (nhận diện định dạng sau khi ghi luồng).
pub async fn head_bytes(bucket: &Bucket, key: &str, n: u64) -> ApiResult<Vec<u8>> {
    let Some(obj) = bucket.get(key).range(worker::Range::Prefix { length: n }).execute().await? else { return Ok(vec![]) };
    match obj.body() {
        Some(b) => Ok(b.bytes().await?),
        None => Ok(vec![]),
    }
}
