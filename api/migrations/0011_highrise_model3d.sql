-- Mô hình 3D căn hộ dựng từ ảnh layout (vẽ trong quản trị): ranh sàn + các đoạn tường trên ảnh, diện tích để quy ra mét.
-- JSON: {"ring": [[x, y], …], "walls": [[[x1, y1], [x2, y2]], …], "area": 68.86, "height": 2.8} – x, y tỉ lệ 0..1 theo ảnh.
ALTER TABLE hr_images ADD COLUMN model3d TEXT;
