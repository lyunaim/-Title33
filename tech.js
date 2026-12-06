'use strict';
/* 8절 비용 구조 변화 — 노동 투입이 줄어(임금비중 τ↓) 절감된 인건비가 어디로 가는지에 따라 소득 분배가 어떻게 달라지는가.
   계산은 worker.js → model_features.py의 tech_shift()가 맡고, 이 파일은 입력·표시만 담당한다.
   app.js·features.js·lab.js의 전역(call, info, sectors, secIdx, el, card, moneyCard, fmtM, fmtP, won, signed, smallButton …)을 이어서 쓴다.
   금액 단위: 백만원(2023년 경상가격, 생산자가격) / 비율: % / 화면의 큰 금액은 조원(1조원 = 1,000,000백만원)으로도 적는다.
   프리셋의 대상 업종과 τ·φ는 설명을 위한 가정이며 실제 자동화·디지털화 통계가 아니다. */

/* ---------------------------------------------------------------- 프리셋 */
const TECH_BUYER_NAME = '기타 IT서비스';
const TECH_MAX = 12;
const TECH_PRESETS = [
  { id: 'know9', title: '지식·사무 서비스업 9개', tau: 20, phi: 50, imp: 0,
    names: ['법무 및 회계서비스', '광고', '금융투자기관', '기타 금융중개기관', '금융 및 보험 보조서비스', '생명보험', '비생명보험', '소프트웨어 개발 공급', '시장조사 및 경영지원서비스'],
    story: '문서·분석·상담 같은 지식 노동의 비중이 큰 법무·회계, 광고, 금융·보험, 소프트웨어, 경영지원 업종 9개에서 업무 자동화로 임금비중이 20% 줄고, 그 절감분의 절반을 IT 서비스 구입에 쓰는 경우입니다. 업종 선정과 τ·φ는 모두 가정입니다.' },
  { id: 'fin', title: '금융·보험업만', tau: 20, phi: 50, imp: 0,
    names: ['금융투자기관', '기타 금융중개기관', '금융 및 보험 보조서비스', '생명보험', '비생명보험'],
    story: '금융·보험 5개 업종만 대상으로 한 경우입니다. 같은 τ·φ에서 대상 범위만 좁혀, 업종별로 소득 이동의 크기가 어떻게 다른지 비교하는 데 씁니다.' },
  { id: 'pro', title: '전문·사무 서비스만', tau: 20, phi: 50, imp: 0,
    names: ['법무 및 회계서비스', '광고', '소프트웨어 개발 공급', '시장조사 및 경영지원서비스'],
    story: '법무·회계, 광고, 소프트웨어 개발, 경영지원 4개 업종만 대상으로 한 경우입니다.' },
  { id: 'mfg', title: '제조업 설비 자동화(자동차·전기장비)', tau: 20, phi: 50, imp: 0, buyer: '기타 일반목적용 기계',
    names: ['승용차', '자동차용 엔진', '자동차 부분품', '발전기 및 전동기', '기타 전기장비'],
    story: '자동차·전기장비 제조 5개 업종에서 설비 자동화로 임금비중이 20% 줄고, 그 절감분의 절반을 일반목적용 기계 구입에 쓰는 경우입니다. 서비스업 프리셋과 같은 τ·φ에서 제조업의 소득 이동이 어떻게 다른지 비교하는 데 씁니다. 업종 선정과 τ·φ는 모두 가정입니다.' },
];

/* ---------------------------------------------------------------- 상태 */
const techState = { targets: [] };            // 입력 상태 (화면 입력란과 동기화)
let techResult = null, techRun = null, techSeq = 0;   // techRun: 마지막 실행의 입력 스냅샷
const TECH_IDS = ['t-q', 't-sector', 't-add', 't-bq', 't-buyer', 't-tau', 't-phi', 't-imp', 't-run'];

const techFind = name => sectors.find(s => s.n === name);       // 프리셋은 이름이 정확히 같은 산업만 쓴다(다른 분류 수준에서 엉뚱한 산업이 잡히지 않게)
const jo = v => n2.format(Math.abs(v) / 1e6);                   // 백만원 → 조원 숫자
const joS = v => signed(v, x => n2.format(x / 1e6)) + '조원';    // 부호 있는 조원

const baseApplyInfoTech = window.applyInfo;
window.applyInfo = function (inf) {
  baseApplyInfoTech(inf);
  onInfoTech();
};

function onInfoTech() {
  techState.targets = [];
  techResult = null; techRun = null; techSeq++;
  reResult = null; reSeq++;
  $('r-body').hidden = true; $('r-status').textContent = '8절 실험을 실행하면 이어서 계산됩니다.';
  for (const id of ['r-theta', 'r-cap']) $(id).disabled = false;
  fillGroupSelect($('r-group'), info); $('r-theta').value = 50; $('r-cap').value = 5;
  $('t-results').hidden = true; $('t-story').hidden = true;
  for (const id of TECH_IDS) $(id).disabled = false;
  $('t-q').value = ''; $('t-bq').value = '';
  fillSectorSelect($('t-sector'), '', s => !s.zero);
  fillSectorSelect($('t-buyer'), '', () => true);
  const b = techFind(TECH_BUYER_NAME) || sectors.find(s => !s.zero && /IT서비스|정보서비스/.test(s.n));
  if (b) $('t-buyer').value = b.c;
  setTKappa(null, 0.6);
  renderTechPresets();
  renderTechTargets();
  $('t-status').textContent = info.label + ' 표(' + info.n + '개 산업)가 준비됐습니다. 프리셋을 고르거나 대상 산업을 추가하세요.';
}

