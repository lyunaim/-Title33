'use strict';
/* 7절 대응 전략 실험실 — 공급 차질 사건을 만들고, 대체율·비축·우선 보호 산업을 조합한 전략을 무대응과 비교한다.
   계산은 worker.js → model_features.py의 strategy_lab()이 맡고, 이 파일은 입력·표시만 담당한다.
   app.js·features.js의 전역(call, info, sectors, secIdx, el, card, moneyCard, fmtM, won, signed, PAL, svgNode …)을 이어서 쓴다.
   금액 단위: 백만원(2023년 경상가격, 생산자가격) / 효율·배수: 원/원 / 비용 입력: 조원(1조원 = 1,000,000백만원) */

/* ---------------------------------------------------------------- 사건 프리셋 */
// 감소율·기간은 설명을 위한 가정이며 실제 통계가 아니다.
const EVENTS = [
  { id: 'urea', tag: '재현', title: '2021년 요소수 대란', kind: 'import', name: '비료 및 질소화합물', pct: 50, months: 2,
    story: '2021년 10~11월 중국이 요소 수출 검사를 강화하자, 요소를 수입에 크게 의존하던 한국에서 디젤 차량용 요소수가 품귀를 빚어 화물차 운행 차질이 우려됐습니다. 투입산출표에는 요소수가 따로 없어, 가장 가까운 상품 「비료 및 질소화합물」의 수입 공급 감소로 단순화합니다.' },
  { id: 'chip', tag: '재현', title: '2021~22년 반도체 공급 부족', kind: 'import', name: '집적회로', pct: 20, months: 6,
    story: '2021년 전 세계적으로 반도체 공급이 부족해지자 완성차 업체들이 생산을 줄였습니다. 투입산출표에서는 상품 「집적회로」 전체의 수입 공급 감소로 단순화하므로, 차량용만이 아니라 전자·통신장비 전반으로 영향이 퍼지는 것으로 계산됩니다.' },
  { id: 'steel', tag: '재현', title: '2022년 포항제철소 침수', kind: 'domestic', name: '열연강판', pct: 30, months: 3,
    story: '2022년 9월 태풍 힌남노로 포항제철소가 침수돼 가동이 멈췄다가 단계적으로 복구됐습니다. 투입산출표에서는 산업 「열연강판」의 국내 생산 감소로 단순화합니다(실제 피해 공정은 이보다 다양합니다).' },
  { id: 'oil', tag: '가상', title: '가상: 원유 수입 감소', kind: 'import', name: '원유', pct: 20, months: 3,
    story: '실제 사건이 아닌 가상 시나리오입니다. 원유 수입 항로에 차질이 생겨 수입이 줄어드는 경우를 가정합니다. 원유는 국내 생산이 없어 중간투입을 전량 수입에 의존하므로(수입 의존도 100%) 대체가 어려운 상품의 예입니다.' },
];

/* ---------------------------------------------------------------- 상태 */
const labState = { kind: 'import', targets: [], strats: [] };     // 입력 상태 (화면 입력란과 동기화)
let labResult = null, labRun = null, labSeq = 0, labCand = null;   // labRun: 마지막 실행의 입력 스냅샷
const labQuiz = { right: 0, total: 0, done: new Set() };
const LAB_LETTERS = ['A', 'B', 'C'];
const LAB_IDS = ['lab-kind', 'lab-q', 'lab-sector', 'lab-add', 'lab-ratio', 'lab-months', 'lab-pq-make', 'lab-addstrat', 'lab-sample', 'lab-run'];

const labBase = s => labState.kind === 'import' ? s.imp0 : s.x;
const labBaseName = () => labState.kind === 'import' ? '연간 수입 중간투입액' : '연간 총산출';
const labPred = () => labState.kind === 'import' ? (s => s.imp0 > 0) : (s => !s.zero);

const baseApplyInfoLab = window.applyInfo;
window.applyInfo = function (inf) {
  baseApplyInfoLab(inf);
  onInfoLab();
};

function onInfoLab() {
  labState.targets = []; labState.strats = [];
  labResult = null; labRun = null; labCand = null; labSeq++;
  $('lab-results').hidden = true; $('lab-stale').hidden = true; $('lab-story').hidden = true;
  $('lab-pq').replaceChildren();
  labQuiz.right = 0; labQuiz.total = 0; labQuiz.done.clear(); updateLabScore();
  for (const id of LAB_IDS) $(id).disabled = false;
  $('lab-q').value = '';
  setLabKind();
  renderLabTargets(); renderStrats();
  renderLabPresets();
  $('lab-status').textContent = info.label + ' 표(' + info.n + '개 산업)가 준비됐습니다. 프리셋을 고르거나 차질 대상을 추가하세요.';
}

/* ---------------------------------------------------------------- 7-1 사건 설정 */
function renderLabPresets() {
  const box = $('lab-presets');
  box.replaceChildren(...EVENTS.map(ev => {
    const b = el('button', ev.title, 'ghost'); b.type = 'button';
    b.onclick = () => applyEventPreset(ev);
    return b;
  }));
}

function applyEventPreset(ev) {
  const s = findSector(ev.name);
  const ok = s && (ev.kind === 'import' ? s.imp0 > 0 : !s.zero);
  $('lab-story').hidden = false;
  if (!ok) {
    $('lab-story').textContent = '현재 분류 수준(' + info.label + ')에는 「' + ev.name + '」' + (ev.kind === 'import' ? ' 수입 상품' : ' 산업') + '이 없어 이 프리셋은 쓸 수 없습니다. 기본부문 표로 전환하거나 대상을 직접 고르세요.';
    return;
  }
  $('lab-kind').value = ev.kind; setLabKind();
  labState.targets = [{ code: s.c, name: s.n }];
  $('lab-ratio').value = ev.pct; $('lab-months').value = ev.months;
  $('lab-story').textContent = ev.title + ' (' + ev.tag + ') — ' + ev.story;
  renderLabTargets(); markLabStale();
  $('lab-status').textContent = '프리셋을 채웠습니다. 전략을 추가해 \'전략 비교 실행\'을 누르세요(전략 없이 실행하면 무대응 결과와 보호 후보만 나옵니다).';
}

