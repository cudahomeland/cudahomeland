-- Schema D1 (SQLite) tương đương các migration PostgreSQL 001–025 của dự án gốc.
-- Quy ước chuyển đổi:
--   UUID        → TEXT (chuỗi uuid chữ thường)
--   TIMESTAMPTZ → TEXT ISO-8601 UTC, ví dụ 2026-12-13T08:00:00.000Z (so sánh chuỗi = so sánh thời gian)
--   JSONB       → TEXT chứa JSON
--   BOOLEAN     → INTEGER 0/1
--   geometry    → TEXT GeoJSON (*_geojson) + 4 cột khung bao min_x/min_y/max_x/max_y để lọc theo vùng nhìn bằng chỉ mục.
--                 Điểm (Point) lưu thẳng 2 cột lng/lat.
-- Phép toán không gian (giao, cắt, đơn giản hoá, diện tích, khoảng cách) làm trong Rust Worker (crate geo).

PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id                TEXT PRIMARY KEY,
  email             TEXT NOT NULL,
  full_name         TEXT NOT NULL,
  password_hash     TEXT NOT NULL,
  role              TEXT NOT NULL CHECK (role IN ('SUPER_ADMIN','ADMIN','GIS_EDITOR','SALES','CUSTOMER')),
  is_active         INTEGER NOT NULL DEFAULT 1,
  phone             TEXT,
  avatar_updated_at TEXT,
  last_login_at     TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  created_by        TEXT,
  updated_by        TEXT
);
CREATE UNIQUE INDEX users_email_uidx ON users (lower(email));

CREATE TABLE projects (
  id            TEXT PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  province      TEXT,
  project_type  TEXT,
  description   TEXT,
  kind          TEXT NOT NULL DEFAULT 'project' CHECK (kind IN ('project','planning')),
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','review','published','archived')),
  visibility    TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('public','private','internal')),
  sort_order    INTEGER CHECK (sort_order BETWEEN 1 AND 9999),
  lng           REAL,
  lat           REAL,
  boundary_geojson TEXT,
  min_x REAL, min_y REAL, max_x REAL, max_y REAL,
  -- khoá vùng hiển thị (đổi khi sửa ranh giới/viền) để trình duyệt tải lại ảnh đã cắt
  boundary_hash TEXT,
  clip_margin_m INTEGER DEFAULT 50 CHECK (clip_margin_m IS NULL OR clip_margin_m BETWEEN 0 AND 5000),
  metadata      TEXT NOT NULL DEFAULT '{}',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  created_by    TEXT,
  updated_by    TEXT
);
CREATE INDEX projects_kind_idx ON projects (kind, status, visibility);
CREATE INDEX projects_loc_idx ON projects (lng, lat);
CREATE INDEX projects_bbox_idx ON projects (min_x, max_x, min_y, max_y);

CREATE TABLE project_user_access (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  granted_by TEXT,
  granted_at TEXT NOT NULL,
  PRIMARY KEY (user_id, project_id)
);
CREATE INDEX project_user_access_project_idx ON project_user_access (project_id);

CREATE TABLE sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  ip         TEXT,
  user_agent TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- Đăng nhập sai (thay bộ đếm trong bộ nhớ của API cũ – Worker không giữ trạng thái giữa các request)
