'use strict';
/* 9절 보관함·리포트 — 3·4·6·7·8절의 결과를 시나리오로 저장하고, 비교·공유 링크·JSON 내보내기·자동 해석 리포트를 만든다.
   저장소: localStorage(이 브라우저에만 저장, 읽기·쓰기는 모두 try/catch로 감싸며 못 써도 화면은 동작한다).
   화면에는 사용자가 쓴 글(이름·메모)이 들어가므로 DOM은 textContent로만 채운다(innerHTML을 쓰지 않는다).
   금액 단위: 백만원(2023년 경상가격, 생산자가격) / 효율·계수: 원/원 / 비율: % */

const VAULT_KEY = 'io-webapp-vault-v1';
const VAULT_MAX = 40;
const KIND_LABEL = { demand: '수요 충격(3절)', supply: '공급 차질(4절)', alloc: '예산 배분(6절)', lab: '대응 전략(7절)', tech: '비용 구조 변화(8절)' };
const LINK_MAX = 7000;          // 이보다 긴 링크는 만들지 않는다(브라우저·메신저 제한)

let vault = [], vaultStorage = true, selOrder = [], pendingScn = null, lastReport = null;

/* ---------------------------------------------------------------- 저장소 */
function readVault() {
  try {
    const raw = localStorage.getItem(VAULT_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map(sanitizeScn).filter(Boolean).slice(0, VAULT_MAX) : [];
  } catch (e) { vaultStorage = false; return []; }
}
function persistVault() {
  try { localStorage.setItem(VAULT_KEY, JSON.stringify(vault)); vaultStorage = true; }
  catch (e) { vaultStorage = false; }
}
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);

/* 파일·링크·저장소에서 온 시나리오는 모두 이 함수를 거쳐 모양과 길이를 검사한다 */
function sanitizeScn(o) {
  if (!o || typeof o !== 'object' || !KIND_LABEL[o.kind] || !o.settings || typeof o.settings !== 'object') return null;
  if (!LEVELS[o.level]) return null;
  const num = x => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  return {
    id: clip(o.id, 40) || uid(), kind: o.kind, title: clip(o.title, 100) || KIND_LABEL[o.kind], level: o.level,
    levelLabel: LEVELS[o.level].label, savedAt: clip(o.savedAt, 40), settings: JSON.parse(JSON.stringify(o.settings)),
    lines: (Array.isArray(o.lines) ? o.lines : []).slice(0, 30).map(x => clip(x, 400)),
    notes: (Array.isArray(o.notes) ? o.notes : []).slice(0, 30).map(x => clip(x, 800)),
    metrics: (Array.isArray(o.metrics) ? o.metrics : []).slice(0, 30).filter(m => m && typeof m === 'object')
      .map(m => ({ k: clip(m.k, 30), label: clip(m.label, 80), v: num(m.v), u: clip(m.u, 12), s: !!m.s })),
  };
}

/* ---------------------------------------------------------------- 저장 */
const met = (k, label, v, u, s) => ({ k, label, v: v == null || !Number.isFinite(v) ? null : v, u, s: !!s });
function fmtMetric(m) {
  if (m.v == null) return '–';
  if (m.u === '백만원') return m.s ? signed(m.v, fmtM) : fmtM(m.v);
  if (m.u === '%') return m.s ? signedPct(m.v) : fmtP(m.v);
  if (m.u === '원/원') return fmtC(m.v);
  if (m.u === '개') return n0.format(m.v);
  return n2.format(m.v);
}
function saveScenario(sc, msgId) {
  if (!info) return;
  const s = sanitizeScn({ ...sc, id: uid(), level: active, savedAt: new Date().toISOString() });
  if (!s) { $(msgId).textContent = '저장하지 못했습니다(내용을 확인할 수 없음).'; return; }
  vault.unshift(s);
  if (vault.length > VAULT_MAX) vault.length = VAULT_MAX;
  persistVault(); renderVault();
  $(msgId).textContent = '저장했습니다 → 9절 보관함에서 비교·공유할 수 있습니다.' + (vaultStorage ? '' : ' (이 브라우저는 저장소를 쓸 수 없어 화면을 닫으면 사라집니다)');
}

const shortShock = (it, k) => {
  const t = describeShock(it, k);
  return t.length > 44 ? t.slice(0, 43) + '…' : t;
};

$('d-save').onclick = () => {
  if (!dResult) return;
  const r = dResult, items = dBasket.map(x => ({ code: x.code, name: x.name, dir: x.dir, mode: x.mode, value: x.value, comp: x.comp, compName: x.compName }));
  const top = r.rows.slice(0, 3), c = r.closed, kappa = c ? c.kappa : null;
  const loopMetrics = c ? [met('production2', '생산 변화 (소비 환류 포함)', c.production, '백만원', true), met('wage2', '피용자보수 변화 (소비 환류 포함)', c.wage, '백만원', true),
    met('induced', '환류로 바뀌는 가계 소비', c.induced, '백만원', true), met('mult2', '생산유발승수 (소비 환류 포함)', c.multiplier, '원/원')] : [];
  const loopNotes = c ? ['소비 환류(한계소비성향 κ = ' + n2.format(c.kappa) + ')까지 넣으면 생산 변화는 ' + signed(c.production, fmtM) + ' 백만원(승수 ' + fmtC(c.multiplier) + ' 원/원), 피용자보수 변화는 ' + signed(c.wage, fmtM) +
    ' 백만원이며, 가계 소비가 ' + signed(c.induced, fmtM) + ' 백만원 바뀌는 되먹임이 포함됩니다. κ를 바꾸면 결과가 달라지므로 한 값이 아니라 범위로 읽어야 합니다.'] : [];
  saveScenario({
    kind: 'demand', title: '수요 충격: ' + shortShock(items[0], 'd') + (items.length > 1 ? ' 외 ' + (items.length - 1) + '건' : '') + (c ? ' (환류 κ ' + n2.format(c.kappa) + ')' : ''),
    settings: { basket: items, kappa }, lines: items.map(it => describeShock(it, 'd')).concat(c ? ['소비 환류 반영: 한계소비성향 κ = ' + n2.format(c.kappa)] : []),
    metrics: [met('demand', '최종수요 변화', r.demand, '백만원', true), met('production', '생산 변화', r.production, '백만원', true),
      met('imports', '수입 변화', r.imports, '백만원', true), met('va', '부가가치 변화', r.valueAdded, '백만원', true), met('mult', '생산유발승수', r.multiplier, '원/원')].concat(loopMetrics),
    notes: ['국내 최종수요가 ' + signed(r.demand, fmtM) + ' 백만원(≈ ' + won(r.demand) + ') 바뀌면 국내 생산이 ' + signed(r.production, fmtM) + ' 백만원 바뀌고(생산유발승수 ' + fmtC(r.multiplier) + ' 원/원), 수입이 ' +
      signed(r.imports, fmtM) + ' 백만원, 부가가치가 ' + signed(r.valueAdded, fmtM) + ' 백만원 바뀝니다.',
      '생산 변화가 큰 산업: ' + top.map(x => x.name + ' ' + signed(x.production, fmtM) + ' 백만원').join(', ') + '.',
      r.rounds.reach['90'] != null ? '누적 비중 90%는 ' + r.rounds.reach['90'] + '차, 99%는 ' + (r.rounds.reach['99'] == null ? '–' : r.rounds.reach['99'] + '차') + ' 라운드에서 도달합니다(직접 효과 ' + fmtP(r.rounds.rows[0].cum) + '%).' : ''].concat(loopNotes).filter(Boolean),
  }, 'd-save-msg');
};

