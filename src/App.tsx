import { useEffect, useRef, useState } from 'react';
import { csvTemplate, decodeCsv, importCsv } from './csv';
import {
  ACCURACY, APP_VERSION, DEFAULT_FORM, DEFAULT_PRESET_ID, heights, kmzFilename,
  MODEL_PRESETS, PRESET_OPTIONS, validateForm,
  type FormValues, type ModelPresetId, type TurbineLocation, type TurbineSpec,
} from './domain';
import type { Generated, GenerateResult } from './types';
import { Preview } from './Preview';

type Phase = 'generating' | 'ready' | 'dirty' | 'invalid' | 'failed' | 'saving' | 'saved';
const phaseLabel: Record<Phase, string> = {
  generating: '모델 생성 중', ready: '저장 준비 완료', dirty: '입력 변경 · 다시 생성 필요',
  invalid: '입력값 확인 필요', failed: '다시 시도해 주세요', saving: '저장 중', saved: '저장 완료',
};
type BatchRow = TurbineLocation & { presetId?: ModelPresetId; rotorDiameterM?: string | null };

function rowDiameter(row: BatchRow, commonPreset: ModelPresetId, commonDiameter: string) {
  if (typeof row.rotorDiameterM === 'string') return row.rotorDiameterM;
  if (row.presetId || row.rotorDiameterM === null) return String(MODEL_PRESETS[row.presetId ?? commonPreset].rotorDiameterM);
  return commonDiameter;
}

