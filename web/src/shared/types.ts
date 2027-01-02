export type WorkflowStatus = 'draft' | 'review' | 'published' | 'archived';
export type Visibility = 'public' | 'private' | 'internal';
export const ROLES = ['SUPER_ADMIN', 'ADMIN', 'GIS_EDITOR', 'SALES', 'CUSTOMER'] as const;
export type Role = (typeof ROLES)[number];
export const WORKFLOW_STATUSES: WorkflowStatus[] = ['draft', 'review', 'published', 'archived'];
export const VISIBILITIES: Visibility[] = ['public', 'private', 'internal'];

export type Permission =
  | 'admin.access'
  | 'project.read'
  | 'project.create'
  | 'project.update'
  | 'project.archive'
  /** Xoá vĩnh viễn dự án và toàn bộ dữ liệu (chỉ SUPER_ADMIN) */
  | 'project.delete'
  | 'layer.manage'
  | 'layer.publish'
  | 'user.manage'
  | 'audit.read'
  | 'property.manage'
  | 'property.status'
  | 'property.publish'
  | 'property.delete'
  | 'scene.manage'
  | 'scene.publish'
  /** Viết, sửa bài tin tức */
  | 'news.manage'
  /** Công bố / gỡ bài tin tức */
  | 'news.publish'
  /** Thêm, sửa tài liệu trong Kho tài liệu */
  | 'documents.manage'
  /** Công bố / gỡ / xoá tài liệu */
  | 'documents.publish'
  /** Cài đặt chung của website (đường dẫn mạng xã hội…) */
  | 'settings.manage'
  /** Xem / xử lý tin nhắn khách gửi ở trang Liên hệ */
  | 'contacts.manage';

/** [minLng, minLat, maxLng, maxLat] theo WGS84 */
export type BBox = [number, number, number, number];

// ---- GeoJSON tối thiểu (WGS84) ----
export interface GeoJsonGeometry {
  type: 'Point' | 'MultiPoint' | 'LineString' | 'MultiLineString' | 'Polygon' | 'MultiPolygon' | 'GeometryCollection';
  coordinates?: unknown;
  geometries?: GeoJsonGeometry[];
}
export interface GeoJsonFeature<P = Record<string, unknown>> {
  type: 'Feature';
  id?: string | number;
  geometry: GeoJsonGeometry | null;
  properties: P | null;
}
export interface GeoJsonFeatureCollection<P = Record<string, unknown>> {
  type: 'FeatureCollection';
  features: GeoJsonFeature<P>[];
}

// ---- Lớp bản đồ ----
export const LAYER_TYPES = ['geojson', 'raster_xyz', 'wms', 'vector_tiles', 'image'] as const;
export type LayerType = (typeof LAYER_TYPES)[number];
/** Loại lớp tạo tay trong form quản trị. Lớp 'image' chỉ sinh ra từ căn chỉnh JPG/PNG. */
export const MANUAL_LAYER_TYPES = ['geojson', 'raster_xyz', 'wms', 'vector_tiles'] as const;

/** Cấu hình nguồn dữ liệu của lớp (không chứa secret – mọi giá trị ở đây đều tới được trình duyệt). */
export interface LayerSource {
  /** raster_xyz / vector_tiles: URL mẫu có {z}/{x}/{y}. wms: URL gốc của dịch vụ WMS. */
  url?: string;
  attribution?: string;
  tileSize?: number;
  minzoom?: number;
  maxzoom?: number;
  /** WMS: tên lớp (tham số LAYERS) */
  wmsLayers?: string;
  wmsVersion?: '1.1.1' | '1.3.0';
  wmsFormat?: 'image/png' | 'image/jpeg';
  /** vector_tiles: tên source-layer trong tile */
  sourceLayer?: string;
  /** image: 4 góc ảnh [trên-trái, trên-phải, dưới-phải, dưới-trái] theo [kinh độ, vĩ độ] */
  coordinates?: [number, number][];
}

export interface LayerStyle {
  /** Màu chính dạng #rrggbb */
  color?: string;
  /** Độ đậm vùng tô 0–1 (polygon) */
  fillOpacity?: number;
  lineWidth?: number;
  circleRadius?: number;
}

export interface LegendItem {
  label: string;
  color: string;
}

/** Cấu hình lớp mà bản đồ cần để hiển thị. */
export interface MapLayerConfig {
  id: string;
  projectId: string;
  title: string;
  description: string | null;
  layerType: LayerType;
  source: LayerSource;
  style: LayerStyle;
  legend: LegendItem[];
  opacity: number;
  sortOrder: number;
  /** Bật mặc định khi mở bản đồ */
  isVisible: boolean;
  /** Phạm vi dữ liệu (lớp geojson), dùng cho "zoom tới lớp" */
  bbox: BBox | null;
  featureCount: number;
}

export interface AdminMapLayer extends MapLayerConfig {
  status: WorkflowStatus;
  visibility: Visibility;
  publishedAt: string | null;
  updatedAt: string;
}

export interface ProjectMapConfig {
  project: PublicProject;
  bbox: BBox | null;
  boundary: GeoJsonGeometry | null;
  layers: MapLayerConfig[];
}

/** 'project' = dự án bất động sản; 'planning' = danh mục Quy hoạch (bản đồ quy hoạch chung, không thuộc dự án) */
export const PROJECT_KINDS = ['project', 'planning'] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];

/** Danh mục Quy hoạch và các lớp đã công bố – người xem bật/tắt trên bản đồ trang chủ */
export interface PlanningCategory {
  id: string;
  name: string;
  description: string | null;
  layers: MapLayerConfig[];
}

/** Dự án như API công khai trả về (chỉ dữ liệu public/published). */
export interface PublicProject {
  id: string;
  code: string;
  name: string;
  province: string | null;
  projectType: string | null;
  description: string | null;
  /** [kinh độ, vĩ độ] theo WGS84 EPSG:4326 */
  location: [number, number] | null;
}

