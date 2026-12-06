'use strict';
/* 화면 틀 동작 — 표지 넘기기 · 왼쪽 절 메뉴(현재 절 표시) · 상단 바(산업 검색, 분석 수준 전환) · 모바일 서랍
   분석 계산과는 무관하며 app.js·features.js 뒤에 로드한다. app.js의 전역($)만 읽고, 분석 상태는 화면(DOM)에서 읽는다.
   이 파일이 없어도 분석 기능은 그대로 동작한다(표지가 가려지지 않도록 index.html의 noscript 규칙이 있다). */

(function () {
  const $id = id => document.getElementById(id);
  const qsa = (sel, root) => [...(root || document).querySelectorAll(sel)];
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const narrowMQ = window.matchMedia('(max-width: 960px)');

  const cover = $id('cover'), shell = $id('shell'), sidebar = $id('sidebar'), topbar = document.querySelector('.topbar');
  const root = document.documentElement, body = document.body;

  /* ---------------------------------------------------------------- 표지의 격자 그림 */
  // 투입산출표(산업×산업 거래표)의 모양을 본뜬 장식 그림. 값은 고정 난수로 만든 예시이며 실제 자료가 아니다.
  (function drawMatrix() {
    const svg = $id('matrix-svg');
    if (!svg) return;
    const NS = 'http://www.w3.org/2000/svg', N = 12, S = 28, G = 4, M = 10;
    let a = 2023;
    const rnd = () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    const rowHub = [0, 0, .15, .55, 0, .1, 0, .2, .5, 0, .1, 0];   // 여러 산업에 투입물을 파는 산업(소재·에너지·서비스)
    const colHub = [0, .1, .45, 0, .1, .4, 0, 0, .15, .35, 0, .05]; // 투입물을 많이 사 가는 산업(제조업)
    const COLORS = ['#F2E8D0', '#CFE1E2', '#9CC3C8', '#4F8A94', '#341F1A'];
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      let v = Math.pow(rnd(), 2.2) * .5 + rowHub[i] * .5 + colHub[j] * .45 + (i === j ? .42 : 0);
      const lv = v < .14 ? 0 : v < .3 ? 1 : v < .5 ? 2 : v < .7 ? 3 : 4;
      const r = document.createElementNS(NS, 'rect');
      r.setAttribute('class', 'cell');
      r.setAttribute('x', M + j * (S + G)); r.setAttribute('y', M + i * (S + G));
      r.setAttribute('width', S); r.setAttribute('height', S); r.setAttribute('rx', 5);
      r.setAttribute('fill', COLORS[lv]);
      r.style.setProperty('--d', (0.25 + (i + j) * 0.045).toFixed(3) + 's');
      svg.append(r);
    }
  })();

  /* ---------------------------------------------------------------- 표지 넘기기 */
  let coverOpen = false, coverTimer = 0;
  const startBtn = $id('cover-start');

  function finishLeaving() { cover.hidden = true; }
  function closeCover(focusMain) {
    if (!coverOpen) return;
    coverOpen = false;
    cover.classList.add('leaving');
    body.classList.remove('cover-open');
    shell.inert = false;
    window.scrollTo(0, 0);
    clearTimeout(coverTimer);
    coverTimer = setTimeout(finishLeaving, reduce ? 0 : 850);
    if (focusMain !== false) $id('main').focus({ preventScroll: true });
    spy();
  }
  function openCover() {
    if (coverOpen) return;
    coverOpen = true;
    clearTimeout(coverTimer);
    closeDrawer();
    cover.hidden = false;
    void cover.offsetWidth;                  // 숨김 해제 직후 위치를 확정해야 내려오는 전환이 보인다
    cover.classList.remove('leaving');
    cover.scrollTop = 0;
    body.classList.add('cover-open');
    shell.inert = true;
    startBtn.focus({ preventScroll: true });
  }
  const canSwipe = () => cover.scrollHeight - cover.clientHeight < 2 || cover.scrollTop + cover.clientHeight >= cover.scrollHeight - 2;
  startBtn.addEventListener('click', () => closeCover());
  cover.addEventListener('wheel', e => { if (coverOpen && e.deltaY > 8 && canSwipe()) closeCover(); }, { passive: true });
  let touchY = null;
  cover.addEventListener('touchstart', e => { touchY = e.touches[0].clientY; }, { passive: true });
  cover.addEventListener('touchend', e => {
    if (touchY != null && coverOpen && touchY - e.changedTouches[0].clientY > 50 && canSwipe()) closeCover();
    touchY = null;
  }, { passive: true });
  document.addEventListener('keydown', e => {
    if (!coverOpen) return;
    const t = e.target, onButton = t && t.tagName === 'BUTTON' && t !== startBtn;
    if (!onButton && (e.key === 'ArrowDown' || e.key === 'PageDown' || (e.key === 'Enter' && t !== startBtn))) { e.preventDefault(); closeCover(); }
  });
  for (const id of ['to-cover-side']) $id(id).addEventListener('click', openCover);

  // 처음 열 때: 주소에 #절이 있으면(바로가기·새로고침) 표지를 건너뛴다
  if (root.classList.contains('skip-cover')) { cover.hidden = true; cover.classList.add('leaving'); }
  else { coverOpen = true; body.classList.add('cover-open'); shell.inert = true; startBtn.focus({ preventScroll: true }); }

  /* ---------------------------------------------------------------- 절 메뉴: 현재 절 표시 */
  const secs = qsa('main > section');
  const links = qsa('.side-nav a[data-sec]');
  const tbTitle = $id('tb-title'), tbSub = $id('tb-sub');
  let current = null, lockUntil = 0, lockTimer = 0;

  function setCurrent(id) {
    if (id === current) return;
    current = id;
    for (const a of links) {
      const on = a.dataset.sec === id;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current');
    }
    const s = $id(id);
    if (s) { tbTitle.textContent = s.dataset.nav || ''; tbSub.textContent = s.dataset.sub || ''; }
    const a = links.find(x => x.dataset.sec === id);
    if (a && sidebar.scrollHeight > sidebar.clientHeight) a.scrollIntoView({ block: 'nearest' });
  }
  function spy() {
    if (Date.now() < lockUntil) return;
    const line = topbar.getBoundingClientRect().bottom + 24;
    let cur = secs[0];
    for (const s of secs) if (s.getBoundingClientRect().top <= line) cur = s;
    if (window.innerHeight + window.scrollY >= root.scrollHeight - 4) cur = secs[secs.length - 1];
    setCurrent(cur.id);
  }
  let ticking = false;
  window.addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(() => { ticking = false; spy(); }); } }, { passive: true });
  function measure() { root.style.setProperty('--sm', Math.ceil(topbar.getBoundingClientRect().height + 16) + 'px'); }
  window.addEventListener('resize', () => { measure(); spy(); });

  for (const a of links) a.addEventListener('click', () => {
    setCurrent(a.dataset.sec);
    lockUntil = Date.now() + 900;           // 이동하는 동안 중간에 지나치는 절이 깜빡이지 않게 잠시 고정
    clearTimeout(lockTimer);
    lockTimer = setTimeout(() => { lockUntil = 0; spy(); }, 950);
    closeDrawer();
  });

  /* ---------------------------------------------------------------- 모바일 서랍 */
  const menuBtn = $id('menu-btn');
  function syncDrawer() {
    const open = body.classList.contains('drawer-open');
    sidebar.inert = narrowMQ.matches && !open;
    menuBtn.setAttribute('aria-expanded', String(open));
  }
  function openDrawer() { body.classList.add('drawer-open'); syncDrawer(); const a = links.find(x => x.classList.contains('active')) || links[0]; if (a) a.focus({ preventScroll: true }); }
  function closeDrawer() { if (!body.classList.contains('drawer-open')) return; body.classList.remove('drawer-open'); syncDrawer(); }
  menuBtn.addEventListener('click', () => (body.classList.contains('drawer-open') ? closeDrawer() : openDrawer()));
  $id('scrim').addEventListener('click', () => { closeDrawer(); menuBtn.focus({ preventScroll: true }); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && body.classList.contains('drawer-open')) { closeDrawer(); menuBtn.focus({ preventScroll: true }); } });
  narrowMQ.addEventListener('change', () => { if (!narrowMQ.matches) body.classList.remove('drawer-open'); syncDrawer(); });

  /* ---------------------------------------------------------------- 분석 수준 전환(상단 바·서랍 안) */
  const segBtns = qsa('.seg button[data-level]');
  const card = key => document.querySelector('.level[data-level="' + key + '"]');
  const LABEL = { basic: '기본부문', small: '소분류', mid: '중분류', large: '대분류' };

  function syncLevels() {
    let loadedCount = 0, activeKey = null;
    for (const k of Object.keys(LABEL)) {
      const c = card(k);
      if (!c) continue;
      if (c.classList.contains('loaded')) loadedCount++;
      if (c.classList.contains('active')) activeKey = k;
    }
    for (const b of segBtns) {
      const c = card(b.dataset.level);
      if (!c) continue;
      const loaded = c.classList.contains('loaded'), on = c.classList.contains('active');
      b.classList.toggle('loaded', loaded);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
      b.title = on ? LABEL[b.dataset.level] + ' 표로 분석 중' : loaded ? LABEL[b.dataset.level] + ' 표로 전환' : LABEL[b.dataset.level] + ' 표는 아직 불러오지 않았습니다. 누르면 0절의 불러오기 카드로 이동합니다';
      const load = c.querySelector('[data-load]');
      b.disabled = !!(load && load.disabled);
    }
    // 왼쪽 메뉴 아래 상태 카드
    const side = $id('side-status');
    side.classList.toggle('on', !!activeKey);
    $id('side-avatar').textContent = loadedCount + '/4';
    const badge = activeKey ? (card(activeKey).querySelector('[data-badge]').textContent.match(/(\d[\d,]*)\s*개/) || [])[1] : null;
    $id('side-title').textContent = activeKey ? LABEL[activeKey] : '자료 없음';
    $id('side-sub').textContent = activeKey ? (badge ? badge + '개 산업 · ' : '') + '단위 백만원' : '0절에서 표를 불러오세요';
    // 산업 검색 칸은 자료가 있을 때만 쓸 수 있다
    const gs = $id('g-search'), ready = !$id('sector-q').disabled;
    gs.disabled = !ready;
    gs.parentElement.title = ready ? '' : '투입산출표를 불러오면 사용할 수 있습니다';
    markDone('load', loadedCount > 0);
  }
  for (const b of segBtns) b.addEventListener('click', () => {
    const key = b.dataset.level, c = card(key);
    if (!c) return;
    if (c.classList.contains('loaded')) {
      if (!c.classList.contains('active')) c.querySelector('[data-use]').click();
    } else {
      const sec = $id('load');
      sec.scrollIntoView();
      setCurrent('load');
      const lb = c.querySelector('[data-load]');
      c.classList.remove('ping'); void c.offsetWidth; c.classList.add('ping');
      c.addEventListener('animationend', () => c.classList.remove('ping'), { once: true });
      if (lb && !lb.disabled) lb.focus({ preventScroll: true });
    }
    closeDrawer();
  });

  /* ---------------------------------------------------------------- 산업 검색 → 1절 산업 목록 */
  const gs = $id('g-search');
  gs.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const sq = $id('sector-q');
    if (sq.disabled) return;
    sq.value = gs.value.trim();
    sq.dispatchEvent(new Event('input', { bubbles: true }));
    lockUntil = Date.now() + 900; clearTimeout(lockTimer); lockTimer = setTimeout(() => { lockUntil = 0; spy(); }, 950);
    sq.scrollIntoView();
    setCurrent('finder');
  });
  document.addEventListener('keydown', e => {
    if (e.key !== '/' || coverOpen || gs.disabled || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target, tag = t && t.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
    e.preventDefault(); gs.focus();
  });

  /* ---------------------------------------------------------------- 결과가 나온 절에 '완료' 표시 */
  const doneLink = id => links.find(a => a.dataset.sec === id);
  function markDone(id, on) { const a = doneLink(id); if (a) a.classList.toggle('done', !!on); }
  const RESULTS = { demand: 'd-results', supply: 's-results', vuln: 'v-results', alloc: 'a-results', lab: 'lab-results', tech: 't-results' };
  for (const [sec, rid] of Object.entries(RESULTS)) {
    const r = $id(rid);
    if (!r) continue;
    const sync = () => markDone(sec, !r.hidden);
    new MutationObserver(sync).observe(r, { attributes: true, attributeFilter: ['hidden'] });
    sync();
  }
  // 9절(보관함·리포트): 저장한 시나리오가 한 개 이상이면 '완료' 표시
  const vtList = $id('vt-list');
  if (vtList) {
    const sync = () => markDone('vault', !!vtList.querySelector('input[type=checkbox]'));
    new MutationObserver(sync).observe(vtList, { childList: true });
    sync();
  }

  /* ---------------------------------------------------------------- 시작 */
  new MutationObserver(syncLevels).observe($id('levels'), { subtree: true, attributes: true, childList: true, characterData: true });
  new MutationObserver(syncLevels).observe($id('sector-q'), { attributes: true, attributeFilter: ['disabled'] });
  measure(); syncLevels(); syncDrawer(); setCurrent('load'); spy();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { measure(); spy(); });
  // 표지·서랍을 건너뛰고 열었을 때를 위해 한 번 더 맞춘다
  window.addEventListener('load', () => { measure(); spy(); });
})();
