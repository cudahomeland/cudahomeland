// Luồng nền xử lý bản vẽ tải lên (xem processFileOffThread trong process.ts).
import { processFile, type FileKind, type ProcessOptions } from './process';

self.onmessage = async (e: MessageEvent<{ blob: Blob; kind: FileKind; opts: ProcessOptions }>) => {
  try {
    const { blob, kind, opts } = e.data;
    const form = await processFile(blob, kind, { ...opts, onProgress: (m, info) => self.postMessage({ type: 'progress', m, info }) });
    self.postMessage({ type: 'done', entries: [...form.entries()] });
  } catch (err) {
    self.postMessage({ type: 'error', m: String((err as Error)?.message || err) + ' @ ' + String((err as Error)?.stack ?? '').slice(0, 300) });
  }
};
