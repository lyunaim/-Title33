'use strict';
/* 추가 기능: 5 공급망 취약성 진단(+5-4 순위 안정성) · 6 예산 배분 최적화  (7 대응 전략 실험실은 lab.js, 8 보관함·리포트는 vault.js)
   app.js 뒤에 로드한다. app.js의 전역(call, info, sectors, secIdx, el, fmtM, card …)과 applyInfo를 이어서 쓴다.
   계산은 worker.js → model_features.py(Pyodide)가 맡고, 이 파일은 입력·표시만 담당한다.
   금액 단위: 백만원(2023년 경상가격, 생산자가격) / 계수: 원/원 / 종합 점수: 0~100 상대 순위 지수(단위 없음) */

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgNode(parent, tag, attrs, text) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text != null) e.textContent = text;
  parent.append(e);
  return e;
}
const pct1 = v => (v == null ? '–' : n1.format(v));
const pctSigned = v => (v == null ? '–' : signed(v, n2.format.bind(n2)));
function shuffle(a) {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}
function smallButton(label, onclick, aria) {
  const b = el('button', label, 'mini');
  b.type = 'button';
  if (aria) b.setAttribute('aria-label', aria);
  b.onclick = onclick;
  return b;
}

/* app.js의 applyInfo(분류 수준이 바뀔 때 화면을 다시 채우는 함수)에 이어 붙인다 */
const baseApplyInfo = window.applyInfo;
window.applyInfo = function (inf) {
  baseApplyInfo(inf);
  onInfo(inf);
};

function onInfo(inf) {
  // 5. 취약성
  vData = null; vSel = null; vSeq++;
  $('v-results').hidden = true;
  $('v-run').disabled = false;
  $('v-q').value = '';
  $('v-status').textContent = inf.label + ' 표(' + inf.n + '개 산업)가 준비됐습니다. 진단을 실행하세요.';
  // 6. 예산 배분
  aResult = null; aReq = null; aExcl = []; aSeq++;
  $('a-results').hidden = true;
  $('a-base').replaceChildren(...[{ code: 'total', name: '최종수요계 (국내 최종수요 합계)' }, ...inf.comps].map(c => {
    const o = el('option', c.name); o.value = c.code; return o;
  }));
  $('a-xq').value = '';
  fillSectorSelect($('a-xsel'), '', () => true);
  renderChips();
  for (const id of A_IDS) $(id).disabled = false;
  setAKappa(null, 0.6);
  fillGroupSelect($('a-group'), inf);
  $('a-status').textContent = '예산과 목적을 정하고 \'최적 배분 계산\'을 누르세요.';
  // 5-4. 순위 안정성
  snData = null; snSeq++;
  $('sn-results').hidden = true; $('sn-stale').hidden = true; $('sn-run').disabled = true;
  $('sn-status').textContent = '5절 진단을 실행한 뒤 점검할 수 있습니다.';
}

/* ============================================================ 5. 공급망 취약성 진단 */
let vData = null, vSel = null, vSeq = 0;
const V_SORT = {
  score: { label: '종합 점수 높은 순', val: r => r.score, ok: r => r.has },
  loss: { label: '전면 차단 시 생산 감소 큰 순', val: r => r.loss, ok: r => r.has },
  th: { label: '수입 의존도 높은 순', val: r => r.th, ok: r => r.has },
  amp: { label: '수입 증폭계수 큰 순', val: r => r.amp, ok: r => r.has },
  down: { label: '국내 병목(하류 증폭) 큰 순', val: r => r.downAmp, ok: r => !r.zero && !r.odd },
  up: { label: '국내 상류 증폭 큰 순', val: r => r.upAmp, ok: r => !r.zero && !r.odd },
};
$('v-sort').replaceChildren(...Object.entries(V_SORT).map(([k, v]) => { const o = el('option', v.label); o.value = k; return o; }));

function vWeights() {
  const ids = ['v-w1', 'v-w2', 'v-w3'], w = ids.map(id => Number($(id).value)), sum = w[0] + w[1] + w[2];
  ids.forEach((id, i) => { $(id + '-out').textContent = sum > 0 ? n0.format(w[i] / sum * 100) + '%' : '0%'; });
  return sum > 0 ? w.map(x => x / sum) : null;
}
function vRescore() {
  const w = vWeights();
  if (!w) { $('v-status').textContent = '가중치가 모두 0입니다. 하나 이상 올리세요.'; return false; }
  for (const r of vData.rows) r.score = r.has ? 100 * (w[0] * r.pL + w[1] * r.pT + w[2] * r.pA) : null;
  return true;
}
function vRefresh() {
  vCards(); vMap(); vDetail(); vTable();
}

$('v-run').onclick = async () => {
  const mine = info, seq = ++vSeq;
  $('v-run').disabled = true;
  $('v-status').textContent = '계산 중…';
  try {
    const r = await call('vuln');
    if (info !== mine || seq !== vSeq) return;
    vData = r;
    if (!vRescore()) return;
    $('v-results').hidden = false;
    $('v-status').textContent = '진단 완료 · ' + info.label + ' ' + vData.rows.length + '개 산업·상품. 가중치를 바꾸면 점수와 순위가 바로 다시 계산됩니다.';
    vRefresh();
    snData = null; $('sn-results').hidden = true; $('sn-stale').hidden = true;
    $('sn-run').disabled = false; $('sn-status').textContent = '가중치 변동 방식을 정하고 \'안정성 점검 실행\'을 누르세요.';
  } catch (e) {
    vData = null; $('v-results').hidden = true; $('sn-run').disabled = true;
    $('v-status').textContent = '진단 실패: ' + e.message;
  } finally { $('v-run').disabled = !info; }
};
for (const id of ['v-w1', 'v-w2', 'v-w3']) {
  $(id).oninput = () => {
    vWeights();
    if (vData && vRescore()) { $('v-status').textContent = '가중치를 반영했습니다.'; vRefresh(); }
    if (snData) $('sn-stale').hidden = false;
  };
}
$('v-map-mode').onchange = () => vData && vMap();
$('v-q').oninput = () => vData && vTable();
$('v-sort').onchange = () => vData && vTable();