$('s-save').onclick = () => {
  if (!sResult) return;
  const r = sResult, items = sBasket.map(x => ({ kind: x.kind, code: x.code, name: x.name, mode: x.mode, value: x.value, months: x.months, subst: x.subst }));
  const top = r.rows.filter(x => !x.direct && x.down < 0).sort((a, b) => a.down - b.down).slice(0, 3);
  const m = [];
  if (r.directDomestic) m.push(met('dd', '직접 차질: 국내 생산', r.directDomestic, '백만원', true));
  if (r.directImport) m.push(met('di', '직접 차질: 수입 중간투입', r.directImport, '백만원', true));
  if (r.hasUp) m.push(met('up', '상류 생산 변화', r.upTotal, '백만원', true), met('upva', '상류 부가가치 변화', r.upVA, '백만원', true));
  m.push(met('down', '하류 생산 변화', r.downTotal, '백만원', true), met('downva', '하류 부가가치 변화', r.downVA, '백만원', true));
  const notes = ['하류(공급측) 총산출 변화는 ' + signed(r.downTotal, fmtM) + ' 백만원(직접 포함), 부가가치는 ' + signed(r.downVA, fmtM) + ' 백만원(추정)입니다.'];
  if (r.hasUp) notes.push('상류(수요측) 총산출 변화는 ' + signed(r.upTotal, fmtM) + ' 백만원입니다. 상류와 하류는 서로 다른 모형의 별도 추정치이므로 합산하지 않습니다.');
  if (top.length) notes.push('하류에서 가장 크게 줄어드는 산업(차질 대상 제외): ' + top.map(x => x.name + ' ' + signed(x.down, fmtM) + ' 백만원').join(', ') + '.');
  saveScenario({
    kind: 'supply', title: '공급 차질: ' + shortShock(items[0], 's') + (items.length > 1 ? ' 외 ' + (items.length - 1) + '건' : ''),
    settings: { basket: items }, lines: items.map(it => describeShock(it, 's')), metrics: m, notes,
  }, 's-save-msg');
};

$('a-save').onclick = () => {
  if (!aResult || !aReq) return;
  const r = aResult, q = aReq, key = r.objective, diff = r.opt[key] - r.base[key];
  saveScenario({
    kind: 'alloc', title: '예산 배분: ' + n2.format(q.budgetJo) + '조원 · ' + r.label,
    settings: { budgetJo: q.budgetJo, objective: q.objective, cap: q.cap, capBase: q.capBase, exclude: q.exclude, kappa: r.kappa, group: q.group },
    lines: ['예산 ' + n2.format(q.budgetJo) + '조원 (' + fmtM(r.budget) + ' 백만원)', '목적: ' + r.label, '상한: ' + r.capBase + ' × ' + n2.format(r.capPct) + '%',
      q.exclude.length ? '제외 산업: ' + q.exclude.map(x => x.name).join(', ') : '제외 산업 없음'].concat(r.group ? ['배분 대상 산업군: ' + r.groupLabel] : []).concat(r.kappa != null ? ['소비 환류 반영: 한계소비성향 κ = ' + n2.format(r.kappa)] : []),
    metrics: [met('budget', '예산', r.budget, '백만원'), met('opt', '최적 배분의 ' + r.effectName, r.opt[key], '백만원'), met('base', '기준 배분의 ' + r.effectName, r.base[key], '백만원'),
      met('gain', '개선폭', diff, '백만원', true), met('gainpct', '개선율(기준 대비)', r.base[key] ? diff / Math.abs(r.base[key]) * 100 : null, '%'),
      met('prod', '생산 유발(최적)', r.opt.prod, '백만원'), met('va', '부가가치 유발(최적)', r.opt.va, '백만원'), met('imp', '수입 유발(최적)', r.opt.imp, '백만원'), met('used', '배분 산업 수', r.nUsed, '개')].concat(r.kappa != null ? [met('induced', '환류로 늘어난 가계 소비(최적)', r.induced, '백만원', true)] : []),
    notes: ['예산 ' + n2.format(q.budgetJo) + '조원을 「' + r.label + '」 기준으로 나누면 ' + r.effectName + ' ' + fmtM(r.opt[key]) + ' 백만원으로, 상한에 비례해 고르게 나눈 경우(' + fmtM(r.base[key]) + ' 백만원)보다 ' +
      fmtM(diff) + ' 백만원 많습니다.',
      r.nUsed + '개 산업에 배분했고, 예산 비중이 큰 산업은 ' + r.rows.slice(0, 3).map(x => x.n + '(' + fmtP(x.share) + '%)').join(', ') + '입니다.',
      r.kappa != null ? '소비 환류(κ = ' + n2.format(r.kappa) + ')를 반영한 계수로 계산했습니다. 이때 부가가치 유발 + 수입 유발 = 예산 + 환류로 늘어난 가계 소비(' + fmtM(r.induced) + ' 백만원)입니다.'
        : '수입 유발은 ' + fmtM(r.opt.imp) + ' 백만원이며, 최종수요 1원은 부가가치 유발과 수입 유발로 정확히 나뉩니다(항등식).'],
  }, 'a-save-msg');
};

