-- Link tin tức chỉ còn phần tiêu đề không dấu (bỏ mã 6 ký tự ở cuối). Link cũ của mỗi bài được giữ ở đây
-- để trang web chuyển 301 về link hiện tại (kể cả khi đổi tiêu đề nhiều lần).
CREATE TABLE news_slug_redirects (
  slug       TEXT PRIMARY KEY,
  post_id    TEXT NOT NULL REFERENCES news_posts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE INDEX news_slug_redirects_post_idx ON news_slug_redirects (post_id);
-- Giữ link hiện có của mọi bài (dạng "<tiêu-đề>-<mã>") trước khi đổi sang link mới
INSERT OR IGNORE INTO news_slug_redirects (slug, post_id, created_at)
  SELECT slug, id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM news_posts;