CREATE TABLE login_failures (
  key        TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX login_failures_idx ON login_failures (key, created_at);

CREATE TABLE audit_logs (
  id          TEXT PRIMARY KEY,
  actor_id    TEXT,
  action      TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   TEXT,
  detail      TEXT NOT NULL DEFAULT '{}',
  ip          TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id);
CREATE INDEX audit_logs_created_idx ON audit_logs (created_at DESC);

-- ---- File bản vẽ CAD/JPG/PDF ----
CREATE TABLE map_files (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id),
  lineage_id    TEXT NOT NULL,
  version       INTEGER NOT NULL DEFAULT 1,
  original_name TEXT NOT NULL,
  storage_key   TEXT NOT NULL,
  file_type     TEXT NOT NULL CHECK (file_type IN ('dxf','dwg','jpg','png','pdf')),
  mime_type     TEXT,
  checksum      TEXT,
  size_bytes    INTEGER,
  status        TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','ready','failed','rejected','unsupported')),
  scan_status   TEXT NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending','clean','infected','skipped','error')),
  metadata      TEXT NOT NULL DEFAULT '{}',
  error         TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0,
  pdf_page      INTEGER NOT NULL DEFAULT 1 CHECK (pdf_page >= 1),
  locked_at     TEXT,
  processed_at  TEXT,
  uploaded_by   TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX map_files_project_idx ON map_files (project_id, created_at DESC);
CREATE INDEX map_files_status_idx ON map_files (status, created_at);
CREATE UNIQUE INDEX map_files_lineage_version_uq ON map_files (lineage_id, version);

CREATE TABLE georeference_jobs (
  id             TEXT PRIMARY KEY,
  file_id        TEXT NOT NULL REFERENCES map_files(id),
  project_id     TEXT NOT NULL REFERENCES projects(id),
  version        INTEGER NOT NULL,
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','review','published','superseded')),
  source_crs     TEXT NOT NULL DEFAULT '{"kind":"local"}',
  target_crs     TEXT NOT NULL DEFAULT 'EPSG:4326',
  transform_type TEXT NOT NULL DEFAULT 'affine' CHECK (transform_type IN ('none','similarity','affine')),
  control_points TEXT NOT NULL DEFAULT '[]',
  transform      TEXT,
  residuals      TEXT NOT NULL DEFAULT '[]',
  rmse_m         REAL,
  warnings       TEXT NOT NULL DEFAULT '[]',
  options        TEXT NOT NULL DEFAULT '{}',
  review_note    TEXT,
  layer_id       TEXT,
  created_by     TEXT,
  submitted_by   TEXT,
  submitted_at   TEXT,
  reviewed_by    TEXT,
  reviewed_at    TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  UNIQUE (file_id, version)
);
CREATE INDEX georeference_jobs_project_idx ON georeference_jobs (project_id, created_at DESC);

-- ---- Lớp bản đồ ----
CREATE TABLE map_layers (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id),
  file_id       TEXT REFERENCES map_files(id),
  georef_job_id TEXT REFERENCES georeference_jobs(id),
  title         TEXT NOT NULL,
  description   TEXT,
  layer_type    TEXT NOT NULL CHECK (layer_type IN ('geojson','raster_xyz','wms','vector_tiles','image')),
  source_config TEXT NOT NULL DEFAULT '{}',
  style         TEXT NOT NULL DEFAULT '{}',
  legend        TEXT NOT NULL DEFAULT '[]',
  opacity       REAL NOT NULL DEFAULT 1.0 CHECK (opacity >= 0 AND opacity <= 1),
  sort_order    INTEGER NOT NULL DEFAULT 0,
  is_visible    INTEGER NOT NULL DEFAULT 1,
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','review','published','archived')),
  visibility    TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('public','private','internal')),
  -- phạm vi lớp: lớp ảnh = 4 góc; lớp geojson = khung bao các đối tượng (cập nhật khi ghi đối tượng)
  extent_geojson TEXT,
  min_x REAL, min_y REAL, max_x REAL, max_y REAL,
  feature_count INTEGER NOT NULL DEFAULT 0,
  published_at  TEXT,
  published_by  TEXT,
  created_by    TEXT,
  updated_by    TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX map_layers_project_idx ON map_layers (project_id, sort_order);

