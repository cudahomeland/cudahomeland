// Luồng nền dựng tile lớp ảnh quy hoạch (xem buildTilesOffThread trong processor.ts).
import { buildLayerTiles, type TileJob, type TileSource } from './tiles';

self.onmessage = async (e: MessageEvent<{ job: TileJob; src: TileSource }>) => {
  try {
    const n = await buildLayerTiles(e.data.job, (m) => self.postMessage({ type: 'progress', m }), e.data.src);
    self.postMessage({ type: 'done', n });
  } catch (err) {
    self.postMessage({ type: 'error', m: (err as Error).message });
  }
};
