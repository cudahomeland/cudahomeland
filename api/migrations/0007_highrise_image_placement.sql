-- Vị trí ảnh mặt bằng trên bản đồ (để vẽ ranh khối nhà theo ảnh và phủ mặt bằng lên sàn tầng trong khối 3D).
-- JSON: {"lng": tâm ảnh, "lat": tâm ảnh, "width": bề rộng ảnh (m), "rotation": góc xoay theo chiều kim đồng hồ (độ)}
ALTER TABLE hr_images ADD COLUMN placement TEXT;
