-- Vị trí từng trục căn trên ảnh mặt bằng tầng (để ghim căn đang xem trên mô hình 3D và trên ảnh mặt bằng).
-- JSON: {"01": [x, y], "05A": [x, y]} – x, y là tỉ lệ 0..1 theo bề rộng / chiều cao ảnh (gốc ở góc trên trái).
ALTER TABLE hr_images ADD COLUMN axis_points TEXT;
