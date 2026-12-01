import { _electron as electron } from '@playwright/test';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
const executable = process.argv[2];
await mkdir('test-results', { recursive: true });
const saved = path.resolve('test-results/한글 공백 테스트.kmz');
const launch = executable ? { executablePath: path.resolve(executable), args: [] } : { args: ['.'] };
const app = await electron.launch({ ...launch, timeout: 60000, env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' } });
const report = { executable: executable || 'development runtime', checks: [], consoleErrors: [], requests: [] };
try {
  const page = await app.firstWindow({ timeout: 60000 });
  page.setDefaultTimeout(15000);
  page.on('pageerror', e => report.consoleErrors.push(e.message));
  page.on('request', r => report.requests.push(r.url()));
  await page.getByRole('status').filter({ hasText: '저장 준비 완료' }).waitFor({ timeout: 60000 });
  await page.locator('canvas').waitFor();
  await page.waitForTimeout(700);
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  assert.equal(await page.evaluate(() => typeof window.desktop?.saveKmz), 'function');
  assert.equal(await page.locator('.graphics-error').count(), 0);
  report.checks.push('Packaged renderer, module worker, WebGL and isolated bridge loaded');
  report.generations = [];
  for (let i = 0; i < 10; i++) {
    await page.getByRole('button', { name: '미리보기 생성 / 적용' }).click();
    await page.getByRole('status').filter({ hasText: '저장 준비 완료' }).waitFor();
    const summary = await page.locator('.export-panel p').innerText();
    report.generations.push(Number(summary.match(/생성 ([\d.]+)초/)[1]));
  }
  report.generationP95Seconds = [...report.generations].sort((a,b) => a-b)[9];
  report.performanceScope = '10 worker geometry+KMZ runs; rounded UI timing, excludes preview frame and disk save';
  assert.ok(report.generationP95Seconds <= 5);
  await page.screenshot({ path: 'test-results/app-preview.png', fullPage: true });
  // Mock only the native dialog in the test process; production IPC and actual file write remain exercised.
  await app.evaluate(({ dialog }, target) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: target }); }, saved);
  await page.getByRole('button', { name: 'KMZ 파일 저장' }).click();
  await page.locator('.saved-path').waitFor();
  const zip = unzipSync(await readFile(saved));
  assert.equal(Object.keys(zip).length, 2);
  assert.match(strFromU8(zip['doc.kml']), /<heading>0<\/heading>/);
  assert.ok((await stat(saved)).size < 5 * 1024 * 1024);
  report.checks.push('Native save IPC writes valid KMZ in Korean/space path');
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: true, filePath: undefined }); });
  await page.getByRole('button', { name: 'KMZ 파일 저장' }).click();
  await page.getByText('저장을 취소했습니다. 다시 저장할 수 있습니다.').waitFor();
  report.checks.push('Save cancellation preserves input and allows retry');
  await page.getByLabel('허브 높이', { exact: true }).fill('150');
  assert.equal(await page.getByRole('button', { name: 'KMZ 파일 저장' }).isDisabled(), true);
  await page.getByRole('button', { name: '미리보기 생성 / 적용' }).click();
  await page.getByRole('status').filter({ hasText: '저장 준비 완료' }).waitFor();
  await page.getByLabel('주풍향', { exact: true }).fill('90');
  await page.getByRole('button', { name: '미리보기 생성 / 적용' }).click();
  await page.getByRole('status').filter({ hasText: '저장 준비 완료' }).waitFor();
  await app.evaluate(({ dialog }, target) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: target }); }, saved);
  await page.getByRole('button', { name: 'KMZ 파일 저장' }).click();
  await page.locator('.saved-path').waitFor();
  const changed = strFromU8(unzipSync(await readFile(saved))['doc.kml']);
  assert.match(changed, /<heading>90<\/heading>/); assert.match(changed, /name="hubHeightM"><value>150<\/value>/);
  report.checks.push('Dirty result cannot save; regenerated H150/heading90 saved correctly');
  await page.getByLabel('위도', { exact: true }).fill('91');
  await page.getByRole('button', { name: '미리보기 생성 / 적용' }).click();
  await page.getByRole('alert').filter({ hasText: '-90~90' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'KMZ 파일 저장' }).isDisabled(), true);
  report.checks.push('Invalid coordinate blocks generation and export');
  await page.getByLabel('위도', { exact: true }).fill('36');
  await page.getByLabel('허브 높이', { exact: true }).fill('70');
  await page.getByRole('button', { name: '미리보기 생성 / 적용' }).click();
  await page.getByRole('status').filter({ hasText: '저장 준비 완료' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'KMZ 파일 저장' }).isDisabled(), true);
  await page.locator('.clearance input').check();
  assert.equal(await page.getByRole('button', { name: 'KMZ 파일 저장' }).isEnabled(), true);
  report.checks.push('Below-ground rotor requires explicit acknowledgement');
  await page.getByRole('button', { name: '사용 안내', exact: true }).click();
  await page.getByRole('dialog').waitFor(); await page.getByRole('button', { name: '닫기' }).click();
  await page.getByRole('button', { name: '다중 터빈 CSV' }).click();
  const csvPath = path.resolve('test-results/터빈_좌표_양식.csv');
  await app.evaluate(({ session }, target) => {
    globalThis.csvDownload = new Promise(resolve => {
      session.defaultSession.once('will-download', (_event, item) => {
        item.setSavePath(target);
        item.once('done', (_doneEvent, state) => resolve(state));
      });
    });
  }, csvPath);
  await page.getByRole('button', { name: 'CSV 양식 다운로드' }).click();
  const downloadState = await app.evaluate(async () => {
    let timeout;
    try {
      return await Promise.race([
        globalThis.csvDownload,
        new Promise(resolve => { timeout = setTimeout(() => resolve('timeout'), 5000); }),
      ]);
    } finally { clearTimeout(timeout); }
  });
  assert.equal(downloadState, 'completed');
  const csvTemplate = await readFile(csvPath, 'utf8');
  assert.equal(csvTemplate.charCodeAt(0), 0xfeff);
  const [header, ...templateRows] = csvTemplate.slice(1).trimEnd().split('\r\n');
  assert.equal(header, '터빈번호,위도,경도');
  assert.deepEqual(templateRows, ['1,36.000000,129.000000', ...Array.from({ length: 29 }, (_, i) => (i + 2) + ',,')]);
  const file = page.locator('input[type=file]');
  const importRows = (content) => file.setInputFiles({ name: '단지.csv', mimeType: 'text/csv', buffer: Buffer.from(content) });
  await importRows(csvTemplate.replace('2,,', '2,36.123456789,129.24').replace('3,,', '3,36.20,129.30'));
  await page.getByText('단지.csv · 3기 불러옴').waitFor();
  await importRows(header + '\n4,36,');
  await page.getByRole('alert').filter({ hasText: '2행 경도' }).waitFor();
  assert.equal(await page.getByRole('table').getByRole('row').count(), 4);
  await page.getByLabel('허브 높이', { exact: true }).fill('120');
  await page.getByLabel('공통 나셀 형상').selectOption('vestas-v162-concept');
  await page.getByRole('button', { name: '공통 나셀·로터 전체 적용' }).click();
  const firstRotor = page.getByLabel('1 터빈 로터 직경', { exact: true });
  assert.equal(await firstRotor.inputValue(), '162');
  await page.getByLabel('2 터빈 나셀 형상', { exact: true }).selectOption('sgre-sg170-concept');
  assert.equal(await page.getByLabel('2 터빈 로터 직경', { exact: true }).inputValue(), '170');
  await firstRotor.fill('151');
  await page.getByRole('button', { name: '1 터빈 로터 기본값' }).click();
  assert.equal(await firstRotor.inputValue(), '162');
  await firstRotor.fill('150');
  await page.getByRole('button', { name: '미리보기 생성 / 적용' }).click();
  await page.getByRole('status').filter({ hasText: '저장 준비 완료' }).waitFor();
  await page.getByLabel('미리 볼 터빈').selectOption('1');
  assert.match(await page.locator('.model-note strong').innerText(), /SGRE SG170/);
  assert.match(await page.locator('.metrics > div').nth(1).innerText(), /170/);
  assert.equal(await page.locator('.graphics-error').count(), 0);
  await page.screenshot({ path: 'test-results/app-batch.png', fullPage: true });
  const batchDestination = path.resolve('test-results/다중 터빈.kmz');
  await app.evaluate(({ dialog }, target) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: target }); }, batchDestination);
  await page.getByRole('button', { name: 'KMZ 파일 저장' }).click();
  await page.locator('.saved-path').waitFor();
  const batchZip = unzipSync(await readFile(batchDestination));
  const batchKml = strFromU8(batchZip['doc.kml']);
  assert.equal(Object.keys(batchZip).length, 4);
  assert.equal(batchKml.match(/<Placemark>/g)?.length, 3);
  assert.match(batchKml, /<latitude>36\.123456789<\/latitude>/);
  assert.match(batchKml, /name="rotorDiameterM"><value>150<\/value>/);
  assert.match(strFromU8(batchZip['models/turbine-1.dae']), /vestas-nacelle/);
  assert.match(strFromU8(batchZip['models/turbine-2.dae']), /sgre-underbody-box/);
  await firstRotor.fill('9');
  assert.equal(await page.getByRole('button', { name: 'KMZ 파일 저장' }).isDisabled(), true);
  await page.getByRole('button', { name: '미리보기 생성 / 적용' }).click();
  await page.getByRole('alert').filter({ hasText: '10~350' }).waitFor();
  report.checks.push('Native CSV download, populated/blank row import, invalid re-import, mixed presets, independent rotor size, preview and multi-turbine disk save');
  await page.setViewportSize({ width: 960, height: 720 });
  await page.screenshot({ path: 'test-results/app-compact.png', fullPage: true });
  assert.deepEqual(report.consoleErrors, []);
  assert.ok(report.requests.every(url => url.startsWith('wtg://bundle/') || url.startsWith('blob:wtg://bundle/')));
  report.checks.push('Help, compact layout, no renderer exception or remote requests');
  report.runtime = await app.evaluate(() => process.versions);
  report.appVersion = await page.evaluate(() => window.desktop.getAppVersion());
  report.completedAt = new Date().toISOString(); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error); const page = app.windows()[0]; if (page) { report.body = await page.locator('body').innerText().catch(() => 'unavailable'); await page.screenshot({ path: 'test-results/failure.png' }).catch(() => {}); } throw error; }
finally { await writeFile('test-results/smoke-report.json', JSON.stringify(report, null, 2)); await app.close(); }
console.log(JSON.stringify(report, null, 2));