/** Dự án trong khu quản trị (có trạng thái, visibility, thời gian). */
export interface AdminProject extends PublicProject {
  kind: ProjectKind;
  /** Thứ tự ưu tiên (số nhỏ đứng trước); null = xếp sau */
  sortOrder: number | null;
  status: WorkflowStatus;
  visibility: Visibility;
  createdAt: string;
  updatedAt: string;
}

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  permissions: Permission[];
}

export interface AdminUser {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  projectIds: string[];
  /** Số điện thoại hiện trên tin đăng */
  phone: string | null;
  /** Ảnh chân dung (null = chưa có) */
  avatarUrl: string | null;
  /** Số tin đăng của người này (xóa người dùng phải chuyển tin cho người khác) */
  propertyCount: number;
}

export interface AuditLogEntry {
  id: string;
  actorId: string | null;
  actorEmail: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  detail: Record<string, unknown>;
  ip: string | null;
  createdAt: string;
}

// ---- File CAD/JPG và căn chỉnh (giai đoạn 3) ----
export const FILE_TYPES = ['dxf', 'dwg', 'jpg', 'png', 'pdf'] as const;
export type FileType = (typeof FILE_TYPES)[number];
export type FileStatus = 'queued' | 'processing' | 'ready' | 'failed' | 'rejected' | 'unsupported';
export type ScanStatus = 'pending' | 'clean' | 'infected' | 'skipped' | 'error';

/** Metadata do GIS worker trích xuất. */
export interface FileMetadata {
  kind?: 'image' | 'cad';
  /** Ảnh: kích thước gốc (pixel) và ảnh hiển thị đã thu nhỏ */
  width?: number;
  height?: number;
  displayWidth?: number;
  displayHeight?: number;
  format?: string;
  /** PDF: số trang, khổ trang (pt = 1/72 inch) và độ phân giải đã dùng khi chuyển trang đầu thành ảnh */
  pages?: number;
  /** Trang đang dùng làm bản vẽ và số ảnh nhỏ trang đã tạo (để chọn trang) */
  page?: number;
  pageThumbs?: number;
  pageSizePt?: [number, number];
  dpi?: number;
  /** CAD: phạm vi bản vẽ [minX, minY, maxX, maxY] theo đơn vị bản vẽ */
  extent?: [number, number, number, number] | null;
  units?: string | null;
  dxfVersion?: string | null;
  layers?: { name: string; count: number; color?: string }[];
  entityCounts?: Record<string, number>;
  skipped?: Record<string, number>;
  featureCount?: number;
  warnings?: string[];
}

export interface MapFile {
  id: string;
  projectId: string;
  lineageId: string;
  version: number;
  originalName: string;
  fileType: FileType;
  mimeType: string | null;
  sizeBytes: number;
  checksum: string;
  status: FileStatus;
  scanStatus: ScanStatus;
  metadata: FileMetadata;
  error: string | null;
  uploadedBy: string | null;
  uploadedByEmail: string | null;
  createdAt: string;
  processedAt: string | null;
}

/**
 * Hệ toạ độ nguồn của bản vẽ.
 * - local: toạ độ bản vẽ/pixel không có hệ quy chiếu → bắt buộc căn chỉnh bằng điểm khống chế.
 * - epsg: hệ đã biết (WGS84, Web Mercator, UTM).
 * - vn2000: VN-2000 với tham số khai báo rõ (kinh tuyến trục, múi chiếu); hệ thống không tự đoán.
 */
export type SourceCrs =
  | { kind: 'local' }
  | { kind: 'epsg'; code: 4326 | 3857 | 32648 | 32649; unitScale?: number }
  | { kind: 'vn2000'; lon0: number; zone: 3 | 6; towgs84?: number[]; swapXY?: boolean; unitScale?: number };

export type TransformType = 'none' | 'similarity' | 'affine';
export type GeorefStatus = 'draft' | 'review' | 'published' | 'superseded';

export interface ControlPoint {
  id: string;
  /** Toạ độ nguồn: pixel ảnh gốc (x sang phải, y xuống dưới) hoặc toạ độ bản vẽ CAD */
  src: [number, number];
  /** Toạ độ bản đồ [kinh độ, vĩ độ] WGS84 */
  dst: [number, number];
  enabled: boolean;
}

export interface PointResidual {
  id: string;
  /** Sai lệch theo hướng Đông / Bắc, đơn vị mét mặt đất */
  dx: number;
  dy: number;
  m: number;
  outlier: boolean;
}

export interface GeorefResult {
  ok: boolean;
  /** Tham số affine [a, b, c, d, e, f]: X = a·x + b·y + c, Y = d·x + e·y + f (X, Y theo EPSG:3857) */
  params: [number, number, number, number, number, number] | null;
  residuals: PointResidual[];
  rmseM: number | null;
  /** Lỗi chặn (không tính được) */
  errors: string[];
  warnings: string[];
  /** Tỉ lệ (mét/đơn vị nguồn), góc xoay (độ), độ lệch tỉ lệ X/Y (%), góc xiên (độ) */
  scale?: number;
  rotationDeg?: number;
  anisotropyPct?: number;
  shearDeg?: number;
}

export interface GeorefOptions {
  layerTitle?: string;
  visibility?: Visibility;
  color?: string;
  /** Layer CAD được đưa vào lớp công bố; trống = tất cả */
  cadLayers?: string[];
  /** Ngưỡng sai số chấp nhận (m) – chốt theo loại bản vẽ, không áp chung */
  toleranceM?: number;
  opacity?: number;
}

