import { strToU8, zipSync, type Zippable } from 'fflate';
import { ACCURACY, APP_VERSION, heights, MODEL_PRESETS, type TurbineSpec } from './domain';
import { buildTurbineMesh, MATERIALS, type TurbineMesh } from './geometry';
import { BATCH_KMZ_LIMITS, SINGLE_KMZ_LIMITS, SINGLE_MODEL_PATH, verifyModelLinks } from './kmzArchive';
import type { Generated, GenerateRequest } from './types';
export function xml(value: unknown) { return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;'); }
function finiteNumber(n: number) {
  if (!Number.isFinite(n)) throw new Error('유효하지 않은 출력 숫자');
  return n;
}
const num = (n: number) => Number(finiteNumber(n).toFixed(6)).toString();
export async function inputHash(spec: TurbineSpec | TurbineSpec[]) {
  const bytes = new TextEncoder().encode(JSON.stringify({ spec, generatorVersion: APP_VERSION }));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
export function writeDae(mesh: TurbineMesh) {
  const effects = Object.entries(MATERIALS).map(([id, m]) => `<effect id="${id}-fx"><profile_COMMON><technique sid="common"><phong><ambient><color>0.25 0.25 0.25 1</color></ambient><diffuse><color>${m.color.join(' ')} 1</color></diffuse><specular><color>0.08 0.08 0.08 1</color></specular><shininess><float>12</float></shininess></phong></technique></profile_COMMON></effect>`).join('');
  const materials = Object.keys(MATERIALS).map(id => `<material id="${id}" name="${id}"><instance_effect url="#${id}-fx"/></material>`).join('');
  const geometries = mesh.parts.map((p, i) => {
    const id = `g${i}`, count = p.positions.length / 3;
    const source = (suffix: string, array: number[]) => `<source id="${id}-${suffix}"><float_array id="${id}-${suffix}-array" count="${array.length}">${array.map(num).join(' ')}</float_array><technique_common><accessor source="#${id}-${suffix}-array" count="${count}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>`;
    return `<geometry id="${id}" name="${p.id}"><mesh>${source('pos', p.positions)}${source('norm', p.normals)}<vertices id="${id}-vertices"><input semantic="POSITION" source="#${id}-pos"/></vertices><triangles count="${count / 3}" material="${p.material}"><input semantic="VERTEX" source="#${id}-vertices" offset="0"/><input semantic="NORMAL" source="#${id}-norm" offset="1"/><p>${Array.from({ length: count }, (_, v) => `${v} ${v}`).join(' ')}</p></triangles></mesh></geometry>`;
  }).join('');
  const nodes = mesh.parts.map((p, i) => `<node id="part${i}" name="${p.id}" type="NODE"><instance_geometry url="#g${i}"><bind_material><technique_common><instance_material symbol="${p.material}" target="#${p.material}"/></technique_common></bind_material></instance_geometry></node>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1"><asset><contributor><authoring_tool>WTG KMZ Generator ${APP_VERSION}</authoring_tool></contributor><created>2026-11-02T00:00:00Z</created><modified>2026-11-02T00:00:00Z</modified><unit name="meter" meter="1"/><up_axis>Z_UP</up_axis></asset><library_effects>${effects}</library_effects><library_materials>${materials}</library_materials><library_geometries>${geometries}</library_geometries><library_visual_scenes><visual_scene id="Scene" name="Scene">${nodes}</visual_scene></library_visual_scenes><scene><instance_visual_scene url="#Scene"/></scene></COLLADA>`;
}
function placemark(spec: TurbineSpec, revision: number, hash: string, path: string) {
  const preset = MODEL_PRESETS[spec.modelPresetId];
  const values = { ...spec, nacellePreset: preset.label, referenceRotorDiameterM: preset.rotorDiameterM, generatorVersion: APP_VERSION, revision, inputHash: hash, accuracy: ACCURACY, customRotor: spec.rotorDiameterM !== preset.rotorDiameterM };
  const data = Object.entries(values).map(([k, v]) => `<Data name="${k}"><value>${xml(v)}</value></Data>`).join('');
  const description = `${spec.name}\n나셀 형상 ${preset.label}\n허브 높이 ${spec.hubHeightM}m / 로터 직경 ${spec.rotorDiameterM}m / 풍향 ${spec.windFromDeg}°\n${ACCURACY}\n입력 식별값: ${hash}`;
  return `<Placemark><name>${xml(spec.name)}</name><description>${xml(description)}</description><ExtendedData>${data}</ExtendedData><Model><altitudeMode>${spec.altitudeMode}</altitudeMode><Location><longitude>${finiteNumber(spec.longitude)}</longitude><latitude>${finiteNumber(spec.latitude)}</latitude><altitude>${num(heights(spec).base)}</altitude></Location><Orientation><heading>${num(spec.windFromDeg)}</heading><tilt>0</tilt><roll>0</roll></Orientation><Scale><x>1</x><y>1</y><z>1</z></Scale><Link><href>${path}</href></Link></Model></Placemark>`;
}
function documentKml(name: string, placemarks: string) {
  return `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${xml(name)}</name>${placemarks}</Document></kml>`;
}
export function writeKml(spec: TurbineSpec, revision: number, hash: string) {
  return documentKml(spec.name, placemark(spec, revision, hash, SINGLE_MODEL_PATH));
}
export function packageKmz(kml: string, dae: string | Record<string, Uint8Array>): Uint8Array {
  const models = typeof dae === 'string' ? { [SINGLE_MODEL_PATH]: strToU8(dae) } : dae;
  const limits = Object.hasOwn(models, SINGLE_MODEL_PATH) ? SINGLE_KMZ_LIMITS : BATCH_KMZ_LIMITS;
  verifyModelLinks(kml, Object.keys(models));
  const document = strToU8(kml);
  const expanded = Object.values(models).reduce((size, model) => size + model.byteLength, document.byteLength);
  if (expanded > limits.expanded) throw new Error('KMZ 모델 데이터가 너무 큽니다.');
  const fixedDate = new Date(2026, 0, 1);
  const entries: Zippable = { 'doc.kml': [document, { mtime: fixedDate }] };
  for (const [path, model] of Object.entries(models)) entries[path] = [model, { mtime: fixedDate }];
  const bytes = zipSync(entries, { level: 6 });
  if (bytes.length > limits.compressed) throw new Error('KMZ 파일이 ' + limits.compressed / (1024 * 1024) + 'MB 제한을 초과했습니다.');
  return bytes;
}

export async function generateKmz({ specs, revision, batch }: GenerateRequest): Promise<Generated> {
  const start = performance.now();
  const turbines: Generated['turbines'] = [];
  const meshes: TurbineMesh[] = [];
  const models: Record<string, Uint8Array> = {};
  const meshIndices = new Map<string, number>();
  const limits = batch ? BATCH_KMZ_LIMITS : SINGLE_KMZ_LIMITS;
  const modelPath = (index: number) => batch ? `models/turbine-${index + 1}.dae` : SINGLE_MODEL_PATH;
  let geometryMs = 0;
  let modelBytes = 0;
  for (const spec of specs) {
    const key = JSON.stringify([spec.modelPresetId, spec.presetVersion, spec.hubHeightM, spec.rotorDiameterM, spec.rotorAzimuthDeg]);
    let meshIndex = meshIndices.get(key);
    if (meshIndex === undefined) {
      const geometryStart = performance.now();
      const mesh = buildTurbineMesh(spec);
      geometryMs += performance.now() - geometryStart;
      const encoded = strToU8(writeDae(mesh));
      modelBytes += encoded.byteLength;
      if (modelBytes > limits.expanded) throw new Error('KMZ 모델 데이터가 너무 큽니다. 터빈 목록을 나누어 생성하세요.');
      meshIndex = meshes.length;
      models[modelPath(meshIndex)] = encoded;
      meshes.push(mesh);
      meshIndices.set(key, meshIndex);
    }
    turbines.push({ spec, meshIndex });
  }
  const hash = await inputHash(batch ? specs : specs[0]);
  const marks = turbines.map(({ spec, meshIndex }) => placemark(spec, revision, hash, modelPath(meshIndex)));
  const kml = documentKml(batch ? '풍력발전기 배치' : specs[0].name, marks.join(''));
  const bytes = packageKmz(kml, models);
  return { ok: true, turbines, meshes, batch, revision, bytes, hash, geometryMs, totalMs: performance.now() - start };
}