function downloadTemplate() {
  const url = URL.createObjectURL(new Blob([csvTemplate()], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = '터빈_좌표_양식.csv';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function App() {
  const [form, setForm] = useState<FormValues>({ ...DEFAULT_FORM });
  const [presetId, setPresetId] = useState<ModelPresetId>(DEFAULT_PRESET_ID);
  const [batch, setBatch] = useState(false);
  const [rows, setRows] = useState<BatchRow[]>([]);
  const [csvName, setCsvName] = useState('');
  const [csvErrors, setCsvErrors] = useState<string[]>([]);
  const [readingCsv, setReadingCsv] = useState(false);
  const [rowErrors, setRowErrors] = useState<Record<number, string>>({});
  const [selectedTurbine, setSelectedTurbine] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<Generated | null>(null);
  const [phase, setPhase] = useState<Phase>('generating');
  const [notice, setNotice] = useState('');
  const [savedPath, setSavedPath] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const revision = useRef(0), workerRef = useRef<Worker | null>(null);
  const csvInput = useRef<HTMLInputElement>(null);
  const [help, setHelp] = useState(false);

  const markDirty = () => {
    revision.current++;
    workerRef.current?.terminate();
    workerRef.current = null;
    setSavedPath('');
    setNotice('');
    setAcknowledged(false);
    setPhase('dirty');
  };

  const generate = (values: FormValues, activePreset: ModelPresetId, batchRows: BatchRow[] | null) => {
    const site = batchRows !== null;
    const common = site ? { ...values, name: DEFAULT_FORM.name, latitude: DEFAULT_FORM.latitude, longitude: DEFAULT_FORM.longitude } : values;
    const { spec, errors: validation } = validateForm(common, activePreset);
    setErrors(validation);
    setRowErrors({});
    setNotice('');
    setSavedPath('');
    setAcknowledged(false);
    if (!spec || (site && !batchRows.length)) {
      if (site && !batchRows.length) setNotice('먼저 터빈 좌표 CSV를 불러오세요.');
      setPhase('invalid');
      return;
    }

    const specs: TurbineSpec[] = [];
    const invalidRows: Record<number, string> = {};
    if (site) {
      batchRows.forEach((row, index) => {
        const validated = validateForm({
          ...values, name: row.name, latitude: row.latitude, longitude: row.longitude,
          rotorDiameterM: rowDiameter(row, activePreset, values.rotorDiameterM),
        }, row.presetId ?? activePreset);
        if (validated.spec) specs.push(validated.spec);
        else invalidRows[index] = Object.values(validated.errors).join(' ');
      });
    } else {
      specs.push(spec);
    }
    if (Object.keys(invalidRows).length) {
      setRowErrors(invalidRows);
      setNotice('터빈 목록에 표시된 입력 오류를 수정하세요.');
      setPhase('invalid');
      return;
    }

    workerRef.current?.terminate();
    setPhase('generating');
    const currentRevision = revision.current;
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    workerRef.current = worker;
    const finish = () => {
      worker.terminate();
      if (workerRef.current !== worker) return false;
      workerRef.current = null;
      return currentRevision === revision.current;
    };
    worker.onmessage = (event: MessageEvent<GenerateResult>) => {
      if (!finish()) return;
      if (event.data.ok) {
        setResult(event.data);
        setPhase('ready');
      } else {
        setNotice(event.data.message);
        setPhase('failed');
      }
    };
    worker.onerror = () => {
      if (!finish()) return;
      setNotice('모델을 생성하지 못했습니다. 입력을 유지한 상태로 다시 시도하세요.');
      setPhase('failed');
    };
    worker.postMessage({ specs, revision: currentRevision, batch: site });
  };

  useEffect(() => {
    generate(DEFAULT_FORM, DEFAULT_PRESET_ID, null);
    return () => workerRef.current?.terminate();
  }, []);

  const change = (key: keyof FormValues, value: string) => {
    markDirty();
    setForm(prev => ({ ...prev, [key]: value }));
    setErrors(prev => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const changePreset = (next: ModelPresetId) => {
    markDirty();
    setForm(prev => {
      const usesDefault = Number(prev.rotorDiameterM) === MODEL_PRESETS[presetId].rotorDiameterM;
      return usesDefault ? { ...prev, rotorDiameterM: String(MODEL_PRESETS[next].rotorDiameterM) } : prev;
    });
    setPresetId(next);
  };

  const changeRow = (index: number, changes: Partial<BatchRow>) => {
    markDirty();
    setRows(prev => prev.map((row, current) => current === index ? { ...row, ...changes } : row));
    setRowErrors(prev => {
      const next = { ...prev };
      delete next[index];
      return next;
    });
  };

  const loadCsv = async (file: File) => {
    setReadingCsv(true);
    setCsvErrors([]);
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error('2MB 이하의 CSV 파일을 불러오세요.');
      const imported = importCsv(decodeCsv(await file.arrayBuffer()));
      setCsvErrors(imported.errors);
      if (imported.errors.length) return;
      markDirty();
      setRows(imported.rows);
      setRowErrors({});
      setSelectedTurbine(0);
      setCsvName(file.name);
    } catch (error) {
      setCsvErrors([error instanceof TypeError
        ? 'CSV를 UTF-8 형식으로 저장한 후 다시 불러오세요.'
        : (error as Error).message || 'CSV 파일을 읽지 못했습니다.']);
    } finally {
      setReadingCsv(false);
    }
  };

  const clearanceWarnings = result?.turbines.filter(({ spec }) => heights(spec).clearance < 0) ?? [];
  const current = !!result && result.revision === revision.current;
  const busy = phase === 'generating' || phase === 'saving' || readingCsv;
  const canSave = current && !busy && ['ready', 'saved'].includes(phase) && (!clearanceWarnings.length || acknowledged);
  const save = async () => {
    if (!result || !canSave) return;
    if (!window.desktop) {
      setNotice('파일 저장은 Windows EXE에서 사용할 수 있습니다.');
      return;
    }
    setPhase('saving');
    setNotice('');
    setSavedPath('');
    try {
      const suggestedName = result.batch ? 'WTG_배치_' + result.turbines.length + '기.kmz' : kmzFilename(result.turbines[0].spec);
      const response = await window.desktop.saveKmz({ requestId: crypto.randomUUID(), revision: result.revision, suggestedName, bytes: result.bytes });
      if (response.status === 'saved') {
        setSavedPath(response.filePath);
        setPhase('saved');
      } else if (response.status === 'cancelled') {
        setNotice('저장을 취소했습니다. 다시 저장할 수 있습니다.');
        setPhase('ready');
      } else {
        setNotice(response.message + ' (' + response.code + ')');
        setPhase('ready');
      }
    } catch {
      setNotice('저장 기능에 연결하지 못했습니다. 다시 시도하세요.');
      setPhase('ready');
    }
  };

  const input = (key: keyof FormValues, title: string, unit: string, options: { hint?: string; text?: boolean } = {}) => (
    <label className={'field' + (errors[key] ? ' has-error' : '')}>
      <span>{title}<small>{unit}</small></span>
      <input aria-label={title} type={options.text ? 'text' : 'number'} step="any" value={form[key]}
        onChange={event => change(key, event.target.value)} aria-invalid={!!errors[key]} maxLength={options.text ? 120 : undefined}/>
      {errors[key] ? <em role="alert">{errors[key]}</em> : options.hint && <small className="hint">{options.hint}</small>}
    </label>
  );

  const preset = MODEL_PRESETS[presetId];
  const displayed = result?.turbines[selectedTurbine] ?? result?.turbines[0];
  const spec = displayed?.spec;
  const mesh = displayed && result?.meshes[displayed.meshIndex];
  const metrics = spec && heights(spec);
  const triangles = result?.meshes.reduce((total, model) => total + model.triangleCount, 0);

  return <div className="app-shell">
    <header><div className="brand"><span className="brand-icon">✳</span><div><strong>WTG <span>KMZ Generator</span></strong><small>풍력발전기 배치 검토 도구</small></div></div><div className="header-tools"><span className="offline"><i/>오프라인 · 로컬 처리</span><button className="help-button" onClick={() => setHelp(!help)}>사용 안내</button><span className="version">v{APP_VERSION}</span></div></header>
    <main>
      <aside className="input-panel">
        <div className="panel-title"><h1>발전기 제원 입력</h1></div>
        <div className="mode-control" role="group" aria-label="터빈 입력 방식">
          <button type="button" disabled={busy} aria-pressed={!batch} onClick={() => {
            if (!batch) return;
            markDirty();
            setErrors({});
            setSelectedTurbine(0);
            setBatch(false);
          }}>단일 터빈</button>
          <button type="button" disabled={busy} aria-pressed={batch} onClick={() => {
            if (batch) return;
            markDirty();
            setErrors({});
            setSelectedTurbine(0);
            setBatch(true);
          }}>다중 터빈 CSV</button>
        </div>
        {batch && <div className="csv-controls">
          <div className="csv-buttons">
            <button type="button" className="secondary-button" onClick={downloadTemplate}>CSV 양식 다운로드</button>
            <button type="button" className="secondary-button" disabled={busy} onClick={() => csvInput.current?.click()}>CSV 불러오기</button>
          </div>
          <input ref={csvInput} type="file" accept=".csv,text/csv" hidden aria-label="터빈 좌표 CSV 파일"
            onChange={event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void loadCsv(file);
            }}/>
          <p className="hint">양식의 1번 예시 좌표를 실제 설치 좌표로 바꾸세요. 사용하지 않는 행은 좌표를 비워두세요.</p>
          {csvName && <p className="csv-file">{csvName} · {rows.length}기 불러옴</p>}
          {csvErrors.length > 0 && <div className="csv-errors" role="alert">
            <strong>CSV {csvErrors.length}개 오류</strong>
            <ul>{csvErrors.slice(0, 12).map((error, index) => <li key={index}>{error}</li>)}</ul>
            {csvErrors.length > 12 && <span>외 {csvErrors.length - 12}개</span>}
          </div>}
        </div>}
        <form onSubmit={event => { event.preventDefault(); generate(form, presetId, batch ? rows : null); }}>
          <fieldset disabled={busy}>
            <label className="field"><span>{batch ? '공통 나셀 형상' : '나셀 형상'}</span>
              <select value={presetId} onChange={event => changePreset(event.target.value as ModelPresetId)}>
                {PRESET_OPTIONS.map(([id, option]) => <option value={id} key={id}>{option.label}</option>)}
              </select>
            </label>
            {!batch && <>
              {input('name', '발전기 이름', '', { text: true })}
              <div className="field-grid">{input('latitude', '위도', '°', { hint: 'WGS84 · -90~90' })}{input('longitude', '경도', '°', { hint: 'WGS84 · -180~180' })}</div>
            </>}
            <div className="field-grid">
              {input('hubHeightM', '허브 높이', 'm', { hint: '기준면 → 허브 중심 · 5~500' })}
              <div>
                {input('rotorDiameterM', batch ? '공통 로터 직경' : '로터 직경', 'm', { hint: '날개 끝 회전 직경 · 10~350' })}
                <button type="button" className="text-button rotor-reset" onClick={() => change('rotorDiameterM', String(preset.rotorDiameterM))}>기본값 {preset.rotorDiameterM}m</button>
              </div>
            </div>
            {batch && rows.length > 0 && <button type="button" className="secondary-button apply-all" onClick={() => {
              markDirty();
              setRows(prev => prev.map(({ name, latitude, longitude }) => ({ name, latitude, longitude })));
              setRowErrors({});
            }}>공통 나셀·로터 전체 적용</button>}
            {input('windFromDeg', '주풍향', '°', { hint: '바람이 불어오는 방향 · 북 0 / 동 90 / 남 180 / 서 270' })}
            <details className="advanced"><summary>고급 설정 <span>설치고 · 로터 자세 · 표고</span></summary><div className="advanced-body">
              {input('baseOffsetM', '설치고 보정', 'm', { hint: '양수는 위쪽 · -1,000~10,000' })}
              {input('rotorAzimuthDeg', '정지 로터 자세', '°', { hint: '정면 기준 시계방향 · 0~360' })}
              <label className="field"><span>고도 모드</span><select aria-label="고도 모드" value={form.altitudeMode} onChange={event => change('altitudeMode', event.target.value)}><option value="relativeToGround">지면 기준 (relativeToGround)</option><option value="absolute">해발 표고 기준 (absolute)</option></select></label>
              {form.altitudeMode === 'absolute' && <>{input('baseElevationM', '설치 기준면 표고', 'm')}{input('verticalDatum', '수직 기준', '', { text: true, hint: 'Google Earth 해수면 기준과의 차이를 검토하세요.' })}</>}
            </div></details>
          </fieldset>
          <button className="generate-button" type="submit" disabled={busy || (batch && !rows.length)}>{phase === 'generating' ? '모델과 KMZ 생성 중…' : '미리보기 생성 / 적용'}<span>↗</span></button>
        </form>
        {!batch && <p className="input-footnote">샘플 좌표가 입력되어 있습니다. 실제 설치 위치로 변경하세요.</p>}
      </aside>

      <section className="workspace">
        {batch && <section className="batch-panel" aria-labelledby="batch-title">
          <div className="batch-heading"><h2 id="batch-title">터빈 목록</h2><span>{rows.length}기</span></div>
          {rows.length ? <div className="batch-scroll"><table>
            <thead><tr><th scope="col">터빈 번호</th><th scope="col">위도 / 경도</th><th scope="col">나셀 형상</th><th scope="col">로터 직경 (m)</th></tr></thead>
            <tbody>{rows.map((row, index) => {
              const rowPreset = MODEL_PRESETS[row.presetId ?? presetId];
              return <tr key={row.name}>
                <th scope="row">{row.name}</th>
                <td className="coordinates"><span>{row.latitude}</span><span>{row.longitude}</span></td>
                <td><select aria-label={row.name + ' 터빈 나셀 형상'} value={row.presetId ?? ''} disabled={busy}
                  onChange={event => changeRow(index, { presetId: (event.target.value || undefined) as ModelPresetId | undefined })}>
                  <option value="">공통 · {preset.label}</option>
                  {PRESET_OPTIONS.map(([id, option]) => <option value={id} key={id}>{option.label}</option>)}
                </select></td>
                <td><div className="row-rotor">
                  <input aria-label={row.name + ' 터빈 로터 직경'} type="number" step="any" disabled={busy}
                    aria-invalid={!!rowErrors[index]} aria-describedby={rowErrors[index] ? 'rotor-error-' + index : undefined}
                    value={rowDiameter(row, presetId, form.rotorDiameterM)} onChange={event => changeRow(index, { rotorDiameterM: event.target.value })}/>
                  <button type="button" className="text-button" disabled={busy} title={rowPreset.rotorDiameterM + 'm로 설정'}
                    aria-label={row.name + ' 터빈 로터 기본값'} onClick={() => changeRow(index, { rotorDiameterM: null })}>기본값</button>
                </div>
                  {rowErrors[index] && <p className="row-error" id={'rotor-error-' + index} role="alert">{rowErrors[index]}</p>}
                </td>
              </tr>;
            })}</tbody>
          </table></div> : <p className="batch-empty">좌표를 입력한 CSV를 불러오면 터빈별로 나셀 형상과 로터 직경을 지정할 수 있습니다.</p>}
        </section>}
        <div className="workspace-title">
          <h2>3D 모델 확인</h2>
          <span className={'status status-' + phase} role="status">{phaseLabel[phase]}</span>
        </div>
        {result?.batch && batch && <label className="preview-selector">
          <span>미리 볼 터빈</span>
          <select value={result.turbines[selectedTurbine] ? selectedTurbine : 0} onChange={event => setSelectedTurbine(Number(event.target.value))}>
            {result.turbines.map(({ spec: turbine }, index) => <option key={turbine.name} value={index}>{turbine.name} · {MODEL_PRESETS[turbine.modelPresetId].label} · {turbine.rotorDiameterM}m</option>)}
          </select>
        </label>}
        <Preview spec={spec} mesh={mesh}/>
        {!current && result && <div className="stale-banner">현재 화면은 이전 입력의 모델입니다. ‘미리보기 생성 / 적용’을 누르면 최신 입력을 반영합니다.</div>}
        <div className="metrics">
          <div><span>허브 중심</span><strong>{spec?.hubHeightM ?? '—'}<small> m</small></strong></div>
          <div><span>로터 직경</span><strong>{spec?.rotorDiameterM ?? '—'}<small> m</small></strong></div>
          <div><span>회전 최고 도달</span><strong>{spec ? (spec.hubHeightM + spec.rotorDiameterM / 2).toFixed(1) : '—'}<small> m</small></strong></div>
          <div><span>기준면 대비 최저 여유</span><strong className={metrics && metrics.clearance < 0 ? 'negative' : ''}>{metrics?.clearance.toFixed(1) ?? '—'}<small> m</small></strong></div>
        </div>
        <div className="model-note"><span>ⓘ</span><div><strong>{spec && MODEL_PRESETS[spec.modelPresetId].label + ' · '}{ACCURACY}</strong><p>높이는 설치 기준면 대비 값입니다. 정지 자세의 최상단과 주변 지형에 대한 여유를 함께 확인하세요.{mesh && <> 정지 모델 최상단 {mesh.staticTop.toFixed(1)}m.</>}</p></div></div>
        {spec && spec.rotorDiameterM !== MODEL_PRESETS[spec.modelPresetId].rotorDiameterM && <div className="warning">선택한 나셀의 기준 직경은 {MODEL_PRESETS[spec.modelPresetId].rotorDiameterM}m입니다. 이 모델의 로터에는 입력한 {spec.rotorDiameterM}m를 적용했습니다.</div>}
        {current && clearanceWarnings.length > 0 && <label className="warning clearance"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)}/>
          {result.batch ? clearanceWarnings.length + '기(' + clearanceWarnings.slice(0, 5).map(({ spec }) => spec.name).join(', ') + (clearanceWarnings.length > 5 ? ' 외' : '') + ')의 ' : ''}날개 회전 궤적이 설치 기준면 아래로 내려갑니다. 지상 여유를 검토했으며 이 제원으로 저장합니다.
        </label>}
        <div className="export-panel"><div><h3>Google Earth용 KMZ</h3><p>{result ? (result.batch ? result.turbines.length + '기 · DAE ' + result.meshes.length + '개 · ' : '') + triangles!.toLocaleString() + ' triangles · ' + (result.bytes.length / 1024).toFixed(0) + ' KB · 생성 ' + (result.totalMs / 1000).toFixed(2) + '초' : 'KML과 3D 모델을 한 파일로 저장합니다.'}</p></div><button className="save-button" onClick={save} disabled={!canSave}>{phase === 'saving' ? '파일 저장 중…' : 'KMZ 파일 저장'}<span>↓</span></button></div>
        {notice && <div className="notice" role="alert">{notice}</div>}{savedPath && <div className="saved-path" role="status"><strong>저장했습니다.</strong> {savedPath}</div>}
        <footer>정지 자세 · m 단위 <span>{result ? '입력 ID ' + result.hash.slice(0, 12) + ' · revision ' + result.revision : ''}</span></footer>
      </section>
    </main>
    {help && <div className="modal-backdrop" onClick={() => setHelp(false)}><section className="help-modal" role="dialog" aria-modal="true" aria-label="사용 안내" onClick={event => event.stopPropagation()}><button className="modal-close" onClick={() => setHelp(false)}>닫기 ✕</button><h2>EXE에서 KMZ까지</h2><ol>
      <li>단일 입력은 좌표를 직접 입력합니다. 여러 터빈은 CSV 양식에 좌표를 작성해 불러옵니다.</li>
      <li>나셀 형상과 로터 직경을 설정하고 ‘미리보기 생성 / 적용’을 누릅니다.</li>
      <li>다중 입력에서는 미리 볼 터빈을 선택할 수 있습니다. ‘KMZ 파일 저장’을 누르면 전체 목록을 저장합니다.</li>
      <li>Google Earth Pro에서 KMZ를 열고 위치와 형상을 확인합니다.</li>
    </ol><p>Google Earth에서는 지형을 켜고 고도 과장을 1배로 설정하세요. 지면 차이가 있으면 설치고를 보정합니다. absolute 표고는 수직 기준의 일치를 확인해야 합니다.</p><p>나셀과 블레이드의 세부 형상은 개략 모델입니다. KMZ 생성은 오프라인으로 동작합니다.</p></section></div>}
  </div>;
}