export interface GeorefJob {
  id: string;
  fileId: string;
  projectId: string;
  version: number;
  status: GeorefStatus;
  sourceCrs: SourceCrs;
  targetCrs: string;
  transformType: TransformType;
  controlPoints: ControlPoint[];
  result: GeorefResult | null;
  options: GeorefOptions;
  reviewNote: string | null;
  layerId: string | null;
  createdBy: string | null;
  createdByEmail: string | null;
  submittedAt: string | null;
  reviewedBy: string | null;
  reviewedByEmail: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HealthStatus {
  status: 'ok' | 'degraded';
  database: 'up' | 'down';
  time: string;
  /** Có trong /health/ready */
  storage?: 'writable' | 'error';
  /** Hàng đợi xử lý file GIS: số file đang chờ, chờ lâu nhất (phút), lỗi trong 24 giờ */
  jobs?: { queued: number; oldestQueuedMinutes: number | null; failed24h: number };
  version?: string;
}

// ---- Lô đất và sản phẩm (giai đoạn 4) ----
// Danh mục dưới đây là đề xuất ban đầu – cần bộ phận kinh doanh/pháp lý xác nhận (docs/san-pham.md).
/** Mọi loại hợp lệ (gồm cả loại cũ – vẫn giữ để dữ liệu đã nhập không bị lỗi) */
export const PROPERTY_TYPES = [
  'villa', 'townhouse', 'apartment', 'shophouse', 'residential_land', 'auction_land', 'service_land', 'other',
  'land', 'office',
] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];
/** Các loại đang dùng – hiện trong ô chọn "Loại", theo thứ tự này. land/office là loại cũ, chỉ còn để đọc dữ liệu đã nhập. */
export const PROPERTY_TYPE_OPTIONS = [
  'villa', 'townhouse', 'apartment', 'shophouse', 'residential_land', 'auction_land', 'service_land', 'other',
] as const satisfies readonly PropertyType[];
export const PROPERTY_TYPE_LABEL: Record<PropertyType, string> = {
  villa: 'Biệt thự', townhouse: 'Liền kề', apartment: 'Chung cư - Căn hộ', shophouse: 'Kiot - Cửa hàng',
  residential_land: 'Nhà đất thổ cư', auction_land: 'Đất đấu giá', service_land: 'Đất dịch vụ', other: 'Khác',
  land: 'Đất nền', office: 'Văn phòng',
};
/** Cách viết khác được chấp nhận khi nhập file CSV */
export const PROPERTY_TYPE_ALIASES: Partial<Record<PropertyType, string[]>> = {
  villa: ['BT'],
  townhouse: ['Nhà liền kề', 'LK'],
  apartment: ['Căn hộ', 'Chung cư', 'CH'],
  shophouse: ['Shophouse', 'Kiot', 'Ki ốt', 'Kiốt', 'Cửa hàng'],
  residential_land: ['Thổ cư', 'Đất thổ cư', 'Nhà thổ cư', 'Nhà đất'],
  auction_land: ['Đấu giá'],
  service_land: ['Dịch vụ'],
};

/** Hướng nhà (8 hướng) */
export const DIRECTIONS = ['east', 'west', 'south', 'north', 'northeast', 'southeast', 'northwest', 'southwest'] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const DIRECTION_LABEL: Record<Direction, string> = {
  east: 'Đông', west: 'Tây', south: 'Nam', north: 'Bắc',
  northeast: 'Đông Bắc', southeast: 'Đông Nam', northwest: 'Tây Bắc', southwest: 'Tây Nam',
};
export const DIRECTION_ALIASES: Partial<Record<Direction, string[]>> = {
  east: ['E', 'Hướng Đông'], west: ['W', 'Hướng Tây'], south: ['S', 'Hướng Nam'], north: ['N', 'Hướng Bắc'],
  northeast: ['NE', 'ĐB', 'Hướng Đông Bắc'], southeast: ['SE', 'ĐN', 'Hướng Đông Nam'],
  northwest: ['NW', 'TB', 'Hướng Tây Bắc'], southwest: ['SW', 'TN', 'Hướng Tây Nam'],
};

/** Đặc điểm lô */
export const LOT_FEATURES = ['normal', 'slot', 'corner', 'two_sides'] as const;
/** Giá trị cũ không còn để chọn, chỉ để hiển thị tin đã lưu trước đây */
export const LEGACY_LOT_FEATURES = ['garden', 'facing_road'] as const;
export type LotFeature = (typeof LOT_FEATURES)[number] | (typeof LEGACY_LOT_FEATURES)[number];
export const LOT_FEATURE_LABEL: Record<LotFeature, string> = {
  normal: 'Lô thường', slot: 'Lô xẻ khe', corner: 'Lô góc', two_sides: 'Lô 2 mặt thoáng',
  garden: 'Lô vườn hoa', facing_road: 'Đường đâm',
};
export const LOT_FEATURE_ALIASES: Partial<Record<LotFeature, string[]>> = {
  normal: ['Thường'], slot: ['Xẻ khe', 'Lô khe', 'Khe'], corner: ['Góc', 'Căn góc'],
  two_sides: ['2 mặt thoáng', 'Hai mặt thoáng', 'Lô hai mặt thoáng', '2 mặt tiền'],
};

export const TRANSACTION_TYPES = ['sale', 'rent'] as const;
export type TransactionType = (typeof TRANSACTION_TYPES)[number];
export const TRANSACTION_TYPE_LABEL: Record<TransactionType, string> = { sale: 'Bán', rent: 'Cho thuê' };

export const SALE_STATUSES = ['upcoming', 'available', 'reserved', 'deposited', 'sold', 'rented', 'unavailable'] as const;
export type SaleStatus = (typeof SALE_STATUSES)[number];
export const SALE_STATUS_LABEL: Record<SaleStatus, string> = {
  upcoming: 'Sắp mở bán', available: 'Đang mở bán', reserved: 'Đã giữ chỗ', deposited: 'Đã đặt cọc',
  sold: 'Đã bán', rented: 'Đã cho thuê', unavailable: 'Tạm ngừng',
};