function techInvalidate() {
  techResult = null; techRun = null; techSeq++;
  reResult = null; reSeq++;
  $('r-body').hidden = true; $('r-status').textContent = '8절 실험을 실행하면 이어서 계산됩니다.';
  $('t-results').hidden = true;
}

/* ---------------------------------------------------------------- 8-1 설정 */
function renderTechPresets() {
  $('t-presets').replaceChildren(...TECH_PRESETS.map(p => {
    const b = el('button', p.title, 'ghost'); b.type = 'button';
    b.onclick = () => applyTechPreset(p);
    return b;
  }));
}

function applyTechPreset(p) {
  const found = p.names.map(nm => techFind(nm)).filter(s => s && !s.zero);
  const miss = p.names.filter(nm => !techFind(nm));
  $('t-story').hidden = false;
  if (!found.length) {
    $('t-story').textContent = '현재 분류 수준(' + info.label + ')에는 이 프리셋의 산업이 없습니다. 기본부문 표로 전환하거나 대상 산업을 직접 고르세요.';
    return;
  }
  techState.targets = found.map(s => ({ code: s.c, name: s.n }));
  $('t-tau').value = p.tau; $('t-phi').value = p.phi; $('t-imp').value = p.imp;
  const b = techFind(p.buyer || TECH_BUYER_NAME);
  if (b) { $('t-bq').value = ''; fillSectorSelect($('t-buyer'), '', () => true); $('t-buyer').value = b.c; }
  $('t-story').textContent = p.title + ' — ' + p.story + (miss.length ? ' (이 분류 수준에 없어 빠진 산업: ' + miss.join(', ') + ')' : '');
  techInvalidate(); renderTechTargets();
  $('t-status').textContent = '프리셋을 채웠습니다. 값을 확인하고 \'실험 실행\'을 누르세요.';
}

function renderTechTargets() {
  $('t-targets').replaceChildren(...techState.targets.map((t, i) => {
    const li = el('li', t.code + ' ' + t.name);
    const b = el('button', '제거'); b.type = 'button'; b.setAttribute('aria-label', t.name + ' 대상에서 제거');
    b.onclick = () => { techState.targets.splice(i, 1); techInvalidate(); renderTechTargets(); };
    li.append(b); return li;
  }));
  updateTechPreview();
}

function techInputs() {
  const tau = Number.parseFloat($('t-tau').value), phi = Number.parseFloat($('t-phi').value), imp = Number.parseFloat($('t-imp').value);
  return { tau, phi, imp, buyer: $('t-buyer').value };
}
function techInputError(v) {
  if (!techState.targets.length) return '대상 산업을 한 개 이상 추가하세요.';
  if (!(v.tau > 0 && v.tau <= 100)) return '임금비중 감소율 τ는 0 초과 100 이하여야 합니다.';
  if (!(v.phi >= 0 && v.phi <= 100)) return '대체 투입 구입 비율 φ는 0 이상 100 이하여야 합니다.';
  if (!(v.imp >= 0 && v.imp <= 100)) return '수입 비중은 0 이상 100 이하여야 합니다.';
  if (!v.buyer || !secIdx.get(v.buyer)) return '대체 투입 구입처 산업을 고르세요.';
  return '';
}
function updateTechPreview() {
  if (!info) { $('t-preview').textContent = ''; return; }
  const v = techInputs(), err = techInputError(v);
  if (err) { $('t-preview').textContent = err; return; }
  const b = secIdx.get(v.buyer);
  $('t-preview').textContent = '대상 ' + techState.targets.length + '개 산업의 임금비중을 ' + n2.format(v.tau) + '% 줄이고, 줄어든 인건비의 ' + n2.format(v.phi) + '%로 「' + b.n + '」을(를) 사들이며' +
    (v.imp > 0 ? '(그중 ' + n2.format(v.imp) + '%는 수입)' : '') + ', 나머지 ' + n2.format(100 - v.phi) + '%는 영업잉여가 됩니다.';
}

function techKappa() { return $('t-k-on').checked ? Number.parseFloat($('t-k').value) : null; }
function setTKappa(k, fallback) {
  const can = !!(info && info.closure && info.closure.ok);
  $('t-k-on').disabled = !can; $('t-k').disabled = !can;
  const on = can && k != null;
  $('t-k-on').checked = on;
  if (k != null && Number.isFinite(Number(k))) $('t-k').value = k; else if (fallback != null) $('t-k').value = fallback;
  $('t-k-box').hidden = !on;
}

