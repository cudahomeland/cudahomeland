-- Cao tầng: Kinh doanh tự đăng căn hộ → chờ quản trị duyệt. Căn cũ (nhập file) coi như đã duyệt.
ALTER TABLE hr_units ADD COLUMN created_by TEXT;
ALTER TABLE hr_units ADD COLUMN status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft','review','published','rejected'));
ALTER TABLE hr_units ADD COLUMN review_note TEXT;
CREATE INDEX hr_units_status_idx ON hr_units (building_id, status);