/** Mọi giá trị pháp lý hợp lệ (gồm cả loại cũ – giữ để dữ liệu đã nhập không bị lỗi) */
export const LEGAL_STATUSES = ['deposit_contract', 'sale_contract', 'certificate', 'other', 'certificate_pending', 'investment_approved'] as const;
export type LegalStatus = (typeof LEGAL_STATUSES)[number];
/** Các lựa chọn đang dùng – hiện trong ô chọn "Pháp lý", theo thứ tự này */
export const LEGAL_STATUS_OPTIONS = ['deposit_contract', 'sale_contract', 'certificate', 'other'] as const satisfies readonly LegalStatus[];
export const LEGAL_STATUS_LABEL: Record<LegalStatus, string> = {
  deposit_contract: 'Hợp đồng cọc - Phiếu thu', sale_contract: 'Hợp đồng mua bán', certificate: 'Đã có sổ đỏ', other: 'Giấy tờ khác',
  certificate_pending: 'Đang làm sổ', investment_approved: 'Đã phê duyệt đầu tư',
};
/** Cách viết khác được chấp nhận khi nhập file CSV */
export const LEGAL_STATUS_ALIASES: Partial<Record<LegalStatus, string[]>> = {
  deposit_contract: ['Hợp đồng cọc', 'HĐ cọc', 'Đặt cọc', 'Phiếu thu', 'Hợp đồng đặt cọc'],
  sale_contract: ['HĐMB', 'HĐ mua bán'],
  certificate: ['Đã có sổ', 'Sổ đỏ', 'Sổ hồng', 'Có sổ', 'Đã có sổ hồng'],
  other: ['Khác'],
};

export interface Parcel {
  id: string;
  projectId: string;
  parcelCode: string;
  block: string | null;
  areaM2: number | null;
  landUse: string | null;
  attributes: Record<string, unknown>;
  propertyCount: number;
  updatedAt: string;
}

/** Sản phẩm dạng tóm tắt (danh sách, popup bản đồ). Giá null = "Liên hệ". */
export interface PropertySummary {
  id: string;
  projectId: string;
  code: string;
  title: string | null;
  propertyType: PropertyType;
  transactionType: TransactionType;
  areaM2: number | null;
  price: number | null;
  saleStatus: SaleStatus;
  legalStatus: LegalStatus | null;
  /** Đường rộng (m) */
  roadWidthM: number | null;
  direction: Direction | null;
  lotFeature: LotFeature | null;
  /** Số điện thoại liên hệ riêng (null = dùng hotline mặc định của website) */
  contactPhone: string | null;
  /** [kinh độ, vĩ độ] */
  location: [number, number];
  parcelCode: string | null;
  block: string | null;
  coverUrl: string | null;
  /** Số lượt xem (mở thẻ thông tin / trang chi tiết) */
  viewCount: number;
  /** "<tên-không-dấu>" (đặt khi công bố; sản phẩm cũ chưa có thì "<tên>-<8 ký tự đầu id>") – link /san-pham/<slug> */
  slug?: string;
}

/**
 * "Khu đô thị Thanh Hà" → "khu-do-thi-thanh-ha" (bỏ dấu tiếng Việt, chữ thường, nối bằng "-").
 * Tối đa 120 ký tự (đủ cho hầu hết tiêu đề), cắt ở ranh giới từ (giống slugify ở api/src/util.rs).
 */
export function slugify(s: string): string {
  const words = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase()
    .split(/[^a-z0-9]+/).filter(Boolean);
  let out = '';
  for (const w of words) {
    if (out.length + (out ? 1 : 0) + w.length > 120) { if (!out) out = w.slice(0, 120); break; }
    out += (out ? '-' : '') + w;
  }
  return out;
}

/** Phần tên dự án trong link /du-an/<slug> */
export const projectSlug = (p: { name: string; id: string }) => slugify(p.name) || p.id.slice(0, 8);

/** Giá trị ?du-an= ở trang Tin tức / Kho tài liệu: tên dự án không dấu (vd khu-do-thi-thanh-ha); "chung" = không thuộc dự án. */
export const catKey = (g: { projectId: string | null; projectName: string }) => (g.projectId ? projectSlug({ id: g.projectId, name: g.projectName }) : 'chung');
/** Link danh sách tin theo nhóm (khoá catKey): /tin-tuc/<tên dự án không dấu>, /tin-tuc/tin-chung; '' = tất cả. */
export const newsCatHref = (key: string) => (key ? `/tin-tuc/${key === 'chung' ? 'tin-chung' : key}` : '/tin-tuc');
export const newsListHref = (p: { id: string; name: string }) => newsCatHref(projectSlug(p));
/** Khoá nhóm từ đường dẫn /tin-tuc/<x> ('tin-chung' → 'chung'); trang khác → ''. */
export function newsCatFromPath(path: string): string {
  const m = /^\/tin-tuc\/([^/]+)$/.exec(path);
  if (!m) return '';
  const x = decodeURIComponent(m[1]);
  return x === 'tin-chung' ? 'chung' : x;
}
export const docsListHref = (p: { id: string; name: string }) => `/tai-lieu?du-an=${projectSlug(p)}`;
export const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
/** Nhóm ứng với ?du-an= (tên không dấu; link cũ dùng id dự án). */
export function findCat<T extends { projectId: string | null; projectName: string }>(groups: T[], cat: string): T | undefined {
  if (!cat) return undefined;
  return groups.find((g) => catKey(g) === cat || (g.projectId !== null && g.projectId === cat));
}
/**
 * projectId gửi API cho ?du-an=: "" = tất cả, "none" = tin/tài liệu chung, null = đang chờ tải danh sách nhóm để đổi tên ra id.
 * Tên không khớp nhóm nào → gửi nguyên chuỗi (API trả rỗng).
 */
