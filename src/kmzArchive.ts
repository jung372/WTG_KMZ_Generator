import { strFromU8, unzipSync } from 'fflate';

export const SINGLE_MODEL_PATH = 'models/turbine.dae';
const MiB = 1024 * 1024;
export const SINGLE_KMZ_LIMITS = { compressed: 5 * MiB, expanded: 16 * MiB };
export const BATCH_KMZ_LIMITS = { compressed: 24 * MiB, expanded: 96 * MiB };
const MODEL_PATH = /^models\/turbine(?:-[1-9]\d*)?\.dae$/;

export function verifyModelLinks(kml: string, paths: string[]) {
  const links = [...kml.matchAll(/<href>([^<]+)<\/href>/g)].map(match => match[1]);
  const modelCount = [...kml.matchAll(/<Model>/g)].length;
  const used = new Set(links);
  if (!kml.includes('<kml ') || !modelCount || modelCount !== links.length ||
      (paths.includes(SINGLE_MODEL_PATH) && (paths.length !== 1 || modelCount !== 1)) ||
      used.size !== paths.length || paths.some(path => !MODEL_PATH.test(path) || !used.has(path))) {
    throw new Error('KML과 DAE 모델 파일의 연결을 확인하세요.');
  }
}

export function validateKmzArchive(bytes: Uint8Array) {
  if (bytes.length < 20 || bytes.length > BATCH_KMZ_LIMITS.compressed) throw new Error('KMZ 크기 오류');
  const paths: string[] = [];
  const seen = new Set<string>();
  let expanded = 0;
  const files = unzipSync(bytes, { filter: entry => {
    const { name, originalSize } = entry;
    expanded += originalSize;
    if (seen.has(name) || (name !== 'doc.kml' && !MODEL_PATH.test(name)) || expanded > BATCH_KMZ_LIMITS.expanded) {
      throw new Error('허용되지 않은 KMZ 구성');
    }
    seen.add(name);
    if (name !== 'doc.kml') paths.push(name);
    return true;
  } });
  if (!files['doc.kml'] || paths.some(path => !strFromU8(files[path].subarray(0, 256)).includes('<COLLADA '))) {
    throw new Error('KMZ 필수 파일 누락');
  }
  verifyModelLinks(strFromU8(files['doc.kml']), paths);
  if (paths.length === 1 && paths[0] === SINGLE_MODEL_PATH &&
      (bytes.length > SINGLE_KMZ_LIMITS.compressed || expanded > SINGLE_KMZ_LIMITS.expanded)) {
    throw new Error('단일 KMZ 크기 오류');
  }
}
