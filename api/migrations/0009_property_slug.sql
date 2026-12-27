-- Link sản phẩm không còn đuôi mã: /san-pham/<tên-không-dấu>, trùng tên thì thêm -2, -3…
-- Đặt một lần khi công bố (đổi tiêu đề sau đó không đổi link). NULL = chưa công bố / chưa đặt.
ALTER TABLE properties ADD COLUMN slug TEXT;
CREATE UNIQUE INDEX properties_slug_idx ON properties (slug);