export function catProjectId(groups: { projectId: string | null; projectName: string }[] | null, cat: string): string | null {
  if (!cat) return '';
  if (cat === 'chung') return 'none';
  if (isUuid(cat)) return cat;
  if (!groups) return null;
  return findCat(groups, cat)?.projectId ?? cat;
}

/**
 * Link trang dự án (thân thiện SEO): /du-an/khu-do-thi-thanh-ha, kèm ?property=… / ?pano=… để mở thẳng sản phẩm, ảnh 360.
 * Thiếu tên → dùng id, trang sẽ chuyển 301 về link đầy đủ.
 */
export function projectHref(p: { id: string; name?: string | null }, q?: { property?: string; pano?: string }): string {
  const qs = new URLSearchParams();
  if (q?.property) qs.set('property', q.property);
  if (q?.pano) qs.set('pano', q.pano);
  const s = qs.toString();
  return `/du-an/${p.name ? projectSlug({ name: p.name, id: p.id }) : p.id}${s ? `?${s}` : ''}`;
}

/** Link trang chi tiết sản phẩm (thân thiện SEO). Thiếu slug → dùng 8 ký tự đầu id, trang sẽ chuyển 301 về link đầy đủ. */
export function propertyHref(p: { id: string; slug?: string | null }): string {
  return `/san-pham/${p.slug || p.id.slice(0, 8)}`;
}

export interface PropertyMedia {
  id: string;
  kind: 'image' | 'document';
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  caption: string | null;
  visibility: Visibility;
  sortOrder: number;
  isCover: boolean;
  /** Ảnh: bản hiển thị / ảnh nhỏ. Tài liệu: url tải về. */
  url: string;
  thumbUrl: string | null;
  createdAt: string;
}

/** Nhân viên kinh doanh hiện trên tin đăng */
export interface PropertyAgent {
  name: string;
  phone: string | null;
  avatarUrl: string | null;
}

export interface PropertyDetail extends PropertySummary {
  description: string | null;
  /** Link video YouTube (hiện khung xem video trên trang sản phẩm) */
  videoUrl?: string | null;
  attributes: Record<string, unknown>;
  projectName: string;
  /** Hình lô hoặc vùng riêng của sản phẩm (nếu có) */
  shape: GeoJsonGeometry | null;
  media: PropertyMedia[];
  /** Panorama 360 công khai gắn với sản phẩm */
  panoramas: { id: string; title: string; thumbUrl: string }[];
  /** Ngày đăng: thời điểm sản phẩm được công bố (tự động) */
  publishedAt: string | null;
  /** Nhân viên kinh doanh đăng tin (người tạo sản phẩm) */
  agent: PropertyAgent | null;
}

export interface AdminProperty extends PropertySummary {
  /** Tên / mã dự án chứa sản phẩm (dùng cho danh mục sản phẩm chung) */
  projectName: string;
  projectCode: string;
  status: WorkflowStatus;
  visibility: Visibility;
  pricePublic: boolean;
  parcelId: string | null;
  description: string | null;
  /** Link video YouTube (hiện khung xem video trên trang sản phẩm) */
  videoUrl?: string | null;
  attributes: Record<string, unknown>;
  hasFootprint: boolean;
  publishedAt: string | null;
  updatedAt: string;
  /** Người đăng tin (id) – người đăng được xoá tin của mình */
  createdBy?: string | null;
}

export interface AdminPropertyDetail extends AdminProperty {
  shape: GeoJsonGeometry | null;
  media: PropertyMedia[];
  history: PropertyHistoryEntry[];
}

export interface PropertyHistoryEntry {
  id: string;
  field: string;
  oldValue: string | null;
  newValue: string | null;
  source: 'manual' | 'import' | 'bulk';
  note: string | null;
  changedBy: string | null;
  changedByEmail: string | null;
  changedAt: string;
}

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface ImportIssue {
  /** Số dòng trong file (dòng tiêu đề = 1) hoặc số thứ tự đối tượng */
  row: number;
  field?: string;
  message: string;
}

export interface ImportResult {
  dryRun: boolean;
  total: number;
  created: number;
  updated: number;
  unchanged: number;
  errors: ImportIssue[];
  warnings: ImportIssue[];
  /** Vài dòng đầu đã đọc được, để người dùng kiểm tra trước khi nhập thật */
  preview: Record<string, unknown>[];
}

// ---- 3D & panorama 360 (giai đoạn 5) ----

export type ModelType = 'glb' | 'tiles3d';

/** Đặt mô hình trong không gian: gốc WGS84 + độ cao (m), góc xoay (độ), tỉ lệ. */
export interface ModelTransform {
  longitude: number | null;
  latitude: number | null;
  height: number;
  heading: number;
  pitch: number;
  roll: number;
  scale: number;
}

/** Mô hình 3D như API công khai trả về (đã công bố). */
export interface Model3D extends ModelTransform {
  id: string;
  projectId: string;
  title: string;
  description: string | null;
  modelType: ModelType;
  /** GLB: /api/v1/models-3d/:id/file; 3D Tiles: URL tileset.json */
  url: string;
  propertyId: string | null;
  propertyCode: string | null;
  isVisible: boolean;
  version: number;
}

export interface AdminModel3D extends Model3D {
  status: WorkflowStatus;
  visibility: Visibility;
  originalName: string | null;
  sizeBytes: number | null;
  info: Record<string, unknown>;
  parcelId: string | null;
  publishedAt: string | null;
  updatedAt: string;
}

/** Dự án công khai có ảnh 360 (dùng cho nút 360 ở trang chủ) */
export interface PanoramaProject {
  projectId: string;
  projectName: string;
  province: string | null;
  count: number;
  /** Ảnh 360 mở đầu tiên */
  panoramaId: string;
  thumbUrl: string;
}