$('lab-save').onclick = () => {
  if (!labResult || !labRun) return;
  const r = labResult, run = labRun, b = r.baseline, best = [...r.strategies].sort((x, y) => y.avoidProd - x.avoidProd)[0];
  const strats = run.strats.map(s => ({ letter: s.letter, name: s.name, sub: Number(s.sub || 0), stock: Number(s.stock || 0), cost: s.cost === '' ? '' : Number(s.cost), protect: s.protect.map(p => ({ code: p.code, name: p.name })) }));
  const who = run.targets.length > 1 ? run.targets[0].name + ' 외 ' + (run.targets.length - 1) + '개' : run.targets[0].name;
  const lines = [labDescribeEvent(r)];
  r.strategies.forEach(s => lines.push('전략 「' + s.name + '」: ' + labSetup(r, s) + (s.cost != null ? ' · 비용 ' + n2.format(s.cost) + '조원' : '') +
    (s.shield.length ? ' · 보호: ' + s.shield.map(x => x.n).join(', ') : '')));
  saveScenario({
    kind: 'lab', title: '대응 전략: ' + who + ' ' + n1.format(r.ratio) + '% × ' + n1.format(r.months) + '개월',
    settings: { kind: run.payload.kind, targets: run.targets.map(t => ({ code: t.code, name: t.name })), ratio: run.payload.ratio, months: run.payload.months, strats },
    lines,
    metrics: [met('direct', r.kind === 'import' ? '직접 차질: 수입 감소액' : '직접 차질: 국내 생산 감소', -(r.kind === 'import' ? b.impLost : b.direct), '백만원', true),
      met('base', '무대응 총산출 변화', -b.prod, '백만원', true), met('basepct', '무대응 총산출 합계 대비', -b.pct, '%', true), met('baseva', '무대응 부가가치 변화', -b.va, '백만원', true),
      met('best', '최대 손실 회피액(총산출)', best ? best.avoidProd : null, '백만원', true), met('bestpct', '최대 손실 회피율', best ? best.avoidPct : null, '%'),
      met('nstrat', '비교한 전략 수', r.strategies.length, '개')],
    notes: labNarrative(r),
  }, 'lab-save-msg');
};

$('t-save').onclick = () => {
  if (!techResult || !techRun) return;
  const r = techResult, run = techRun, p = run.payload, d = r.delta, hasK = !!r.typeII, ls0 = laborShare(r.base), ls1 = laborShare(r.scn);
  const who = run.targets.length > 1 ? run.targets[0].name + ' 외 ' + (run.targets.length - 1) + '개' : run.targets[0].name;
  const m = [met('wage', '피용자보수 변화', d.wage, '백만원', true), met('op', '영업잉여 변화', d.op, '백만원', true), met('buyer', '구입처 생산 변화', r.buyer.delta, '백만원', true),
    met('imports', '수입 변화', d.imports, '백만원', true), met('output', '총산출 변화', d.output, '백만원', true), met('direct', '임금 변화: 직접 절감', r.decomp.direct, '백만원', true),
    met('via', '임금 변화: 산출 변화 경유', r.decomp.viaOutput, '백만원', true), met('ls', '피용자보수÷부가가치(변경 후)', ls1, '%'), met('lsd', '피용자보수÷부가가치 변화', ls1 - ls0, '%', true)];
  if (hasK) m.push(met('wage2', '피용자보수 변화(소비 환류 포함)', r.typeII.delta.wage, '백만원', true), met('fb', '임금 변화: 소비 환류', r.decomp.feedback, '백만원', true));
  const re = reResult && !$('r-body').hidden ? reResult : null;     // 8-6 재취업 시나리오가 계산돼 있으면 함께 저장
  const lines = ['대상 산업 ' + run.targets.length + '개: ' + run.targets.map(t => t.name).join(', '),
    '임금비중 감소율 τ = ' + n2.format(p.tau) + '%, 절감분 중 대체 투입 구입 비율 φ = ' + n2.format(p.phi) + '%, 대체 투입 중 수입 비중 ' + n2.format(p.imp) + '%',
    '대체 투입 구입처: ' + r.buyer.n].concat(hasK ? ['소비 환류 반영: 한계소비성향 κ = ' + n2.format(r.kappa)] : []);
  saveScenario({
    kind: 'tech', title: '비용 구조 변화: ' + who + ' 임금비중 −' + n2.format(p.tau) + '% (φ ' + n2.format(p.phi) + '%' + (hasK ? ', κ ' + n2.format(r.kappa) : '') + ')',
    settings: { codes: run.targets.map(t => ({ code: t.code, name: t.name })), tau: p.tau, phi: p.phi, imp: p.imp, buyer: p.buyer, buyerName: r.buyer.n, kappa: p.kappa,
      re: re ? { theta: re.detail.theta, group: re.group, capPct: re.capPct } : null },
    lines: lines.concat(re ? reLines(re) : []), metrics: m.concat(re ? reMetrics(re) : []), notes: techNarrative(r).concat(re ? reNarrative(re) : []),
  }, 't-save-msg');
};