$('t-q').oninput = () => fillSectorSelect($('t-sector'), $('t-q').value, s => !s.zero);
$('t-bq').oninput = () => { fillSectorSelect($('t-buyer'), $('t-bq').value, () => true); techInvalidate(); updateTechPreview(); };
$('t-add').onclick = () => {
  const s = secIdx.get($('t-sector').value);
  if (!s) { $('t-status').textContent = '추가할 산업을 고르세요.'; return; }
  if (techState.targets.some(t => t.code === s.c)) return;
  if (techState.targets.length >= TECH_MAX) { $('t-status').textContent = '대상 산업은 최대 ' + TECH_MAX + '개까지입니다.'; return; }
  techState.targets.push({ code: s.c, name: s.n });
  techInvalidate(); renderTechTargets();
};
for (const id of ['t-tau', 't-phi', 't-imp', 't-k']) $(id).oninput = () => { techInvalidate(); updateTechPreview(); };
$('t-buyer').onchange = () => { techInvalidate(); updateTechPreview(); };
$('t-k-on').onchange = () => { $('t-k-box').hidden = !$('t-k-on').checked; techInvalidate(); };
$('t-form').onsubmit = e => { e.preventDefault(); runTech(); };

/* ---------------------------------------------------------------- 실행 */
async function runTech() {
  const v = techInputs(), err = techInputError(v);
  if (err) { $('t-status').textContent = err; return; }
  const kappa = techKappa();
  if (kappa != null && !(kappa >= 0 && kappa <= 1)) { $('t-status').textContent = '소비성향 κ는 0 이상 1 이하의 숫자로 입력하세요.'; return; }
  const payload = { codes: techState.targets.map(t => t.code), tau: v.tau, phi: v.phi, imp: v.imp, buyer: v.buyer, kappa };
  const mine = info, seq = ++techSeq;
  $('t-run').disabled = true;
  $('t-status').textContent = '계산 중…';
  try {
    const r = await call('tech', payload);
    if (info !== mine || seq !== techSeq) return;
    techResult = r;
    techRun = { payload, targets: techState.targets.map(t => ({ code: t.code, name: t.name })) };
    renderTech(r);
    $('t-status').textContent = '계산 완료. 아래 결과는 현재 입력에 대응합니다.';
    runReemploy();
  } catch (e) {
    techResult = null; techRun = null; $('t-results').hidden = true;
    $('t-status').textContent = '계산 실패: ' + e.message;
  } finally { $('t-run').disabled = false; }
}

/* ---------------------------------------------------------------- 결과 표시 */
const laborShare = m => (m.va ? m.wage / m.va * 100 : null);

function techNarrative(r) {
  const out = [], b = r.buyer, d = r.delta, dc = r.decomp;
  const saving = r.targets.reduce((s, t) => s + t.saving, 0);
  out.push('대상 ' + r.targets.length + '개 산업(2023년 피용자보수 ' + jo(r.targetWage) + '조원, 전체 피용자보수의 ' + n1.format(r.targetWage / r.totalWage * 100) + '%)에서 임금비중이 ' + n2.format(r.tau) +
    '% 줄어 인건비 ' + jo(saving) + '조원이 절감됩니다. 이 가운데 ' + n2.format(r.phi) + '%는 「' + b.n + '」 구입(노동을 대신하는 투입)에 쓰이고' + (r.imp > 0 ? '(그중 ' + n2.format(r.imp) + '%는 수입)' : '') + ', 나머지는 영업잉여가 됩니다.');
  const ls0 = laborShare(r.base), ls1 = laborShare(r.scn);
  out.push('최종수요가 그대로일 때 피용자보수는 ' + joS(d.wage) + ', 영업잉여는 ' + joS(d.op) + ' 바뀝니다. 부가가치에서 피용자보수가 차지하는 비중은 ' + fmtP(ls0) + '%에서 ' + fmtP(ls1) + '%로 ' +
    signed(ls1 - ls0, x => n2.format(x)) + '%p 움직입니다.');
  out.push('피용자보수 변화의 구성: 대상 산업의 직접 절감 ' + joS(dc.direct) + ', 구입처 생산 확대 등 산출 변화를 거친 효과 ' + joS(dc.viaOutput) + '(합 ' + joS(dc.net) + ').' +
    ' 구입처 「' + b.n + '」의 생산은 ' + joS(b.delta) + (b.pct != null ? '(' + signed(b.pct, x => n1.format(x)) + '%)' : '') + ' 바뀝니다.');
  out.push('수입은 ' + joS(d.imports) + ' 바뀌고 부가가치는 ' + joS(d.va) + ' 바뀝니다. 최종수요가 고정이므로 부가가치 변화와 수입 변화는 크기가 같고 부호가 반대입니다(소비 환류를 켜지 않았을 때).');
  if (r.typeII) {
    out.push('소비 환류(κ = ' + n2.format(r.kappa) + ')까지 넣으면 피용자보수 변화는 ' + joS(r.typeII.delta.wage) + '로, 환류 몫은 ' + joS(dc.feedback) + '입니다. 가계 소비는 ' + joS(r.typeII.induced) + ' 바뀝니다.');
  }
  const p0 = r.sensPhi.find(x => x.phi === 0), p1 = r.sensPhi.find(x => x.phi === 100);
  if (p0 && p1) out.push('사용처 가정에 따른 차이: 절감분을 전부 영업잉여로 두면(φ=0%) 피용자보수는 ' + joS(p0.wage) + ', 전부 대체 투입 구입에 쓰면(φ=100%) ' + joS(p1.wage) + ' 바뀝니다. 같은 비용 구조 변화라도 사용처 가정에 따라 임금 손실이 ' + jo(p1.wage - p0.wage) + '조원만큼 달라집니다.');
  const i0 = r.sensImp.find(x => x.imp === 0), i1 = r.sensImp.find(x => x.imp === 100);
  if (i0 && i1 && r.phi > 0) out.push('대체 투입 구입이 전부 국내에서 이뤄지면(수입 0%) 구입처 생산은 ' + joS(i0.buyer) + ', 전부 수입이면(100%) ' + joS(i1.buyer) + ' 바뀌고 수입은 ' + joS(i0.imports) + '에서 ' + joS(i1.imports) + '로 달라집니다.');
  return out;
}