function setLabKind() {
  labState.kind = $('lab-kind').value;
  $('lab-q').placeholder = labState.kind === 'import' ? '수입 상품 이름 또는 코드' : '산업 이름 또는 코드';
  $('lab-ratio-label').textContent = '감소 비율 (' + labBaseName() + ' 대비 %)';
  $('lab-q').value = '';
  fillSectorSelect($('lab-sector'), '', labPred());
  updateLabPreview();
}

function updateLabPreview() {
  if (!info) { $('lab-preview').textContent = ''; return; }
  const ratio = Number($('lab-ratio').value), months = Number($('lab-months').value);
  if (!labState.targets.length) { $('lab-preview').textContent = '차질 대상을 한 개 이상 추가하세요.'; return; }
  if (!(ratio > 0 && ratio <= 100) || !(months >= 1 && months <= 12)) { $('lab-preview').textContent = '감소 비율은 0 초과 100 이하, 기간은 1~12개월이어야 합니다.'; return; }
  let tot = 0;
  for (const t of labState.targets) { const s = secIdx.get(t.code); tot += labBase(s) * ratio / 100 * months / 12; }
  $('lab-preview').textContent = '차질액 = ' + labBaseName() + ' × ' + n2.format(ratio) + '% × (' + n1.format(months) + ' ÷ 12) → 대상 ' + labState.targets.length + '개 합계 ' + fmtM(tot) + ' 백만원 (≈ ' + won(tot) + ')';
}

function renderLabTargets() {
  $('lab-targets').replaceChildren(...labState.targets.map((t, i) => {
    const li = el('li', t.code + ' ' + t.name);
    const b = el('button', '제거'); b.type = 'button'; b.setAttribute('aria-label', t.name + ' 대상에서 제거');
    b.onclick = () => { labState.targets.splice(i, 1); renderLabTargets(); markLabStale(); };
    li.append(b); return li;
  }));
  updateLabPreview();
}

$('lab-kind').onchange = () => {
  setLabKind();
  labState.targets = []; renderLabTargets();       // 유형이 바뀌면 대상 목록이 의미를 잃는다
  markLabStale();
};
$('lab-q').oninput = () => fillSectorSelect($('lab-sector'), $('lab-q').value, labPred());
$('lab-add').onclick = () => {
  const s = secIdx.get($('lab-sector').value);
  if (!s) { $('lab-status').textContent = '추가할 산업(상품)을 고르세요.'; return; }
  if (labState.targets.some(t => t.code === s.c)) return;
  if (labState.targets.length >= 8) { $('lab-status').textContent = '차질 대상은 최대 8개까지입니다.'; return; }
  labState.targets.push({ code: s.c, name: s.n });
  renderLabTargets(); markLabStale();
};
for (const id of ['lab-ratio', 'lab-months']) $(id).oninput = () => { updateLabPreview(); markLabStale(); };

function markLabStale() { if (labResult) $('lab-stale').hidden = false; }

/* ---------------------------------------------------------------- 7-2 전략 카드 */
function newStrat() {
  const used = new Set(labState.strats.map(s => s.letter));
  const letter = LAB_LETTERS.find(l => !used.has(l));
  return { letter, name: '전략 ' + letter, sub: 0, stock: 0, cost: '', protect: [] };
}

function renderStrats() {
  const box = $('lab-strats');
  box.replaceChildren(...labState.strats.map((st, i) => buildStratCard(st, i)));
  if (!labState.strats.length) box.append(el('p', '전략이 없습니다. \'전략 추가\' 또는 \'예시 전략 3개 채우기\'를 누르세요.', 'note'));
  $('lab-addstrat').disabled = !info || labState.strats.length >= 3;
  fillCandTarget();
}

function buildStratCard(st, i) {
  const art = el('article', null, 'strat');
  const head = el('div', null, 'strat-head');
  head.append(el('span', st.letter, 'strat-badge'));
  const nm = el('input'); nm.type = 'text'; nm.value = st.name; nm.maxLength = 30; nm.setAttribute('aria-label', '전략 ' + st.letter + ' 이름');
  nm.oninput = () => { st.name = nm.value; markLabStale(); };
  const rm = el('button', '삭제', 'mini'); rm.type = 'button'; rm.setAttribute('aria-label', '전략 ' + st.letter + ' 삭제');
  rm.onclick = () => { labState.strats.splice(i, 1); renderStrats(); markLabStale(); };
  head.append(nm, rm);
  art.append(head);
  const row = el('div', null, 'row-inputs');
  const mk = (label, key, min, max, ph) => {
    const lab = el('label', label), inp = el('input');
    inp.type = 'number'; inp.min = min; inp.step = 'any'; if (max != null) inp.max = max; if (ph) inp.placeholder = ph;
    inp.value = st[key];
    inp.oninput = () => { st[key] = inp.value === '' ? '' : Number(inp.value); markLabStale(); };
    lab.append(inp); return lab;
  };
  row.append(mk('대체율 (%, 0~100)', 'sub', 0, 100), mk('비축으로 버티는 기간 (개월)', 'stock', 0, 12), mk('비용 (조원, 선택)', 'cost', 0, null, '비워 두면 계산 안 함'));
  art.append(row);
  // 보호 산업
  const fs = el('fieldset', null, 'excl');
  fs.append(el('legend', '우선 보호할 산업 (선택)'));
  const r2 = el('div', null, 'row-inputs');
  const q = el('input'); q.type = 'text'; q.placeholder = '산업 이름 또는 코드'; q.setAttribute('aria-label', '전략 ' + st.letter + ' 보호 산업 검색');
  const sel = el('select'); sel.setAttribute('aria-label', '전략 ' + st.letter + ' 보호 산업 선택');
  const fill = () => fillSectorSelect(sel, q.value, s => !s.zero);
  fill(); q.oninput = fill;
  const l1 = el('label', '산업 검색'); l1.append(q);
  const l2 = el('label', '산업'); l2.append(sel);
  r2.append(l1, l2);
  const add = el('button', '보호 목록에 추가', 'ghost'); add.type = 'button';
  add.onclick = () => {
    const s = secIdx.get(sel.value);
    if (!s || st.protect.some(p => p.code === s.c)) return;
    if (st.protect.length >= 12) return;
    st.protect.push({ code: s.c, name: s.n }); renderStrats(); markLabStale();
  };
  const chips = el('ul', null, 'chips'); chips.setAttribute('aria-label', '전략 ' + st.letter + ' 보호 목록');
  chips.append(...st.protect.map((p, k) => {
    const li = el('li', p.code + ' ' + p.name), b = el('button', '제거'); b.type = 'button'; b.setAttribute('aria-label', p.name + ' 보호 해제');
    b.onclick = () => { st.protect.splice(k, 1); renderStrats(); markLabStale(); };
    li.append(b); return li;
  }));
  fs.append(r2, add, chips);
  art.append(fs);
  return art;
}