function vCards() {
  const R = vData.rows, has = R.filter(r => r.has);
  const byScore = [...has].sort((a, b) => b.score - a.score)[0];
  const byLoss = [...has].sort((a, b) => b.loss - a.loss)[0];
  const dep = has.filter(r => r.th >= 80).length;
  const core = R.filter(r => !r.zero && r.infl > 1 && r.sens > 1).length;
  const cards = [card('수입 중간투입이 있는 상품', n0.format(has.length) + '개', '전체 ' + n0.format(R.length) + '개 산업·상품 중')];
  if (byScore) cards.push(card('종합 점수 1위', byScore.n, '점수 ' + n1.format(byScore.score) + ' (0~100)',
    '수입 의존도 ' + pct1(byScore.th) + '% · 증폭계수 ' + fmtC(byScore.amp) + ' 원/원', 'downstream', { pct: byScore.score, text: n1.format(byScore.score) }));
  if (byLoss) cards.push(card('전면 차단 시 생산 감소 1위 (상한)', byLoss.n, fmtM(byLoss.loss) + ' 백만원 (≈ ' + won(byLoss.loss) + ')',
    '총산출 합계의 ' + fmtP(byLoss.lossPct) + '%', 'downstream'));
  cards.push(card('수입 의존도 80% 이상 상품', n0.format(dep) + '개', '수입 중간투입 ÷ (수입+국산 중간투입)', '수입이 있는 상품 중', null,
    has.length ? { pct: dep / has.length * 100, text: n1.format(dep / has.length * 100) + '%' } : null));
  cards.push(card('영향력·감응도 모두 1 초과', n0.format(core) + '개', '전방위 핵심 산업 (지수, 평균=1)', null, 'upstream'));
  $('v-cards').replaceChildren(...cards);
}

/* ---- 위험 지도(산점도) ---- */
const RAMP = [[0, [207, 225, 226]], [0.5, [222, 166, 82]], [1, [128, 42, 24]]];   // style.css의 .ramp와 같은 값
function colorFor(score) {
  if (score == null) return PAL.gray;
  const t = Math.max(0, Math.min(1, score / 100)), k = t <= 0.5 ? 0 : 1, a = RAMP[k], b = RAMP[k + 1], u = (t - a[0]) / (b[0] - a[0]);
  return 'rgb(' + a[1].map((c, i) => Math.round(c + (b[1][i] - c) * u)).join(',') + ')';
}
const isNarrow = () => window.innerWidth < 600;
const LOG_TICKS = [0.25, 0.35, 0.5, 0.7, 1, 1.4, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64];

