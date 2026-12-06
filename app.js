'use strict';
/* 산업연관표 분석 웹앱 — 화면 로직
   계산은 worker.js(Pyodide)에서 model.py가 맡고, 이 파일은 입력·표시만 담당한다.
   금액 단위: 백만원(2023년 경상가격, 생산자가격) / 계수: 무차원(원/원) / 영향력·감응도: 지수(평균=1) */

const $ = id => document.getElementById(id);
function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
const nf = d => new Intl.NumberFormat('ko-KR', { maximumFractionDigits: d });
const n0 = nf(0), n1 = nf(1), n2 = nf(2), n4 = nf(4);
const fmtM = v => v == null ? '–' : (Math.abs(v) >= 1000 ? n0.format(v) : n2.format(v));   // 백만원
const fmtP = v => v == null ? '–' : n2.format(v);                                           // %
const fmtC = v => v == null ? '–' : n4.format(v);                                           // 계수·지수
function won(v) {   // 백만원 값을 읽기 쉬운 원 단위로: 100백만원=1억원, 1,000,000백만원=1조원
  const a = Math.abs(v), s = v < 0 ? '−' : '';
  if (a >= 1e6) return s + n1.format(a / 1e6) + '조원';
  if (a >= 100) return s + n1.format(a / 100) + '억원';
  return s + n1.format(a) + '백만원';
}
const signed = (v, f) => (v > 0 ? '+' : v < 0 ? '−' : '') + f(Math.abs(v));

/* 차트 색 — style.css의 :root 값과 같다(SVG 속성에서는 CSS 변수를 쓰지 않으므로 여기에 따로 둔다).
   청록(수요측·상류·최적)과 구리색(공급측·하류·기준)은 색각 이상이 있어도 구분되도록 검증한 한 쌍이다. */
const PAL = { ink: '#341F1A', ink2: '#65524A', ink3: '#7D6A61', grid: '#E6DAC2', axis: '#D6C8AB', teal: '#067DA0', copper: '#A24E28', paper: '#FFFCF4', gray: '#B9AD9B' };
const isNumLike = v => /^[+−-]?[\d,.]+/.test(String(v));
let svgUid = 0;
/* 참고 화면의 눈금형 막대: 0~100 비율을 눈금 막대로 그린다 */
function meter(pct, cls) {
  const m = el('div', null, 'meter' + (cls ? ' ' + cls : '')), f = el('i');
  f.style.width = Math.max(0, Math.min(100, pct)) + '%';
  m.append(f); m.setAttribute('aria-hidden', 'true');
  return m;
}
/* 표 안의 비율 칸: 눈금 막대 + 숫자 (v와 max는 같은 단위) */
function pmCell(v, text, max, hot) {
  const td = el('td', null, 'num pm' + (hot ? ' hot' : ''));
  if (v != null && Number.isFinite(v)) {
    const b = el('span', null, 'mbar'), i = el('i');
    i.style.width = Math.max(0, Math.min(100, v / max * 100)) + '%';
    b.append(i); td.append(b);
  }
  td.append(text);
  return td;
}

/* ------------------------------------------------------------ 분류 수준 설정 */
// 파일 이름을 바꾸려면 여기만 고치면 된다.
const LEVELS = {
  basic: { label: '기본부문', file: './data/io-2023.xlsx' },
  small: { label: '소분류', file: './data/io-2023-small.xlsx' },
  mid: { label: '중분류', file: './data/io-2023-mid.xlsx' },
  large: { label: '대분류', file: './data/io-2023-large.xlsx' },
};

/* ------------------------------------------------------------ Worker 통신 */
let worker = null, bootPromise = null, nextId = 0;
const pending = new Map();

function call(type, payload, transfer) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, type, payload }, transfer || []);
  });
}
function ensureWorker() {
  if (bootPromise) return bootPromise;
  worker = new Worker('./worker.js');
  worker.onmessage = ({ data: d }) => {
    if (d.type === 'status') { setStatus(d.text); return; }
    const p = pending.get(d.id);
    if (!p) return;
    pending.delete(d.id);
    d.ok ? p.resolve(d.result) : p.reject(Error(d.error));
  };
  worker.onerror = e => {
    for (const p of pending.values()) p.reject(Error(e.message || 'Worker 실행 오류'));
    pending.clear();
  };
  bootPromise = call('boot').catch(err => {
    bootPromise = null;
    worker.terminate();
    throw Error('계산 환경(Pyodide)을 준비하지 못했습니다. 인터넷 연결을 확인하고 새로고침하세요. (' + err.message + ')');
  });
  return bootPromise;
}

/* ------------------------------------------------------------ 상태 */
const loaded = {};          // 분류 수준 -> info (불러온 것들)
let active = null;          // 현재 분석 중인 수준
let info = null;            // 현재 수준의 info
let sectors = [];
const secIdx = new Map();   // 코드 -> 산업 정보
let dBasket = [], sBasket = [], dResult = null, sResult = null;

function setStatus(t) { $('status').textContent = t; }

const FORM_IDS = ['sheet-q', 'sector-q', 'sector-sort', 'sheet', 'row-search', 'row', 'col-search',
  'd-q', 'd-sector', 'd-dir', 'd-mode', 'd-comp', 'd-value', 'd-add', 'd-run', 'd-k-on', 'd-k',
  's-kind', 's-q', 's-sector', 's-mode', 's-value', 's-months', 's-subst', 's-add', 's-run'];
function enableForms(on) { for (const id of FORM_IDS) $(id).disabled = !on; }

/* ------------------------------------------------------------ 불러오기 */
function setBusy(b) {
  document.querySelectorAll('.level button, #file-input').forEach(x => { x.disabled = b; });
  if (!b) renderLevels();
}

async function loadFromUrl(key) {
  setBusy(true);
  try {
    setStatus((LEVELS[key].label) + ' 파일을 내려받는 중…');
    let res;
    try { res = await fetch(LEVELS[key].file); } catch (e) { throw Error('파일을 내려받지 못했습니다. 네트워크를 확인하세요.'); }
    if (!res.ok) throw Error(LEVELS[key].file + ' 파일이 없습니다(HTTP ' + res.status + '). data 폴더에 파일을 넣거나 \'파일 직접 선택\'을 사용하세요.');
    await loadBuffer(await res.arrayBuffer(), key);
  } catch (e) {
    setStatus('불러오기 실패: ' + e.message);
  } finally { setBusy(false); }
}