$('lab-addstrat').onclick = () => {
  if (labState.strats.length >= 3) return;
  labState.strats.push(newStrat()); renderStrats(); markLabStale();
};

/* 예시 전략: 대체 / 비축 / 보호 후보 상위 3개. 후보를 알려면 무대응을 먼저 계산해야 한다 */
$('lab-sample').onclick = async () => {
  const p = labPayload(true);
  if (!p) return;
  const mine = info;
  $('lab-sample').disabled = true; $('lab-status').textContent = '보호 후보를 계산하는 중…';
  try {
    const r = await call('lab', { ...p, strategies: [] });
    if (info !== mine) return;
    labCand = r.candidates;
    const months = p.months;
    labState.strats = [
      { letter: 'A', name: '수입 대체 확대', sub: 30, stock: 0, cost: '', protect: [] },
      { letter: 'B', name: '비축 확보', sub: 0, stock: Math.min(2, months), cost: '', protect: [] },
      { letter: 'C', name: '핵심 산업 보호', sub: 0, stock: 0, cost: '', protect: r.candidates.slice(0, 3).map(c => ({ code: c.c, name: c.n })) },
    ];
    renderStrats(); markLabStale();
    $('lab-status').textContent = '예시 전략 3개를 채웠습니다(대체율 30% / 비축 ' + n1.format(Math.min(2, months)) + '개월 / 보호 후보 상위 3개). 값을 바꾼 뒤 \'전략 비교 실행\'을 누르세요.';
  } catch (e) { $('lab-status').textContent = '예시를 만들지 못했습니다: ' + e.message; }
  finally { $('lab-sample').disabled = !info; }
};

/* ---------------------------------------------------------------- 실행 */
function labPayload(eventOnly) {
  const ratio = Number($('lab-ratio').value), months = Number($('lab-months').value);
  if (!labState.targets.length) { $('lab-status').textContent = '차질 대상을 한 개 이상 추가하세요.'; return null; }
  if (!(ratio > 0 && ratio <= 100) || !(months >= 1 && months <= 12)) { $('lab-status').textContent = '감소 비율은 0 초과 100 이하, 기간은 1~12개월이어야 합니다.'; return null; }
  const p = { kind: labState.kind, codes: labState.targets.map(t => t.code), ratio, months };
  if (eventOnly) return p;
  for (const st of labState.strats) {
    const sub = Number(st.sub || 0), stock = Number(st.stock || 0), cost = st.cost === '' ? null : Number(st.cost);
    if (!(sub >= 0 && sub <= 100)) { $('lab-status').textContent = "'" + st.name + "': 대체율은 0~100%여야 합니다."; return null; }
    if (!(stock >= 0 && stock <= months)) { $('lab-status').textContent = "'" + st.name + "': 비축 기간은 0개월 이상, 차질 기간(" + n1.format(months) + "개월) 이하여야 합니다."; return null; }
    if (cost != null && !(cost >= 0)) { $('lab-status').textContent = "'" + st.name + "': 비용은 0 이상이어야 합니다."; return null; }
  }
  p.strategies = labState.strats.map(st => ({
    name: st.name || ('전략 ' + st.letter), sub: Number(st.sub || 0), stock: Number(st.stock || 0),
    cost: st.cost === '' ? null : Number(st.cost), protect: st.protect.map(x => x.code),
  }));
  return p;
}

$('lab-run').onclick = () => runLab();

/* 부동소수점 잔여값(예: −1e−10 백만원)이 "-0"으로 찍히지 않도록 1원 미만의 수는 0으로 정리 */
function zeroNoise(x) {
  if (typeof x === 'number') return Math.abs(x) < 1e-6 ? 0 : x;
  if (Array.isArray(x)) return x.map(zeroNoise);
  if (x && typeof x === 'object') { const o = {}; for (const k of Object.keys(x)) o[k] = zeroNoise(x[k]); return o; }
  return x;
}