function vMap() {
  const mode = $('v-map-mode').value, narrow = isNarrow();
  const W = narrow ? 420 : 760, H = narrow ? 440 : 460, ml = narrow ? (mode === 'imp' ? 92 : 62) : (mode === 'imp' ? 92 : 74), mr = 14, mt = 14, mb = 54, pw = W - ml - mr, ph = H - mt - mb;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  svg.setAttribute('role', 'img');
  let pts, xv, yv, X, Y, xTicks, yTicks, xLab, yLab, xFmt, yFmt;
  if (mode === 'quad') {
    pts = vData.rows.filter(r => !r.zero);
    xv = r => r.infl; yv = r => r.sens;
    const x0 = Math.min(0.5, Math.min(...pts.map(xv)) / 1.05), x1 = Math.max(2, Math.max(...pts.map(xv)) * 1.05);
    const y0 = Math.min(0.5, Math.min(...pts.map(yv)) / 1.05), y1 = Math.max(2, Math.max(...pts.map(yv)) * 1.05);
    X = v => ml + pw * (Math.log(Math.max(v, x0)) - Math.log(x0)) / (Math.log(x1) - Math.log(x0));
    Y = v => mt + ph * (1 - (Math.log(Math.max(v, y0)) - Math.log(y0)) / (Math.log(y1) - Math.log(y0)));
    xTicks = LOG_TICKS.filter(t => t >= x0 * 0.999 && t <= x1 * 1.001);
    yTicks = LOG_TICKS.filter(t => t >= y0 * 0.999 && t <= y1 * 1.001);
    xFmt = yFmt = v => n2.format(v);
    xLab = narrow ? '영향력계수 (지수, 로그 눈금)' : '영향력계수 (지수, 전 산업 평균=1, 로그 눈금)'; yLab = narrow ? '감응도계수 (지수, 로그)' : '감응도계수 (지수, 평균=1, 로그 눈금)';
    svg.setAttribute('aria-label', '영향력계수와 감응도계수에 따른 산업 분포. 점의 색은 종합 점수. 점을 누르면 상세 지표가 표시됩니다.');
  } else {
    pts = vData.rows.filter(r => r.has && r.loss > 0);
    xv = r => r.th; yv = r => r.loss;
    const lmin = Math.floor(Math.log10(Math.min(...pts.map(yv)))), lmax = Math.ceil(Math.log10(Math.max(...pts.map(yv))));
    X = v => ml + pw * v / 100;
    Y = v => mt + ph * (1 - (Math.log10(v) - lmin) / (lmax - lmin || 1));
    xTicks = [0, 25, 50, 75, 100];
    yTicks = []; for (let k = lmin; k <= lmax; k++) yTicks.push(Math.pow(10, k));
    xFmt = v => v + '%'; yFmt = v => won(v);
    xLab = narrow ? '수입 의존도 (%)' : '수입 의존도 (%) = 수입 중간투입 ÷ (수입+국산 중간투입)'; yLab = narrow ? '전면 차단 시 생산 감소 (상한, 로그)' : '전면 차단 시 생산 감소 (상한, 로그 눈금)';
    svg.setAttribute('aria-label', '수입 의존도와 전면 차단 시 생산 감소에 따른 상품 분포. 점의 색은 종합 점수. 점을 누르면 상세 지표가 표시됩니다.');
  }
  for (const t of yTicks) {
    svgNode(svg, 'line', { x1: ml, x2: W - mr, y1: Y(t), y2: Y(t), stroke: PAL.grid });
    svgNode(svg, 'text', { x: ml - 8, y: Y(t) + 4, 'text-anchor': 'end', 'font-size': 12, fill: PAL.ink2, class: 'tk' }, yFmt(t));
  }
  for (const t of xTicks) {
    svgNode(svg, 'line', { x1: X(t), x2: X(t), y1: mt, y2: mt + ph, stroke: PAL.grid });
    svgNode(svg, 'text', { x: X(t), y: mt + ph + 18, 'text-anchor': 'middle', 'font-size': 12, fill: PAL.ink2, class: 'tk' }, xFmt(t));
  }
  svgNode(svg, 'rect', { x: ml, y: mt, width: pw, height: ph, fill: 'none', stroke: PAL.axis });
  if (mode === 'quad') {
    svgNode(svg, 'line', { x1: X(1), x2: X(1), y1: mt, y2: mt + ph, stroke: PAL.ink2, 'stroke-dasharray': '5 4', 'stroke-width': 1.5 });
    svgNode(svg, 'line', { x1: ml, x2: W - mr, y1: Y(1), y2: Y(1), stroke: PAL.ink2, 'stroke-dasharray': '5 4', 'stroke-width': 1.5 });
    const lab = (x, y, anchor, t) => svgNode(svg, 'text', {
      x, y, 'text-anchor': anchor, 'font-size': 12, 'font-weight': 700, fill: PAL.ink, stroke: PAL.paper, 'stroke-width': 4, 'paint-order': 'stroke', 'stroke-linejoin': 'round' }, t);
    lab(ml + 8, mt + 16, 'start', narrow ? '중간재·소재형' : '영향력↓ 감응도↑ 중간재·소재형');
    lab(W - mr - 8, mt + 16, 'end', narrow ? '전방위 핵심' : '영향력↑ 감응도↑ 전방위 핵심');
    lab(ml + 8, mt + ph - 8, 'start', narrow ? '독립형' : '영향력↓ 감응도↓ 독립형');
    lab(W - mr - 8, mt + ph - 8, 'end', narrow ? '최종재형' : '영향력↑ 감응도↓ 최종재형');
  } else {
    svgNode(svg, 'line', { x1: X(50), x2: X(50), y1: mt, y2: mt + ph, stroke: PAL.ink2, 'stroke-dasharray': '5 4', 'stroke-width': 1.5 });
  }
  svgNode(svg, 'text', { x: ml + pw / 2, y: H - 10, 'text-anchor': 'middle', 'font-size': 12.5, fill: PAL.ink2 }, xLab);
  svgNode(svg, 'text', { x: 14, y: mt + ph / 2, transform: 'rotate(-90 14 ' + (mt + ph / 2) + ')', 'text-anchor': 'middle', 'font-size': 12.5, fill: PAL.ink2 }, yLab);
  // 점수가 낮은 점부터 그려 점수가 높은 점이 위에 오게 한다
  const order = [...pts].sort((a, b) => (a.score ?? -1) - (b.score ?? -1));
  for (const r of order) {
    const c = svgNode(svg, 'circle', { cx: X(xv(r)), cy: Y(yv(r)), r: 5, fill: colorFor(r.score), stroke: PAL.ink3, 'stroke-width': 1, 'data-code': r.c });
    svgNode(c, 'title', {}, r.c + ' ' + r.n + (mode === 'quad'
      ? ' · 영향력 ' + fmtC(r.infl) + ' · 감응도 ' + fmtC(r.sens)
      : ' · 수입 의존도 ' + fmtP(r.th) + '% · 전면 차단 시 ' + won(r.loss)) + (r.score == null ? '' : ' · 점수 ' + n1.format(r.score)));
    c.addEventListener('click', () => { vSel = r.c; vMap(); vDetail(); });
  }
  const sel = vSel && pts.find(r => r.c === vSel);
  if (sel) svgNode(svg, 'circle', { cx: X(xv(sel)), cy: Y(yv(sel)), r: 10, fill: 'none', stroke: PAL.ink, 'stroke-width': 2.5 });
  $('v-map').replaceChildren(svg);
  if (mode === 'quad') {
    const q = (a, b) => pts.filter(r => (r.infl > 1) === a && (r.sens > 1) === b).length, skipped = vData.rows.length - pts.length;
    $('v-map-note').textContent = '표시: 국내 생산이 있는 ' + pts.length + '개 산업·상품(국내 생산이 없는 ' + skipped + '개 제외). 사분면별 개수 — 전방위 핵심 ' + q(true, true) +
      ' · 중간재·소재형 ' + q(false, true) + ' · 최종재형 ' + q(true, false) + ' · 독립형 ' + q(false, false) +
      '. 점선은 지수 1(전 산업 평균). 중간재·소재형은 다른 산업에 널리 쓰여 막히면 공급 병목이 되기 쉽고, 최종재형은 끌어올리는 힘은 크지만 병목 위험은 작습니다.';
  } else {
    $('v-map-note').textContent = '표시: 수입 중간투입이 있는 ' + pts.length + '개 상품. 오른쪽 위(수입 의존도 높고 손실 큼)일수록 위험이 큽니다. 세로 눈금은 로그여서 한 칸마다 10배입니다.';
  }
}

function goScenario(code, kind) {
  $('s-kind').value = kind; setSKind();
  $('s-q').value = ''; fillSectorSelect($('s-sector'), '', sPred());
  $('s-sector').value = code; updateSPreview();
  $('s-status').textContent = '5절 진단에서 가져왔습니다. 크기를 확인하고 \'시나리오에 추가\'를 누르세요.';
  $('s-form').scrollIntoView();
}
function scenarioButtons(r) {
  const out = [];
  if (r.has) out.push(smallButton('수입 차질', () => goScenario(r.c, 'import'), r.n + ' 수입 공급 차질 시나리오로'));
  if (!r.zero) out.push(smallButton('국내 차질', () => goScenario(r.c, 'domestic'), r.n + ' 국내 생산 차질 시나리오로'));
  if (r.has) out.push(smallButton('대응 시험', () => goLab(r.c, 'import'), r.n + ' 수입 공급 차질에 대한 대응 전략을 7절에서 시험'));
  else if (!r.zero) out.push(smallButton('대응 시험', () => goLab(r.c, 'domestic'), r.n + ' 국내 생산 차질에 대한 대응 전략을 7절에서 시험'));
  return out;
}

