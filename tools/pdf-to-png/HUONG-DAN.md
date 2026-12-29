# Dựng PDF thành PNG

Công cụ chạy trên máy tính, dùng khi trang quản trị báo **"Bản vẽ PDF quá lớn để dựng trên trình duyệt"**:
phần nét vẽ trên 80 MB, ví dụ QH04-QHSDD-A0FIT.pdf có 370 MB nét vẽ.

Trình duyệt hết bộ nhớ với những file này. Công cụ dùng MuPDF, tốn khoảng 1,5 GB bộ nhớ, nên dựng được.
Ví dụ file QH04-QHSDD-A0FIT.pdf mất khoảng 6–7 phút.

Ảnh ra có độ nét giống hệt ảnh web tự dựng từ PDF: cạnh dài 12.000 px, khoảng 256 dpi với khổ A0, nền trắng,
đủ mọi layer. Với bản đồ quy hoạch, ảnh này không kém file PDF, vì web vốn cũng đổi PDF thành ảnh để căn chỉnh.

## Cách dùng

1. Kéo thả file PDF vào **`Dựng PDF thành PNG.cmd`** (có thể thả nhiều file cùng lúc).
   - Lần đầu dùng, công cụ tự cài MuPDF (cần mạng, khoảng 10 MB).
2. Chờ tới khi cửa sổ báo **✔ Xong**. Cửa sổ hiện thời gian đã chạy và thời gian dự kiến còn lại.
3. Ảnh `<tên file>.png` nằm cùng thư mục với file PDF.
4. Vào trang quản trị → dự án → mục **Bản vẽ CAD/PDF/JPG & căn chỉnh** → tải ảnh PNG lên → **Căn chỉnh** như bình thường.

## Tuỳ chọn (chạy bằng dòng lệnh)

```
node pdf-to-png.mjs "<file.pdf>" --trang 2      # dựng trang 2 (mặc định trang 1)
node pdf-to-png.mjs "<file.pdf>" --canh 9000    # cạnh dài 9.000 px nếu ảnh vượt 100 MB
```

- Mục Bản vẽ nhận file tối đa 100 MB.
- Ảnh QH04-QHSDD-A0FIT.png chỉ khoảng 24 MB.

## Yêu cầu

- Máy cài Node.js (máy này đã có).
- MuPDF dùng giấy phép AGPL. Công cụ chỉ chạy trên máy, không đưa lên website, nên không ảnh hưởng tới web.