CREATE TABLE map_features (
  id         TEXT PRIMARY KEY,
  layer_id   TEXT NOT NULL REFERENCES map_layers(id) ON DELETE CASCADE,
  geom_type  TEXT NOT NULL,
  geometry   TEXT NOT NULL,
  properties TEXT NOT NULL DEFAULT '{}',
  min_x REAL NOT NULL, min_y REAL NOT NULL, max_x REAL NOT NULL, max_y REAL NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX map_features_layer_bbox_idx ON map_features (layer_id, min_x, max_x, min_y, max_y);

-- ---- Lô đất và sản phẩm ----
CREATE TABLE parcels (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id),
  parcel_code TEXT NOT NULL,
  block       TEXT,
  area_m2     REAL,
  land_use    TEXT,
  geometry    TEXT NOT NULL,
  min_x REAL NOT NULL, min_y REAL NOT NULL, max_x REAL NOT NULL, max_y REAL NOT NULL,
  attributes  TEXT NOT NULL DEFAULT '{}',
  archived_at TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  created_by  TEXT,
  updated_by  TEXT,
  UNIQUE (project_id, parcel_code)
);
CREATE INDEX parcels_bbox_idx ON parcels (project_id, min_x, max_x, min_y, max_y);

CREATE TABLE properties (
  id               TEXT PRIMARY KEY,
  project_id       TEXT NOT NULL REFERENCES projects(id),
  parcel_id        TEXT REFERENCES parcels(id),
  code             TEXT NOT NULL,
  title            TEXT,
  property_type    TEXT NOT NULL DEFAULT 'other' CHECK (property_type IN (
                     'villa','townhouse','apartment','shophouse','residential_land','auction_land','service_land','other','land','office')),
  transaction_type TEXT NOT NULL DEFAULT 'sale' CHECK (transaction_type IN ('sale','rent')),
  area_m2          REAL CHECK (area_m2 IS NULL OR area_m2 > 0),
  price            REAL CHECK (price IS NULL OR price >= 0),
  price_public     INTEGER NOT NULL DEFAULT 1,
  sale_status      TEXT NOT NULL DEFAULT 'available' CHECK (sale_status IN
                     ('upcoming','available','reserved','deposited','sold','rented','unavailable')),
  legal_status     TEXT CHECK (legal_status IS NULL OR legal_status IN
                     ('deposit_contract','sale_contract','certificate','other','certificate_pending','investment_approved')),
  road_width_m     REAL CHECK (road_width_m IS NULL OR (road_width_m > 0 AND road_width_m <= 500)),
  direction        TEXT CHECK (direction IS NULL OR direction IN
                     ('east','west','south','north','northeast','southeast','northwest','southwest')),
  lot_feature      TEXT CHECK (lot_feature IS NULL OR lot_feature IN ('normal','garden','corner','facing_road')),
  contact_phone    TEXT,
  description      TEXT,
  attributes       TEXT NOT NULL DEFAULT '{}',
  lng              REAL NOT NULL,
  lat              REAL NOT NULL,
  -- vùng riêng của sản phẩm (nếu không dùng hình lô)
  footprint        TEXT,
  fp_min_x REAL, fp_min_y REAL, fp_max_x REAL, fp_max_y REAL,
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','review','published','archived')),
  visibility       TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('public','private','internal')),
  view_count       INTEGER NOT NULL DEFAULT 0,
  published_at     TEXT,
  published_by     TEXT,
  created_by       TEXT,
  updated_by       TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  UNIQUE (project_id, code)
);
CREATE INDEX properties_loc_idx ON properties (lng, lat);
CREATE INDEX properties_project_wf_idx ON properties (project_id, status, visibility);
CREATE INDEX properties_parcel_idx ON properties (parcel_id);

CREATE TABLE property_history (
  id          TEXT PRIMARY KEY,
  property_id TEXT NOT NULL REFERENCES properties(id),
  field       TEXT NOT NULL,
  old_value   TEXT,
  new_value   TEXT,
  source      TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','import','bulk')),
  note        TEXT,
  changed_by  TEXT,
  changed_at  TEXT NOT NULL
);
CREATE INDEX property_history_idx ON property_history (property_id, changed_at DESC);