export interface Panorama {
  id: string;
  projectId: string;
  title: string;
  description: string | null;
  /** [kinh độ, vĩ độ] */
  location: [number, number];
  /** Hướng của tâm ảnh, độ theo chiều kim đồng hồ từ Bắc */
  heading: number;
  captureDate: string | null;
  propertyId: string | null;
  propertyCode: string | null;
  imageUrl: string;
  thumbUrl: string;
  /** Độ rộng ảnh hiển thị (px) – trình xem dùng để chọn độ phân giải */
  displayWidth: number;
}

export interface AdminPanorama extends Panorama {
  status: WorkflowStatus;
  visibility: Visibility;
  parcelId: string | null;
  originalName: string;
  width: number;
  height: number;
  sizeBytes: number;
  publishedAt: string | null;
  updatedAt: string;
}

/** Công trình dựng khối từ hình lô sản phẩm (chế độ 3D khi chưa có mô hình chi tiết) */
export interface BuildingProps {
  id: string;
  code: string;
  saleStatus: SaleStatus;
  propertyType: PropertyType;
  /** Chiều cao dựng khối (m) */
  height: number;
}

// ---------------- Công cụ phân tích ----------------

/** Bán kính phân tích mặc định (m) */
export const ANALYSIS_RADII = [500, 1000, 3000, 5000] as const;

/** Thống kê dữ liệu công khai trong một vùng bán kính quanh một điểm (tính dồn: vùng 1 km gồm cả vùng 500 m). */
export interface RadiusZoneStats {
  radiusM: number;
  /** Số dự án công khai có vị trí trong vùng */
  projects: number;
  /** Số sản phẩm công khai trong vùng */
  properties: number;
  /** Trong đó đang mở bán */
  available: number;
  /** Giá chào bán (bán, có công khai giá) thấp nhất / cao nhất, VND */
  minPrice: number | null;
  maxPrice: number | null;
  /** Giá chào bán trung bình theo m² (VND/m²) */
  avgPricePerM2: number | null;
}

export interface NearbyProject {
  id: string;
  code: string;
  name: string;
  distanceM: number;
}

export interface RadiusAnalysis {
  center: [number, number];
  zones: RadiusZoneStats[];
  /** Dự án công khai trong vùng lớn nhất, gần nhất trước */
  nearbyProjects: NearbyProject[];
}

export interface ComparedProject {
  id: string;
  code: string;
  name: string;
  province: string | null;
  projectType: string | null;
  location: [number, number] | null;
  /** Diện tích theo ranh giới (ha) */
  areaHa: number | null;
  properties: number;
  available: number;
  minPrice: number | null;
  maxPrice: number | null;
  avgPricePerM2: number | null;
  /** Số dự án công khai khác trong bán kính 3 km */
  projectsWithin3km: number;
  /** Trung tâm đô thị gần nhất và khoảng cách đường chim bay */
  landmark: { name: string; distanceM: number } | null;
}

export interface ProjectComparison {
  projects: ComparedProject[];
  /** Khoảng cách đường chim bay giữa từng cặp dự án */
  distances: { a: string; b: string; distanceM: number }[];
}

// ---- Tin tức ----
export type NewsStatus = 'draft' | 'published' | 'archived';

/** Bài tin tức trong danh sách (công khai) */
export interface NewsSummary {
  id: string;
  slug: string;
  title: string;
  summary: string | null;
  coverUrl: string | null;
  /** Các dự án của bài (công khai: chỉ dự án đang công khai); rỗng = tin chung */
  projects: { id: string; name: string }[];
  publishedAt: string | null;
  viewCount: number;
  authorName: string | null;
  /** Tin nổi bật (hiện ở khối đầu trang Tin tức) */
  featured: boolean;
}

export interface NewsDetail extends NewsSummary {
  /** Nội dung Markdown đơn giản */
  content: string;
  coverLargeUrl: string | null;
  related: NewsSummary[];
}

/** Nhóm tin theo dự án (tab phân loại ở trang Tin tức) */
export interface NewsCategory {
  projectId: string | null;
  projectName: string;
  count: number;
}

/** Tab phân loại + tổng số bài (bài nhiều dự án được đếm ở mỗi dự án, tổng chỉ đếm 1 lần) */
export interface NewsCategories {
  total: number;
  groups: NewsCategory[];
}

export interface AdminNews extends NewsSummary {
  status: NewsStatus;
  content: string;
  coverImageId: string | null;
  createdAt: string;
  updatedAt: string;
}

// ---- Kho tài liệu ----
export type DocumentStatus = 'draft' | 'published' | 'archived';

/** Các kênh mạng xã hội có nút ở đầu trang (thứ tự hiển thị). */
export const SOCIAL_NETWORKS = ['facebook', 'tiktok', 'youtube'] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];
/** Đường dẫn từng kênh; null = chưa có, nút không hiện. */
export type SocialLinks = Record<SocialNetwork, string | null>;

/** Thông tin công ty ở trang Liên hệ (Quản trị → Cài đặt); null = chưa nhập, không hiện. */
export const CONTACT_FIELDS = ['companyName', 'hotline', 'email', 'zalo', 'address', 'workingHours', 'mapUrl'] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];
export type ContactInfo = Record<ContactField, string | null>;

export interface SiteSettings {
  social: SocialLinks;
  contact: ContactInfo;
}

// ---- Liên hệ (khách gửi từ trang /lien-he) ----
export type ContactStatus = 'new' | 'done' | 'spam';
export const CONTACT_STATUS_LABEL: Record<ContactStatus, string> = { new: 'Chưa xử lý', done: 'Đã liên hệ lại', spam: 'Rác' };

export interface ContactRequest {
  fullName: string;
  phone: string;
  email?: string | null;
  /** Dự án khách quan tâm (dự án công khai) */
  projectId?: string | null;
  message?: string | null;
  /** Ô ẩn chống máy gửi rác – người thật luôn để trống */
  website?: string;
}