async function loadBuffer(buf, expectKey) {
  const head = new Uint8Array(buf, 0, 2);
  if (head[0] !== 0x50 || head[1] !== 0x4b) throw Error('엑셀(.xlsx) 파일이 아닙니다.');
  await ensureWorker();
  setStatus('엑셀을 읽는 중…');
  const inf = await call('load', buf, [buf]);
  loaded[inf.level] = inf;
  applyInfo(inf);
  let msg = '준비 완료 · ' + inf.label + ' ' + inf.n + '개 산업 · 시트 ' + inf.sheets.length + '개';
  const bad = inf.checks.filter(c => c.status === '주의').length;
  msg += bad ? ' · 검증 주의 ' + bad + '건(검증 결과 참고)' : ' · 검증 통과';
  if (expectKey && inf.level !== expectKey)
    msg += ' / 안내: 이 파일은 산업 수(' + inf.n + '개)로 보아 ' + inf.label + ' 표여서 ' + inf.label + ' 칸에 등록했습니다.';
  setStatus(msg);
}

$('file-input').onchange = async e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  setBusy(true);
  try {
    for (const f of files) {
      setStatus(f.name + ' 읽는 중…');
      await loadBuffer(await f.arrayBuffer(), null);
    }
  } catch (err) {
    setStatus('불러오기 실패: ' + err.message);
  } finally { setBusy(false); }
};

document.querySelectorAll('.level').forEach(card => {
  const key = card.dataset.level;
  card.querySelector('[data-load]').onclick = () => loadFromUrl(key);
  card.querySelector('[data-use]').onclick = async () => {
    setBusy(true);
    try {
      await ensureWorker();
      applyInfo(await call('activate', key));
      setStatus(LEVELS[key].label + ' 표로 전환했습니다. 시나리오는 수준마다 새로 만듭니다.');
    } catch (e) { setStatus('전환 실패: ' + e.message); } finally { setBusy(false); }
  };
});

function renderLevels() {
  document.querySelectorAll('.level').forEach(card => {
    const key = card.dataset.level, inf = loaded[key];
    card.classList.toggle('loaded', !!inf);
    card.classList.toggle('active', active === key);
    card.querySelector('[data-badge]').textContent = inf ? (active === key ? '분석 중 · ' : '불러옴 · ') + inf.n + '개 산업' : '미로드';
    card.querySelector('[data-load]').textContent = inf ? '다시 불러오기' : '불러오기';
    card.querySelector('[data-use]').hidden = !(inf && active !== key);
  });
}

/* 새 수준이 활성화될 때 화면 전체를 다시 채운다 */
function applyInfo(inf) {
  active = inf.level; info = inf; sectors = inf.sectors;
  secIdx.clear();
  for (const s of sectors) secIdx.set(s.c, s);
  dBasket = []; sBasket = []; invalidateD(); invalidateS();
  renderLevels();
  const names = Object.keys(loaded).map(k => LEVELS[k].label).join(', ');
  const rho = inf.rho != null ? ' · 국산투입계수 행렬의 지배고유값 ρ(Ad) = ' + n4.format(inf.rho) + ' (파급이 한 단계마다 약 ' + n1.format(inf.rho * 100) + '% 이하로 줄어드는 속도)' : '';
  $('current').textContent = '현재 분석 수준: ' + inf.label + ' (' + inf.n + '개 산업) · 불러온 수준: ' + names + rho;
  renderChecks();
  renderSheets();
  renderSectors();
  fillSectorSelect($('d-sector'), '', s => true);
  $('d-q').value = '';
  $('d-comp').replaceChildren(...[{ code: 'total', name: '최종수요계 (국내 최종수요 합계)' }, ...inf.comps].map(c => {
    const o = el('option', c.name); o.value = c.code; return o;
  }));
  setSKind();
  $('sheet').replaceChildren(...inf.sheets.filter(s => s.rows > 0).map(s => {
    const o = el('option', '[' + s.group + '] ' + s.name); o.value = s.name; return o;
  }));
  $('row-search').value = ''; $('col-search').value = '';
  enableForms(true);
  setDKappa(null, 0.6);
  updateDMode(); updateDPreview(); updateSPreview();
  renderBasket('d'); renderBasket('s');
  explore();
}

function renderChecks() {
  const cls = { '통과': 'pass', '주의': 'caution', '불일치': 'fail', '대조 생략': 'skip' };
  $('checks').replaceChildren(...info.checks.map(c => {
    const tr = el('tr');
    tr.append(el('td', c.label), el('td', c.status, cls[c.status]),
      el('td', c.value == null ? '–' : c.value.toExponential(2), 'num'), el('td', c.unit), el('td', c.note));
    return tr;
  }));
}

/* ------------------------------------------------------------ 1. 시트·산업 찾기 */
function renderSheets() {
  const q = $('sheet-q').value.trim();
  const rows = info.sheets.filter(s => (s.group + ' ' + s.name + ' ' + s.desc + ' ' + s.unit).includes(q));
  $('sheet-list').replaceChildren(...(rows.length ? rows : [null]).map(s => {
    const tr = el('tr');
    if (!s) { const td = el('td', '일치하는 시트가 없습니다.'); td.colSpan = 6; tr.append(td); return tr; }
    const go = el('button', '탐색', 'ghost');
    go.type = 'button';
    go.disabled = s.rows === 0;
    go.onclick = () => { $('sheet').value = s.name; $('row-search').value = ''; explore(); $('explorer').scrollIntoView(); };
    const tdb = el('td'); tdb.append(go);
    tr.append(el('td', s.group), el('td', s.name), el('td', s.desc), el('td', s.unit), el('td', s.rows + '×' + s.cols, 'num'), tdb);
    return tr;
  }));
}
$('sheet-q').oninput = () => info && renderSheets();