CREATE TABLE property_media (
  id            TEXT PRIMARY KEY,
  property_id   TEXT NOT NULL REFERENCES properties(id),
  project_id    TEXT NOT NULL REFERENCES projects(id),
  kind          TEXT NOT NULL CHECK (kind IN ('image','document')),
  original_name TEXT NOT NULL,
  storage_key   TEXT NOT NULL,
  mime_type     TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL,
  checksum      TEXT NOT NULL,
  width         INTEGER,
  height        INTEGER,
  caption       TEXT,
  visibility    TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private','internal')),
  sort_order    INTEGER NOT NULL DEFAULT 0,
  is_cover      INTEGER NOT NULL DEFAULT 0,
  scan_status   TEXT NOT NULL DEFAULT 'skipped',
  archived_at   TEXT,
  uploaded_by   TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX property_media_idx ON property_media (property_id, sort_order);

-- ---- 3D và 360 ----
CREATE TABLE models_3d (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id),
  title         TEXT NOT NULL,
  description   TEXT,
  model_type    TEXT NOT NULL CHECK (model_type IN ('glb','tiles3d')),
  storage_key   TEXT,
  url           TEXT,
  original_name TEXT,
  size_bytes    INTEGER,
  checksum      TEXT,
  scan_status   TEXT,
  info          TEXT NOT NULL DEFAULT '{}',
  longitude     REAL CHECK (longitude BETWEEN -180 AND 180),
  latitude      REAL CHECK (latitude BETWEEN -90 AND 90),
  height        REAL NOT NULL DEFAULT 0,
  heading       REAL NOT NULL DEFAULT 0,
  pitch         REAL NOT NULL DEFAULT 0,
  roll          REAL NOT NULL DEFAULT 0,
  scale         REAL NOT NULL DEFAULT 1,
  property_id   TEXT REFERENCES properties(id),
  parcel_id     TEXT REFERENCES parcels(id),
  version       INTEGER NOT NULL DEFAULT 1,
  is_visible    INTEGER NOT NULL DEFAULT 1,
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','review','published','archived')),
  visibility    TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private','internal')),
  published_at  TEXT,
  published_by  TEXT,
  created_by    TEXT,
  updated_by    TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX models_3d_project_idx ON models_3d (project_id, status, visibility);

CREATE TABLE model_3d_files (
  id            TEXT PRIMARY KEY,
  model_id      TEXT NOT NULL REFERENCES models_3d(id),
  version       INTEGER NOT NULL,
  storage_key   TEXT NOT NULL,
  original_name TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL,
  checksum      TEXT NOT NULL,
  uploaded_by   TEXT,
  uploaded_at   TEXT NOT NULL,
  UNIQUE (model_id, version)
);

CREATE TABLE panoramas (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id),
  property_id   TEXT REFERENCES properties(id),
  parcel_id     TEXT REFERENCES parcels(id),
  title         TEXT NOT NULL,
  description   TEXT,
  lng           REAL NOT NULL,
  lat           REAL NOT NULL,
  heading       REAL NOT NULL DEFAULT 0 CHECK (heading >= 0 AND heading < 360),
  capture_date  TEXT,
  storage_key   TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime_type     TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL,
  checksum      TEXT NOT NULL,
  width         INTEGER NOT NULL,
  height        INTEGER NOT NULL,
  display_width INTEGER NOT NULL,
  scan_status   TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','review','published','archived')),
  visibility    TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private','internal')),
  published_at  TEXT,
  published_by  TEXT,
  uploaded_by   TEXT,
  updated_by    TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX panoramas_project_idx ON panoramas (project_id, status, visibility);
CREATE INDEX panoramas_property_idx ON panoramas (property_id);

-- ---- Tin tức ----
CREATE TABLE news_posts (
  id             TEXT PRIMARY KEY,
  slug           TEXT NOT NULL UNIQUE,
  title          TEXT NOT NULL,
  summary        TEXT,
  content        TEXT NOT NULL DEFAULT '',
  cover_image_id TEXT,
  featured       INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  published_at   TEXT,
  view_count     INTEGER NOT NULL DEFAULT 0,
  created_by     TEXT,
  updated_by     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX news_posts_public_idx ON news_posts (status, published_at DESC);

CREATE TABLE news_images (
  id         TEXT PRIMARY KEY,
  post_id    TEXT NOT NULL REFERENCES news_posts(id) ON DELETE CASCADE,
  width      INTEGER NOT NULL,
  height     INTEGER NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX news_images_post_idx ON news_images (post_id);

CREATE TABLE news_projects (
  post_id    TEXT NOT NULL REFERENCES news_posts(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, project_id)
);
CREATE INDEX news_projects_project_idx ON news_projects (project_id);

-- ---- Kho tài liệu ----
CREATE TABLE documents (
  id             TEXT PRIMARY KEY,
  title          TEXT NOT NULL,
  description    TEXT,
  category       TEXT NOT NULL DEFAULT 'khac' CHECK (category IN ('so-do','bieu-mau','van-ban','khac')),
  file_name      TEXT,
  file_ext       TEXT,
  file_size      INTEGER,
  file_key       TEXT,
  file_sha256    TEXT,
  file_version   INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  published_at   TEXT,
  download_count INTEGER NOT NULL DEFAULT 0,
  created_by     TEXT,
  updated_by     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  CHECK (status <> 'published' OR file_key IS NOT NULL)
);
CREATE INDEX documents_public_idx ON documents (status, published_at DESC);

CREATE TABLE document_projects (
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  PRIMARY KEY (document_id, project_id)
);
CREATE INDEX document_projects_project_idx ON document_projects (project_id);

CREATE TABLE document_files (
  id          TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  file_name   TEXT NOT NULL,
  file_ext    TEXT NOT NULL,
  file_size   INTEGER NOT NULL,
  file_key    TEXT NOT NULL,
  file_sha256 TEXT NOT NULL,
  created_by  TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX document_files_doc_idx ON document_files (document_id, position);

-- ---- Cài đặt, liên hệ ----
CREATE TABLE site_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

CREATE TABLE contact_messages (
  id         TEXT PRIMARY KEY,
  full_name  TEXT NOT NULL,
  phone      TEXT NOT NULL,
  email      TEXT,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  message    TEXT,
  status     TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','done','spam')),
  note       TEXT,
  ip         TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  handled_by TEXT,
  handled_at TEXT
);
CREATE INDEX contact_messages_created_idx ON contact_messages (created_at DESC);
CREATE INDEX contact_messages_ip_idx ON contact_messages (ip, created_at);

-- Lượt xem đã ghi gần đây (chống đếm trùng: cùng người xem mở lại trong 10 phút chỉ tính 1 lần)
CREATE TABLE recent_views (
  key        TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);

-- Danh mục Quy hoạch mặc định (như migration 011)
INSERT INTO projects (id, code, name, project_type, description, status, visibility, kind, metadata, created_at, updated_at) VALUES
  ('8f1d4e0a-0000-4000-8000-000000000010', 'QH-GIAO-THONG', 'Quy hoạch giao thông', 'Quy hoạch', 'Mạng lưới đường, cầu, đường sắt theo quy hoạch', 'published', 'public', 'planning', '{"sortOrder": 10}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('8f1d4e0a-0000-4000-8000-000000000020', 'QH-VUNG', 'Quy hoạch vùng', 'Quy hoạch', 'Quy hoạch vùng, liên vùng', 'published', 'public', 'planning', '{"sortOrder": 20}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('8f1d4e0a-0000-4000-8000-000000000030', 'QH-HA-NOI', 'Quy hoạch Hà Nội', 'Quy hoạch', 'Quy hoạch chung, phân khu thành phố Hà Nội', 'published', 'public', 'planning', '{"sortOrder": 30}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('8f1d4e0a-0000-4000-8000-000000000040', 'QH-VIET-NAM', 'Quy hoạch Việt Nam', 'Quy hoạch', 'Quy hoạch tổng thể quốc gia', 'published', 'public', 'planning', '{"sortOrder": 40}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