function renderTech(r) {
  $('t-results').hidden = false;
  const b = r.buyer, d = r.delta, hasK = !!r.typeII;
  const ls0 = laborShare(r.base), ls1 = laborShare(r.scn);
  $('t-cards').replaceChildren(
    moneyCard('피용자보수 변화', d.wage),
    moneyCard('영업잉여 변화', d.op),
    moneyCard('구입처 「' + b.n + '」 생산 변화', b.delta),
    moneyCard('수입 변화', d.imports),
    moneyCard('총산출 변화', d.output),
    card('피용자보수 ÷ 부가가치', fmtP(ls1) + '%', '', '기준 ' + fmtP(ls0) + '% → ' + signed(ls1 - ls0, x => n2.format(x)) + '%p'));
  if (hasK) {
    $('t-cards').append(moneyCard('피용자보수 변화 (소비 환류 포함, κ = ' + n2.format(r.kappa) + ')', r.typeII.delta.wage));
  }
  renderWarnings($('t-warn'), r.warnings);
  $('t-narr').replaceChildren(...techNarrative(r).map(t => el('li', t)));

  // 8-2 분해 막대
  const comps = [['대상 산업의 직접 절감', r.decomp.direct, false], ['산출 변화를 거친 효과 (구입처 생산 확대 등)', r.decomp.viaOutput, false], ['피용자보수 순변화 (환류 없음)', r.decomp.net, true]];
  if (hasK) { comps.push(['소비 환류', r.decomp.feedback, false], ['피용자보수 순변화 (소비 환류 포함)', r.decomp.net2, true]); }
  const max = Math.max(...comps.map(c => Math.abs(c[1])), 1);
  $('t-decomp').replaceChildren(...comps.map(([label, v, tot]) => {
    const row = el('div', null, 'bar' + (tot ? ' total' : '')), top = el('div', null, 'bar-top');
    top.append(el('span', (tot ? '= ' : '') + label), el('b', signed(v, fmtM) + ' 백만원 (' + joS(v) + ')', v < 0 ? 'neg' : ''));
    const t = el('div', null, 'track'), f = el('div', null, 'fill' + (v < 0 ? ' neg' : ''));
    f.style.width = Math.abs(v) / max * 100 + '%'; t.append(f); row.append(top, t); return row;
  }));

  // 8-3 항목별
  document.querySelectorAll('.t-k2, #t-parts-h2').forEach(x => { x.hidden = !hasK; });
  $('t-parts').replaceChildren(...r.vaNames.map((nm, i) => {
    const tr = el('tr');
    tr.append(el('td', nm), el('td', fmtM(r.base.parts[i]), 'num'), el('td', signed(d.parts[i], fmtM), 'num'));
    if (hasK) tr.append(el('td', signed(r.typeII.delta.parts[i], fmtM), 'num'));
    return tr;
  }));
  const tot = el('tr', null, 'goal-row');
  tot.append(el('td', '부가가치 합계'), el('td', fmtM(r.base.va), 'num'), el('td', signed(d.va, fmtM), 'num'));
  if (hasK) tot.append(el('td', signed(r.typeII.delta.va, fmtM), 'num'));
  const imp = el('tr');
  imp.append(el('td', '수입 (참고)'), el('td', fmtM(r.base.imports), 'num'), el('td', signed(d.imports, fmtM), 'num'));
  if (hasK) imp.append(el('td', signed(r.typeII.delta.imports, fmtM), 'num'));
  $('t-parts').append(tot, imp);

  // 8-4 누가 잃고 얻는가
  const rowOf = x => {
    const tr = el('tr');
    tr.append(el('td', x.c), el('td', (x.target ? '◆ ' : '') + x.n), el('td', signed(x.dwage, fmtM), 'num'),
      el('td', x.wage0 ? signed(x.dwage / x.wage0 * 100, n2.format.bind(n2)) : '–', 'num'), el('td', signed(x.dop, fmtM), 'num'), el('td', signed(x.dx, fmtM), 'num'));
    return tr;
  };
  const emptyRow = msg => { const tr = el('tr'), td = el('td', msg); td.colSpan = 6; tr.append(td); return tr; };
  $('t-losers').replaceChildren(...(r.losers.length ? r.losers.map(rowOf) : [emptyRow('줄어드는 산업이 없습니다.')]));
  $('t-gainers').replaceChildren(...(r.gainers.length ? r.gainers.map(rowOf) : [emptyRow('느는 산업이 없습니다.')]));

  // 8-5 민감도
  const sensRow = (key, x) => {
    const tr = el('tr', null, x.cur ? 'cur' : '');
    tr.append(el('td', n2.format(x[key]) + (x.cur ? ' ◀ 현재' : ''), 'num'), el('td', signed(x.wage, fmtM), 'num'));
    const k2 = el('td', hasK && x.wage2 != null ? signed(x.wage2, fmtM) : '–', 'num t-k2'); k2.hidden = !hasK;
    tr.append(k2, el('td', signed(x.op, fmtM), 'num'), el('td', signed(x.buyer, fmtM), 'num'), el('td', signed(x.imports, fmtM), 'num'));
    return tr;
  };
  $('t-sphi').replaceChildren(...r.sensPhi.map(x => sensRow('phi', x)));
  $('t-simp').replaceChildren(...r.sensImp.map(x => sensRow('imp', x)));
  $('t-sphi-cap').textContent = '대체 투입 구입 비율 φ를 바꿀 때(수입 비중은 ' + n2.format(r.imp) + '%로 유지) — 백만원';
  $('t-simp-cap').textContent = '대체 투입 중 수입 비중을 바꿀 때(φ는 ' + n2.format(r.phi) + '%로 유지) — 백만원';

  $('t-check').textContent = '검산: 열 합(투입계수 + 수입계수 + 부가가치율)의 변화 최대 ' + r.check.balance.toExponential(2) + ' (0이면 비용 중립) · 새 계수에서 연립방정식 (I − Ad′)x′ = f의 잔차 최대 ' +
    r.check.resid.toExponential(2) + ' 백만원. 환류를 켠 결과의 소비는 환류 계산이 끝난 뒤의 값이며, 부가가치 변화 + 수입 변화 = 환류 소비(최종수요가 고정이므로)를 만족합니다.';
}