function vDetail() {
  const box = $('v-detail'), r = vSel && vData.rows.find(x => x.c === vSel);
  if (!r) { box.textContent = '그림에서 상품(점)을 누르면 자세한 지표와 시나리오 바로가기가 여기에 표시됩니다.'; return; }
  box.replaceChildren(el('h4', r.c + ' ' + r.n));
  box.append(el('p', r.zero ? '국내 생산이 없는 상품입니다(전량 수입).'
    : '총산출 ' + fmtM(r.x) + ' 백만원 (≈ ' + won(r.x) + ') · 영향력계수 ' + fmtC(r.infl) + ' · 감응도계수 ' + fmtC(r.sens) + ' (지수, 전 산업 평균=1)'));
  if (r.has) box.append(el('p', '수입 중간투입 ' + fmtM(r.im) + ' 백만원 · 수입 의존도 ' + fmtP(r.th) + '% · 수입 증폭계수 ' + fmtC(r.amp) +
    ' 원/원 → 전면 차단 시 생산 감소 ' + fmtM(r.loss) + ' 백만원 (≈ ' + won(r.loss) + '), 총산출 합계의 ' + fmtP(r.lossPct) + '% (상한) · 종합 점수 ' + n1.format(r.score)));
  else box.append(el('p', '중간투입으로 쓰이는 수입이 없어 수입 차질 지표는 계산하지 않습니다.'));
  if (!r.zero && !r.odd) box.append(el('p', '국내 생산이 1원 줄면 직접 감소 외에 하류(구매업체)로 ' + fmtC(r.downAmp) + '원, 상류(공급업체)로 ' + fmtC(r.upAmp) +
    '원의 생산 감소가 더 번집니다. 둘은 서로 다른 모형의 별도 추정치라 합산하지 않습니다.'));
  if (r.odd) box.append(el('p', '⚠ 이 산업은 최종수요가 음수(재고 감소 등)인 항목이 있어 공급측 계수가 비정상입니다. 하류 증폭은 참고만 하세요.'));
  const row = el('p'); row.append(...scenarioButtons(r));
  const go = smallButton('원자료 보기', () => goExplorer(r.c), r.n + ' 원자료'); row.append(go);
  box.append(row);
}

function vTable() {
  const key = V_SORT[$('v-sort').value], q = $('v-q').value.trim();
  const ranked = vData.rows.filter(key.ok).sort((a, b) => key.val(b) - key.val(a));
  let list = ranked.map((r, i) => ({ r, rank: i + 1 }));
  if (q) list = list.filter(({ r }) => (r.c + ' ' + r.n).includes(q));
  const LIMIT = 60, shown = list.slice(0, LIMIT), excluded = vData.rows.length - ranked.length;
  const domestic = $('v-sort').value === 'down' || $('v-sort').value === 'up';
  const why = domestic ? '국내 생산이 없거나 최종수요가 음수여서 공급측 계수가 비정상인 산업' : '수입 중간투입이 없는 상품';
  $('v-count').textContent = '순위 대상 ' + ranked.length + '개(제외 ' + excluded + '개: ' + why + ') · 검색 일치 ' + list.length + '개' +
    (list.length > LIMIT ? ' · 상위 ' + LIMIT + '개만 표시 — 검색어로 좁혀 보세요' : '') + ' · 순위는 선택한 정렬 기준의 전체 순위입니다.';
  $('v-rows').replaceChildren(...(shown.length ? shown : [null]).map(it => {
    const tr = el('tr');
    if (!it) { const td = el('td', '일치하는 항목이 없습니다.'); td.colSpan = 11; tr.append(td); return tr; }
    const { r, rank } = it;
    const nameTd = el('td', r.n + (r.zero ? ' (국내 생산 없음)' : ''));
    if (r.odd) { const f = el('span', ' ⚠', 'flag'); f.title = '최종수요가 음수인 항목이 있어 공급측 계수가 비정상입니다'; nameTd.append(f); }
    const btn = el('td'); btn.append(...scenarioButtons(r));
    const sel = el('button', '지도에서 보기', 'mini'); sel.type = 'button';
    sel.onclick = () => { vSel = r.c; vMap(); vDetail(); $('v-map').scrollIntoView({ block: 'center' }); };
    btn.append(sel);
    tr.append(el('td', String(rank), 'num'), el('td', r.c), nameTd,
      el('td', r.has ? fmtM(r.im) : '–', 'num'), r.has ? pmCell(r.th, fmtP(r.th), 100, true) : el('td', '–', 'num'), el('td', r.has ? fmtC(r.amp) : '–', 'num'),
      el('td', r.has ? fmtM(r.loss) : '–', 'num'), el('td', r.has ? fmtP(r.lossPct) : '–', 'num'),
      r.has ? pmCell(r.score, n1.format(r.score), 100, true) : el('td', '–', 'num'), el('td', r.zero || r.odd ? '–' : fmtC(r.downAmp), 'num'), btn);
    return tr;
  }));
}

let lastNarrow = isNarrow();
window.addEventListener('resize', () => {
  const n = isNarrow();
  if (n === lastNarrow) return;
  lastNarrow = n;
  if (vData) vMap();
  if (aResult) drawCurve(aResult);
  if (snData) $('sn-chart').replaceChildren(rangeSvg(snData.rows.slice(0, 20), snData.k));
  if (typeof labResult !== 'undefined' && labResult) drawLabChart();
});

$('v-download').onclick = () => {
  if (!vData) return;
  downloadCsv('io-2023-' + active + '-vulnerability.csv',
    ['산업코드', '산업명', '총산출_백만원', '수입중간투입_백만원', '국산중간투입_백만원', '수입의존도_%', '수입증폭계수_원/원', '전면차단시생산감소_백만원', '총산출합계대비_%',
      '종합점수_0-100', '영향력계수_지수', '감응도계수_지수', '국내하류증폭_원/원', '국내상류증폭_원/원', '비고'],
    vData.rows.map(r => [r.c, r.n, r.x, r.has ? r.im : '', r.dm, r.has ? r.th : '', r.has ? r.amp : '', r.has ? r.loss : '', r.has ? r.lossPct : '',
      r.score == null ? '' : r.score, r.zero ? '' : r.infl, r.zero ? '' : r.sens, r.zero || r.odd ? '' : r.downAmp, r.zero ? '' : r.upAmp,
      r.zero ? '국내 생산 없음' : r.odd ? '최종수요 음수로 공급측 계수 비정상' : '']));
};

/* ============================================================ 6. 예산 배분 최적화 */
const A_IDS = ['a-budget', 'a-obj', 'a-base', 'a-cap', 'a-xq', 'a-xsel', 'a-xadd', 'a-run'];

/* 6절 소비 환류(Type-II) 입력: 체크를 끄면 κ는 null이고 계산은 기존과 완전히 같다 */
function aKappa() { return $('a-k-on').checked ? Number.parseFloat($('a-k').value) : null; }
function setAKappa(k, fallback) {
  const can = !!(info && info.closure && info.closure.ok);
  $('a-k-on').disabled = !can; $('a-k').disabled = !can;
  const on = can && k != null;
  $('a-k-on').checked = on;
  if (k != null && Number.isFinite(Number(k))) $('a-k').value = k; else if (fallback != null) $('a-k').value = fallback;
  $('a-k-box').hidden = !on;
}
function invalidateA() { aResult = null; aReq = null; aSeq++; $('a-results').hidden = true; }

