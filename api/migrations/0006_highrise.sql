-- Cao tầng: tòa chung cư (khối 3D trên bản đồ), căn hộ theo tầng/trục, ảnh mặt bằng tầng và layout căn.

CREATE TABLE hr_buildings (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id),
  code          TEXT NOT NULL,                 -- mã tòa, VD "B2.1-HH03A" (dùng làm tiền tố mã căn)
  name          TEXT NOT NULL,                 -- tên hiển thị, VD "Tòa HH03A"
  block         TEXT,                          -- cụm tòa để gom nhãn trên bản đồ, VD "B2.1 HH03"
  floors        INTEGER NOT NULL CHECK (floors BETWEEN 1 AND 120),
  podium_floors INTEGER NOT NULL DEFAULT 0 CHECK (podium_floors BETWEEN 0 AND 20),
  floor_height  REAL NOT NULL DEFAULT 3.3 CHECK (floor_height BETWEEN 2 AND 10),
  footprint     TEXT,                          -- GeoJSON Polygon/MultiPolygon (ranh khối nhà)
  min_x REAL, min_y REAL, max_x REAL, max_y REAL,
  description   TEXT,
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  sort_order    INTEGER CHECK (sort_order IS NULL OR sort_order BETWEEN 1 AND 9999),
  created_by    TEXT,
  updated_by    TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE (project_id, code)
);
CREATE INDEX hr_buildings_project_idx ON hr_buildings (project_id, status);

CREATE TABLE hr_units (
  id            TEXT PRIMARY KEY,
  building_id   TEXT NOT NULL REFERENCES hr_buildings(id) ON DELETE CASCADE,
  floor         INTEGER NOT NULL,
  axis          TEXT NOT NULL,                 -- trục căn, VD "01", "05A"
  code          TEXT NOT NULL,                 -- mã căn, VD "HH03A-10-01"
  unit_type     TEXT,                          -- loại căn, VD "2N2VS"
  area_net      REAL,                          -- diện tích thông thủy (m²)
  area_gross    REAL,                          -- diện tích tim tường (m²)
  direction     TEXT,                          -- hướng ban công / cửa
  view          TEXT,
  price         REAL,
  price_public  INTEGER NOT NULL DEFAULT 0,
  sale_status   TEXT NOT NULL DEFAULT 'available'
                CHECK (sale_status IN ('upcoming','available','reserved','deposited','sold','rented','unavailable')),
  note          TEXT,
  updated_by    TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE (building_id, floor, axis),
  UNIQUE (building_id, code)
);
CREATE INDEX hr_units_building_idx ON hr_units (building_id, floor);

-- Ảnh: "floor" = mặt bằng tầng (áp dụng tầng floor_from..floor_to);
--      "layout" = layout căn hộ của các trục trong axes (phân cách dấu phẩy), có thể giới hạn theo tầng.
CREATE TABLE hr_images (
  id            TEXT PRIMARY KEY,
  building_id   TEXT NOT NULL REFERENCES hr_buildings(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('floor','layout')),
  title         TEXT,
  floor_from    INTEGER,
  floor_to      INTEGER,
  axes          TEXT,
  width         INTEGER,
  height        INTEGER,
  size_bytes    INTEGER,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  created_by    TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX hr_images_building_idx ON hr_images (building_id, kind);
