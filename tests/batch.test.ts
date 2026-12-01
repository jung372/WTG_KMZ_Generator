import { DOMParser } from '@xmldom/xmldom';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import { validateSaveRequest } from '../electron/saveKmz';
import { csvTemplate, decodeCsv, importCsv } from '../src/csv';
import { DEFAULT_FORM, MODEL_PRESETS, validateForm, type ModelPresetId } from '../src/domain';
import { generateKmz } from '../src/exporters';
import { buildTurbineMesh } from '../src/geometry';

const VESTAS = 'vestas-v162-concept';
const SGRE = 'sgre-sg170-concept';
const spec = (model: ModelPresetId, overrides: Partial<typeof DEFAULT_FORM> = {}) =>
  validateForm({ ...DEFAULT_FORM, rotorDiameterM: String(MODEL_PRESETS[model].rotorDiameterM), ...overrides }, model).spec!;

describe('CSV template and import', () => {
  test('template contains Excel BOM, thirty numbers and exactly one sample coordinate pair', () => {
    const template = csvTemplate();
    expect(template.charCodeAt(0)).toBe(0xfeff);
    const [header, ...rows] = template.slice(1).trimEnd().split('\r\n');
    expect(header).toBe('터빈번호,위도,경도');
    expect(rows).toEqual(['1,36.000000,129.000000', ...Array.from({ length: 29 }, (_, i) => (i + 2) + ',,')]);
    expect(importCsv(template)).toEqual({ rows: [{ name: '1', latitude: '36.000000', longitude: '129.000000' }], errors: [] });
  });

  test('accepts quoted/reordered columns, a blank row, decimal coordinates and leading zeroes', () => {
    expect(importCsv('"경도",위도,터빈번호\n129.123456789,36,001\n\n180,-90,"B,""2"""')).toEqual({
      rows: [
        { name: '001', latitude: '36', longitude: '129.123456789' },
        { name: 'B,"2"', latitude: '-90', longitude: '180' },
      ],
      errors: [],
    });
  });

  test('reports physical row numbers and refuses incomplete, out-of-range and duplicate rows', () => {
    const result = importCsv('터빈번호,위도,경도\r\n001,36,129\r\n\r\n002,35,\r\n001,34,128\r\n003,91,181');
    expect(result.rows).toEqual([]);
    expect(result.errors).toEqual([
      expect.stringContaining('4행 경도'),
      expect.stringContaining('5행: 터빈 번호 001이(가) 2행과 중복'),
      expect.stringContaining('6행 위도'),
      expect.stringContaining('6행 경도'),
    ]);
    expect(importCsv('터빈번호,위도,경도\n"01,36,129').errors[0]).toContain('2행');
    expect(importCsv('터빈번호,위도,경도\n01,,').errors[0]).toContain('입력된 터빈이 없습니다');
    expect(importCsv('터빈번호,위도,경도\n01,0x12,129').errors[0]).toContain('2행 위도');
  });

  test('reads CSV saved with the Korean legacy Excel encoding', () => {
    const bytes = Uint8Array.from(Buffer.from('c5cdbaf3b9f8c8a32cc0a7b5b52cb0e6b5b50d0a312c33362c313239', 'hex'));
    expect(importCsv(decodeCsv(bytes.buffer)).rows).toHaveLength(1);
  });
});

describe('mixed model geometry and KMZ', () => {
  test('changing diameter only changes the rotor geometry of the selected nacelle preset', () => {
    const a = buildTurbineMesh(spec(VESTAS));
    const b = buildTurbineMesh(spec(VESTAS, { rotorDiameterM: '150' }));
    const sgre = buildTurbineMesh(spec(SGRE));
    expect(a.rotorRadius).toBe(81);
    expect(b.rotorRadius).toBe(75);
    expect(a.parts.filter(part => part.id.startsWith('vestas-'))).toEqual(b.parts.filter(part => part.id.startsWith('vestas-')));
    expect(a.parts.find(part => part.id === 'blade-0')?.positions).not.toEqual(b.parts.find(part => part.id === 'blade-0')?.positions);
    expect(sgre.parts.find(part => part.id === 'sgre-underbody-box')).toBeDefined();
    expect(sgre.parts.filter(part => part.id.startsWith('sgre-rear-opening-') && part.material === 'dark')).toHaveLength(4);
  });

  test('stores per-turbine coordinates and settings while reusing only identical DAE geometry', async () => {
    const specs = [
      spec(VESTAS, { name: '001', longitude: '129.123456789' }),
      spec(VESTAS, { name: '002', latitude: '36.02', windFromDeg: '90' }),
      spec(VESTAS, { name: '003', latitude: '36.03', rotorDiameterM: '150' }),
      spec(SGRE, { name: '004', latitude: '36.04' }),
    ];
    const result = await generateKmz({ specs, revision: 3, batch: true });
    const files = unzipSync(result.bytes);
    const kml = strFromU8(files['doc.kml']);
    const doc = new DOMParser().parseFromString(kml, 'application/xml');
    const marks = Array.from(doc.getElementsByTagName('Placemark'));
    const value = (index: number, tag: string) => marks[index].getElementsByTagName(tag)[0].textContent;
    expect(marks.map((_, i) => value(i, 'name'))).toEqual(['001', '002', '003', '004']);
    expect(value(0, 'longitude')).toBe('129.123456789');
    expect(value(1, 'heading')).toBe('90');
    expect(value(0, 'href')).toBe(value(1, 'href'));
    expect(new Set(marks.map((_, i) => value(i, 'href'))).size).toBe(3);
    expect(Object.keys(files)).toHaveLength(4);
    expect(kml).toContain('name="rotorDiameterM"><value>150</value>');
    expect(kml).toContain('name="customRotor"><value>true</value>');
    expect(strFromU8(files[value(3, 'href')!])).toContain('sgre-underbody-box');
    const request = { requestId: 'test-batch', revision: 3, suggestedName: 'WTG_배치_4기.kmz', bytes: result.bytes };
    expect(validateSaveRequest(request)).toEqual(request);
    const broken = { ...files, 'doc.kml': strToU8(kml.replace('models/turbine-3.dae', 'models/turbine-999.dae')) };
    expect(() => validateSaveRequest({ ...request, bytes: zipSync(broken) })).toThrow('연결');
  });

  test('generates and passes desktop validation for all 30 rows with distinct rotor sizes', async () => {
    const specs = Array.from({ length: 30 }, (_, i) => spec(i % 2 ? VESTAS : SGRE, {
      name: String(i + 1), latitude: String(36 + i / 1000), rotorDiameterM: String(150 + i),
    }));
    const result = await generateKmz({ specs, revision: 4, batch: true });
    expect(result.turbines).toHaveLength(30);
    expect(result.meshes).toHaveLength(30);
    expect(validateSaveRequest({ requestId: 'test-thirty', revision: 4, suggestedName: 'WTG_배치_30기.kmz', bytes: result.bytes }).bytes).toBe(result.bytes);
  }, 20_000);
});