/* ---------------------------------------------------------------- 목록 */
function fmtTime(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '–' : d.toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' });
}
function renderVault() {
  selOrder = selOrder.filter(id => vault.some(s => s.id === id));
  $('vt-export').disabled = $('vt-clear').disabled = !vault.length;
  $('vt-status').textContent = vault.length
    ? '저장한 시나리오 ' + vault.length + '개 (최대 ' + VAULT_MAX + '개)' + (vaultStorage ? ' · 이 브라우저에 저장됩니다.' : ' · 주의: 이 브라우저는 저장소를 쓸 수 없어 화면을 닫으면 사라집니다. JSON으로 내려받아 두세요.')
    : '저장한 시나리오가 없습니다. 3·4·6·7·8절의 결과에서 \'보관함에 저장\'을 누르세요.';
  const body = $('vt-list');
  if (!vault.length) { const tr = el('tr'), td = el('td', '저장한 시나리오가 없습니다.'); td.colSpan = 7; tr.append(td); body.replaceChildren(tr); renderCompare(); return; }
  body.replaceChildren(...vault.map(s => {
    const tr = el('tr');
    const c = el('td'), cb = el('input'); cb.type = 'checkbox'; cb.checked = selOrder.includes(s.id); cb.setAttribute('aria-label', s.title + ' 선택');
    cb.onchange = () => { selOrder = cb.checked ? [...selOrder, s.id] : selOrder.filter(x => x !== s.id); renderCompare(); };
    c.append(cb);
    const n = el('td'), ti = el('input'); ti.type = 'text'; ti.value = s.title; ti.maxLength = 100; ti.setAttribute('aria-label', '시나리오 이름');
    ti.onchange = () => { s.title = clip(ti.value.trim(), 100) || KIND_LABEL[s.kind]; ti.value = s.title; persistVault(); renderCompare(); };
    n.append(ti);
    const keys = el('td', s.metrics.slice(0, 2).map(m => m.label + ' ' + fmtMetric(m) + (m.u && m.u !== '%' ? ' ' + m.u : m.u)).join(' · ') || '–');
    const act = el('td');
    act.append(smallButton('복원', () => restoreScenario(s), s.title + ' 복원'), smallButton('링크', () => showLink(s), s.title + ' 공유 링크'),
      smallButton('삭제', () => { vault = vault.filter(x => x.id !== s.id); persistVault(); renderVault(); }, s.title + ' 삭제'));
    tr.append(c, n, el('td', KIND_LABEL[s.kind]), el('td', s.levelLabel), el('td', fmtTime(s.savedAt)), keys, act);
    return tr;
  }));
  renderCompare();
}

/* ---------------------------------------------------------------- 비교 */
function renderCompare() {
  const sel = selOrder.map(id => vault.find(s => s.id === id)).filter(Boolean);
  const msg = $('vt-cmp-msg'), wrap = $('vt-cmp-wrap');
  wrap.hidden = true;
  if (sel.length < 2) { msg.textContent = '같은 유형의 시나리오를 둘 이상 선택하면 지표를 나란히 비교합니다. 첫 번째로 선택한 열이 기준입니다.' + (sel.length ? ' (현재 ' + sel.length + '개 선택)' : ''); return; }
  if (new Set(sel.map(s => s.kind)).size > 1) { msg.textContent = '유형이 다른 시나리오는 지표가 달라 비교할 수 없습니다. 같은 유형만 선택하세요.'; return; }
  const lv = new Set(sel.map(s => s.level)).size > 1;
  msg.textContent = KIND_LABEL[sel[0].kind] + ' 시나리오 ' + sel.length + '개를 비교합니다. 기준(첫 번째 선택) 대비 변화는 금액·계수는 %, 비율 항목은 %p입니다.' + (lv ? ' ⚠ 분석 수준이 다른 시나리오가 섞여 있어 산업 수·집계 방식이 달라 직접 비교하기 어렵습니다.' : '');
  const keys = []; for (const s of sel) for (const m of s.metrics) if (!keys.some(k => k.k === m.k)) keys.push({ k: m.k, label: m.label, u: m.u });
  const hr = el('tr'), th0 = el('th', '지표'); th0.scope = 'col'; hr.append(th0);
  sel.forEach((s, i) => { const th = el('th', (i === 0 ? '기준 · ' : '') + s.title, 'num'); th.scope = 'col'; hr.append(th); });
  $('vt-cmp-head').replaceChildren(hr);
  $('vt-cmp-cap').textContent = '시나리오 비교 — 단위는 지표 이름 옆에 적었습니다';
  $('vt-cmp-rows').replaceChildren(...keys.map(k => {
    const tr = el('tr'), th = el('th', k.label + (k.u ? ' (' + k.u + ')' : '')); th.scope = 'row'; tr.append(th);
    const v0 = (sel[0].metrics.find(m => m.k === k.k) || {}).v;
    sel.forEach((s, i) => {
      const m = s.metrics.find(x => x.k === k.k), td = el('td', null, 'num');
      td.append(fmtMetric(m || { v: null }));
      if (i > 0 && m && m.v != null && v0 != null) {
        const d = m.v - v0;
        const txt = m.u === '%' ? signedPct(d) + '%p' : (v0 !== 0 ? signed(d / Math.abs(v0) * 100, n1.format.bind(n1)) + '%' : '–');
        td.append(el('br'), el('small', txt, 'delta'));
      }
      tr.append(td);
    });
    return tr;
  }));
  wrap.hidden = false;
}