/* ---------------------------------------------------------------- CSV */
$('t-download').onclick = () => {
  if (!techResult) return;
  const r = techResult, hasK = !!r.typeII;
  const head = ['항목', '기준_백만원', '변화(환류없음)_백만원'].concat(hasK ? ['변화(소비환류포함)_백만원'] : []);
  const rows = r.vaNames.map((nm, i) => [nm, r.base.parts[i], r.delta.parts[i]].concat(hasK ? [r.typeII.delta.parts[i]] : []));
  rows.push(['부가가치 합계', r.base.va, r.delta.va].concat(hasK ? [r.typeII.delta.va] : []));
  rows.push(['수입', r.base.imports, r.delta.imports].concat(hasK ? [r.typeII.delta.imports] : []));
  rows.push(['총산출', r.base.output, r.delta.output].concat(hasK ? [r.typeII.delta.output] : []));
  rows.push([]);
  rows.push(['[입력]', 'τ_%=' + r.tau, 'φ_%=' + r.phi, '대체투입_구입처=' + r.buyer.n + ' · 수입비중_%=' + r.imp + (hasK ? ' · κ=' + r.kappa : '')]);
  rows.push([]);
  rows.push(['[φ 민감도] φ_%', '피용자보수변화', '영업잉여변화', '구입처생산변화', '수입변화'].concat(hasK ? ['피용자보수변화(환류포함)'] : []));
  for (const x of r.sensPhi) rows.push([x.phi, x.wage, x.op, x.buyer, x.imports].concat(hasK ? [x.wage2] : []));
  rows.push([]);
  rows.push(['[수입비중 민감도] %', '피용자보수변화', '영업잉여변화', '구입처생산변화', '수입변화'].concat(hasK ? ['피용자보수변화(환류포함)'] : []));
  for (const x of r.sensImp) rows.push([x.imp, x.wage, x.op, x.buyer, x.imports].concat(hasK ? [x.wage2] : []));
  rows.push([]);
  rows.push(['[대상 산업]', '코드', '기준총산출_백만원', '임금비중_%', '임금비중(변경후)_%', '절감액_백만원']);
  for (const t of r.targets) rows.push([t.n, t.c, t.x, t.wageShare, t.wageShare2, t.saving]);
  const width = Math.max(...rows.map(x => x.length));
  downloadCsv('io-2023-' + active + '-structure-change.csv', Array.from({ length: width }, (_, i) => (i === 0 ? '8절 비용 구조 변화' : '')), rows.map(x => x.concat(Array(width - x.length).fill(''))));
};