/* 산업군 선택 상자(6절 배분 대상, 8-6 일자리 창출 대상)를 채운다. 산업군은 기본부문 표에서만 있다(inf.groups가 빈 배열이면 '전체 산업'만 남는다) */
function fillGroupSelect(sel, inf) {
  const groups = (inf && inf.groups) || [];
  sel.replaceChildren(...[{ id: '', label: '전체 산업' }, ...groups].map(g => {
    const o = el('option', g.id ? g.label + ' (' + g.n + '개 산업)' : g.label); o.value = g.id; return o;
  }));
  sel.value = '';
  sel.disabled = !groups.length;
}
function aGroup() { return $('a-group').value || null; }
$('a-group').onchange = invalidateA;
$('a-k-on').onchange = () => { $('a-k-box').hidden = !$('a-k-on').checked; invalidateA(); };
$('a-k').oninput = invalidateA;
let aExcl = [], aResult = null, aReq = null, aSeq = 0;

$('a-xq').oninput = () => fillSectorSelect($('a-xsel'), $('a-xq').value, () => true);
$('a-xadd').onclick = () => {
  const s = secIdx.get($('a-xsel').value);
  if (!s || aExcl.some(x => x.code === s.c)) return;
  aExcl.push({ code: s.c, name: s.n });
  renderChips();
};
function renderChips() {
  $('a-xlist').replaceChildren(...aExcl.map((x, i) => {
    const li = el('li', x.code + ' ' + x.name);
    const b = el('button', '제거'); b.type = 'button'; b.setAttribute('aria-label', x.name + ' 제외 취소');
    b.onclick = () => { aExcl.splice(i, 1); renderChips(); };
    li.append(b); return li;
  }));
}
$('a-form').onsubmit = e => { e.preventDefault(); runAlloc(); };

async function runAlloc() {
  const budgetJo = Number($('a-budget').value), cap = Number($('a-cap').value);
  if (!(budgetJo > 0) || !(cap > 0)) { $('a-status').textContent = '예산과 상한 비율은 0보다 큰 숫자여야 합니다.'; return; }
  const kappa = aKappa();
  if (kappa != null && !(kappa >= 0 && kappa <= 1)) { $('a-status').textContent = '소비성향 κ는 0 이상 1 이하의 숫자로 입력하세요.'; return; }
  const mine = info, seq = ++aSeq;
  const req = { budgetJo, objective: $('a-obj').value, cap, capBase: $('a-base').value, kappa, group: aGroup(), exclude: aExcl.map(x => ({ code: x.code, name: x.name })) };
  $('a-run').disabled = true;
  $('a-status').textContent = '계산 중…';
  try {
    const r = await call('alloc', { budget: budgetJo * 1e6, objective: req.objective, capPct: cap, capBase: req.capBase, kappa, group: req.group, exclude: req.exclude.map(x => x.code) });
    if (info !== mine || seq !== aSeq) return;
    aResult = r; aReq = req; renderAlloc(r);
    $('a-status').textContent = '계산 완료. 아래 결과는 현재 입력에 대응합니다.';
  } catch (e) {
    aResult = null; aReq = null; $('a-results').hidden = true;
    $('a-status').textContent = '계산 실패: ' + e.message;
  } finally { $('a-run').disabled = false; }
}

