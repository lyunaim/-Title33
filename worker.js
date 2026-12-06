// Web Worker: 브라우저 안에서 Python(Pyodide)으로 model.py를 실행한다.
// 메시지 종류: boot(실행 환경 준비, 최초 1회) / load(엑셀 읽기) / activate / explore / demand / supply / vuln / sens / alloc / lab / tech
const BASE = 'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/';
let py;
let chain = Promise.resolve();   // 요청을 순서대로 처리

function friendly(error) {
  const s = String((error && error.message) || error);
  const m = s.match(/(?:ValueError|KeyError|IndexError|LinAlgError): ([^\n]*)\s*$/);
  return m ? m[1] : s.split('\n').slice(-2).join(' ');
}

async function handle({ id, type, payload }) {
  try {
    let result = '{}';
    if (type === 'boot') {
      postMessage({ type: 'status', text: 'Python 실행 환경 준비 중… (처음 한 번만 걸립니다)' });
      importScripts(BASE + 'pyodide.js');
      py = await loadPyodide({ indexURL: BASE });
      await py.loadPackage(['numpy', 'micropip']);
      postMessage({ type: 'status', text: '엑셀 읽기 도구(openpyxl) 설치 중…' });
      await py.runPythonAsync("import micropip\nawait micropip.install('openpyxl==3.1.5')");
      const response = await fetch('./model.py', { cache: 'no-cache' });
      if (!response.ok) throw Error('model.py를 불러올 수 없습니다.');
      await py.runPythonAsync(await response.text());
      // 추가 분석 모듈(공급망 취약성·순위 안정성, 예산 배분, 대응 전략 실험실, 소비 환류·비용 구조 변화): model.py와 같은 이름공간에서 이어서 실행
      const extra = await fetch('./model_features.py', { cache: 'no-cache' });
      if (!extra.ok) throw Error('model_features.py를 불러올 수 없습니다.');
      await py.runPythonAsync(await extra.text());
    } else if (type === 'load') {
      py.globals.set('raw_input', new Uint8Array(payload));
      await py.runPythonAsync('raw_bytes = raw_input.to_py()');
      try { result = await py.runPythonAsync('load_dataset(raw_bytes)'); }
      finally { await py.runPythonAsync('del raw_input, raw_bytes'); }
    } else if (type === 'activate') {
      py.globals.set('level_input', payload);
      result = py.runPython('activate(level_input)');
    } else if (type === 'explore') {
      py.globals.set('sheet_input', payload.sheet);
      py.globals.set('row_input', payload.row || '');
      result = py.runPython('explore(sheet_input, row_input)');
    } else if (type === 'demand') {
      py.globals.set('scenario_input', JSON.stringify(payload));
      result = py.runPython('simulate_demand(scenario_input)');
    } else if (type === 'supply') {
      py.globals.set('scenario_input', JSON.stringify(payload));
      result = py.runPython('simulate_supply(scenario_input)');
    } else if (type === 'vuln') {
      result = py.runPython('vulnerability()');
    } else if (type === 'sens') {
      py.globals.set('sens_input', JSON.stringify(payload));
      result = py.runPython('vuln_sensitivity(sens_input)');
    } else if (type === 'alloc') {
      py.globals.set('alloc_input', JSON.stringify(payload));
      result = py.runPython('allocate(alloc_input)');
    } else if (type === 'lab') {
      py.globals.set('lab_input', JSON.stringify(payload));
      result = py.runPython('strategy_lab(lab_input)');
    } else if (type === 'tech') {
      py.globals.set('tech_input', JSON.stringify(payload));
      result = py.runPython('tech_shift(tech_input)');
    } else if (type === 'reemploy') {
      py.globals.set('reemp_input', JSON.stringify(payload));
      result = py.runPython('reemploy(reemp_input)');
    } else {
      throw Error('알 수 없는 요청: ' + type);
    }
    postMessage({ id, ok: true, result: JSON.parse(result) });
  } catch (error) {
    postMessage({ id, ok: false, error: friendly(error) });
  }
}

onmessage = e => { chain = chain.then(() => handle(e.data)); };