async function runLab() {
  const p = labPayload(false);
  if (!p) return;
  const mine = info, seq = ++labSeq;
  $('lab-run').disabled = true; $('lab-status').textContent = '계산 중…';
  try {
    const r = zeroNoise(await call('lab', p));
    if (info !== mine || seq !== labSeq) return;
    labResult = r; labCand = r.candidates;
    labRun = { payload: p, targets: labState.targets.map(t => ({ ...t })), strats: labState.strats.map(s => ({ ...s, protect: s.protect.map(x => ({ ...x })) })) };
    $('lab-stale').hidden = true;
    renderLab(r);
    $('lab-status').textContent = r.strategies.length ? '비교 완료 · 무대응과 전략 ' + r.strategies.length + '개' : '무대응 결과와 보호 후보를 계산했습니다. 전략을 추가해 다시 실행하면 비교됩니다.';
  } catch (e) {
    labResult = null; $('lab-results').hidden = true;
    $('lab-status').textContent = '계산 실패: ' + e.message;
  } finally { $('lab-run').disabled = !info; }
}

/* ---------------------------------------------------------------- 7-3 결과 표시 */
const optList = r => [{ name: '무대응', m: r.baseline, none: true }, ...r.strategies.map((s, i) => ({ name: s.name, m: s, letter: LAB_LETTERS[i] }))];

function labSetup(r, st) {
  const bits = [];
  if (st.sub > 0) bits.push('대체 ' + n1.format(st.sub) + '%');
  if (st.stock > 0) bits.push('비축 ' + n1.format(st.stock) + '개월');
  if (st.shield.length) bits.push('보호 ' + st.shield.length + '개');
  return bits.length ? bits.join(' · ') : '수단 없음';
}

function renderLab(r) {
  $('lab-results').hidden = false;
  const b = r.baseline, direct = r.kind === 'import' ? b.impLost : b.direct;
  const best = [...r.strategies].sort((x, y) => y.avoidProd - x.avoidProd)[0];
  const cards = [
    moneyCard('무대응: 국내 총산출 변화', -b.prod, 'downstream'),
    card(r.kind === 'import' ? '무대응: 수입 중간투입 감소' : '무대응: 직접 생산 감소', signed(-direct, fmtM), '백만원', '≈ ' + won(-direct) + ' (' + r.baseName + ' × ' + n2.format(r.ratio) + '% × ' + n1.format(r.months) + '/12)'),
    card('무대응: 총산출 변화 ÷ 직접 차질', fmtC(direct > 0 ? b.prod / direct : null), '배 (= 원/원)', '총산출 합계의 ' + fmtP(b.pct) + '%가 줄어듭니다'),
  ];
  if (best && best.avoidProd > 0) cards.push(card('손실 회피 1위: ' + best.name, signed(best.avoidProd, fmtM), '백만원', '≈ ' + won(best.avoidProd) + ' (' + labSetup(r, best) + ')', 'upstream',
    { pct: best.avoidPct, text: '무대응의 ' + n1.format(best.avoidPct) + '%' }));
  else if (r.strategies.length) cards.push(card('손실 회피', '0', '백만원', '선택한 수단으로 줄어드는 손실이 없습니다.'));
  $('lab-cards').replaceChildren(...cards);
  renderWarnings($('lab-warn'), r.warnings);
  drawLabChart();
  renderLabTable(r);
  renderLabDetail(r);
  const nar = labNarrative(r);
  $('lab-narr').replaceChildren(el('h4', '자동 해석'), ...nar.map(t => el('p', t)));
  renderCands();
  fillCandTarget();
}

function drawLabChart() {
  if (!labResult) return;
  const r = labResult, opts = optList(r), narrow = isNarrow();
  const W = narrow ? 420 : 760, rowH = 44, ml = narrow ? 88 : 150, mr = narrow ? 108 : 116, mt = 14, mb = 50, pw = W - ml - mr, H = mt + mb + opts.length * rowH;
  const total = Math.max(r.baseline.prod, 1e-9) / 1e6;                    // 조원
  const ticks = niceTicks(0, total, 4), xmax = ticks[ticks.length - 1];
  const X = v => ml + pw * v / xmax;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', '무대응과 전략별 총산출 감소 비교 막대 그래프. 구리색은 남는 손실, 청록은 전략으로 피한 손실. 자세한 값은 아래 표에 있습니다.');
  for (const t of ticks) {
    svgNode(svg, 'line', { x1: X(t), x2: X(t), y1: mt, y2: mt + opts.length * rowH, stroke: PAL.grid });
    svgNode(svg, 'text', { x: X(t), y: mt + opts.length * rowH + 18, 'text-anchor': 'middle', 'font-size': 12, fill: PAL.ink2, class: 'tk' }, n2.format(t));
  }
  opts.forEach((o, i) => {
    const y = mt + i * rowH + 8, h = rowH - 16, loss = o.m.prod / 1e6, av = o.none ? 0 : o.m.avoidProd / 1e6;
    const g = svgNode(svg, 'g', {});
    svgNode(g, 'title', {}, o.name + ' · 총산출 감소 ' + fmtM(o.m.prod) + ' 백만원' + (o.none ? '' : ' · 피한 손실 ' + fmtM(o.m.avoidProd) + ' 백만원 (' + n1.format(o.m.avoidPct) + '%)'));
    const lab = o.name.length > (narrow ? 6 : 11) ? o.name.slice(0, narrow ? 5 : 10) + '…' : o.name;
    svgNode(g, 'text', { x: ml - 8, y: y + h / 2 + 4, 'text-anchor': 'end', 'font-size': 12.5, 'font-weight': 600, fill: PAL.ink }, lab);
    svgNode(g, 'rect', { x: ml, y, width: Math.max(0, X(loss) - ml), height: h, fill: PAL.copper, rx: 2 });
    if (av > 0) svgNode(g, 'rect', { x: X(loss), y, width: Math.max(0, X(loss + av) - X(loss)), height: h, fill: PAL.teal, 'fill-opacity': 0.55, rx: 2, stroke: PAL.teal, 'stroke-dasharray': '4 3' });
    svgNode(g, 'text', { x: X(loss + av) + 6, y: y + h / 2 + 4, 'font-size': 12, 'font-family': 'var(--mono)', fill: PAL.ink }, n2.format(Math.abs(loss) < 0.005 ? 0 : loss) + (o.none ? '' : ' (−' + n1.format(o.m.avoidPct) + '%)'));
  });
  svgNode(svg, 'text', { x: ml + pw / 2, y: H - 8, 'text-anchor': 'middle', 'font-size': 12.5, fill: PAL.ink2 }, '총산출 감소 (조원, 무대응 = 전체 길이)');
  $('lab-chart').replaceChildren(svg);
}

