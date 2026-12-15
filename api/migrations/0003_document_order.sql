-- Thứ tự Kho tài liệu do quản trị tự sắp (số nhỏ đứng trước; NULL = xếp theo ngày đăng, sau các tài liệu đã sắp)
ALTER TABLE documents ADD COLUMN sort_order INTEGER;
