-- Đặc điểm lô: thêm "Lô xẻ khe" (slot), "Lô 2 mặt thoáng" (two_sides).
-- Cột cũ có CHECK cố định danh sách nên đổi sang cột mới không CHECK (API tự kiểm tra giá trị).
ALTER TABLE properties ADD COLUMN lot_feature_v2 TEXT;
UPDATE properties SET lot_feature_v2 = lot_feature;
ALTER TABLE properties DROP COLUMN lot_feature;
ALTER TABLE properties RENAME COLUMN lot_feature_v2 TO lot_feature;
