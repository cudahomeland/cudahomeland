// Chuẩn bị ảnh trước khi gửi lên Worker (Worker không có thư viện xử lý ảnh như sharp):
// xoay đúng chiều, xoá EXIF/GPS ở bản công khai, thu nhỏ đúng kích thước máy chủ cũ đã dùng.
import { readPanoMeta } from './exif';
import { ctx2d, decodeScaled, encode, imageSize, makeCanvas } from './raster';

const isImage = (f: File) => /^image\/(jpeg|png|webp)$/.test(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name);

async function fit(bmpSrc: Blob, max: number, type: 'image/jpeg' | 'image/webp', quality: number, bg: string | null) {
  const bmp = await decodeScaled(bmpSrc, max);
  try {
    const c = makeCanvas(bmp.width, bmp.height);
    const ctx = ctx2d(c);
    if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, bmp.width, bmp.height); }
    ctx.drawImage(bmp, 0, 0);
    return encode(c, type, quality);
  } finally {
    bmp.close();
  }
}

/** Cắt giữa ảnh theo tỉ lệ w:h rồi thu về đúng w×h. */
async function cover(src: Blob, w: number, h: number, type: 'image/jpeg' | 'image/webp', quality: number, bg = '#ffffff') {
  const size = await imageSize(src);
  const bmp = await decodeScaled(src, Math.max(w, h) * 3, size);
  try {
    const k = Math.max(w / bmp.width, h / bmp.height);
    const c = makeCanvas(w, h);
    const ctx = ctx2d(c);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, (w - bmp.width * k) / 2, (h - bmp.height * k) / 2, bmp.width * k, bmp.height * k);
    return encode(c, type, quality);
  } finally {
    bmp.close();
  }
}

async function stretch(src: Blob, w: number, h: number, quality: number) {
  const bmp = await createImageBitmap(src, { imageOrientation: 'from-image', resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
  try {
    const c = makeCanvas(w, h);
    const ctx = ctx2d(c);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    return encode(c, 'image/jpeg', quality);
  } finally {
    bmp.close();
  }
}

/** Ảnh gốc sản phẩm lớn hơn mức này được nén lại trước khi gửi */
const ORIGINAL_MAX_PX = 2560;
const ORIGINAL_MAX_BYTES = 1.5 * 1024 * 1024;

const webpOk = (b: Blob) => b.type === 'image/webp';

/** Bổ sung các trường ảnh đã xử lý vào form theo từng loại tải lên. Trả false nếu không áp dụng. */
export async function prepareUpload(path: string, form: FormData): Promise<void> {
  const file = form.get('file');
  if (!(file instanceof File)) return;

  // Ảnh sản phẩm: bản hiển thị ≤ 1600 px + ảnh nhỏ ≤ 480 px (JPEG nền trắng).
  // Bản gốc lớn (> 2560 px hoặc > 1,5 MB) nén lại còn ≤ 2560 px JPEG để tải lên nhanh (bỏ luôn EXIF/GPS).
  if (/^\/admin\/properties\/[^/]+\/media$/.test(path) && isImage(file)) {
    let size = await imageSize(file);
    form.set('display', await fit(file, 1600, 'image/jpeg', 0.82, '#ffffff'), 'display.jpg');
    form.set('thumb', await fit(file, 480, 'image/jpeg', 0.78, '#ffffff'), 'thumb.jpg');
    if (Math.max(size.width, size.height) > ORIGINAL_MAX_PX || file.size > ORIGINAL_MAX_BYTES) {
      const small = await fit(file, ORIGINAL_MAX_PX, 'image/jpeg', 0.88, '#ffffff');
      if (small.size < file.size) {
        const k = Math.min(1, ORIGINAL_MAX_PX / Math.max(size.width, size.height));
        size = { width: Math.max(1, Math.round(size.width * k)), height: Math.max(1, Math.round(size.height * k)) };
        form.set('file', small, file.name.replace(/\.[^.]*$/, '') + '.jpg');
      }
    }
    form.set('width', String(size.width));
    form.set('height', String(size.height));
    return;
  }

  // Ảnh bài tin tức: thay file bằng bản WebP ≤ 1600 px + ảnh nhỏ 640×360 (cắt giữa)
  if (/^\/admin\/news\/[^/]+\/images$/.test(path) && isImage(file)) {
    let display = await fit(file, 1600, 'image/webp', 0.84, null);
    let thumb = await cover(file, 640, 360, 'image/webp', 0.8);
    if (!webpOk(display)) { display = await fit(file, 1600, 'image/jpeg', 0.84, '#ffffff'); thumb = await cover(file, 640, 360, 'image/jpeg', 0.8); }
    form.set('file', display, display.type === 'image/webp' ? 'image.webp' : 'image.jpg');
    form.set('thumb', thumb, thumb.type === 'image/webp' ? 'thumb.webp' : 'thumb.jpg');
    return;
  }

  // Cao tầng – mặt bằng tầng / layout căn: giữ nét chữ số trên bản vẽ (≤ 3200 px) + ảnh nhỏ ≤ 480 px
  if (/^\/admin\/highrise\/[^/]+\/images$/.test(path) && isImage(file)) {
    let display = await fit(file, 3200, 'image/webp', 0.88, '#ffffff');
    let thumb = await fit(file, 480, 'image/webp', 0.8, '#ffffff');
    if (!webpOk(display)) { display = await fit(file, 3200, 'image/jpeg', 0.88, '#ffffff'); thumb = await fit(file, 480, 'image/jpeg', 0.8, '#ffffff'); }
    form.set('file', display, display.type === 'image/webp' ? 'plan.webp' : 'plan.jpg');
    form.set('thumb', thumb, thumb.type === 'image/webp' ? 'thumb.webp' : 'thumb.jpg');
    return;
  }

  // Ảnh chân dung: vuông 400×400 (cắt giữa), JPEG
  if (/^\/admin\/users\/[^/]+\/avatar$/.test(path) && isImage(file)) {
    form.set('file', await cover(file, 400, 400, 'image/jpeg', 0.85), 'avatar.jpg');
    return;
  }

  // Panorama 360°: đọc GPS/ngày/hướng từ EXIF, bản hiển thị (rộng ≤ 4096, tỉ lệ 2:1) + ảnh nhỏ 640×320
  if (/^\/admin\/projects\/[^/]+\/panoramas$/.test(path) && isImage(file)) {
    const size = await imageSize(file);
    const meta = /\.jpe?g$/i.test(file.name) || file.type === 'image/jpeg' ? await readPanoMeta(file) : null;
    const dw = Math.min(4096, Math.floor(size.width / 2) * 2);
    form.set('display', await stretch(file, dw, dw / 2, 0.85), 'display.jpg');
    form.set('thumb', await stretch(file, 640, 320, 0.78), 'thumb.jpg');
    form.set('width', String(size.width));
    form.set('height', String(size.height));
    if (meta?.lng != null && meta.lat != null) { form.set('exifLongitude', String(meta.lng)); form.set('exifLatitude', String(meta.lat)); }
    if (meta?.date) form.set('exifDate', meta.date);
    if (meta?.heading != null) form.set('exifHeading', String(meta.heading));
  }
}