/* ---------------------------------------------------------------- 공유 링크 · 복원 */
const b64e = str => {
  let bin = ''; new TextEncoder().encode(str).forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const b64d = t => {
  t = t.replace(/-/g, '+').replace(/_/g, '/'); while (t.length % 4) t += '=';
  return new TextDecoder().decode(Uint8Array.from(atob(t), c => c.charCodeAt(0)));
};
function linkFor(s) {
  return location.href.split('#')[0] + '#s=' + b64e(JSON.stringify({ v: 1, k: s.kind, t: s.title, l: s.level, s: s.settings }));
}
function showLink(s) {
  const url = linkFor(s), box = $('vt-linkbox'), inp = $('vt-link');
  box.hidden = false;
  if (url.length > LINK_MAX) {
    inp.value = '';
    $('vt-linknote').textContent = '「' + s.title + '」은(는) 입력 항목이 많아 링크가 너무 깁니다(' + n0.format(url.length) + '자). \'보관함 JSON 내려받기\'로 공유하세요.';
    return;
  }
  inp.value = url; inp.focus(); inp.select();
  $('vt-linknote').textContent = '「' + s.title + '」 링크입니다(' + n0.format(url.length) + '자). 받은 사람이 열고 ' + s.levelLabel + ' 표를 불러오면 같은 설정이 자동으로 복원되어 실행됩니다. 결과 숫자는 링크에 담기지 않고 열 때 다시 계산됩니다.';
  try { navigator.clipboard.writeText(url).then(() => { $('vt-linknote').textContent += ' (클립보드에 복사했습니다)'; }, () => {}); } catch (e) { /* 복사 권한이 없으면 위 입력란에서 직접 복사 */ }
}

function parseLink(hash) {
  try {
    const o = JSON.parse(b64d(hash.slice(3)));
    if (!o || o.v !== 1) return null;
    return sanitizeScn({ kind: o.k, title: o.t, level: o.l, settings: o.s });
  } catch (e) { return null; }
}

function restoreScenario(s) {
  if (info && active === s.level) { applyScenario(s); return; }
  pendingScn = s;
  const card = document.querySelector('.level[data-level="' + s.level + '"]');
  if (loaded[s.level] && card && !card.querySelector('[data-use]').hidden) { card.querySelector('[data-use]').click(); return; }   // 불러온 수준이면 전환 → applyInfo 훅이 복원
  showPending();
  $('load').scrollIntoView();
}
function showPending() {
  const b = $('vt-pending');
  if (!pendingScn) { b.hidden = true; return; }
  b.hidden = false;
  b.textContent = '「' + pendingScn.title + '」은(는) ' + pendingScn.levelLabel + ' 표 기준 시나리오입니다. 0절에서 ' + pendingScn.levelLabel + ' 표를 불러오면 같은 설정으로 자동 복원·실행됩니다.';
}

/* 입력값을 검사해 새 객체로 만든다(링크·파일의 값을 그대로 쓰지 않는다) */
function cleanItem(it, kind) {
  const code = clip(it && it.code, 20), s = secIdx.get(code);
  if (!s) return null;
  const val = Number(it.value);
  if (!Number.isFinite(val) || val < 0) return null;
  if (kind === 'd') {
    const comp = clip(it.comp, 30) || 'total';
    return { code, name: s.n, dir: it.dir === 'down' ? 'down' : 'up', mode: it.mode === 'percent' ? 'percent' : 'amount', value: val, comp,
      compName: comp === 'total' ? '최종수요계 (국내 최종수요 합계)' : ((info.comps.find(c => c.code === comp) || {}).name || comp) };
  }
  return { kind: it.kind === 'import' ? 'import' : 'domestic', code, name: s.n, mode: it.mode === 'percent' ? 'percent' : 'amount', value: val,
    months: Math.min(12, Math.max(1, Number(it.months) || 12)), subst: Math.min(100, Math.max(0, Number(it.subst) || 0)) };
}

function applyScenario(s) {
  const st = s.settings, out = $('vt-status');
  const done = (n, bad) => { out.textContent = '「' + s.title + '」을(를) 복원했습니다' + (bad ? ' (현재 표에 없거나 값이 잘못된 항목 ' + bad + '개는 제외)' : '') + '.'; };
  if (s.kind === 'demand' || s.kind === 'supply') {
    const k = s.kind === 'demand' ? 'd' : 's', src = Array.isArray(st.basket) ? st.basket.slice(0, 60) : [];
    const items = src.map(it => cleanItem(it, k)).filter(Boolean);
    if (k === 'd') { dBasket = items; setDKappa(cleanKappa(st.kappa), 0.6); invalidateD(); renderBasket('d'); } else { sBasket = items; invalidateS(); renderBasket('s'); }
    done(items.length, src.length - items.length);
    $(s.kind).scrollIntoView();
    if (items.length) $(k + '-run').click();
  } else if (s.kind === 'alloc') {
    const num = (x, d) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Number(x) : d);
    $('a-budget').value = num(st.budgetJo, 10); $('a-cap').value = num(st.cap, 10);
    if ([...$('a-obj').options].some(o => o.value === st.objective)) $('a-obj').value = st.objective;
    if ([...$('a-base').options].some(o => o.value === st.capBase)) $('a-base').value = st.capBase;
    const ex = (Array.isArray(st.exclude) ? st.exclude : []).map(x => secIdx.get(clip(x && x.code, 20))).filter(Boolean);
    aExcl = ex.map(x => ({ code: x.c, name: x.n })); renderChips();
    $('a-group').value = typeof st.group === 'string' && [...$('a-group').options].some(o => o.value === st.group) ? st.group : '';
    setAKappa(cleanKappa(st.kappa), 0.6); invalidateA();
    done(ex.length, (Array.isArray(st.exclude) ? st.exclude.length : 0) - ex.length);
    $('alloc').scrollIntoView();
    $('a-run').click();
  } else if (s.kind === 'lab') {
    const kind = st.kind === 'domestic' ? 'domestic' : 'import';
    $('lab-kind').value = kind; setLabKind();
    const tg = (Array.isArray(st.targets) ? st.targets : []).map(t => secIdx.get(clip(t && t.code, 20))).filter(Boolean).filter(labPred());
    labState.targets = tg.slice(0, 8).map(x => ({ code: x.c, name: x.n }));
    $('lab-ratio').value = Math.min(100, Math.max(0.01, Number(st.ratio) || 30)); $('lab-months').value = Math.min(12, Math.max(1, Number(st.months) || 3));
    labState.strats = (Array.isArray(st.strats) ? st.strats : []).slice(0, 3).map((x, i) => ({
      letter: LAB_LETTERS[i], name: clip(x && x.name, 30) || '전략 ' + LAB_LETTERS[i], sub: Math.min(100, Math.max(0, Number(x && x.sub) || 0)), stock: Math.min(12, Math.max(0, Number(x && x.stock) || 0)),
      cost: x && x.cost !== '' && x.cost != null && Number.isFinite(Number(x.cost)) && Number(x.cost) >= 0 ? Number(x.cost) : '',
      protect: (Array.isArray(x && x.protect) ? x.protect : []).map(p => secIdx.get(clip(p && p.code, 20))).filter(Boolean).slice(0, 12).map(p => ({ code: p.c, name: p.n })),
    }));
    $('lab-story').hidden = true;
    renderLabTargets(); renderStrats();
    done(labState.targets.length, (Array.isArray(st.targets) ? st.targets.length : 0) - labState.targets.length);
    $('lab').scrollIntoView();
    if (labState.targets.length) runLab();
  } else if (s.kind === 'tech') {
    const src = Array.isArray(st.codes) ? st.codes.slice(0, TECH_MAX) : [];
    const tg = src.map(t => secIdx.get(clip(t && t.code, 20))).filter(Boolean).filter(x => !x.zero);
    techState.targets = tg.map(x => ({ code: x.c, name: x.n }));
    const pct = (x, d) => (Number.isFinite(Number(x)) && Number(x) >= 0 && Number(x) <= 100 ? Number(x) : d);
    $('t-tau').value = Math.max(0.01, pct(st.tau, 20)); $('t-phi').value = pct(st.phi, 50); $('t-imp').value = pct(st.imp, 0);
    $('t-bq').value = ''; fillSectorSelect($('t-buyer'), '', () => true);
    const b = secIdx.get(clip(st.buyer, 20));
    if (b) $('t-buyer').value = b.c;
    setTKappa(cleanKappa(st.kappa), 0.6);
    setReInputs(st.re);
    $('t-story').hidden = true;
    techInvalidate(); renderTechTargets();
    done(techState.targets.length, src.length - techState.targets.length + (b ? 0 : 1));
    $('tech').scrollIntoView();
    if (techState.targets.length && b) $('t-run').click();
  }
}
const cleanKappa = x => (x != null && x !== '' && Number.isFinite(Number(x)) && Number(x) >= 0 && Number(x) <= 1 ? Number(x) : null);