/* 부호 있는 % 표시: 아주 작은 값은 소수 넷째 자리까지, 0은 부호 없이 ("−0"·"−-0" 방지) */
function signedPct(v) {
  if (v == null || !Number.isFinite(v)) return '–';
  const a = Math.abs(v);
  if (a < 5e-5) return '0';
  const body = a >= 0.01 ? fmtP(a) : a.toFixed(4).replace(/0+$/, '');
  return (v > 0 ? '+' : '−') + body;
}

function renderLabTable(r) {
  const opts = optList(r);
  const th = (t, cls) => { const e = el('th', t, cls); e.scope = 'col'; return e; };
  const hr = el('tr'); hr.append(th('항목'));
  opts.forEach(o => hr.append(th(o.name, 'num')));
  $('lab-head').replaceChildren(hr);
  const row = (label, f, cls) => {
    const tr = el('tr', null, cls || ''), h = el('th', label); h.scope = 'row'; tr.append(h);
    opts.forEach(o => tr.append(el('td', f(o.m, o), 'num')));
    return tr;
  };
  const dash = '–';
  const rows = [
    row('수단', (m, o) => o.none ? '–' : labSetup(r, m)),
    row('총산출 변화 (백만원)', m => signed(-m.prod, fmtM), 'goal-row'),
    row('총산출 합계 대비 (%)', m => signedPct(-m.pct)),
    row('부가가치 변화 (백만원)', m => signed(-m.va, fmtM)),
    row('손실 회피액: 총산출 (백만원)', (m, o) => o.none ? dash : signed(m.avoidProd, fmtM), 'goal-row'),
    row('손실 회피율 (%, 무대응 대비)', (m, o) => o.none ? dash : fmtP(m.avoidPct)),
    row('손실 회피액: 부가가치 (백만원)', (m, o) => o.none ? dash : signed(m.avoidVA, fmtM)),
    row('보호 소요액 (백만원)', (m, o) => o.none || !m.shield.length ? dash : fmtM(m.need)),
    row('소요 1원당 회피 (원/원)', (m, o) => o.none || m.effNeed == null ? dash : fmtC(m.effNeed)),
    row('입력한 비용 (조원)', (m, o) => o.none || m.cost == null ? dash : n2.format(m.cost)),
    row('비용 1원당 회피 (원/원)', (m, o) => o.none || m.effCost == null ? dash : fmtC(m.effCost)),
  ];
  $('lab-rows').replaceChildren(...rows);
}

function renderLabDetail(r) {
  const box = $('lab-detail');
  box.replaceChildren();
  // 수단별 효과 분해
  const withSteps = r.strategies.filter(s => s.steps.length > 1);
  if (withSteps.length) {
    const det = el('details'); det.append(el('summary', '전략별 효과 분해: 어떤 수단이 손실을 얼마나 줄였나'));
    const t = el('table'); t.append(el('caption', '수단을 비축 → 대체 → 보호 순서로 하나씩 더했을 때의 총산출 감소(백만원). 순서에 따라 몫이 달라질 수 있습니다.'));
    const hr = el('tr');
    for (const [h, n] of [['전략', 0], ['단계', 0], ['총산출 감소 (백만원)', 1], ['이 단계에서 줄어든 손실 (백만원)', 1]]) { const c = el('th', h, n ? 'num' : ''); c.scope = 'col'; hr.append(c); }
    const hd = el('thead'); hd.append(hr); t.append(hd);
    const tb = el('tbody');
    for (const s of withSteps) s.steps.forEach((st, i) => {
      const tr = el('tr');
      tr.append(el('td', i === 0 ? s.name : ''), el('td', st.label), el('td', fmtM(st.prod), 'num'), el('td', i === 0 ? '–' : signed(s.steps[i - 1].prod - st.prod, fmtM), 'num'));
      tb.append(tr);
    });
    t.append(tb);
    const sc = el('div', null, 'scroll short'); sc.append(t); det.append(sc); box.append(det);
  }
  // 보호 산업별 효과
  const withShield = r.strategies.filter(s => s.shield.length);
  if (withShield.length) {
    const det = el('details'); det.append(el('summary', '보호 산업별: 보호 전 손실과 보전해야 하는 투입액'));
    const t = el('table'); t.append(el('caption', '각 전략이 지키는 산업 — 금액은 백만원. 보호 전 손실은 그 전략의 대체·비축을 반영한 값입니다.'));
    const hr = el('tr');
    for (const [h, n] of [['전략', 0], ['산업', 0], ['보호 전 생산 감소 (백만원)', 1], ['보호 소요액 (백만원)', 1]]) { const c = el('th', h, n ? 'num' : ''); c.scope = 'col'; hr.append(c); }
    const hd = el('thead'); hd.append(hr); t.append(hd);
    const tb = el('tbody');
    for (const s of withShield) s.shield.forEach((x, i) => {
      const tr = el('tr');
      tr.append(el('td', i === 0 ? s.name : ''), el('td', x.c + ' ' + x.n), el('td', fmtM(x.before), 'num'), el('td', fmtM(x.need), 'num'));
      tb.append(tr);
    });
    t.append(tb);
    const sc = el('div', null, 'scroll short'); sc.append(t); det.append(sc); box.append(det);
  }
  // 옵션별 피해가 큰 산업
  const det = el('details'); det.append(el('summary', '선택지별 생산 감소가 큰 산업 상위 6개'));
  for (const o of optList(r)) {
    const t = el('table'); t.append(el('caption', o.name + (r.kind === 'domestic' ? ' (차질 대상 산업 제외)' : '') + ' — 금액은 백만원, 감소율은 %'));
    const hr = el('tr');
    for (const [h, n] of [['순위', 1], ['코드', 0], ['산업', 0], ['기준 총산출 (백만원)', 1], ['생산 감소 (백만원)', 1], ['감소율 (%)', 1]]) { const c = el('th', h, n ? 'num' : ''); c.scope = 'col'; hr.append(c); }
    const hd = el('thead'); hd.append(hr); t.append(hd);
    const tb = el('tbody');
    o.m.top.slice(0, 6).forEach((x, i) => {
      const tr = el('tr');
      tr.append(el('td', String(i + 1), 'num'), el('td', x.c), el('td', x.n), el('td', fmtM(x.base), 'num'), el('td', signed(-x.loss, fmtM), 'num'), el('td', x.pct == null ? '–' : '−' + fmtP(x.pct), 'num'));
      tb.append(tr);
    });
    if (!o.m.top.length) { const tr = el('tr'), td = el('td', '생산이 줄어드는 산업이 없습니다.'); td.colSpan = 6; tr.append(td); tb.append(tr); }
    t.append(tb);
    const sc = el('div', null, 'scroll short'); sc.append(t); det.append(sc);
  }
  box.append(det);
}