function renderSectors() {
  const q = $('sector-q').value.trim(), sortKey = $('sector-sort').value;
  let rows = sectors.filter(s => (s.c + ' ' + s.n).includes(q));
  if (sortKey !== 'code') rows = [...rows].sort((a, b) => (b[sortKey] ?? -Infinity) - (a[sortKey] ?? -Infinity));
  const LIMIT = 150, shown = rows.slice(0, LIMIT);
  $('sector-count').textContent = '일치 ' + rows.length + '개 / 전체 ' + sectors.length + '개' + (rows.length > LIMIT ? ' (상위 ' + LIMIT + '개만 표시 — 검색어를 더 좁혀 보세요)' : '');
  $('sector-list').replaceChildren(...(shown.length ? shown : [null]).map(s => {
    const tr = el('tr');
    if (!s) { const td = el('td', '일치하는 산업이 없습니다.'); td.colSpan = 11; tr.append(td); return tr; }
    const tdb = el('td');
    for (const [label, fn] of [['원자료', () => goExplorer(s.c)], ['수요 충격', () => useInDemand(s.c)], ['공급 차질', () => useInSupply(s.c)]]) {
      const b = el('button', label, 'ghost'); b.type = 'button'; b.onclick = fn; tdb.append(b);
    }
    tr.append(el('td', s.c), el('td', s.n + (s.zero ? ' (국내 생산 없음)' : '')),
      el('td', fmtM(s.x), 'num'), el('td', fmtM(s.fd), 'num'), el('td', s.ex == null ? '–' : fmtM(s.ex), 'num'),
      pmCell(s.va, fmtP(s.va), 100), pmCell(s.ir, fmtP(s.ir), 100, true), el('td', fmtC(s.mult), 'num'),
      el('td', fmtC(s.infl), 'num'), el('td', fmtC(s.sens), 'num'), tdb);
    return tr;
  }));
}
$('sector-q').oninput = () => info && renderSectors();
$('sector-sort').onchange = () => info && renderSectors();

function goExplorer(code) {
  $('row-search').value = '';
  explore(code).then(() => $('explorer').scrollIntoView());
}
function useInDemand(code) {
  $('d-q').value = '';
  fillSectorSelect($('d-sector'), '', () => true);
  $('d-sector').value = code; updateDPreview();
  $('demand').scrollIntoView();
}
function useInSupply(code) {
  const s = secIdx.get(code);
  $('s-kind').value = s.zero ? 'import' : (s.imp0 <= 0 ? 'domestic' : $('s-kind').value);
  setSKind();
  $('s-q').value = '';
  fillSectorSelect($('s-sector'), '', sPred());
  if ([...$('s-sector').options].some(o => o.value === code)) $('s-sector').value = code;
  updateSPreview();
  $('supply').scrollIntoView();
}

/* ------------------------------------------------------------ 2. 원자료 탐색 */
let rowChoices = [], cells = [], exploreSeq = 0;
async function explore(rowCode) {
  const seq = ++exploreSeq;
  try {
    const d = await call('explore', { sheet: $('sheet').value, row: rowCode || $('row').value });
    if (seq !== exploreSeq) return;
    rowChoices = d.rows; filterRows(d.selected); cells = d.cells;
    $('unit').textContent = '이 시트의 기본 단위: ' + d.unit + ' (행·열에 따라 다른 단위는 오른쪽 \'단위\' 열에 표시)';
    $('sheet-desc').textContent = d.desc;
    $('explore-caption').textContent = $('sheet').value + ' / 행: ' + d.selected + ' ' + d.name;
    renderCells();
  } catch (e) { setStatus(e.message); }
}
function filterRows(selected) {
  const q = $('row-search').value.trim();
  const list = rowChoices.filter(r => (r.code + ' ' + r.name).includes(q));
  $('row').replaceChildren(...list.map(x => { const o = el('option', x.code + ' ' + x.name); o.value = x.code; return o; }));
  if (selected && [...$('row').options].some(o => o.value === selected)) $('row').value = selected;
}
function renderCells() {
  const q = $('col-search').value.trim();
  $('cells').replaceChildren(...cells.filter(c => (c.code + ' ' + c.name).includes(q)).map(c => {
    const tr = el('tr');
    const v = c.value === null ? '빈 셀' : typeof c.value === 'number' ? (Math.abs(c.value) >= 1000 ? n0.format(c.value) : n4.format(c.value)) : c.value;
    tr.append(el('td', c.code), el('td', c.name), el('td', v, 'num'), el('td', c.unit));
    return tr;
  }));
}
$('sheet').onchange = () => { $('row-search').value = ''; $('row').replaceChildren(); explore(); };
$('row').onchange = () => explore();
$('row-search').oninput = () => {
  filterRows();
  if ($('row').value) explore(); else { $('cells').replaceChildren(); $('explore-caption').textContent = '일치하는 행이 없습니다.'; }
};
$('col-search').oninput = renderCells;

/* ------------------------------------------------------------ 공통: 산업 선택 상자 */
function fillSectorSelect(sel, q, pred) {
  const prev = sel.value;
  const list = sectors.filter(s => pred(s) && (s.c + ' ' + s.n).includes(q.trim()));
  sel.replaceChildren(...list.map(s => {
    const o = el('option', s.c + ' ' + s.n + (s.zero ? ' (국내 생산 없음)' : '')); o.value = s.c; return o;
  }));
  if (list.some(s => s.c === prev)) sel.value = prev;
}
function addItemToBasket(basket, item) { basket.push(item); }

/* ------------------------------------------------------------ 3. 수요 충격 */
const dComp = () => $('d-comp').value;
function dCompIndex() { return info.comps.findIndex(c => c.code === dComp()); }
function dBase(s) { return dComp() === 'total' ? s.fd : s.f[dCompIndex()]; }

function updateDMode() {
  const pct = $('d-mode').value === 'percent';
  $('d-comp-wrap').hidden = !pct;
  $('d-value-label').textContent = pct ? '충격 크기 (선택한 기준 수요 대비 %)' : '충격 크기 (백만원)';
  $('d-value').value = pct ? 10 : 1000;
}
function updateDPreview() {
  const s = secIdx.get($('d-sector').value);
  if (!s) { $('d-preview').textContent = ''; return; }
  const val = Number($('d-value').value), sign = $('d-dir').value === 'down' ? -1 : 1;
  if (!(val >= 0)) { $('d-preview').textContent = '0 이상의 숫자를 입력하세요.'; return; }
  if ($('d-mode').value === 'percent') {
    const base = dBase(s), delta = sign * base * val / 100;
    $('d-preview').textContent = '기준 ' + $('d-comp').selectedOptions[0].textContent + ' ' + fmtM(base) + ' 백만원 × ' + n2.format(val) + '% → ' +
      signed(delta, fmtM) + ' 백만원 (≈ ' + won(delta) + ')' + (base <= 0 ? ' — 기준 금액이 0 이하여서 비율 충격은 의미가 없습니다.' : '');
  } else {
    $('d-preview').textContent = signed(sign * val, fmtM) + ' 백만원 (≈ ' + won(sign * val) + ') · 이 산업의 2023년 국내 최종수요는 ' + fmtM(s.fd) + ' 백만원';
  }
}
$('d-q').oninput = () => { fillSectorSelect($('d-sector'), $('d-q').value, () => true); updateDPreview(); };
for (const id of ['d-sector', 'd-dir', 'd-comp']) $(id).onchange = updateDPreview;
$('d-value').oninput = updateDPreview;
$('d-mode').onchange = () => { updateDMode(); updateDPreview(); };