const baseApplyInfoVault = window.applyInfo;
window.applyInfo = function (inf) {
  baseApplyInfoVault(inf);
  if (pendingScn && pendingScn.level === inf.level) {
    const s = pendingScn; pendingScn = null; showPending();
    setTimeout(() => applyScenario(s), 0);
  } else showPending();
};

function checkHash() {
  if (!location.hash.startsWith('#s=')) return;
  const s = parseLink(location.hash);
  if (!s) { $('vt-status').textContent = '공유 링크를 읽지 못했습니다(링크가 잘렸거나 형식이 다릅니다).'; return; }
  if (info && active === s.level) applyScenario(s);
  else { pendingScn = s; showPending(); setStatus('공유 링크의 시나리오 「' + s.title + '」가 대기 중입니다. ' + s.levelLabel + ' 표를 불러오면 자동으로 복원됩니다.'); }
}
window.addEventListener('hashchange', checkHash);

/* ---------------------------------------------------------------- JSON 내보내기·가져오기 */
$('vt-export').onclick = () => {
  const text = JSON.stringify({ app: 'io-webapp', version: 1, items: vault }, null, 1);
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = 'io-webapp-vault.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
$('vt-import').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    if (f.size > 2e6) throw Error('파일이 너무 큽니다.');
    const o = JSON.parse(await f.text());
    const arr = Array.isArray(o) ? o : (o && o.app === 'io-webapp' && Array.isArray(o.items) ? o.items : null);
    if (!arr) throw Error('이 앱에서 내려받은 보관함 파일이 아닙니다.');
    const ok = arr.map(sanitizeScn).filter(Boolean);
    let added = 0;
    for (const s of ok) if (!vault.some(v => v.id === s.id)) { vault.push(s); added++; }
    vault = vault.slice(0, VAULT_MAX);
    persistVault(); renderVault();
    $('vt-status').textContent = 'JSON에서 ' + added + '개를 가져왔습니다' + (arr.length - ok.length ? ' (형식이 맞지 않는 ' + (arr.length - ok.length) + '개는 제외)' : '') + '.';
  } catch (err) { $('vt-status').textContent = '가져오기 실패: ' + err.message; }
};
$('vt-clear').onclick = () => {
  if (!vault.length) return;
  if (!window.confirm('보관함의 시나리오 ' + vault.length + '개를 모두 지울까요? 되돌릴 수 없습니다.')) return;
  vault = []; selOrder = []; persistVault(); renderVault();
};

/* ---------------------------------------------------------------- 9-3 리포트 */
const ASSUMPTIONS = [
  '선형·고정 계수 모형입니다. 가격 변화, 산업 간 대체, 설비 용량 제약, 재고 조정의 시차가 없어 충격이 클수록 현실과 멀어집니다.',
  '상류(수요측)와 하류(공급측)는 서로 다른 가정의 별도 추정치이며 합산하지 않습니다. 하류(Ghosh) 값은 크게 나오는 경향이 있어 상한에 가깝게 읽습니다.',
  '5절의 \'전면 차단 시 생산 감소\'는 대체 조달이 전혀 없다는 가정의 상한이며, 종합 점수는 상대 순위 지수라 가중치 선택에 따라 달라집니다(5-4의 순위 안정성 참고).',
  '7절의 대체율·비축은 충격 크기를 비례해 줄이는 가정, 우선 보호는 부족한 투입을 외부에서 보전해 산출을 유지한다는 가정입니다. 비용은 사용자가 입력한 가정값입니다.',
  '6절 예산 배분은 산업별 증가액 상한만 둔 선형계획의 최적해로, 정책으로 실행 가능한지와 설비 용량은 반영하지 않습니다.',
  '분류 수준이 거칠수록 한 산업 안에 서로 다른 활동이 섞여 승수가 커지는 경향(집계 편의)이 있습니다.',
  '사건 프리셋의 감소율·기간은 설명을 위한 가정이며 실제 통계가 아닙니다.',
  '소비 환류(Type-II)는 임금 변화분 중 국산 소비로 이어지는 몫(한계소비성향 κ)을 사용자가 정해 넣는 가정이며, 조세·저축·수입 소비·고용 조정·가격 변화는 κ 안에 뭉뚱그려져 있습니다. 그래서 한 값이 아니라 κ의 범위로 읽어야 합니다.',
  '8-6 재취업 시나리오의 재취업 임금 회복률 θ(재취업률 × 재취업 임금 수준)는 사용자가 정하는 가정입니다. 새 일자리가 모두 실직자에게 먼저 돌아간다는 최선의 경우이고, 인원 수·취업 지원 사업의 비용과 효과·재취업까지 걸리는 시간은 담지 않으며, 직무 근접성은 산업 분류 코드로 묶은 산업군으로 단순화한 가정입니다.',
  '8절 비용 구조 변화는 최종수요를 고정하고 투입계수만 바꾼 비용 중립 모형입니다. 절감분의 사용처(대체 투입 구입 비율·수입 비중)는 사용자의 가정이며, 영업잉여가 가계·해외·정부 중 누구에게 가는지와 해고된 노동자의 재취업·이전소득은 담지 않습니다.',
];
const UNIT_ROWS = [
  ['거래표·유발액·충격 크기·산출 변화', '백만원 (2023년 경상가격, 생산자가격). 100백만원 = 1억원, 1,000,000백만원 = 1조원'],
  ['투입계수·유발계수·승수·증폭계수·효율', '무차원(원/원)'],
  ['영향력계수·감응도계수', '지수 (전 산업 평균 = 1)'],
  ['부가가치율·수입 의존도·변화율·회피율·진입률', '%'],
  ['종합 점수', '0~100 (수입이 있는 상품끼리의 백분위 순위를 가중 평균한 상대 지수, 단위 없음)'],
  ['예산·비용 입력', '조원 (계산에서는 백만원으로 환산)'],
  ['차질 지속 기간·비축 기간', '개월'],
];