export interface ContactMessage {
  id: string;
  fullName: string;
  phone: string;
  email: string | null;
  projectId: string | null;
  projectName: string | null;
  message: string | null;
  status: ContactStatus;
  /** Ghi chú nội bộ của người xử lý */
  note: string | null;
  createdAt: string;
  handledAt: string | null;
  handledByName: string | null;
}

export interface ContactPage extends Page<ContactMessage> {
  /** Số liên hệ chưa xử lý (mọi trang) */
  newCount: number;
}

/** Loại tài liệu (mã lưu trong CSDL → tên hiển thị) */
export const DOCUMENT_CATEGORIES = {
  'so-do': 'Sơ đồ – Bản vẽ',
  'bieu-mau': 'Hợp đồng – Biểu mẫu',
  'van-ban': 'Văn bản – Thông báo',
  khac: 'Khác',
} as const;
export type DocumentCategory = keyof typeof DOCUMENT_CATEGORIES;

/** Tài liệu trong danh sách (công khai) */
export interface DocumentSummary {
  id: string;
  title: string;
  description: string | null;
  category: DocumentCategory;
  /** Các dự án của tài liệu (công khai: chỉ dự án đang công khai); rỗng = tài liệu chung */
  projects: { id: string; name: string }[];
  fileName: string | null;
  /** Đuôi file viết thường, không có dấu chấm (pdf, docx, xlsx…) */
  fileExt: string | null;
  fileSize: number | null;
  /** Địa chỉ tải file (thêm ?inline=1 để xem PDF/ảnh ngay trên trình duyệt); null = chưa có file */
  fileUrl: string | null;
  /** Tất cả file của tài liệu theo thứ tự (file đầu tiên = fileName/fileUrl ở trên); rỗng = chưa có file */
  files: DocumentFile[];
  /** Tải cả bộ thành một file .zip – chỉ có khi tài liệu có từ 2 file */
  bundleUrl: string | null;
  publishedAt: string | null;
  downloadCount: number;
  updatedAt: string;
  /** "<tên-không-dấu>-<8 ký tự đầu id>" – trang xem tài liệu /tai-lieu/<slug> */
  slug?: string;
}

/** Link trang xem tài liệu (thân thiện SEO). Thiếu slug → 8 ký tự đầu id, trang sẽ chuyển 301 về link đầy đủ. */
export function documentHref(d: { id: string; slug?: string | null }): string {
  return `/tai-lieu/${d.slug || d.id.slice(0, 8)}`;
}

/** Một file trong tài liệu. id = 'main' cho file đầu tiên. */
export interface DocumentFile {
  id: string;
  name: string;
  ext: string;
  size: number;
  /** Thêm &inline=1 để xem PDF/ảnh ngay trên trình duyệt */
  url: string;
}

/** Nhóm tài liệu theo dự án (tab phân loại ở trang Kho tài liệu) */
export interface DocumentProjectGroup {
  projectId: string | null;
  projectName: string;
  count: number;
}

/** Tab phân loại + tổng số tài liệu (một tài liệu nhiều dự án được đếm ở mỗi dự án, tổng chỉ đếm 1 lần) */
export interface DocumentGroups {
  total: number;
  groups: DocumentProjectGroup[];
}