/* ---------------------------------------------------------------- 8-6 재취업 시나리오 */
let reResult = null, reSeq = 0, reTimer = null;

function reInputs() {
  return { theta: Number.parseFloat($('r-theta').value), group: $('r-group').value || null, capPct: Number.parseFloat($('r-cap').value) };
}
function reInputError(v) {
  if (!(v.theta >= 0 && v.theta <= 100)) return '재취업 임금 회복률 θ는 0 이상 100 이하여야 합니다.';
  if (!(v.capPct > 0)) return '상한 비율은 0보다 큰 숫자여야 합니다.';
  return '';
}
/* 보관함에서 불러올 때: 저장된 8-6 입력을 검사해 채운다(없거나 이상하면 기본값) */
function setReInputs(re) {
  const x = re && typeof re === 'object' ? re : {};
  const th = x.theta != null && x.theta !== '' && Number.isFinite(Number(x.theta)) && Number(x.theta) >= 0 && Number(x.theta) <= 100 ? Number(x.theta) : 50;
  $('r-theta').value = th;
  $('r-cap').value = x.capPct != null && Number(x.capPct) > 0 ? Number(x.capPct) : 5;
  $('r-group').value = typeof x.group === 'string' && [...$('r-group').options].some(o => o.value === x.group) ? x.group : '';
}
function reSchedule() {
  if (!techRun) return;
  clearTimeout(reTimer);
  $('r-status').textContent = '계산 중…';   // 입력을 바꾼 직후에는 이전 계산 결과가 현재 입력에 대응한다고 보이지 않도록 표시
  reTimer = setTimeout(runReemploy, 200);
}
for (const id of ['r-theta', 'r-cap']) $(id).oninput = reSchedule;
$('r-group').onchange = reSchedule;

async function runReemploy() {
  if (!techRun) return;
  const v = reInputs(), err = reInputError(v);
  if (err) { reResult = null; reSeq++; $('r-body').hidden = true; $('r-status').textContent = err; return; }
  const mine = info, seq = ++reSeq, tseq = techSeq;
  $('r-status').textContent = '계산 중…';
  try {
    const r = await call('reemploy', Object.assign({}, techRun.payload, { theta: v.theta, group: v.group, capPct: v.capPct }));
    if (info !== mine || seq !== reSeq || tseq !== techSeq || !techRun) return;
    reResult = r;
    renderReemploy(r);
    $('r-status').textContent = '계산 완료. 아래 결과는 위 8절 실행 결과와 이 절의 입력에 대응합니다.';
  } catch (e) {
    if (info !== mine || seq !== reSeq) return;
    reResult = null; $('r-body').hidden = true;
    $('r-status').textContent = '계산 실패: ' + e.message;
  }
}

const reGroupLabel = (r, id) => (id ? (r.groups.find(g => g.id === id) || { label: id }).label : '전체 산업');
const reCostText = (c, unit) => (c == null ? '불가' : (unit === 'jo' ? n2.format(c / 1e6) + '조원' : fmtM(c)));