function invalidateD() { dResult = null; $('d-results').hidden = true; }

/* 소비 환류(Type-II) 입력: 체크를 끄면 κ는 null이고 계산은 기존과 완전히 같다 */
function dKappa() { return $('d-k-on').checked ? Number.parseFloat($('d-k').value) : null; }
function setDKappa(k, fallback) {
  const cl = info && info.closure;
  const can = !!(cl && cl.ok);
  $('d-k-on').disabled = !can; $('d-k').disabled = !can;
  const on = can && k != null;
  $('d-k-on').checked = on;
  if (k != null && Number.isFinite(Number(k))) $('d-k').value = k; else if (fallback != null) $('d-k').value = fallback;
  $('d-k-box').hidden = !on;
  $('d-k-ref').textContent = !info ? '' : !can
    ? '※ 이 표에는 민간소비지출 또는 피용자보수 항목이 없어 환류를 계산할 수 없습니다.'
    : '참고: 이 표에서 국산 민간소비 ÷ 총 피용자보수는 ' + n2.format(cl.ref) + '이고 소비 1원이 만드는 임금은 ' + n2.format(cl.psi) + '원입니다. 앞의 비율은 평균이어서 한계소비성향의 상한을 가늠하는 참고값일 뿐이므로, 하나의 값을 단정하기보다 결과의 κ 민감도 표를 함께 보세요.';
}
$('d-k-on').onchange = () => { $('d-k-box').hidden = !$('d-k-on').checked; invalidateD(); };
$('d-k').oninput = invalidateD;
function invalidateS() { sResult = null; $('s-results').hidden = true; }

$('d-form').onsubmit = e => {
  e.preventDefault();
  const s = secIdx.get($('d-sector').value), val = Number($('d-value').value);
  if (!s || !Number.isFinite(val) || val < 0) { $('d-status').textContent = '산업과 0 이상의 충격 크기를 확인하세요.'; return; }
  dBasket.push({ code: s.c, name: s.n, dir: $('d-dir').value, mode: $('d-mode').value, value: val, comp: dComp(), compName: $('d-comp').selectedOptions[0].textContent });
  invalidateD(); renderBasket('d');
};
$('d-clear').onclick = () => { dBasket = []; invalidateD(); renderBasket('d'); };
$('d-run').onclick = async () => {
  if (!dBasket.length) { $('d-status').textContent = '시나리오를 먼저 추가하세요.'; return; }
  const kappa = dKappa();
  if (kappa != null && !(kappa >= 0 && kappa <= 1)) { $('d-status').textContent = '소비성향 κ는 0 이상 1 이하의 숫자로 입력하세요.'; return; }
  const snap = JSON.stringify([dBasket, kappa]);
  $('d-run').disabled = true; $('d-status').textContent = '계산 중…';
  try {
    const r = await call('demand', { items: dBasket.map(({ code, dir, mode, value, comp }) => ({ code, dir, mode, value, comp })), kappa });
    if (JSON.stringify([dBasket, dKappa()]) !== snap) { $('d-status').textContent = '입력이 바뀌었습니다. 다시 계산하세요.'; return; }
    dResult = r; renderDemand(r);
    $('d-status').textContent = '계산 완료. 아래 결과는 현재 시나리오에 대응합니다.';
  } catch (e) { invalidateD(); $('d-status').textContent = '계산 실패: ' + e.message; }
  finally { $('d-run').disabled = false; }
};

function describeShock(it, kind) {
  if (kind === 'd') {
    const dir = it.dir === 'down' ? '▼ 감소' : '▲ 증가';
    return dir + ' ' + it.code + ' ' + it.name + ' — ' +
      (it.mode === 'percent' ? it.compName + '의 ' + n2.format(it.value) + '%' : fmtM(it.value) + '백만원 (≈ ' + won(it.value) + ')');
  }
  const t = it.kind === 'domestic' ? '국내 생산 차질' : '수입 공급 차질';
  return '[' + t + '] ' + it.code + ' ' + it.name + ' — ' +
    (it.mode === 'percent' ? '연간 기준 ' + n2.format(it.value) + '% × ' + n1.format(it.months) + '개월' : fmtM(it.value) + '백만원') +
    (it.subst > 0 ? ', 다른 경로로 ' + n1.format(it.subst) + '% 보전' : '');
}
function renderBasket(kind) {
  const basket = kind === 'd' ? dBasket : sBasket;
  $(kind + '-basket').replaceChildren(...basket.map((it, i) => {
    const li = el('li', describeShock(it, kind) + ' ');
    const b = el('button', '삭제'); b.type = 'button';
    b.onclick = () => { basket.splice(i, 1); kind === 'd' ? invalidateD() : invalidateS(); renderBasket(kind); };
    li.append(b); return li;
  }));
  $(kind + '-status').textContent = basket.length ? basket.length + '개 입력 준비. 계산 버튼을 누르세요.' : '시나리오를 추가하세요.';
}

function card(title, value, unit, sub, cls, gauge) {
  // gauge = { pct: 0~100, text: '오른쪽에 적을 값' } 이면 눈금 막대를 붙인다
  const d = el('div', null, 'card' + (cls ? ' ' + cls : '')), inner = el('div', null, 'card-in');
  inner.append(el('span', title, 'card-title'), el('strong', value, isNumLike(value) ? 'mono' : ''), el('span', unit, 'card-unit'));
  if (gauge) {
    const foot = el('div', null, 'card-foot');
    foot.append(el('span', sub || ''), el('b', gauge.text));
    inner.append(meter(gauge.pct), foot);
  } else if (sub) inner.append(el('span', sub, 'sub'));
  d.append(inner);
  return d;
}
const moneyCard = (title, v, cls) => card(title, signed(v, fmtM), '백만원', '≈ ' + won(v), cls);

function renderWarnings(ul, list) {
  ul.replaceChildren(...list.map(t => el('li', '⚠ ' + t)));
}