function curveSvg(curve, effectName) {
  const narrow = isNarrow(), W = narrow ? 420 : 760, H = narrow ? 300 : 320, ml = narrow ? 62 : 78, mr = narrow ? 18 : 26, mt = 16, mb = 48, pw = W - ml - mr, ph = H - mt - mb;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', '예산 규모별 ' + effectName + ': 최적 배분과 기준 배분 비교 선 그래프');
  const xs = curve.map(p => p.b / 1e6), xt = niceTicks(0, Math.max(...xs), 5);
  const yt = niceTicks(0, Math.max(...curve.map(p => Math.max(p.opt, p.base)), 1) / 1e6, 5);
  const x0 = xt[0], x1 = xt[xt.length - 1], y0 = yt[0], y1 = yt[yt.length - 1];
  const X = v => ml + pw * (v - x0) / (x1 - x0), Y = v => mt + ph * (1 - (v - y0) / (y1 - y0));
  for (const t of yt) {
    svgNode(svg, 'line', { x1: ml, x2: W - mr, y1: Y(t), y2: Y(t), stroke: PAL.grid });
    svgNode(svg, 'text', { x: ml - 8, y: Y(t) + 4, 'text-anchor': 'end', 'font-size': 12, fill: PAL.ink2, class: 'tk' }, n2.format(t));
  }
  for (const t of xt) svgNode(svg, 'text', { x: X(t), y: mt + ph + 18, 'text-anchor': 'middle', 'font-size': 12, fill: PAL.ink2, class: 'tk' }, n2.format(t));
  svgNode(svg, 'line', { x1: ml, x2: W - mr, y1: Y(0), y2: Y(0), stroke: PAL.ink2 });
  const line = (key, color, dash) => svgNode(svg, 'polyline', {
    points: curve.map(p => X(p.b / 1e6) + ',' + Y(p[key] / 1e6)).join(' '), fill: 'none', stroke: color, 'stroke-width': 2.5, ...(dash ? { 'stroke-dasharray': '7 5' } : {}),
  });
  // 최적 배분 곡선 아래를 옅게 채운다(참고 화면의 면적 그래프)
  const gid = 'optfill' + (++svgUid);
  const defs = svgNode(svg, 'defs', {}), grad = svgNode(defs, 'linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 });
  svgNode(grad, 'stop', { offset: '0%', 'stop-color': PAL.teal, 'stop-opacity': 0.18 });
  svgNode(grad, 'stop', { offset: '100%', 'stop-color': PAL.teal, 'stop-opacity': 0 });
  svgNode(svg, 'polygon', { points: X(curve[0].b / 1e6) + ',' + Y(0) + ' ' + curve.map(p => X(p.b / 1e6) + ',' + Y(p.opt / 1e6)).join(' ') + ' ' + X(curve[curve.length - 1].b / 1e6) + ',' + Y(0), fill: 'url(#' + gid + ')' });
  line('base', PAL.copper, true); line('opt', PAL.teal, false);
  const last = curve[curve.length - 1];
  svgNode(svg, 'circle', { cx: X(last.b / 1e6), cy: Y(last.opt / 1e6), r: 4.5, fill: PAL.teal });
  svgNode(svg, 'circle', { cx: X(last.b / 1e6), cy: Y(last.base / 1e6), r: 4.5, fill: PAL.copper });
  svgNode(svg, 'text', { x: ml + pw / 2, y: H - 8, 'text-anchor': 'middle', 'font-size': 12.5, fill: PAL.ink2 }, '예산 (조원)');
  svgNode(svg, 'text', { x: 16, y: mt + ph / 2, transform: 'rotate(-90 16 ' + (mt + ph / 2) + ')', 'text-anchor': 'middle', 'font-size': 12.5, fill: PAL.ink2 }, effectName + ' (조원)');
  return svg;
}

function drawCurve(r) {
  const cw = el('div', null, 'curve');
  const lg = el('div', null, 'legend');
  const a = el('span'), sa = el('i', null, 'sw'); sa.style.background = PAL.teal; a.append(sa, '실선: 최적 배분 (효과가 큰 산업부터 상한까지 채움)');
  const b = el('span'), sb = el('i', null, 'sw'); sb.style.background = PAL.copper; b.append(sb, '점선: 기준 배분 (상한에 비례)');
  lg.append(a, b);
  cw.append(curveSvg(r.curve, r.effectName), lg,
    el('p', '예산이 늘수록 최적 배분의 우위가 어떻게 달라지는지 보여 줍니다. 곡선이 꺾이는 지점은 상한이 가득 찬 산업이 바뀌는 곳이며, 꺾일 때마다 기울기(= 1원당 효과)가 작아집니다.', 'note'));
  $('a-curve').replaceChildren(cw);
}

function renderAlloc(r) {
  $('a-results').hidden = false;
  const key = r.objective, opt = r.opt[key], base = r.base[key], diff = opt - base;
  const cards = [
    card('최적 배분의 ' + r.effectName, fmtM(opt), '백만원', '≈ ' + won(opt), 'upstream', opt > 0 ? { pct: 100, text: '최적 = 100%' } : null),
    card('기준 배분(상한 비례)의 ' + r.effectName, fmtM(base), '백만원', '≈ ' + won(base), 'downstream', opt > 0 && base >= 0 ? { pct: base / opt * 100, text: '최적의 ' + n1.format(base / opt * 100) + '%' } : null),
    card('최적 배분의 개선폭', signed(diff, fmtM), '백만원', base !== 0 ? pctSigned(diff / Math.abs(base) * 100) + '% (기준 대비)' : null),
  ];
  if (r.kappa != null) cards.push(card('환류로 늘어난 가계 소비 (κ = ' + n2.format(r.kappa) + ')', signed(r.induced, fmtM), '백만원', '≈ ' + won(r.induced) + ' · 최적 배분 기준'));
  if (r.marginal != null) cards.push(card('마지막으로 예산이 들어간 산업의 1원당 효과', fmtC(r.marginal), '원/원', '이보다 효과가 작은 산업에는 예산이 가지 않았습니다.'));
  $('a-cards').replaceChildren(...cards);
  renderWarnings($('a-warn'), r.warnings);
  $('a-cmp-cap').textContent = '예산 ' + fmtM(r.budget) + ' 백만원 (≈ ' + won(r.budget) + ') · 상한 기준: ' + r.capBase + ' × ' + n2.format(r.capPct) + '% · 상한 합계 ' + won(r.totalCap) +
    (r.group ? ' · 배분 대상: ' + r.groupLabel : '') + ' · 후보 산업 ' + r.nEligible + '개 중 ' + r.nUsed + '개에 배분' + (r.nExcluded ? ' · 제외 ' + r.nExcluded + '개' : '') + (r.kappa != null ? ' · 소비 환류 κ = ' + n2.format(r.kappa) + ' 반영' : '');
  const lines = [['생산 유발', 'prod'], ['부가가치 유발', 'va'], ['피용자보수 유발', 'comp'], ['영업잉여 유발', 'op'], ['수입 유발', 'imp']];
  $('a-cmp').replaceChildren(...lines.filter(([, k]) => r.opt[k] != null).map(([label, k]) => {
    const d = r.opt[k] - r.base[k], tr = el('tr', null, k === key ? 'goal-row' : '');
    tr.append(el('td', label + (k === key ? ' ◀ 최적화 목적' : k === 'imp' ? (r.kappa != null ? ' (= 예산 + 환류 소비 − 부가가치 유발)' : ' (= 예산 − 부가가치 유발)') : '')), el('td', fmtM(r.opt[k]), 'num'), el('td', fmtM(r.base[k]), 'num'),
      el('td', signed(d, fmtM), 'num'), el('td', r.base[k] !== 0 ? pctSigned(d / Math.abs(r.base[k]) * 100) : '–', 'num'));
    return tr;
  }));
  drawCurve(r);
  const full = r.rows.filter(x => x.fill >= 99.999).length;
  $('a-alloc-note').textContent = r.nUsed + '개 산업에 배분했고 그중 ' + full + '개가 상한을 모두 채웠습니다. 상한을 다 채운 산업은 마지막 산업보다 1원당 효과가 크므로, 상한 비율을 높이면 효과가 더 커집니다. ' +
    '\'조정\' 열의 버튼으로 어떤 산업을 빼면 배분이 어떻게 바뀌는지 바로 확인할 수 있습니다.';
  $('a-rows').replaceChildren(...r.rows.map(x => {
    const tr = el('tr'), td = el('td');
    td.append(smallButton('제외하고 재계산', () => {
      if (!aExcl.some(e => e.code === x.c)) aExcl.push({ code: x.c, name: x.n });
      renderChips(); runAlloc();
    }, x.n + ' 제외하고 다시 계산'));
    tr.append(el('td', String(x.rank), 'num'), el('td', x.c), el('td', x.n), el('td', fmtM(x.f), 'num'), el('td', fmtP(x.share), 'num'), el('td', fmtC(x.coef), 'num'),
      pmCell(x.fill, fmtP(x.fill), 100), el('td', fmtM(x.base), 'num'), el('td', signed(x.dx, fmtM), 'num'), el('td', pctSigned(x.dxPct), 'num'), td);
    return tr;
  }));
}

$('a-to-demand').onclick = () => {
  if (!aResult) return;
  const rows = aResult.rows.slice(0, 60), total = '최종수요계 (국내 최종수요 합계)';
  dBasket.splice(0, dBasket.length, ...rows.map(x => ({ code: x.c, name: x.n, dir: 'up', mode: 'amount', value: x.f, comp: 'total', compName: total })));
  setDKappa(aResult.kappa, 0.6);
  invalidateD(); renderBasket('d');
  const share = rows.reduce((s, x) => s + x.f, 0) / aResult.budget * 100;
  $('d-status').textContent = '6절 최적 배분 ' + rows.length + '개 산업(예산의 ' + n1.format(share) + '%)을 가져왔습니다. ' +
    (aResult.rows.length > rows.length ? '나머지 ' + (aResult.rows.length - rows.length) + '개 산업은 금액이 작아 뺐습니다. ' : '') + '' + (aResult.kappa != null ? '소비 환류(κ = ' + n2.format(aResult.kappa) + ')도 함께 켰습니다. ' : '') + '\'파급효과 계산\'을 누르면 파급 라운드까지 볼 수 있습니다.';
  $('demand').scrollIntoView();
};
$('a-download').onclick = () => {
  if (!aResult) return;
  downloadCsv('io-2023-' + active + '-allocation.csv',
    ['순위', '산업코드', '산업명', '배분액_백만원', '예산비중_%', '1원당효과_원/원', '상한소진율_%', '기준수요_백만원', '생산변화_백만원', '생산변화율_%'],
    aResult.rows.map(x => [x.rank, x.c, x.n, x.f, x.share, x.coef, x.fill, x.base, x.dx, x.dxPct]));
};

/* ============================================================ 5-4. 순위 안정성 점검 (가중치 민감도) */
let snData = null, snSeq = 0;
const JUDGE_CLS = { '강건': 'ok', '대체로 상위': 'mid', '민감': 'warn', '드물게 상위': 'low' };
const wText = w => '손실 ' + n0.format(w[0] * 100) + '% · 의존도 ' + n0.format(w[1] * 100) + '% · 증폭 ' + n0.format(w[2] * 100) + '%';

$('sn-mode').onchange = () => { $('sn-delta-wrap').hidden = $('sn-mode').value !== 'near'; };

$('sn-run').onclick = async () => {
  if (!vData) return;
  const w = vWeights();
  if (!w) { $('sn-status').textContent = '5-1의 가중치가 모두 0입니다. 하나 이상 올리세요.'; return; }
  const k = Math.round(Number($('sn-k').value)), seed = Math.round(Number($('sn-seed').value));
  const delta = Number($('sn-delta').value) / 100, mode = $('sn-mode').value, trials = Number($('sn-trials').value);
  if (!(k >= 1 && k <= 100)) { $('sn-status').textContent = 'K는 1~100 사이의 정수여야 합니다.'; return; }
  if (!(seed >= 0)) { $('sn-status').textContent = '시드는 0 이상의 정수여야 합니다.'; return; }
  if (mode === 'near' && !(delta > 0 && delta <= 0.5)) { $('sn-status').textContent = '변동 폭은 1~50%p여야 합니다.'; return; }
  const mine = info, seq = ++snSeq;
  $('sn-run').disabled = true;
  $('sn-status').textContent = '계산 중…';
  try {
    const r = await call('sens', { w, k, trials, mode, delta, seed });
    if (info !== mine || seq !== snSeq) return;
    snData = r; $('sn-stale').hidden = true;
    renderSens(r);
    $('sn-status').textContent = '점검 완료 · ' + n0.format(r.trials) + '회 시행 · 아래 결과는 5-1의 가중치(' + wText(r.w) + ')를 기준으로 합니다.';
  } catch (e) {
    snData = null; $('sn-results').hidden = true;
    $('sn-status').textContent = '점검 실패: ' + e.message;
  } finally { $('sn-run').disabled = !vData; }
};

/* 결과를 문장으로 풀어 쓴다(화면과 9절 리포트가 함께 쓴다) */
function sensLines(r) {
  const how = r.mode === 'near'
    ? '현재 가중치(' + wText(r.w) + ') 주변에서 각 가중치를 ±' + n0.format(r.delta * 100) + '%p 범위로'
    : '가중치를 합이 100%인 모든 조합에서 고르게';
  const robust = r.rows.filter(x => x.rate >= 90), shaky = r.rows.filter(x => x.base <= r.k && x.rate < 90);
  const L = [how + ' ' + n0.format(r.trials) + '회 바꿔 뽑아(시드 ' + r.seed + ') 수입 중간투입이 있는 ' + n0.format(r.m) + '개 상품의 순위를 다시 매겼습니다.'];
  L.push('기준 상위 ' + r.k + '개 중 평균 ' + n1.format(r.overlapMean) + '개가 매번 상위 ' + r.k + '위 안에 남았고(최악의 경우 ' + r.overlapMin + '개), 기준 순위와의 스피어만 순위상관은 평균 ' +
    n4.format(r.rhoMean) + '(최저 ' + n4.format(r.rhoMin) + ')입니다.');
  L.push(robust.length
    ? '상위 ' + r.k + '위 진입률이 90% 이상인 강건한 상품은 ' + r.nRobust + '개입니다: ' + robust.slice(0, 6).map(x => x.n + '(기준 ' + x.base + '위)').join(', ') + (robust.length > 6 ? ' 등' : '') + '.'
    : '진입률 90% 이상인 상품이 없어, 가중치에 따라 상위권 구성이 크게 바뀝니다.');
  L.push(shaky.length
    ? '기준으로는 상위 ' + r.k + '위지만 가중치에 따라 밀려나기도 하는 상품: ' + shaky.slice(0, 5).map(x => x.n + '(진입률 ' + n0.format(x.rate) + '%)').join(', ') + '. 이런 상품의 순위는 가중치 선택에 민감하다는 뜻이므로 단정하지 마세요.'
    : '기준 상위 ' + r.k + '개는 모두 진입률 90% 이상이어서 가중치 선택에 영향을 거의 받지 않습니다.');
  L.push('한 번이라도 상위 ' + r.k + '위에 든 상품은 모두 ' + r.nEver + '개입니다.');
  return L;
}

function rangeSvg(rows, K) {
  const narrow = isNarrow(), W = narrow ? 420 : 760, rowH = 26, mt = 22, mb = 46, ml = narrow ? 118 : 196, mr = 22, pw = W - ml - mr, H = mt + mb + rows.length * rowH;
  const xmax = Math.max(K * 2, ...rows.map(x => x.p95), ...rows.map(x => x.base));
  const X = v => ml + pw * (Math.min(v, xmax) - 1) / (xmax - 1);
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', '가중치를 바꿔 뽑았을 때 상품별 취약성 순위의 범위. 아래 표에 같은 내용이 있습니다.');
  const ticks = niceTicks(1, xmax, 5).filter(t => t >= 1 && t <= xmax);
  for (const t of ticks) {
    svgNode(svg, 'line', { x1: X(t), x2: X(t), y1: mt, y2: mt + rows.length * rowH, stroke: PAL.grid });
    svgNode(svg, 'text', { x: X(t), y: mt + rows.length * rowH + 18, 'text-anchor': 'middle', 'font-size': 12, fill: PAL.ink2, class: 'tk' }, String(t));
  }
  const kx = X(K + 0.5);
  svgNode(svg, 'line', { x1: kx, x2: kx, y1: mt - 6, y2: mt + rows.length * rowH, stroke: PAL.ink, 'stroke-dasharray': '5 4', 'stroke-width': 1.5 });
  svgNode(svg, 'text', { x: kx + 5, y: mt - 8, 'font-size': 12, 'font-weight': 700, fill: PAL.ink }, '상위 ' + K + '위 경계');
  const cut = narrow ? 8 : 15;
  rows.forEach((r, i) => {
    const y = mt + i * rowH + rowH / 2, g = svgNode(svg, 'g', {});
    svgNode(g, 'title', {}, r.n + ' · 기준 ' + r.base + '위 · 중앙값 ' + n1.format(r.med) + '위 · 5~95% 구간 ' + r.p5 + '~' + r.p95 + '위 · 최소~최대 ' + r.lo + '~' + r.hi + '위 · 상위 ' + K + '위 진입률 ' + n1.format(r.rate) + '%');
    svgNode(g, 'text', { x: ml - 8, y: y + 4, 'text-anchor': 'end', 'font-size': 12, fill: PAL.ink }, r.n.length > cut ? r.n.slice(0, cut - 1) + '…' : r.n);
    svgNode(g, 'line', { x1: X(r.lo), x2: X(r.hi), y1: y, y2: y, stroke: PAL.ink3, 'stroke-width': 1.5 });
    svgNode(g, 'line', { x1: X(r.p5), x2: X(r.p95), y1: y, y2: y, stroke: PAL.teal, 'stroke-width': 8, 'stroke-linecap': 'round' });
    svgNode(g, 'circle', { cx: X(r.med), cy: y, r: 4.5, fill: PAL.paper, stroke: PAL.ink, 'stroke-width': 1.8 });
    const bx = X(r.base);
    svgNode(g, 'polygon', { points: bx + ',' + (y - 6) + ' ' + (bx + 6) + ',' + y + ' ' + bx + ',' + (y + 6) + ' ' + (bx - 6) + ',' + y, fill: PAL.copper, stroke: PAL.paper, 'stroke-width': 1 });
  });
  svgNode(svg, 'text', { x: ml + pw / 2, y: H - 8, 'text-anchor': 'middle', 'font-size': 12.5, fill: PAL.ink2 }, '취약성 순위 (위, 1위가 가장 취약)');
  return svg;
}

function renderSens(r) {
  $('sn-results').hidden = false;
  $('sn-cards').replaceChildren(
    card('기준 상위 ' + r.k + '개의 유지', n1.format(r.overlapMean) + '개', '매 시행에서 상위 ' + r.k + '위 안에 남은 평균 개수', '최악의 시행 ' + r.overlapMin + '개', 'upstream',
      { pct: r.overlapMean / r.k * 100, text: n1.format(r.overlapMean / r.k * 100) + '%' }),
    card('순위 상관 (스피어만)', n4.format(r.rhoMean), '무차원 (−1~1), 1에 가까울수록 순위 유지', '최저 ' + n4.format(r.rhoMin)),
    card('강건한 상품 (진입률 90% 이상)', n0.format(r.nRobust) + '개', '이 중 기준 상위 ' + r.k + '위: ' + r.nTopStay + '개'),
    card('한 번이라도 상위 ' + r.k + '위에 든 상품', n0.format(r.nEver) + '개', '수입 중간투입이 있는 ' + n0.format(r.m) + '개 중'));
  $('sn-lines').replaceChildren(...sensLines(r).map(t => el('li', t)));
  $('sn-chart').replaceChildren(rangeSvg(r.rows.slice(0, 20), r.k));
  const LIM = 40, shown = r.rows.slice(0, LIM);
  $('sn-caption').textContent = '순위 안정성 — 순위는 수입 중간투입이 있는 ' + n0.format(r.m) + '개 상품끼리의 순위(1위가 가장 취약), 진입률은 %' + (r.rows.length > LIM ? ' · 진입률 상위 ' + LIM + '개만 표시(전체는 CSV)' : '');
  $('sn-rows').replaceChildren(...shown.map(x => {
    const tr = el('tr'), j = el('td'), b = el('span', x.judge, 'judge ' + JUDGE_CLS[x.judge]);
    j.append(b);
    tr.append(j, el('td', String(x.base), 'num'), el('td', x.c), el('td', x.n), el('td', n1.format(x.score), 'num'), el('td', n1.format(x.med), 'num'),
      el('td', x.p5 + ' ~ ' + x.p95, 'num'), pmCell(x.rate, n1.format(x.rate), 100, x.rate >= 90),
      el('td', x.rL + ' · ' + x.rT + ' · ' + x.rA, 'num'));
    return tr;
  }));
}
$('sn-download').onclick = () => {
  if (!snData) return;
  downloadCsv('io-2023-' + active + '-rank-stability.csv',
    ['판정', '기준순위', '산업코드', '상품', '기준점수_0-100', '순위중앙값', '순위5%', '순위95%', '순위최소', '순위최대', '상위K진입률_%', '손실만_순위', '의존도만_순위', '증폭만_순위'],
    snData.rows.map(x => [x.judge, x.base, x.c, x.n, x.score, x.med, x.p5, x.p95, x.lo, x.hi, x.rate, x.rL, x.rT, x.rA]));
};