function reNarrative(r) {
  const d = r.detail, ts = r.thetaStar, out = [];
  const gl = reGroupLabel(r, r.group), all = r.rows.find(x => x.cur);
  if (ts == null) return out;
  if (ts >= 100) out.push('시장이 새로 만든 일자리의 임금(' + jo(r.V) + '조원)이 사라진 임금(' + jo(r.D) + '조원)보다 크거나 같아, 모두 재취업해도 일자리는 충분합니다. 병목은 연결(취업 지원)뿐입니다.');
  else if (ts <= 0) out.push('시장이 새로 만든 일자리의 순 임금이 ' + joS(r.V) + '로 0 이하입니다. 재취업하는 임금은 전부 재정으로 만든 일자리에서 나와야 합니다.');
  else out.push('시장이 새로 만든 일자리의 임금은 사라진 임금의 ' + n1.format(ts) + '%(' + jo(r.V) + '조원)입니다. 재취업 임금 회복률 θ가 약 ' + n1.format(ts) + '%를 넘으면 병목이 연결에서 일자리로 넘어갑니다. ' +
    '그 아래에서는 일자리가 충분하므로 취업 지원(연결)이 소득 회복을 좌우하고, 그 위에서는 지원이 성공해도 재정으로 일자리를 더 만들어야 합니다.');
  if (d.extra <= 0) out.push('θ = ' + n1.format(d.theta) + '%이면 실직자가 되찾는 임금은 ' + jo(d.recovered) + '조원으로 시장이 만든 일자리 안에서 충당되어, 일자리를 만드는 재정은 필요하지 않습니다.');
  else if (d.cost == null) out.push('θ = ' + n1.format(d.theta) + '%이면 시장이 만든 ' + jo(r.V) + '조원을 빼고도 ' + jo(d.extra) + '조원의 일자리가 더 필요하지만, 「' + gl + '」에서는 산업별 상한(' + n2.format(r.capPct) + '%)을 모두 채워도 만들 수 없습니다.');
  else out.push('θ = ' + n1.format(d.theta) + '%이면 실직자가 되찾는 임금은 ' + jo(d.recovered) + '조원이고, 시장이 만든 ' + jo(r.V) + '조원을 빼면 ' + jo(d.extra) + '조원의 일자리가 부족합니다. ' +
    '이를 「' + gl + '」에 만들려면 재정 ' + jo(d.cost) + '조원이 듭니다(임금 1조원당 재정 약 ' + n2.format(d.cost / d.extra) + '조원).');
  if (all && d.extra > 0) {
    const parts = r.groups.filter(g => g.id !== 'all' && all.mult[g.id] != null).map(g => g.label + ' ×' + n2.format(all.mult[g.id]));
    if (parts.length) out.push('같은 θ에서 직무가 가까운 산업군에만 일자리를 만들면 전체 산업에 만들 때보다 재정이 더 듭니다: ' + parts.join(', ') + '. 효율만 보면 교육·복지·의료 쪽으로 몰리는 일자리가 실직자의 직무와는 멀 수 있기 때문입니다.');
    const unf = r.groups.filter(g => g.id !== 'all' && all.cost[g.id] == null).map(g => g.label);
    if (unf.length) out.push('「' + unf.join('」, 「') + '」는 상한 안에서 필요한 임금을 다 만들 수 없습니다.');
  }
  const last = r.rows[r.rows.length - 1];
  if (ts >= 0 && ts < 100 && last && last.theta === 100 && last.cost.all != null)
    out.push('θ가 분기점을 넘은 구간에서는 θ를 1%p 높일 때마다 일자리를 만드는 재정이 평균 약 ' + n2.format(last.cost.all / 1e6 / (100 - ts)) + '조원 늘어납니다(전체 산업 기준).');
  out.push('새 일자리가 모두 실직자에게 먼저 돌아간다고 본 최선의 경우이며, θ는 모형이 알려 주지 않는 가정입니다. 인원 수와 취업 지원 사업의 비용·효과는 담지 않았습니다.');
  return out;
}
const reLines = r => ['재취업 시나리오(8-6): θ = ' + n2.format(r.detail.theta) + '%, 새 일자리 산업군: ' + reGroupLabel(r, r.group) + ', 산업별 상한 ' + n2.format(r.capPct) + '%'];
const reMetrics = r => [met('re_ts', '재취업 병목 분기점 θ*(시장 일자리 ÷ 사라진 임금)', r.thetaStar, '%'), met('re_v', '시장이 새로 만든 임금(순)', r.V, '백만원', true),
  met('re_extra', '추가로 필요한 일자리 임금(선택 θ)', r.detail.extra, '백만원'), met('re_cost', '필요 재정(선택 θ·산업군)', r.detail.cost, '백만원')];