function renderDemand(r) {
  $('d-results').hidden = false;
  $('d-cards').replaceChildren(
    moneyCard('국내 최종수요 변화', r.demand),
    moneyCard('생산 변화', r.production),
    moneyCard('수입 변화', r.imports),
    moneyCard('부가가치 변화', r.valueAdded),
    card('생산유발승수', r.multiplier == null ? '–' : fmtC(r.multiplier), '원/원 (생산 변화 ÷ 최종수요 변화)'));
  $('d-parts').textContent = '부가가치 변화의 내역(백만원): ' + r.parts.map(p => p.name + ' ' + signed(p.value, fmtM)).join(' · ');
  renderWarnings($('d-warn'), r.warnings);
  renderClosed(r);
  renderRounds($('d-rounds'), r.rounds, {
    title: '최종수요 충격의 라운드별 생산 변화', color: PAL.teal,
    label: k => k === 0 ? '최초 수요를 맞추는 직접 생산' : k + '차: 국산 중간재 추가 생산',
    alt: '라운드별 생산 변화 막대와 누적 비중 선',
  });
  const c = r.check, box = el('details');
  box.append(el('summary', '검산: 급수 합과 역행렬 결과가 일치하는가'));
  box.append(el('p', '라운드 급수의 합 − 정확한 해(역행렬): 최대 ' + c.series.toExponential(2) + ' 백만원 · 연립방정식 (I−Ad)x=f를 직접 푼 값과의 차이: ' +
    c.solve.toExponential(2) + ' 백만원' + (c.sheet == null ? '' : ' · 엑셀 생산유발계수 시트로 계산한 값과의 차이: ' + c.sheet.toExponential(2) + ' 백만원') +
    '. 이 값들이 0에 가까우면 L = (I−Ad)⁻¹ = I + Ad + Ad² + … 가 성립함을 확인한 것입니다.', 'note'));
  $('d-rounds').append(box);

  const max = Math.max(...r.rows.map(x => Math.abs(x.production)), 1);
  $('d-bars').replaceChildren(...r.rows.slice(0, 15).map(x => {
    const d = el('div', null, 'bar'), top = el('div', null, 'bar-top');
    top.append(el('span', x.code + ' ' + x.name), el('b', signed(x.production, fmtM) + ' 백만원', x.production < 0 ? 'neg' : ''));
    const t = el('div', null, 'track'), f = el('div', null, 'fill' + (x.production < 0 ? ' neg' : ''));
    f.style.width = Math.abs(x.production) / max * 100 + '%'; t.append(f); d.append(top, t); return d;
  }));
  $('d-rows').replaceChildren(...r.rows.map(x => {
    const tr = el('tr');
    tr.append(el('td', x.code), el('td', x.name), el('td', fmtM(x.base), 'num'), el('td', x.direct ? signed(x.direct, fmtM) : '–', 'num'),
      el('td', signed(x.production, fmtM), 'num'), el('td', x.pct == null ? '–' : signed(x.pct, n2.format.bind(n2)), 'num'),
      el('td', signed(x.imports, fmtM), 'num'), el('td', signed(x.valueAdded, fmtM), 'num'));
    return tr;
  }));
}

/* 3절 소비 환류(Type-II) 결과: 카드 · κ 민감도 표 · 산업별 표 · 원리와 검산 */
function renderClosed(r) {
  const c = r.closed, box = $('d-closed');
  box.hidden = !c;
  if (!c) return;
  $('d-closed-k').textContent = n2.format(c.kappa);
  const ratio = r.production ? c.production / r.production : null;
  $('d-closed-note').textContent = '가계 소비를 모형 안에 넣었습니다. 생산이 늘면 임금(피용자보수)이 늘고 그 κ만큼이 국산 소비로 돌아와 다시 생산을 일으키며, 이 되먹임을 모두 더한 값이 아래 결과입니다(되먹임 배수 1 ÷ (1 − κψ) = ' +
    fmtC(c.loop) + '). 기본 결과(Type-I) 대비 생산 변화는 ' + (ratio == null ? '–' : fmtC(ratio) + '배') + '입니다.';
  $('d-closed-cards').replaceChildren(
    moneyCard('환류로 바뀌는 가계 소비', c.induced),
    moneyCard('생산 변화 (환류 포함)', c.production),
    moneyCard('피용자보수 변화 (환류 포함)', c.wage),
    moneyCard('부가가치 변화 (환류 포함)', c.valueAdded),
    moneyCard('수입 변화 (환류 포함)', c.imports),
    card('생산유발승수 (환류 포함)', c.multiplier == null ? '–' : fmtC(c.multiplier), '원/원 · 환류 없을 때 ' + (r.multiplier == null ? '–' : fmtC(r.multiplier))));
  renderWarnings($('d-closed-warn'), c.warnings || []);
  const near = c.sens.reduce((b, s, i) => (Math.abs(s.kappa - c.kappa) < Math.abs(c.sens[b].kappa - c.kappa) ? i : b), 0);
  $('d-closed-sens').replaceChildren(...c.sens.map((s, i) => {
    const tr = el('tr', null, i === near ? 'cur' : '');
    tr.append(el('td', n2.format(s.kappa), 'num'), el('td', signed(s.induced, fmtM), 'num'), el('td', signed(s.production, fmtM), 'num'),
      el('td', signed(s.valueAdded, fmtM), 'num'), el('td', signed(s.wage, fmtM), 'num'), el('td', signed(s.imports, fmtM), 'num'),
      el('td', s.multiplier == null ? '–' : fmtC(s.multiplier), 'num'));
    return tr;
  }));
  $('d-closed-rows').replaceChildren(...c.rows.map(x => {
    const tr = el('tr');
    tr.append(el('td', x.code), el('td', x.name), el('td', x.direct ? signed(x.direct, fmtM) : '–', 'num'), el('td', signed(x.typeI, fmtM), 'num'),
      el('td', signed(x.induced, fmtM), 'num'), el('td', signed(x.total, fmtM), 'num'), el('td', x.pct == null ? '–' : signed(x.pct, n2.format.bind(n2)), 'num'));
    return tr;
  }));
  $('d-closed-check').textContent = '모형: x = Ad·x + f + κ·s·(w·x). s는 국산 민간소비의 산업별 구성비, w는 총산출 1원당 피용자보수입니다. 닫힌 형태의 해는 x(II) = x(I) + g·C, g = (I−Ad)⁻¹s, C = κ·(w·x(I)) ÷ (1 − κψ), ψ = w·g = ' +
    fmtC(c.psi) + '(국산 소비 1원이 만드는 피용자보수)입니다. 연립방정식 (I − Ad − κ·s·wᵀ)x = f에 이 해를 대입한 잔차는 최대 ' + c.resid.toExponential(2) +
    ' 백만원이고, 환류 포함 결과도 부가가치 변화 + 수입 변화 = 최초 수요 변화 + 환류 소비(항등식)를 만족합니다. 이 값은 충격에 대한 변화량이며, κ는 임금 변화분 중 국산 소비로 이어지는 한계 몫입니다. ' +
    '환류는 임금소득이 소비로 이어지는 경로만 담았고 조세·저축·수입 소비·고용 조정·가격 변화는 κ 안에 뭉뚱그려져 있으므로, 단일 값이 아니라 κ 범위로 읽어야 합니다.';
}