function labDescribeEvent(r) {
  const names = r.targets.map(t => t.n);
  const who = names.length > 2 ? '「' + names[0] + '」 외 ' + (names.length - 1) + '개' : names.map(n => '「' + n + '」').join('·');
  return (r.kind === 'import' ? '수입 상품 ' : '국내 산업 ') + who + '의 ' + (r.kind === 'import' ? '수입 중간투입' : '국내 생산') + '이 ' + r.baseName + '의 ' + n2.format(r.ratio) + '%만큼 ' + n1.format(r.months) + '개월 줄어드는 사건(차질액 ' + fmtM(r.totalS) + ' 백만원, ≈ ' + won(r.totalS) + ')';
}

/* 결과를 문장으로 풀어 쓴다(화면과 9절 리포트·보관함이 함께 쓴다) */
function labNarrative(r) {
  const b = r.baseline, L = [];
  L.push('사건: ' + labDescribeEvent(r) + '.');
  L.push('무대응이면 국내 총산출이 ' + fmtM(b.prod) + ' 백만원(≈ ' + won(b.prod) + ', 총산출 합계의 ' + fmtP(b.pct) + '%) 줄고 부가가치는 ' + fmtM(b.va) + ' 백만원 줄어듭니다' +
    (b.top[0] ? '. 차질 대상 외에서 가장 크게 줄어드는 산업은 ' + b.top[0].n + '(' + fmtM(b.top[0].loss) + ' 백만원)입니다.' : '.'));
  if (!r.strategies.length) { L.push('전략을 추가하지 않아 비교하지 않았습니다. 7-4의 보호 후보를 참고해 전략을 만들어 보세요.'); return L; }
  for (const s of r.strategies) {
    let t = '전략 「' + s.name + '」(' + labSetup(r, s) + ')을 쓰면 총산출 감소가 ' + fmtM(s.prod) + ' 백만원으로 무대응보다 ' + fmtM(s.avoidProd) + ' 백만원(' + n1.format(s.avoidPct) + '%) ' + (s.avoidProd >= 0 ? '적습니다' : '많습니다') + '.';
    if (s.shield.length) t += ' 보호 산업 ' + s.shield.length + '개의 산출을 지키려면 외부에서 ' + fmtM(s.need) + ' 백만원의 투입을 보전해야 하고, 소요 1원당 ' + (s.effNeed == null ? '–' : fmtC(s.effNeed)) + '원의 총산출 감소를 피합니다.';
    if (s.cost != null) t += ' 입력한 비용 ' + n2.format(s.cost) + '조원' + (s.effCost == null ? '' : ' 기준으로는 비용 1원당 ' + fmtC(s.effCost) + '원을 피합니다') + '(비용은 가정값).';
    L.push(t);
  }
  const best = [...r.strategies].sort((x, y) => y.avoidProd - x.avoidProd)[0];
  if (best && best.steps.length > 1) {
    let mx = null;
    best.steps.forEach((st, i) => { if (i > 0) { const d = best.steps[i - 1].prod - st.prod; if (!mx || d > mx.d) mx = { d, label: st.label }; } });
    L.push('가장 효과가 큰 전략은 「' + best.name + '」이고, 그 안에서 손실을 가장 많이 줄인 수단은 ' + mx.label + '(' + fmtM(mx.d) + ' 백만원)입니다.');
  } else if (best) L.push('가장 효과가 큰 전략은 「' + best.name + '」입니다.');
  L.push('주의: 대체율·비축은 충격 크기를 비례해 줄이는 값이고 보호는 파급 경로를 끊는 값입니다. 가격·대체·용량 제약이 없는 선형 모형이어서 실제 손실과 다를 수 있고, 하류(공급측) 값은 상한에 가깝게 읽어야 합니다.');
  return L;
}