function selectedScns() { return selOrder.map(id => vault.find(s => s.id === id)).filter(Boolean); }

function buildReport() {
  const B = [], title = $('rp-title').value.trim() || '공급망 충격 진단·처방·대응 시험 리포트';
  let n = 0;
  const H = x => B.push({ t: 'h', l: 2, x: (++n) + '. ' + x });
  B.push({ t: 'h', l: 1, x: title });
  B.push({ t: 'p', x: '작성: ' + new Date().toLocaleString('ko-KR', { dateStyle: 'long', timeStyle: 'short' }) + ' · 자료: 2023년 산업연관표(생산자가격) ' + (info ? info.label + ' 표 ' + info.n + '개 산업' : '(표를 불러오지 않음)') + ' · 계산: 이 웹앱(브라우저, Pyodide)' });
  H('분석 목적과 읽는 법');
  B.push({ t: 'p', x: '공급망 충격이 닥쳤을 때 어느 산업이 취약한지 진단하고(5절), 한정된 예산을 어디에 쓸지 처방하고(6절), 선택한 대응 전략이 손실을 얼마나 줄이는지 시험(7절)한 결과입니다. 금액은 백만원(1조원 = 1,000,000백만원), 계수는 원/원입니다.' });
  if (info) {
    const pass = info.checks.filter(c => c.status === '통과').length;
    B.push({ t: 'p', x: '표 검증: 거래표에서 직접 계산한 계수·역행렬을 엑셀 시트와 대조한 ' + info.checks.length + '개 항목 중 ' + pass + '개 통과, ' + info.checks.filter(c => c.status === '대조 생략').length + '개 대조 생략(시트 없음).' });
  }
  const skipped = [];
  if ($('rp-vuln').checked) {
    if (vData) {
      const w = vWeights() || [0, 0, 0], has = vData.rows.filter(r => r.has).sort((a, b) => b.score - a.score), top = has.slice(0, 10), t1 = top[0];
      H('공급망 취약성 진단 (5절)');
      B.push({ t: 'p', x: '수입 중간투입이 있는 ' + n0.format(has.length) + '개 상품을 종합 점수(가중치: ' + wText(w) + ')로 순위 매겼습니다. 종합 점수 1위는 ' + t1.n + '(점수 ' + n1.format(t1.score) + ', 수입 의존도 ' + fmtP(t1.th) + '%, 수입 증폭계수 ' + fmtC(t1.amp) +
        ' 원/원)이며 수입을 전면 차단하면 생산이 ' + fmtM(t1.loss) + ' 백만원(총산출 합계의 ' + fmtP(t1.lossPct) + '%) 줄어드는 것으로 추정됩니다. 수입 의존도 80% 이상인 상품은 ' + has.filter(r => r.th >= 80).length + '개입니다.' });
      B.push({ t: 'table', cap: '종합 점수 상위 10개 상품 — 금액은 백만원, 의존도는 %, 증폭계수는 원/원, 점수는 0~100',
        head: ['순위', '상품', '수입 중간투입', '수입 의존도(%)', '증폭계수(원/원)', '전면 차단 시 생산 감소', '종합 점수'], num: [1, 0, 1, 1, 1, 1, 1],
        rows: top.map((r, i) => [i + 1, r.n, fmtM(r.im), fmtP(r.th), fmtC(r.amp), fmtM(r.loss), n1.format(r.score)]) });
      B.push({ t: 'note', x: '전면 차단 시 생산 감소는 대체 조달이 전혀 없다는 가정의 상한 성격 추정이며, 상품끼리 비교하는 용도로 읽어야 합니다.' });
    } else skipped.push('5절 진단(실행 전)');
  }
  if ($('rp-sens').checked) {
    if (snData) {
      H('순위 안정성 (5-4)');
      B.push({ t: 'ul', items: sensLines(snData) });
      B.push({ t: 'table', cap: '상위 ' + snData.k + '위 진입률이 높은 상품 10개 — 순위는 1위가 가장 취약, 진입률은 %',
        head: ['판정', '기준 순위', '상품', '순위 중앙값', '순위 5~95% 구간', '진입률(%)'], num: [0, 1, 0, 1, 1, 1],
        rows: snData.rows.slice(0, 10).map(x => [x.judge, x.base, x.n, n1.format(x.med), x.p5 + ' ~ ' + x.p95, n1.format(x.rate)]) });
      if (!$('sn-stale').hidden) B.push({ t: 'note', x: '주의: 점검 후 5-1의 가중치가 바뀌었습니다. 위 결과는 점검 당시 가중치(' + wText(snData.w) + ') 기준입니다.' });
    } else skipped.push('5-4 순위 안정성(실행 전)');
  }
  const sel = selectedScns();
  if ($('rp-scn').checked) {
    if (sel.length) {
      H('시나리오 분석 결과 (3·4·6·7·8절)');
      sel.forEach((s, i) => {
        B.push({ t: 'h', l: 3, x: (n) + '-' + (i + 1) + '. ' + s.title });
        B.push({ t: 'p', x: KIND_LABEL[s.kind] + ' · ' + s.levelLabel + ' 표 · 저장 ' + fmtTime(s.savedAt) });
        if (s.lines.length) B.push({ t: 'ul', items: s.lines });
        B.push({ t: 'table', cap: '핵심 결과 (금액은 백만원)', head: ['지표', '값', '단위'], num: [0, 1, 0], rows: s.metrics.map(m => [m.label, fmtMetric(m), m.u || '']) });
        if (s.notes.length) B.push({ t: 'ul', items: s.notes });
      });
      const kinds = new Set(sel.map(s => s.kind));
      if (sel.length >= 2 && kinds.size === 1) {
        const keys = []; for (const s of sel) for (const m of s.metrics) if (!keys.some(k => k.k === m.k)) keys.push({ k: m.k, label: m.label, u: m.u });
        B.push({ t: 'h', l: 3, x: n + '-' + (sel.length + 1) + '. 시나리오 비교' });
        B.push({ t: 'table', cap: KIND_LABEL[sel[0].kind] + ' 비교 (첫 번째 열이 기준)', head: ['지표', ...sel.map((s, i) => (i === 0 ? '기준 · ' : '') + s.title)], num: [0, ...sel.map(() => 1)],
          rows: keys.map(k => {
            const v0 = (sel[0].metrics.find(m => m.k === k.k) || {}).v;
            return [k.label + (k.u ? ' (' + k.u + ')' : ''), ...sel.map((s, i) => {
              const m = s.metrics.find(x => x.k === k.k);
              if (!m) return '–';
              let t = fmtMetric(m);
              if (i > 0 && m.v != null && v0 != null) { const d = m.v - v0; t += ' [' + (m.u === '%' ? signed(d, fmtP) + '%p' : (v0 !== 0 ? signed(d / Math.abs(v0) * 100, n1.format.bind(n1)) + '%' : '–')) + ']'; }
              return t;
            })];
          }) });
      } else if (sel.length >= 2) B.push({ t: 'note', x: '선택한 시나리오의 유형이 달라 비교표는 만들지 않았습니다.' });
    } else skipped.push('보관함 시나리오(선택 없음)');
  }
  const memo = $('rp-memo').value.trim();
  H('해석과 결론 (작성자)');
  if (memo) memo.split(/\n{2,}/).forEach(p => B.push({ t: 'p', x: p.replace(/\n/g, ' ').trim() }));
  else B.push({ t: 'note', x: '작성자의 해석이 입력되지 않았습니다. 위 표와 자동 해석을 근거로 직접 결론을 써 넣으세요.' });
  if ($('rp-unit').checked) {
    H('가정과 한계');
    B.push({ t: 'ul', items: ASSUMPTIONS });
    B.push({ t: 'table', cap: '사용한 단위', head: ['대상', '단위'], num: [0, 0], rows: UNIT_ROWS });
  }
  if (skipped.length) B.push({ t: 'note', x: '포함하지 못한 항목: ' + skipped.join(', ') + '.' });
  return B;
}