$('d-download').onclick = () => {
  if (!dResult) return;
  downloadCsv('io-2023-' + active + '-demand.csv',
    ['산업코드', '산업명', '기준총산출_백만원', '직접수요변화_백만원', '생산변화_백만원', '생산변화율_%', '수입변화_백만원', '부가가치변화_백만원'],
    dResult.rows.map(x => [x.code, x.name, x.base, x.direct, x.production, x.pct, x.imports, x.valueAdded]));
};

/* ------------------------------------------------------------ 파급 라운드 표시 */
function niceTicks(min, max, count) {
  if (min === max) { min -= 1; max += 1; }
  const raw = (max - min) / count, mag = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / mag;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag, out = [];
  for (let v = Math.floor(min / step) * step; v <= Math.ceil(max / step) * step + step * 1e-9; v += step) out.push(+v.toPrecision(12));
  return out;
}

function roundsSvg(rows, o) {
  const NS = 'http://www.w3.org/2000/svg', W = 760, H = 320, ml = 104, mr = 58, mt = 16, mb = 48;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', o.alt);
  const add = (tag, attrs, text, parent) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    (parent || svg).append(e); return e;
  };
  const vals = rows.map(r => r.out);
  const ticks = niceTicks(Math.min(0, ...vals), Math.max(0, ...vals), 4), y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const pw = W - ml - mr, ph = H - mt - mb;
  const Y = v => mt + ph * (1 - (v - y0) / (y1 - y0));
  const cum = rows.map(r => r.cum), clo = Math.min(0, ...cum), chi = Math.max(100, ...cum);
  const C = v => mt + ph * (1 - (v - clo) / (chi - clo));
  for (const t of ticks) {
    add('line', { x1: ml, x2: W - mr, y1: Y(t), y2: Y(t), stroke: PAL.grid });
    add('text', { x: ml - 8, y: Y(t) + 4, 'text-anchor': 'end', 'font-size': 12, fill: PAL.ink2, class: 'tk' }, n0.format(t));
  }
  for (const t of [0, 25, 50, 75, 100]) if (t >= clo && t <= chi)
    add('text', { x: W - mr + 8, y: C(t) + 4, 'font-size': 12, fill: PAL.ink2, class: 'tk' }, t + '%');
  add('line', { x1: ml, x2: W - mr, y1: Y(0), y2: Y(0), stroke: PAL.ink2 });
  const bw = pw / rows.length, w = Math.min(44, bw * 0.6);
  // 누적 비중 선 아래를 옅게 채운다(참고 화면의 면적 그래프). 막대가 흐려지지 않도록 막대보다 먼저 그린다
  const gid = 'cumfill' + (++svgUid), px = i => ml + bw * (i + 0.5);
  const defs = add('defs', {}), grad = add('linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 }, null, defs);
  add('stop', { offset: '0%', 'stop-color': PAL.ink, 'stop-opacity': 0.16 }, null, grad);
  add('stop', { offset: '100%', 'stop-color': PAL.ink, 'stop-opacity': 0 }, null, grad);
  add('polygon', { points: px(0) + ',' + (mt + ph) + ' ' + rows.map((r, i) => px(i) + ',' + C(r.cum)).join(' ') + ' ' + px(rows.length - 1) + ',' + (mt + ph), fill: 'url(#' + gid + ')' });
  rows.forEach((r, i) => {
    const cx = ml + bw * (i + 0.5), top = Math.min(Y(r.out), Y(0)), h = Math.max(Math.abs(Y(r.out) - Y(0)), r.out ? 1 : 0);
    const bar = add('rect', { x: cx - w / 2, y: top, width: w, height: h, fill: o.color, rx: 2 });
    add('title', {}, r.k + '차: ' + fmtM(r.out) + ' 백만원 (누적 ' + fmtP(r.cum) + '%)', bar);
    add('text', { x: cx, y: H - mb + 18, 'text-anchor': 'middle', 'font-size': 12, fill: PAL.ink2, class: 'tk' }, r.k + '차');
  });
  // 누적 비중 선과 점
  add('polyline', { points: rows.map((r, i) => px(i) + ',' + C(r.cum)).join(' '), fill: 'none', stroke: PAL.ink, 'stroke-width': 2, 'stroke-linejoin': 'round' });
  rows.forEach((r, i) => add('circle', { cx: px(i), cy: C(r.cum), r: 4, fill: PAL.paper, stroke: PAL.ink, 'stroke-width': 2 }));
  add('text', { x: 16, y: mt + ph / 2, transform: 'rotate(-90 16 ' + (mt + ph / 2) + ')', 'text-anchor': 'middle', 'font-size': 12, fill: PAL.ink2 }, '라운드별 산출 변화 (백만원)');
  add('text', { x: W - 10, y: mt + ph / 2, transform: 'rotate(90 ' + (W - 10) + ' ' + (mt + ph / 2) + ')', 'text-anchor': 'middle', 'font-size': 12, fill: PAL.ink2 }, '누적 비중 (총효과 = 100%)');
  return svg;
}

