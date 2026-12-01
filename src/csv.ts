import { DEFAULT_FORM, validateLocation, type TurbineLocation } from './domain';

const COLUMNS = ['터빈번호', '위도', '경도'] as const;

export function csvTemplate() {
  const rows = Array.from({ length: 30 }, (_, index) =>
    index === 0 ? ['1', DEFAULT_FORM.latitude, DEFAULT_FORM.longitude] : [String(index + 1), '', '']);
  return '\uFEFF' + [COLUMNS, ...rows].map(row => row.join(',')).join('\r\n') + '\r\n';
}

export function decodeCsv(bytes: ArrayBuffer) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('euc-kr', { fatal: true }).decode(bytes); }
}

function readRecords(text: string) {
  const source = text.replace(/^\uFEFF/, '');
  // A quoted cell can contain commas, escaped quotes, and line breaks.
  const field = /"((?:[^"]|"")*)"(\r\n|[,\r\n]|$)|([^",\r\n]*)(\r\n|[,\r\n]|$)/y;
  const records: { line: number; cells: string[] }[] = [];
  let line = 1;
  let current = { line, cells: [] as string[] };
  for (;;) {
    const match = field.exec(source);
    if (!match) throw new Error(current.line + '행: CSV 따옴표 형식을 확인하세요.');
    const quoted = match[1];
    const separator = match[2] ?? match[4];
    current.cells.push(quoted === undefined ? match[3] : quoted.replace(/""/g, '"'));
    if (quoted) line += quoted.match(/\r\n|[\r\n]/g)?.length ?? 0;
    if (separator === ',') continue;
    if (current.cells.some(cell => cell.trim()) || current.cells.length > 1) records.push(current);
    if (field.lastIndex >= source.length) return records;
    current = { line: ++line, cells: [] };
  }
}

export function importCsv(text: string): { rows: TurbineLocation[]; errors: string[] } {
  let records: ReturnType<typeof readRecords>;
  try { records = readRecords(text); }
  catch (error) { return { rows: [], errors: [(error as Error).message] }; }
  const [header, ...data] = records;
  const names = header?.cells.map(cell => cell.trim()) ?? [];
  const [numberIndex, latitudeIndex, longitudeIndex] = COLUMNS.map(name => names.indexOf(name));
  if (names.length !== COLUMNS.length || [numberIndex, latitudeIndex, longitudeIndex].includes(-1)) {
    return { rows: [], errors: ['CSV 첫 행은 터빈번호, 위도, 경도 열로 구성되어야 합니다.'] };
  }
  const rows: TurbineLocation[] = [];
  const errors: string[] = [];
  const seen = new Map<string, number>();
  for (const { line, cells } of data) {
    if (cells.length !== names.length) {
      errors.push(line + '행: CSV 열이 3개여야 합니다.');
      continue;
    }
    const name = cells[numberIndex].trim(), latitude = cells[latitudeIndex].trim(), longitude = cells[longitudeIndex].trim();
    if (!latitude && !longitude) continue;
    const validation = validateLocation({ name, latitude, longitude }).errors;
    if (validation.name) errors.push(line + '행 터빈번호: ' + validation.name);
    if (validation.latitude) errors.push(line + '행 위도: ' + validation.latitude);
    if (validation.longitude) errors.push(line + '행 경도: ' + validation.longitude);
    if (Object.keys(validation).length) continue;
    const first = seen.get(name);
    if (first !== undefined) {
      errors.push(line + '행: 터빈 번호 ' + name + '이(가) ' + first + '행과 중복됩니다.');
      continue;
    }
    seen.set(name, line);
    rows.push({ name, latitude, longitude });
  }
  if (!rows.length && !errors.length) errors.push('위도와 경도가 입력된 터빈이 없습니다.');
  return { rows: errors.length ? [] : rows, errors };
}