export interface AdminDocument extends DocumentSummary {
  /** Thứ tự tự sắp trong Kho tài liệu (null = theo ngày) */
  sortOrder?: number | null;
  /** Số thứ tự trong toàn kho (1 = đầu) */
  position?: number;
  status: DocumentStatus;
  fileVersion: number;
  authorName: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------- Cao tầng (chung cư)

export interface HighriseUnit {
  id: string;
  floor: number;
  /** Trục căn, VD "01", "05A" */
  axis: string;
  code: string;
  /** Loại căn, VD "2N2VS" */
  unitType: string | null;
  /** Diện tích thông thủy (m²) */
  areaNet: number | null;
  /** Diện tích tim tường (m²) */
  areaGross: number | null;
  direction: string | null;
  view: string | null;
  /** null khi giá không công khai (trang công khai) */
  price: number | null;
  pricePublic: boolean;
  saleStatus: SaleStatus;
  /** Nhân viên Kinh doanh đăng căn (null: căn nhập từ file) – trang công khai hiện để khách gọi thẳng */
  agent: PropertyAgent | null;
  note?: string | null;
  updatedAt?: string;
  /** Quản trị: quy trình duyệt căn do Kinh doanh đăng */
  status?: UnitWorkflow;
  createdBy?: string | null;
  reviewNote?: string | null;
}
export type UnitWorkflow = 'draft' | 'review' | 'published' | 'rejected';
export const UNIT_WORKFLOW_LABEL: Record<UnitWorkflow, string> = { draft: 'Nháp', review: 'Chờ duyệt', published: 'Đã duyệt', rejected: 'Bị trả lại' };

export interface HighriseImage {
  id: string;
  /** floor = mặt bằng tầng, layout = layout căn */
  kind: 'floor' | 'layout';
  title: string | null;
  floorFrom: number | null;
  floorTo: number | null;
  axes: string[];
  width: number | null;
  height: number | null;
  sortOrder: number;
  url: string;
  thumbUrl: string;
  /** Vị trí ảnh trên bản đồ (đặt trong quản trị): tâm, bề rộng (m), góc xoay theo chiều kim đồng hồ (độ) */
  placement?: ImagePlacement | null;
  /** Vị trí trục căn trên ảnh mặt bằng: {"01": [x, y]} (điểm) hoặc {"01": [[x, y], …]} (ranh căn); x/y tỉ lệ 0..1 theo bề rộng/chiều cao ảnh */
  axisPoints?: Record<string, AxisMark> | null;
  /** Mô hình 3D căn dựng từ ảnh layout (chỉ ảnh layout) */
  model3d?: UnitModel3D | null;
}

/** Căn hộ 3D vẽ trên ảnh layout: ranh sàn + đoạn tường (x, y: 0..1 theo ảnh), diện tích (m²) để quy ảnh ra mét, cao tường (m). */
export type OpeningKind = 'window' | 'railing' | 'door';
export interface UnitOpening { k: OpeningKind; p: [number, number][] }

export interface UnitModel3D {
  ring: [number, number][];
  walls: [[number, number], [number, number]][];
  /** Khối tường đặc (vùng tô kín trên ảnh) */
  solids?: [number, number][][];
  /** Cửa sổ kính, lan can ban công (cao 1 m), cửa ra vào – vùng trên ảnh */
  openings?: UnitOpening[];
  /** Dựng tường bao theo ranh sàn (mặc định có) */
  outer?: boolean;
  area: number;
  height: number;
}

/** Vị trí một trục căn trên ảnh mặt bằng: điểm [x, y] hoặc ranh căn [[x, y], …] (x, y: 0..1 từ góc trên trái ảnh) */
export type AxisMark = [number, number] | [number, number][];

/** Chỉ các trục đã vẽ ranh căn (bỏ dữ liệu cũ dạng một điểm). */
export function axisRings(m: Record<string, AxisMark> | null | undefined): Record<string, [number, number][]> {
  const out: Record<string, [number, number][]> = {};
  for (const [k, v] of Object.entries(m ?? {})) if (Array.isArray(v[0])) out[k] = v as [number, number][];
  return out;
}

/** Tâm và ranh (nếu có) của vị trí trục căn. */
export function axisShape(m: AxisMark): { c: [number, number]; ring: [number, number][] | null } {
  if (!Array.isArray(m[0])) return { c: m as [number, number], ring: null };
  const r = m as [number, number][];
  let a = 0, cx = 0, cy = 0;
  r.forEach(([x1, y1], i) => { const [x2, y2] = r[(i + 1) % r.length]; const k = x1 * y2 - x2 * y1; a += k; cx += (x1 + x2) * k; cy += (y1 + y2) * k; });
  const c: [number, number] = Math.abs(a) > 1e-9 ? [cx / (3 * a), cy / (3 * a)] : [r.reduce((s, p) => s + p[0], 0) / r.length, r.reduce((s, p) => s + p[1], 0) / r.length];
  return { c, ring: r };
}

export interface ImagePlacement { lng: number; lat: number; width: number; rotation: number }

/** Phần tòa trong link: "B1.2 CHC01" → "b1-2-chc01" */
export const buildingSlug = (b: { code: string }) => slugify(b.code);
/** Phần căn trong link: tầng + trục, VD tầng 14 trục 01 → "1401" */
export const unitSlug = (u: { floor: number; axis: string }) => `${u.floor}${u.axis}`.toLowerCase();

/**
 * Link trang Cao tầng: /cao-tang/<dự-án>/<tòa>[/<căn>], VD /cao-tang/khu-do-thi-thanh-ha/b1-2-chc01/1401.
 * Đang lọc một tầng (chưa chọn căn) → thêm ?tang=<số tầng>.
 */
export function highriseHref(b: { code: string; projectId: string; projectName: string }, opt?: { floor?: number | null; unit?: { floor: number; axis: string } | null }): string {
  const base = `/cao-tang/${projectSlug({ name: b.projectName, id: b.projectId })}/${buildingSlug(b)}`;
  if (opt?.unit) return `${base}/${unitSlug(opt.unit)}`;
  return opt?.floor ? `${base}?tang=${opt.floor}` : base;
}

export interface HighriseBuilding {
  id: string;
  projectId: string;
  projectName: string;
  code: string;
  name: string;
  /** Cụm tòa (gom nhãn trên bản đồ), VD "B2.1 HH03" */
  block: string | null;
  floors: number;
  podiumFloors: number;
  floorHeight: number;
  footprint: GeoJsonGeometry | null;
  description: string | null;
  status: 'draft' | 'published';
  sortOrder: number | null;
  unitCount: number;
  availableCount: number;
  /** Số căn Kinh doanh gửi đang chờ duyệt */
  reviewCount?: number;
  priceFrom: number | null;
  updatedAt: string;
}

export interface HighriseBuildingDetail extends HighriseBuilding {
  units: HighriseUnit[];
  images: HighriseImage[];
}

/** Ảnh mặt bằng của một tầng: ảnh "floor" có phạm vi tầng chứa tầng đó (phạm vi hẹp nhất trước). */
export function floorPlansFor(images: HighriseImage[], floor: number): HighriseImage[] {
  return images
    .filter((i) => i.kind === 'floor' && i.floorFrom != null && i.floorTo != null && floor >= i.floorFrom && floor <= i.floorTo)
    .sort((a, b) => (a.floorTo! - a.floorFrom!) - (b.floorTo! - b.floorFrom!) || a.sortOrder - b.sortOrder);
}

/** Ảnh layout của một căn: theo trục (và tầng nếu ảnh có giới hạn tầng). */
export function layoutsFor(images: HighriseImage[], u: Pick<HighriseUnit, 'axis' | 'floor'>): HighriseImage[] {
  return images.filter((i) => i.kind === 'layout' && i.axes.includes(u.axis)
    && (i.floorFrom == null || u.floor >= i.floorFrom) && (i.floorTo == null || u.floor <= i.floorTo));
}

/** "2N2VS" → 2 phòng ngủ (dùng cho bộ lọc); "Studio"/"ST" → 0. */
export function bedroomsOf(unitType: string | null): number | null {
  if (!unitType) return null;
  if (/^(studio|st)\b/i.test(unitType.trim())) return 0;
  const m = unitType.match(/(\d+)\s*(N|PN|BR)/i);
  return m ? Number(m[1]) : null;
}