function renderRounds(box, R, o) {
  box.replaceChildren();
  const wrap = el('div', null, 'rounds');
  wrap.append(el('h4', o.title));
  // 누적 비중이 99.99%에 닿은 뒤의 라운드는 거의 0이므로 차트·표에서 줄인다(최소 5개, 최대 16개 라운드)
  const done = R.rows.findIndex(r => Math.abs(r.cum - 100) < 0.01);
  const upto = done < 0 ? 15 : Math.min(15, Math.max(done, 4));
  const shown = R.rows.slice(0, upto + 1);
  wrap.append(roundsSvg(shown, o));
  const lg = el('div', null, 'legend');
  const a = el('span'); const sw1 = el('i', null, 'sw'); sw1.style.background = o.color; a.append(sw1, '막대: 그 라운드의 산출 변화 합계 (백만원)');
  const b = el('span'); const sw2 = el('i', null, 'sw'); sw2.style.background = PAL.ink; b.append(sw2, '선: 누적 비중 (%)');
  lg.append(a, b); wrap.append(lg);
  const rc = R.reach, f = k => k == null ? '–' : k + '차';
  wrap.append(el('p', '누적 비중이 90%에 도달하는 라운드 ' + f(rc['90']) + ' · 95% ' + f(rc['95']) + ' · 99% ' + f(rc['99']) + ' · 99.9% ' + f(rc['99.9']) +
    '. 총효과 ' + signed(R.total, fmtM) + ' 백만원 중 0차(직접 효과)는 ' + fmtP(R.rows[0].cum) + '%이고, 나머지가 간접 효과입니다.', 'note'));
  const t = el('table'); t.append(el('caption', '라운드별 변화 — 금액은 백만원, 누적 비중은 %'));
  const hr = el('tr');
  for (const [h, n] of [['라운드', 0], ['설명', 0], ['산출 변화\n(백만원)', 1], ['수입 변화\n(백만원)', 1], ['부가가치 변화\n(백만원)', 1], ['누적 비중\n(%)', 1]]) {
    const th = el('th', h.replace('\n', ' '), n ? 'num' : ''); th.scope = 'col'; hr.append(th);
  }
  const thead = el('thead'); thead.append(hr); t.append(thead);
  const tb = el('tbody');
  for (const r of shown) {
    const tr = el('tr');
    tr.append(el('td', r.k + '차'), el('td', o.label(r.k)), el('td', signed(r.out, fmtM), 'num'), el('td', signed(r.imp, fmtM), 'num'),
      el('td', signed(r.va, fmtM), 'num'), el('td', fmtP(r.cum), 'num'));
    tb.append(tr);
  }
  t.append(tb);
  const sc = el('div', null, 'scroll short'); sc.append(t); wrap.append(sc);
  if (R.rows.length > shown.length) wrap.append(el('p', '이후 ' + (R.rows.length - shown.length) + '개 라운드는 누적 비중이 이미 99.99%를 넘어 값이 매우 작으므로 생략했습니다.', 'note'));

  const det = el('details'); det.append(el('summary', '라운드별 상위 산업 보기'));
  const sel = el('select'); sel.setAttribute('aria-label', '라운드 선택');
  R.tops.forEach((_, k) => { const op = el('option', k + '차: ' + o.label(k)); op.value = k; sel.append(op); });
  const tt = el('table'); const tbody = el('tbody'); tt.append(el('caption', '선택한 라운드에서 산출 변화가 큰 산업 (백만원)'), tbody);
  const draw = () => tbody.replaceChildren(...(R.tops[sel.value] || []).map(x => {
    const tr = el('tr'); tr.append(el('td', x.code), el('td', x.name), el('td', signed(x.value, fmtM), 'num')); return tr;
  }));
  sel.onchange = draw; draw();
  det.append(sel, tt); wrap.append(det);
  box.append(wrap);
}

/* ------------------------------------------------------------ 4. 공급 차질 */
const sKind = () => $('s-kind').value;
function sPred() { return sKind() === 'domestic' ? (s => !s.zero) : (s => s.imp0 > 0); }
function setSKind() {
  const imp = sKind() === 'import';
  $('s-q').value = '';
  fillSectorSelect($('s-sector'), '', sPred());
  $('s-q').placeholder = imp ? '수입 상품 이름 또는 코드' : '산업 이름 또는 코드';
  updateSMode();
}
function updateSMode() {
  const pct = $('s-mode').value === 'percent';
  $('s-value-label').textContent = pct ? '감소 비율 (' + (sKind() === 'domestic' ? '연간 총산출' : '연간 수입 중간투입액') + ' 대비 %)' : '감소액 (백만원, 그 기간 전체)';
  $('s-months-wrap').hidden = !pct;
  $('s-value').value = pct ? 30 : 1000;
}
function updateSPreview() {
  const s = secIdx.get($('s-sector').value);
  if (!s) { $('s-preview').textContent = sKind() === 'import' ? '수입 중간투입이 있는 산업이 없습니다.' : ''; return; }
  const val = Number($('s-value').value), months = Number($('s-months').value) || 12;
  const base = sKind() === 'domestic' ? s.x : s.imp0, baseName = sKind() === 'domestic' ? '연간 총산출' : '연간 수입 중간투입액';
  if (!(val >= 0)) { $('s-preview').textContent = '0 이상의 숫자를 입력하세요.'; return; }
  const S = $('s-mode').value === 'percent' ? base * val / 100 * months / 12 : val;
  $('s-preview').textContent = '기준 ' + baseName + ' ' + fmtM(base) + ' 백만원 → 이번 차질액 ' + fmtM(S) + ' 백만원 (≈ ' + won(S) + ')' + (S > base ? ' — 기준액보다 큽니다.' : '');
}
$('s-kind').onchange = () => { setSKind(); updateSPreview(); };
$('s-q').oninput = () => { fillSectorSelect($('s-sector'), $('s-q').value, sPred()); updateSPreview(); };
$('s-mode').onchange = () => { updateSMode(); updateSPreview(); };
for (const id of ['s-sector']) $(id).onchange = updateSPreview;
for (const id of ['s-value', 's-months', 's-subst']) $(id).oninput = updateSPreview;

$('s-form').onsubmit = e => {
  e.preventDefault();
  const s = secIdx.get($('s-sector').value), val = Number($('s-value').value);
  const months = Number($('s-months').value), subst = Number($('s-subst').value);
  const pct = $('s-mode').value === 'percent';
  if (!s || !Number.isFinite(val) || val < 0) { $('s-status').textContent = '산업과 0 이상의 크기를 확인하세요.'; return; }
  if (pct && (!(months >= 1 && months <= 12) || val > 100)) { $('s-status').textContent = '비율은 100% 이하, 기간은 1~12개월이어야 합니다.'; return; }
  if (!(subst >= 0 && subst <= 100)) { $('s-status').textContent = '보전 비율은 0~100%여야 합니다.'; return; }
  sBasket.push({ kind: sKind(), code: s.c, name: s.n, mode: $('s-mode').value, value: val, months: pct ? months : 12, subst });
  invalidateS(); renderBasket('s');
};
$('s-clear').onclick = () => { sBasket = []; invalidateS(); renderBasket('s'); };
$('s-run').onclick = async () => {
  if (!sBasket.length) { $('s-status').textContent = '시나리오를 먼저 추가하세요.'; return; }
  const snap = JSON.stringify(sBasket);
  $('s-run').disabled = true; $('s-status').textContent = '계산 중…';
  try {
    const r = await call('supply', sBasket.map(({ kind, code, mode, value, months, subst }) => ({ kind, code, mode, value, months, subst })));
    if (JSON.stringify(sBasket) !== snap) { $('s-status').textContent = '입력이 바뀌었습니다. 다시 계산하세요.'; return; }
    sResult = r; renderSupply(r);
    $('s-status').textContent = '계산 완료. 아래 결과는 현재 시나리오에 대응합니다.';
  } catch (e) { invalidateS(); $('s-status').textContent = '계산 실패: ' + e.message; }
  finally { $('s-run').disabled = false; }
};

