// Dựng một lớp ảnh quy hoạch thật qua API: tải ảnh (kèm kết quả xử lý như trình duyệt) → căn chỉnh affine 4 điểm
// → gửi duyệt → ADMIN duyệt (tạo lớp ảnh). Dùng chung cho test API và test cache tile ở proxy website.
import { expect, type APIRequestContext } from '@playwright/test';
import { P, PNG_1x1, login, ok, uniq, type Fixtures } from '../helpers';

export type ImageLayer = { layerId: string; fileId: string; clipKey: string; projectId: string };

// Ảnh 2000×1500 px phủ ~1 km quanh tâm dự án pub (105.83, 21.025); 0.52 m/px theo cả hai trục
const W = 2000, H = 1500;
const WEST = 105.825, EAST = 105.835, NORTH = 21.0285, SOUTH = 21.0215;

/** image: ảnh gốc thật (PNG đúng kích thước W×H) thay cho PNG 1×1 – để trình duyệt dựng tile thật. */
export async function createImageLayer(f: Fixtures, visibility: 'public' | 'private' = 'public', image?: Buffer): Promise<ImageLayer> {
  const gis = await login(f.users.gis.email);
  const admin = await login(f.users.admin.email);
  const projectId = f.projects.pub;
  const file = await ok(
    gis.post(`${P}/admin/projects/${projectId}/files`, {
      multipart: {
        // nội dung khác nhau mỗi lần để không bị coi là trùng file
        file: { name: `quy-hoach-${uniq()}.png`, mimeType: 'image/png', buffer: image ?? Buffer.concat([PNG_1x1, Buffer.from(uniq())]) },
        status: 'ready',
        metadata: JSON.stringify({ width: W, height: H }),
        display: { name: 'display.png', mimeType: 'image/png', buffer: PNG_1x1 },
      },
    }),
    201,
  );
  expect(file.status).toBe('ready');
  const job = await ok(gis.post(`${P}/admin/files/${file.id}/georeference`, { data: { transformType: 'affine' } }), 201);
  await ok(gis.patch(`${P}/admin/georeference/${job.id}`, { data: { options: { layerTitle: `Ảnh quy hoạch ${uniq()}`, visibility, opacity: 0.8 } } }));
  const pts: [number, number, number, number][] = [
    [0, 0, WEST, NORTH], [W, 0, EAST, NORTH], [W, H, EAST, SOUTH], [0, H, WEST, SOUTH],
  ];
  const cp = await ok(gis.post(`${P}/admin/georeference/${job.id}/control-points`, {
    data: { points: pts.map(([x, y, lng, lat], i) => ({ id: String.fromCharCode(65 + i), src: [x, y], dst: [lng, lat], enabled: true })) },
  }));
  expect(cp.result?.ok ?? cp.job?.result?.ok, JSON.stringify(cp).slice(0, 400)).toBe(true);
  await ok(gis.post(`${P}/admin/georeference/${job.id}/submit`));
  const approved = await ok(admin.post(`${P}/admin/georeference/${job.id}/approve`));
  const layerId: string = approved.layerId ?? approved.job?.layerId;
  expect(layerId, JSON.stringify(approved).slice(0, 400)).toBeTruthy();
  const queue: { layerId: string; clipKey: string }[] = await ok(gis.get(`${P}/admin/layers/tile-queue`));
  const q = queue.find((x) => x.layerId === layerId);
  expect(q, 'lớp ảnh mới phải nằm trong hàng đợi dựng tile').toBeTruthy();
  return { layerId, fileId: file.id, clipKey: q!.clipKey, projectId };
}

/** Ô tile Web Mercator chứa điểm (lng, lat). */
export function tileOf(lng: number, lat: number, z: number) {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  return { z, x: Math.floor(((lng + 180) / 360) * n), y: Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n) };
}

/** Gửi tile WebP lên (giống trình duyệt quản trị dựng xong). */
export async function uploadTiles(ctx: APIRequestContext, layer: ImageLayer, tiles: { z: number; x: number; y: number; data: Buffer }[], extra: Record<string, string> = {}) {
  const multipart: Record<string, string | { name: string; mimeType: string; buffer: Buffer }> = {
    clipKey: layer.clipKey,
    tiles: tiles.map((t) => `${t.z}/${t.x}/${t.y}`).join(','),
    ...extra,
  };
  for (const t of tiles) multipart[`${t.z}/${t.x}/${t.y}`] = { name: `${t.y}.webp`, mimeType: 'image/webp', buffer: t.data };
  return ctx.post(`${P}/admin/layers/${layer.layerId}/tiles`, { multipart });
}