/* ---------------------------------------------------------------- 7-4 보호 후보 */
function fillCandTarget() {
  const sel = $('lab-cand-to');
  const prev = sel.value;
  const opts = labState.strats.map((s, i) => { const o = el('option', s.letter + ' · ' + (s.name || '전략 ' + s.letter)); o.value = String(i); return o; });
  if (labState.strats.length < 3) { const o = el('option', '새 전략으로 만들어 담기'); o.value = 'new'; opts.push(o); }
  sel.replaceChildren(...opts);
  if ([...sel.options].some(o => o.value === prev)) sel.value = prev;
}
$('lab-cand-sort').onchange = renderCands;
function renderCands() {
  const body = $('lab-cands');
  const list = [...(labCand || [])].sort($('lab-cand-sort').value === 'ratio' ? (a, b) => b.ratio - a.ratio : (a, b) => b.avoid - a.avoid).slice(0, 12);
  if (!list.length) { const tr = el('tr'), td = el('td', '보호 후보가 없습니다.'); td.colSpan = 9; tr.append(td); body.replaceChildren(tr); return; }
  body.replaceChildren(...list.map((c, i) => {
    const tr = el('tr'), td = el('td');
    td.append(smallButton('담기', () => addProtect(c), c.n + ' 보호 목록에 담기'));
    tr.append(el('td', String(i + 1), 'num'), el('td', c.c), el('td', c.n), el('td', fmtM(c.loss), 'num'), el('td', fmtP(c.pct), 'num'), el('td', fmtM(c.need), 'num'),
      el('td', fmtM(c.avoid), 'num'), el('td', fmtC(c.ratio), 'num'), td);
    return tr;
  }));
}
function addProtect(c) {
  const v = $('lab-cand-to').value;
  let st;
  if (v === 'new' || !labState.strats.length) {
    if (labState.strats.length >= 3) return;
    st = newStrat(); st.name = '보호 전략 ' + st.letter; labState.strats.push(st);
  } else st = labState.strats[Number(v)];
  if (!st) return;
  if (!st.protect.some(p => p.code === c.c) && st.protect.length < 12) st.protect.push({ code: c.c, name: c.n });
  renderStrats(); markLabStale();
  $('lab-status').textContent = '「' + c.n + '」을(를) 전략 ' + st.letter + '의 보호 목록에 담았습니다. 7-2에서 확인하고 다시 실행하세요.';
}

/* ---------------------------------------------------------------- 5절 → 7절 연결 */
function goLab(code, kind) {
  const s = secIdx.get(code);
  if (!s) return;
  $('lab-kind').value = kind; setLabKind();
  labState.targets = [{ code: s.c, name: s.n }];
  $('lab-story').hidden = true;
  renderLabTargets(); markLabStale();
  $('lab-status').textContent = '5절 진단에서 「' + s.n + '」(' + (kind === 'import' ? '수입 공급 차질' : '국내 생산 차질') + ')을 가져왔습니다. 크기·기간을 확인하고 전략을 추가하세요.';
  $('lab').scrollIntoView();
}

/* ---------------------------------------------------------------- 선택: 예측해 보기 */
const MULT_BINS = [['1배 이하', 0, 1], ['1배 초과 ~ 1.5배', 1, 1.5], ['1.5배 초과 ~ 2배', 1.5, 2], ['2배 초과 ~ 3배', 2, 3], ['3배 초과', 3, Infinity]];
function updateLabScore() {
  $('lab-score').textContent = labQuiz.total
    ? '예측 기록: ' + labQuiz.right + ' / ' + labQuiz.total + '문항 정답 (사건 ' + labQuiz.done.size + '개 · 사건마다 첫 시도만 집계, 저장되지 않음)'
    : '예측 기록: 아직 푼 문제가 없습니다. (이 화면을 여는 동안만 기록되며 저장되지 않습니다)';
}

$('lab-pq-make').onclick = async () => {
  const p = labPayload(true);
  if (!p) return;
  const mine = info;
  $('lab-pq-make').disabled = true;
  $('lab-pq').replaceChildren(el('p', '모형 계산 중…', 'note'));
  try {
    const r = await call('lab', { ...p, strategies: [] });
    if (info !== mine) return;
    labCand = r.candidates;
    renderPredict(r, p);
  } catch (e) { $('lab-pq').replaceChildren(el('p', '계산 실패: ' + e.message, 'note')); }
  finally { $('lab-pq-make').disabled = !info; }
};