function renderReemploy(r) {
  $('r-body').hidden = false;
  const d = r.detail, ts = r.thetaStar;
  const sg = reGroupLabel(r, r.group);
  const tsText = ts == null ? '–' : ts >= 100 ? '100% 이상' : ts <= 0 ? '0% 이하' : n1.format(ts) + '%';
  $('r-cards').replaceChildren(
    card('사라진 임금 (8-2의 직접 절감)', jo(r.D), '조원', fmtM(r.D) + ' 백만원'),
    card('시장이 새로 만든 임금 (순)', signed(r.V, x => n2.format(x / 1e6)), '조원', r.D > 0 ? '사라진 임금의 ' + (r.V < 0 ? '−' : '') + n1.format(Math.abs(r.V / r.D * 100)) + '%' + (r.kappa != null ? ' · 소비 환류(κ = ' + n2.format(r.kappa) + ') 반영' : '') : ''),
    card('병목이 바뀌는 분기점 θ*', tsText, '', 'θ가 이 값을 넘으면 시장 일자리만으로는 모자라 병목이 일자리로 넘어갑니다.'),
    card('θ = ' + n1.format(d.theta) + '%: 실직자가 되찾는 임금', jo(d.recovered), '조원', d.bottleneck === 'link' ? '일자리는 충분 · 병목은 연결' : '일자리가 부족 · 병목은 일자리'),
    card('추가로 필요한 일자리 임금', jo(d.extra), '조원', d.extra > 0 ? '재정으로 만들어야 하는 몫' : '시장 일자리로 충분'),
    card('필요 재정 (' + sg + ')', d.cost == null ? '불가' : jo(d.cost), d.cost == null ? '' : '조원', d.cost == null ? '산업별 상한 안에서 만들 수 있는 최대 임금은 ' + jo((r.groups.find(g => g.id === (r.group || 'all')) || {}).maxWage || 0) + '조원' : (d.extra > 0 ? '임금 1조원당 재정 약 ' + n2.format(d.cost / d.extra) + '조원' : '재정 불필요')));
  renderWarnings($('r-warn'), r.warnings);
  $('r-narr').replaceChildren(...reNarrative(r).map(t => el('li', t)));

  // θ별 표
  const hr = el('tr');
  const th = (t, cls, sub) => { const x = el('th', t, cls || ''); x.scope = 'col'; if (sub) x.append(document.createElement('br'), el('small', sub)); return x; };
  hr.append(th('θ', 'num', '%'), th('실직자가 되찾는 임금', 'num', '백만원'), th('추가로 필요한 일자리 임금', 'num', '백만원'), th('병목', 'nw'),
    ...r.groups.map(g => th(g.label, 'num', g.id === 'all' ? '필요 재정 · 백만원' : '필요 재정 · 백만원 (×전체 산업)')));
  $('r-head').replaceChildren(hr);
  $('r-rows').replaceChildren(...r.rows.map(x => {
    const tr = el('tr', null, x.cur ? 'cur' : '');
    tr.append(el('td', n2.format(x.theta) + (x.cur ? ' ◀ 선택' : ''), 'num'), el('td', fmtM(x.recovered), 'num'), el('td', x.extra > 0 ? fmtM(x.extra) : '0', 'num'),
      el('td', x.bottleneck === 'link' ? '연결' : '일자리', 'nw'));
    for (const g of r.groups) {
      const c = x.cost[g.id], m = g.id === 'all' ? null : x.mult[g.id];
      tr.append(el('td', c == null ? '불가' : fmtM(c) + (m != null && x.extra > 0 ? ' (×' + n2.format(m) + ')' : ''), 'num'));
    }
    return tr;
  }));
  $('r-cap-note').textContent = '금액은 백만원입니다. 사라진 임금 ' + fmtM(r.D) + ', 시장이 만든 임금 ' + signed(r.V, fmtM) + '. 산업별 상한: ' + r.capBase + ' × ' + n2.format(r.capPct) +
    '%. \'불가\'는 상한을 모두 채워도 필요한 임금을 만들 수 없다는 뜻(산업군별 최대 임금: ' + r.groups.map(g => g.label + ' ' + fmtM(g.maxWage)).join(' · ') + ')';

  // 선택한 θ·산업군 배분
  $('r-alloc-h').textContent = '선택한 θ·산업군의 일자리 창출 배분: θ = ' + n2.format(d.theta) + '% · ' + sg;
  $('r-alloc-note').textContent = d.extra <= 0 ? '시장이 만든 일자리로 충분하므로 재정으로 만들 일자리가 없습니다.' :
    (d.cost == null ? '선택한 산업군에서는 상한 안에서 필요한 일자리를 다 만들 수 없어 아래는 상한을 모두 채운 배분입니다.' : d.rows.length + '개 산업에 합계 ' + fmtM(d.cost) + ' 백만원(' + jo(d.cost) + '조원)을 배분합니다. 임금유발계수가 큰 산업부터 상한까지 채웠습니다.');
  $('r-alloc').replaceChildren(...(d.rows.length ? d.rows.map((x, i) => {
    const tr = el('tr');
    tr.append(el('td', String(i + 1), 'num'), el('td', x.c + ' ' + x.n, 'nm'), el('td', fmtM(x.f), 'num'), el('td', fmtM(x.wage), 'num'), el('td', n2.format(x.coef), 'num'), el('td', n1.format(x.fill), 'num'));
    return tr;
  }) : [(() => { const tr = el('tr'), td = el('td', '배분할 산업이 없습니다.'); td.colSpan = 6; tr.append(td); return tr; })()]));
}

$('r-download').onclick = () => {
  if (!reResult) return;
  const r = reResult, d = r.detail;
  const head = ['θ_%', '실직자가되찾는임금_백만원', '추가필요일자리임금_백만원', '병목'].concat(r.groups.map(g => '필요재정_' + g.label + '_백만원'));
  const rows = r.rows.map(x => [x.theta, x.recovered, x.extra, x.bottleneck === 'link' ? '연결' : '일자리'].concat(r.groups.map(g => (x.cost[g.id] == null ? '불가' : x.cost[g.id]))));
  rows.push([]);
  rows.push(['[요약]', '사라진임금_백만원=' + r.D, '시장이만든임금_백만원=' + r.V, '분기점θ*_%=' + (r.thetaStar == null ? '' : r.thetaStar), '산업별상한_%=' + r.capPct + (r.kappa != null ? ' · κ=' + r.kappa : '')]);
  rows.push(['[선택]', 'θ_%=' + d.theta, '산업군=' + reGroupLabel(r, r.group), '필요재정_백만원=' + (d.cost == null ? '불가' : d.cost)]);
  rows.push([]);
  rows.push(['[선택한 θ·산업군의 배분] 순위', '산업코드', '산업명', '배분액_백만원', '만드는임금_백만원', '1원당임금유발_원/원', '상한소진율_%']);
  d.rows.forEach((x, i) => rows.push([i + 1, x.c, x.n, x.f, x.wage, x.coef, x.fill]));
  const width = Math.max(head.length, ...rows.map(x => x.length));
  const pad = x => x.concat(Array(width - x.length).fill(''));
  downloadCsv('io-2023-' + active + '-reemployment.csv', pad(head), rows.map(pad));
};