function renderSupply(r) {
  $('s-results').hidden = false;
  const cards = [];
  if (r.directDomestic) cards.push(moneyCard('직접 차질: 국내 생산 감소', r.directDomestic));
  if (r.directImport) cards.push(moneyCard('직접 차질: 수입 중간투입 감소', r.directImport));
  if (r.hasUp) {
    cards.push(moneyCard('상류(수요측) 생산 변화 합계 (직접 포함)', r.upTotal, 'upstream'));
    cards.push(moneyCard('상류 부가가치 변화 (추정)', r.upVA, 'upstream'));
  }
  cards.push(moneyCard('하류(공급측) 생산 변화 합계 (직접 포함)', r.downTotal, 'downstream'));
  cards.push(moneyCard('하류 부가가치 변화 (추정)', r.downVA, 'downstream'));
  $('s-cards').replaceChildren(...cards);
  renderWarnings($('s-warn'), r.warnings);
  if (r.hasUp) {
    renderRounds($('s-rounds-up'), r.roundsUp, {
      title: '상류(수요측) 파급 라운드: 공급업체로 거슬러 올라가는 생산 감소', color: PAL.teal,
      label: k => k === 0 ? '차질이 난 산업의 직접 생산 감소' : k + '차: 공급업체의 생산 감소',
      alt: '상류 라운드별 생산 변화 막대와 누적 비중 선',
    });
  } else $('s-rounds-up').replaceChildren();
  renderRounds($('s-rounds-down'), r.roundsDown, {
    title: '하류(공급측) 파급 라운드: 구매업체로 퍼져 나가는 생산 감소', color: PAL.copper,
    label: k => k === 0 ? '직접 투입 감소(국내 생산 차질·수입 차질)' : k + '차: 구매업체의 생산 감소',
    alt: '하류 라운드별 생산 변화 막대와 누적 비중 선',
  });
  $('s-rows').replaceChildren(...r.rows.slice(0, 400).map(x => {
    const tr = el('tr'), ch = v => v == null ? '–' : signed(v, n2.format.bind(n2));
    tr.append(el('td', x.code), el('td', x.name), el('td', fmtM(x.base), 'num'), el('td', x.direct ? signed(x.direct, fmtM) : '–', 'num'),
      el('td', x.direct ? '–' : signed(x.up, fmtM), 'num'), el('td', ch(x.upPct), 'num'),
      el('td', x.direct ? '–' : signed(x.down, fmtM), 'num'), el('td', ch(x.downPct), 'num'));
    return tr;
  }));
}
$('s-download').onclick = () => {
  if (!sResult) return;
  downloadCsv('io-2023-' + active + '-supply.csv',
    ['산업코드', '산업명', '기준총산출_백만원', '직접차질_백만원', '상류파급_백만원', '상류변화율_%', '하류파급_백만원', '하류변화율_%'],
    sResult.rows.map(x => [x.code, x.name, x.base, x.direct, x.up, x.upPct, x.down, x.downPct]));
};

/* ------------------------------------------------------------ 예시 시나리오 */
const PRESETS = {
  d1: { form: 'd', name: '승용차', dir: 'down', mode: 'percent', comp: '수출', value: 20 },
  d2: { form: 'd', name: '벼', dir: 'up', mode: 'amount', value: 1000 },
  d3: { form: 'd', name: '집적회로', dir: 'up', mode: 'amount', value: 1000000, kappa: 0.6 },
  d4: { form: 'd', name: '교육서비스(국공립)', dir: 'up', mode: 'amount', value: 1000000, kappa: 0.6 },
  s1: { form: 's', name: '승용차', kind: 'domestic', mode: 'percent', value: 30, months: 3, subst: 0 },
  s2: { form: 's', name: '비료 및 질소화합물', kind: 'import', mode: 'percent', value: 50, months: 6, subst: 0 },
};
function findSector(name) {
  return sectors.find(s => s.n === name) || sectors.find(s => s.n.includes(name));
}
document.querySelectorAll('[data-preset]').forEach(btn => {
  btn.onclick = () => {
    const p = PRESETS[btn.dataset.preset], st = p.form === 'd' ? $('d-status') : $('s-status');
    if (!info) { st.textContent = '먼저 투입산출표를 불러오세요.'; return; }
    const s = findSector(p.name);
    if (!s) { st.textContent = "현재 분류 수준(" + info.label + ")에는 '" + p.name + "' 산업이 없습니다. 산업을 직접 고르세요."; return; }
    if (p.form === 'd') {
      $('d-q').value = ''; fillSectorSelect($('d-sector'), '', () => true); $('d-sector').value = s.c;
      $('d-dir').value = p.dir; $('d-mode').value = p.mode; updateDMode();
      if (p.comp) { const c = info.comps.find(c => c.name.includes(p.comp)); if (c) $('d-comp').value = c.code; }
      $('d-value').value = p.value; updateDPreview();
      if (p.kappa != null) { setDKappa(p.kappa); invalidateD(); }
      st.textContent = '예시를 채웠습니다. 값을 확인하고 \'시나리오에 추가\'를 누르세요.';
      $('d-form').scrollIntoView();
    } else {
      $('s-kind').value = p.kind; setSKind(); $('s-mode').value = p.mode; updateSMode();
      fillSectorSelect($('s-sector'), '', sPred()); $('s-sector').value = s.c;
      $('s-value').value = p.value; $('s-months').value = p.months; $('s-subst').value = p.subst; updateSPreview();
      st.textContent = '예시를 채웠습니다. 값을 확인하고 \'시나리오에 추가\'를 누르세요.';
      $('s-form').scrollIntoView();
    }
  };
});

/* ------------------------------------------------------------ CSV */
function csvCell(v) {
  if (v == null) return '""';
  let s = String(v);
  if (/^[=+@-]/.test(s) && typeof v !== 'number') s = "'" + s;   // 스프레드시트 수식 주입 방지
  return '"' + s.replaceAll('"', '""') + '"';
}
function downloadCsv(name, header, rows) {
  const text = '﻿' + [header, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

renderLevels();