function buildQuestions(r) {
  const b = r.baseline, direct = r.kind === 'import' ? b.impLost : b.direct;
  const mult = b.prod / direct;
  const bin = MULT_BINS.findIndex(([, lo, hi]) => mult > lo && mult <= hi);
  const who = r.targets.length > 1 ? '「' + r.targets[0].n + '」 외 ' + (r.targets.length - 1) + '개' : '「' + r.targets[0].n + '」';
  const q1 = {
    id: 'q1',
    text: r.kind === 'import'
      ? '이 사건으로 ' + who + ' 수입이 줄어든 금액 대비, 국내 총산출은 모두 합쳐 몇 배가 줄어들까요? (국내 총산출 감소 합계 ÷ 수입 감소액)'
      : '이 사건으로 ' + who + ' 국내 생산이 직접 줄어든 금액 대비, 구매업체 쪽(하류)까지 합친 총산출 감소는 직접 감소를 포함해 몇 배일까요?',
    options: MULT_BINS.map(([label], i) => ({ key: String(i), label })),
    answer: String(bin),
    explain: (r.kind === 'import'
      ? '수입 감소액 ' + fmtM(direct) + ' 백만원 → 국내 총산출 감소 ' + fmtM(b.prod) + ' 백만원 = ' + n2.format(mult) + '배. 수입품을 쓰던 산업의 생산이 줄고, 그 생산물을 투입으로 쓰던 하류 산업이 다시 줄어드는 연쇄가 이어지기 때문입니다. 이 배수는 5절의 \'수입 증폭계수\'와 같은 값입니다.'
      : '직접 감소 ' + fmtM(direct) + ' 백만원 → 하류 총산출 감소(직접 포함) ' + fmtM(b.prod) + ' 백만원 = ' + n2.format(mult) + '배. 이 값은 상류(공급업체 쪽)와 별도로 추정한 하류 값입니다.'),
  };
  const rows = b.top, best = rows[0];
  const pool = rows.slice(3).length >= 3 ? rows.slice(3) : rows.slice(1);
  const opts = shuffle([best, ...shuffle(pool).slice(0, 3)]);
  const q2 = best ? {
    id: 'q2',
    text: (r.kind === 'import' ? '수입이 줄어든 상품 ' + who + ' 자체를 만드는 산업은 빼고' : '차질이 난 산업 ' + who + ' 자신은 빼고') + ', 국내 생산이 금액으로 가장 많이 줄어드는 산업은 무엇일까요?',
    options: opts.map(x => ({ key: x.c, label: x.c + ' ' + x.n })),
    answer: best.c,
    explain: '모형 결과 1위는 ' + best.n + '(−' + fmtM(best.loss) + ' 백만원, 기준 총산출의 ' + fmtP(best.pct) + '%)입니다' +
      (rows[1] ? ' — 2위 ' + rows[1].n + ' −' + fmtM(rows[1].loss) + ', 3위 ' + (rows[2] ? rows[2].n + ' −' + fmtM(rows[2].loss) : '–') + ' 백만원.' : '.') +
      ' 규모가 큰 산업은 금액이, 한 투입에 크게 의존하는 산업은 감소율이 크게 나옵니다.',
  } : null;
  return { mult, qs: [q1, q2].filter(Boolean) };
}

function renderPredict(r, p) {
  const Q = buildQuestions(r), key = [p.kind, p.codes.join(','), p.ratio, p.months].join('|');
  const form = el('form');
  form.onsubmit = e => e.preventDefault();
  Q.qs.forEach(q => {
    const fs = el('fieldset', null, 'q');
    fs.append(el('legend', q.text));
    q.options.forEach(o => {
      const lab = el('label', null, 'opt'), inp = el('input'), t = el('span', o.label);
      inp.type = 'radio'; inp.name = 'lab-' + q.id; inp.value = o.key;
      lab.append(inp, t, el('span', '', 'mark'));
      lab.dataset.key = o.key;
      fs.append(lab);
    });
    form.append(fs);
  });
  const msg = el('p', Q.qs.length + '문제에 모두 답하고 \'정답 확인\'을 누르세요.', 'note'); msg.setAttribute('role', 'status');
  const check = el('button', '정답 확인'); check.type = 'button';
  const out = el('div');
  check.onclick = () => {
    const picks = Q.qs.map(q => form.querySelector('input[name="lab-' + q.id + '"]:checked'));
    if (picks.some(x => !x)) { msg.textContent = '모든 문제에 답을 고른 뒤 확인하세요.'; return; }
    let right = 0;
    Q.qs.forEach((q, i) => {
      const chosen = picks[i].value, ok = chosen === q.answer;
      if (ok) right++;
      form.querySelectorAll('input[name="lab-' + q.id + '"]').forEach(inp => {
        inp.disabled = true;
        const lab = inp.closest('.opt'), mark = lab.querySelector('.mark');
        if (lab.dataset.key === q.answer) { lab.classList.add('correct'); mark.textContent = '✓ 정답'; }
        else if (lab.dataset.key === chosen) { lab.classList.add('wrong'); mark.textContent = '✗ 내 선택'; }
      });
    });
    if (!labQuiz.done.has(key)) { labQuiz.done.add(key); labQuiz.total += Q.qs.length; labQuiz.right += right; }
    updateLabScore();
    check.disabled = true;
    msg.textContent = '이 사건: ' + Q.qs.length + '문항 중 ' + right + '문항 정답.';
    const exp = el('div', null, 'explain');
    Q.qs.forEach((q, i) => exp.append(el('p', '해설 ' + (i + 1) + ') ' + q.explain)));
    exp.append(el('p', '실제 피해는 재고 사용, 다른 나라·기업으로의 대체 조달, 정부 대응으로 이 값과 다를 수 있습니다. 7-2에서 대응 수단을 걸어 얼마나 줄어드는지 확인해 보세요.'));
    out.replaceChildren(exp);
  };
  $('lab-pq').replaceChildren(form, check, msg, out);
}

/* ---------------------------------------------------------------- CSV */
$('lab-download').onclick = () => {
  if (!labResult) return;
  const r = labResult, o = optList(r);
  downloadCsv('io-2023-' + active + '-strategy-lab.csv',
    ['항목', ...o.map(x => x.name)],
    [['수단', ...o.map(x => x.none ? '' : labSetup(r, x.m))],
      ['총산출변화_백만원', ...o.map(x => -x.m.prod)], ['총산출합계대비_%', ...o.map(x => -x.m.pct)], ['부가가치변화_백만원', ...o.map(x => -x.m.va)],
      ['손실회피액_총산출_백만원', ...o.map(x => x.none ? '' : x.m.avoidProd)], ['손실회피율_%', ...o.map(x => x.none ? '' : x.m.avoidPct)],
      ['손실회피액_부가가치_백만원', ...o.map(x => x.none ? '' : x.m.avoidVA)], ['보호소요액_백만원', ...o.map(x => x.none ? '' : x.m.need)],
      ['소요1원당회피_원/원', ...o.map(x => x.none ? '' : x.m.effNeed)], ['입력비용_조원', ...o.map(x => x.none ? '' : x.m.cost)],
      ['비용1원당회피_원/원', ...o.map(x => x.none ? '' : x.m.effCost)]]);
};