const mdCell = x => String(x == null ? '' : x).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
function toMarkdown(B) {
  return B.map(b => {
    if (b.t === 'h') return '#'.repeat(b.l) + ' ' + b.x + '\n';
    if (b.t === 'p') return b.x + '\n';
    if (b.t === 'note') return '> ' + b.x + '\n';
    if (b.t === 'ul') return b.items.map(x => '- ' + mdCell(x)).join('\n') + '\n';
    return (b.cap ? '**' + b.cap + '**\n\n' : '') + '| ' + b.head.map(mdCell).join(' | ') + ' |\n| ' + b.head.map((_, i) => (b.num && b.num[i] ? '---:' : '---')).join(' | ') + ' |\n' +
      b.rows.map(r => '| ' + r.map(mdCell).join(' | ') + ' |').join('\n') + '\n';
  }).join('\n');
}
function renderReport(B) {
  const box = $('rp-view');
  box.replaceChildren(...B.map(b => {
    if (b.t === 'h') return el('h' + (b.l + 2 > 5 ? 5 : b.l + 2), b.x);
    if (b.t === 'p') return el('p', b.x);
    if (b.t === 'note') return el('p', b.x, 'note');
    if (b.t === 'ul') { const u = el('ul'); u.append(...b.items.map(x => el('li', x))); return u; }
    const sc = el('div', null, 'scroll rp-scroll'), t = el('table');
    if (b.cap) t.append(el('caption', b.cap));
    const hr = el('tr'); b.head.forEach((h, i) => { const th = el('th', h, b.num && b.num[i] ? 'num' : ''); th.scope = 'col'; hr.append(th); });
    const hd = el('thead'); hd.append(hr);
    const tb = el('tbody');
    b.rows.forEach(r => { const tr = el('tr'); r.forEach((c, i) => tr.append(el('td', String(c), b.num && b.num[i] ? 'num' : ''))); tb.append(tr); });
    t.append(hd, tb); sc.append(t); return sc;
  }));
  box.hidden = false; $('rp-actions').hidden = false;
}
$('rp-build').onclick = () => {
  lastReport = buildReport();
  renderReport(lastReport);
  $('rp-msg').textContent = '리포트를 만들었습니다(아래 미리보기). 내용을 확인한 뒤 내려받으세요.';
  $('rp-view').scrollIntoView({ block: 'start' });
};
$('rp-md').onclick = () => {
  if (!lastReport) return;
  const url = URL.createObjectURL(new Blob(['﻿' + toMarkdown(lastReport)], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = 'io-webapp-report.md'; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
$('rp-copy').onclick = async () => {
  if (!lastReport) return;
  const text = toMarkdown(lastReport);
  try { await navigator.clipboard.writeText(text); $('rp-msg').textContent = 'Markdown을 복사했습니다.'; }
  catch (e) {
    const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.append(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
    ta.remove();
    $('rp-msg').textContent = ok ? 'Markdown을 복사했습니다.' : '복사하지 못했습니다. \'.md 내려받기\'를 쓰세요.';
  }
};
$('rp-print').onclick = () => {
  if (!lastReport) return;
  document.body.classList.add('printing-report');
  const off = () => { document.body.classList.remove('printing-report'); window.removeEventListener('afterprint', off); };
  window.addEventListener('afterprint', off);
  window.print();
  setTimeout(off, 1500);
};

/* ---------------------------------------------------------------- 시작 */
vault = readVault();
renderVault();
checkHash();
