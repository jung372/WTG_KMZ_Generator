import { generateKmz } from './exporters';
import type { GenerateRequest } from './types';
self.onmessage = async (event: MessageEvent<GenerateRequest>) => {
  const { revision } = event.data;
  try {
    const result = await generateKmz(event.data);
    self.postMessage(result, { transfer: [result.bytes.buffer] });
  } catch (error) { self.postMessage({ ok: false, revision, message: error instanceof Error ? error.message : '모델 생성 실패' }); }
};
