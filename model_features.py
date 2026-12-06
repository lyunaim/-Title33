"""추가 분석 모듈: 공급망 취약성 진단(+순위 안정성), 예산 배분 최적화, 대응 전략 실험실 (브라우저의 Pyodide에서 실행)

이 파일은 model.py 바로 뒤에 같은 이름공간에서 실행된다(worker.js 참고).
그래서 model.py의 _ds, np, json, emit 등을 import 없이 그대로 쓴다.

단위: 금액 백만원(2023년 경상가격, 생산자가격) / 증폭계수·유발계수 무차원(원/원) / 점수 0~100(상대 순위 지수)
"""


# ---------------------------------------------------------------- 5. 공급망 취약성 진단
def _pct_rank(v, mask):
    """mask가 True인 항목끼리의 백분위 순위(0~1). 값이 클수록 1에 가깝다."""
    out = np.zeros(len(v))
    idx = np.where(mask)[0]
    if len(idx) == 1:
        out[idx] = 1.0
    elif len(idx) > 1:
        order = np.argsort(v[idx], kind='stable')
        ranks = np.empty(len(idx))
        ranks[order] = np.arange(len(idx))
        out[idx] = ranks / (len(idx) - 1)
    return out


def vulnerability():
    """산업(상품)별 공급망 취약성 지표를 계산한다. 결과는 데이터셋마다 한 번만 계산해 보관한다."""
    ds = _ds()
    if 'vuln' not in ds:
        ds['vuln'] = _vulnerability(ds)
    return emit(ds['vuln'])


def _vulnerability(ds):
    n, X, L, B, Ad, Zm = ds['n'], ds['X'], ds['L'], ds['B'], ds['Ad'], ds['Zm']
    Zd = Ad * X[None, :]                              # 국산 중간거래(백만원): 계수 × 총산출
    G = np.linalg.solve(np.eye(n) - B, np.eye(n))     # Ghosh(공급측) 역행렬
    g = G.sum(1)                                      # 행합: 한 부문의 공급이 줄 때 전 산업에 번지는 총량의 인자
    Gd, Ld = np.diag(G), np.diag(L)
    use_m = Zm.sum(1)                                 # 수입 상품 i의 중간투입 사용액(백만원)
    use_d = Zd.sum(1)                                 # 국산 상품 i의 중간투입 사용액(백만원)
    den = use_m + use_d
    theta = np.divide(use_m, den, out=np.zeros(n), where=den > 0) * 100.0       # 중간투입 수입 의존도(%)
    # 수입 상품 i의 사용량을 1원 줄이면(사용 부문별 비중대로) 전 산업 생산이 몇 원 줄어드는가 = (Zm[i,:]·g) / 사용액
    amp = np.divide(Zm @ g, use_m, out=np.zeros(n), where=use_m > 0)
    loss = use_m * amp                                # 수입 중간투입을 전부 막았을 때 생산 감소(백만원, 상한 성격)
    pos = X > 0
    colL = L.sum(0)
    up_amp = np.where(pos & (Ld > 0), (colL - Ld) / np.where(Ld > 0, Ld, 1), 0.0)       # 상류 증폭(원/원)
    down_amp = np.where(pos & (Gd > 0), (g - Gd) / np.where(Gd > 0, Gd, 1), 0.0)        # 하류 증폭(원/원)
    has = use_m > 0
    p_loss, p_theta, p_amp = _pct_rank(loss, has), _pct_rank(theta, has), _pct_rank(amp, has)
    tot = float(X.sum())
    odd = B.sum(1) > 1.0 + 1e-9                       # 최종수요가 음수(재고 감소 등)여서 배분계수가 비정상인 행
    prof = ds['profile']
    rows = []
    for i in range(n):
        rows.append(dict(
            c=ds['codes'][i], n=ds['names'][i], x=X[i], im=use_m[i], dm=use_d[i], th=theta[i], amp=amp[i],
            loss=loss[i], lossPct=loss[i] / tot * 100.0, pL=p_loss[i], pT=p_theta[i], pA=p_amp[i],
            infl=prof[i]['infl'], sens=prof[i]['sens'], upAmp=up_amp[i], downAmp=down_amp[i],
            has=bool(has[i]), zero=bool(not pos[i]), odd=bool(odd[i])))
    return dict(rows=rows, totalX=tot)


# ---------------------------------------------------------------- 6. 예산 배분 최적화
# 목적: 키 → (화면 이름, 효과 이름, 부가가치 항목 이름에 들어 있는 글자 또는 None)
# '수입 유발 최소'는 따로 두지 않는다: 최종수요 1원 = 부가가치 유발 + 수입 유발(항등식)이라
# 부가가치 유발 최대화와 같은 문제이기 때문이다.
OBJECTIVES = {
    'va': ('부가가치 유발 최대', '부가가치 유발', None),
    'prod': ('생산 유발 최대', '생산 유발', None),
    'comp': ('피용자보수(노동소득) 유발 최대', '피용자보수 유발', '피용자보수'),
    'op': ('영업잉여(기업소득) 유발 최대', '영업잉여 유발', '영업잉여'),
}


def allocate(payload):
    """예산 B를 산업별 최종수요 증가로 나눠 쓸 때 목적을 최적화한다.

    max c·f   s.t.  Σf = B,  0 ≤ f_s ≤ 상한_s
      c_s = 산업 s의 최종수요 1원당 효과(유발계수의 열합). 단일 합계 제약과 상한 제약뿐이므로
      효과가 큰 산업부터 상한까지 채우는 그리디가 선형계획의 최적해와 같다.
    비교 기준: 같은 예산을 상한에 비례해(현재 최종수요 비중대로) 고르게 나눈 경우.
    """
    ds = _ds()
    p = json.loads(payload)
    budget, obj, cap_pct = float(p['budget']), p['objective'], float(p['capPct'])
    cap_base = p.get('capBase', 'total')
    kappa = _kappa(p.get('kappa'))                 # None이면 기존(Type-I), 숫자면 가계 소비 환류를 포함(Type-II)
    cl = _need_closure(ds, kappa) if kappa is not None else None
    exclude = set(p.get('exclude') or [])
    group = p.get('group') or None                 # 산업군 id(기본부문 표에서만): 이 산업군 안에서만 예산을 배분한다
    allow = _group_codes(ds, group) if group else None
    unknown = [c for c in exclude if c not in ds['idx']]
    if unknown:
        raise ValueError('제외 목록에 없는 산업 코드가 있습니다: ' + ', '.join(unknown[:3]))
    if not (np.isfinite(budget) and budget > 0):
        raise ValueError('예산은 0보다 큰 숫자여야 합니다.')
    if not (np.isfinite(cap_pct) and cap_pct > 0):
        raise ValueError('상한 비율은 0보다 큰 숫자여야 합니다.')
    if obj not in OBJECTIVES:
        raise ValueError('알 수 없는 목적입니다.')
    n, X, L = ds['n'], ds['X'], ds['L']
    def part(word):
        return next((k for k, nm in enumerate(ds['va_names']) if word in nm), None)

    comp_i, op_i = part('피용자보수'), part('영업잉여')
    need = OBJECTIVES[obj][2]
    if need is not None and part(need) is None:
        raise ValueError('이 표에는 \'%s\' 항목이 없어 이 목적을 쓸 수 없습니다.' % need)

    def eff(e):
        # 효과 벡터 e(산업별 1원당 효과)에 대한 최종수요 1원당 유발계수. 환류가 있으면 e·x_II = e·L·f + (e·g)·C 로 계산한다.
        base_c = e @ L
        if cl is None:
            return base_c
        return base_c + float(e @ cl['g']) * kappa / (1.0 - kappa * cl['psi']) * cl['h']

    coef = {'prod': (L.sum(0) if cl is None else eff(np.ones(n))), 'va': eff(ds['v'])}   # 환류가 없을 때는 기존과 같은 계산 순서를 써서 결과가 비트 단위로 같다                       # 최종수요 1원당 효과(원/원)
    if comp_i is not None:
        coef['comp'] = eff(ds['vp'][comp_i])
    if op_i is not None:
        coef['op'] = eff(ds['vp'][op_i])
    c = coef[obj]

    if cap_base == 'total':
        base, base_name = ds['fd'], '최종수요계 (국내 최종수요 합계)'
    else:
        if cap_base not in ds['comps']:
            raise ValueError('알 수 없는 상한 기준 항목입니다.')
        k = ds['comps'].index(cap_base)
        base, base_name = ds['F'][:, k], ds['comp_names'][k]
    keep = np.array([ds['codes'][i] not in exclude and (allow is None or ds['codes'][i] in allow) for i in range(n)])
    cap = np.where((X > 0) & (base > 0) & keep, base * cap_pct / 100.0, 0.0)    # 산업별 증가 상한(백만원)
    total_cap = float(cap.sum())
    if budget > total_cap * (1 + 1e-12):
        raise ValueError('예산(%s 백만원)이 상한 합계(%s 백만원)보다 큽니다. 상한 비율을 높이거나 예산을 줄이세요.' % (
            format(budget, ',.0f'), format(total_cap, ',.0f')))

    elig = np.where(cap > 0)[0]
    order = elig[np.argsort(-c[elig], kind='stable')]                           # 효과가 큰 산업부터
    f = np.zeros(n)
    left = budget
    for i in order:
        take = min(cap[i], left)
        f[i] = take
        left -= take
        if left <= 1e-9:
            break

    def outcome(vec):
        x = L @ vec
        if cl is not None:
            x = x + cl['g'] * _induced(cl, kappa, vec)
        return dict(prod=float(x.sum()), imp=float(ds['am_sum'] @ x), va=float(ds['v'] @ x),
                    comp=(float(ds['vp'][comp_i] @ x) if comp_i is not None else None),
                    op=(float(ds['vp'][op_i] @ x) if op_i is not None else None)), x

    opt, x_opt = outcome(f)
    f0 = cap * (budget / total_cap)                                             # 비교 기준: 상한에 비례 배분
    base_out, _ = outcome(f0)

    # 예산 규모별 효과 곡선. 최적: 구간별 선형 보간(효과 큰 산업부터 채움), 기준: 비례 직선
    cum_u = np.concatenate([[0.0], np.cumsum(cap[order])])
    cum_o = np.concatenate([[0.0], np.cumsum(cap[order] * c[order])])
    bs = np.linspace(0, budget, 41)
    curve = [dict(b=float(b), opt=float(np.interp(b, cum_u, cum_o)), base=float(b / total_cap * cum_o[-1])) for b in bs]

    used = np.where(f > 0)[0]
    used = used[np.argsort(-c[used], kind='stable')]
    rows = [dict(rank=r + 1, c=ds['codes'][i], n=ds['names'][i], f=f[i], share=f[i] / budget * 100.0, coef=float(c[i]),
                 fill=f[i] / cap[i] * 100.0, base=float(base[i]), dx=float(x_opt[i]),
                 dxPct=float(x_opt[i] / X[i] * 100.0) if X[i] > 0 else None) for r, i in enumerate(used)]
    warn = []
    big = [r for r in rows if r['dxPct'] is not None and r['dxPct'] > 10.0]
    if big:
        warn.append('생산이 기준 총산출의 10%% 넘게 늘어나는 산업이 %d개입니다(예: %s). 설비 용량 제약을 무시한 결과이므로 상한 비율을 낮춰 보세요.' % (
            len(big), ', '.join(r['n'] for r in big[:3])))
    top3 = sum(r['share'] for r in rows[:3])
    if len(rows) >= 3 and top3 > 50.0:
        warn.append('상위 3개 산업에 예산의 %.0f%%가 몰렸습니다. 현실의 정책은 형평성·용량 같은 다른 제약을 함께 고려해야 합니다.' % top3)
    return emit(dict(
        budget=budget, objective=obj, label=OBJECTIVES[obj][0], effectName=OBJECTIVES[obj][1],
        capBase=base_name, capPct=cap_pct, totalCap=total_cap, nEligible=int(len(elig)), nUsed=int(len(used)),
        nExcluded=len(exclude), group=group, groupLabel=(next(g['label'] for g in JOB_GROUPS if g['id'] == group) if group else None),
        opt=opt, base=base_out, curve=curve, rows=rows, warnings=warn,
        marginal=(float(c[used[-1]]) if len(used) else None),
        kappa=kappa, induced=(float(_induced(cl, kappa, f)) if cl is not None else None)))


# ---------------------------------------------------------------- 5-4. 취약성 종합 점수의 순위 안정성(가중치 민감도)
def vuln_sensitivity(payload):
    """종합 점수의 가중치를 여러 번 바꿔 뽑아 보며 산업(상품)별 순위가 얼마나 흔들리는지 센다.

    종합 점수 = 100 × (w1·손실순위 + w2·의존도순위 + w3·증폭순위) (5절과 같은 정의, 각 순위는 0~1 백분위).
    mode='random': 가중치를 (w1,w2,w3 ≥ 0, 합 1)인 모든 조합에서 고르게(디리클레(1,1,1)) 뽑는다.
    mode='near'  : 현재 가중치 w에 각 성분마다 −δ~+δ(균등)를 더하고 0 미만은 0으로 자른 뒤 합을 1로 맞춘다.
    순위는 수입 중간투입이 있는 상품끼리의 순위이며 1위가 가장 취약하다.
    """
    ds = _ds()
    if 'vuln' not in ds:
        ds['vuln'] = _vulnerability(ds)
    p = json.loads(payload)
    w0 = np.array([float(x) for x in p['w']], dtype=float)
    if w0.shape != (3,) or not np.isfinite(w0).all() or (w0 < 0).any() or w0.sum() <= 0:
        raise ValueError('가중치는 0 이상이고 합이 0보다 커야 합니다.')
    w0 = w0 / w0.sum()
    trials, K = int(p.get('trials', 2000)), int(p.get('k', 10))
    mode, delta, seed = p.get('mode', 'near'), float(p.get('delta', 0.15)), int(p.get('seed', 2023))
    if not (100 <= trials <= 20000):
        raise ValueError('시행 횟수는 100~20,000회여야 합니다.')
    if mode not in ('near', 'random'):
        raise ValueError('알 수 없는 변동 방식입니다.')
    if mode == 'near' and not (0 < delta <= 0.5):
        raise ValueError('변동 폭은 0보다 크고 50%p 이하여야 합니다.')
    if seed < 0:
        raise ValueError('시드는 0 이상의 정수여야 합니다.')
    rows = ds['vuln']['rows']
    idx = [i for i, r in enumerate(rows) if r['has']]
    m = len(idx)
    if m < 2:
        raise ValueError('수입 중간투입이 있는 상품이 2개 미만이어서 순위 안정성을 볼 수 없습니다.')
    K = max(1, min(K, m))
    P = np.array([[rows[i]['pL'], rows[i]['pT'], rows[i]['pA']] for i in idx])        # m×3 (0~1 백분위)

    rng = np.random.default_rng(seed)
    if mode == 'random':
        W = rng.dirichlet([1.0, 1.0, 1.0], size=trials)
    else:
        W = np.clip(w0[None, :] + rng.uniform(-delta, delta, size=(trials, 3)), 0.0, None)
        s = W.sum(1)
        W[s <= 0] = w0
        W = W / W.sum(1, keepdims=True)

    def ranks_of(score):                      # 1위 = 점수가 가장 큰 상품 (동점은 앞선 번호 우선)
        order = np.argsort(-score, axis=-1, kind='stable')
        rk = np.empty_like(order)
        np.put_along_axis(rk, order, np.broadcast_to(np.arange(1, m + 1), order.shape), axis=-1)
        return rk

    base_score = P @ w0
    base_rank = ranks_of(base_score)
    R = ranks_of(W @ P.T)                      # trials×m
    in_top = R <= K
    rate = in_top.mean(0) * 100.0
    base_top = base_rank <= K
    overlap = (in_top & base_top[None, :]).sum(1)                           # 시행마다 기준 상위 K가 얼마나 남는가
    d2 = ((R - base_rank[None, :]) ** 2).sum(1)
    rho = 1.0 - 6.0 * d2 / (m * (m * m - 1.0))                                # 기준 순위와의 스피어만 순위상관
    p5 = np.percentile(R, 5, axis=0, method='lower')
    p95 = np.percentile(R, 95, axis=0, method='higher')
    med = np.median(R, axis=0)
    single = [ranks_of(P[:, k]) for k in range(3)]                           # 한 지표만 쓸 때의 순위(손실·의존도·증폭)

    def judge(r):
        return '강건' if r >= 90 else ('대체로 상위' if r >= 50 else ('민감' if r >= 10 else '드물게 상위'))

    out = []
    for k in range(m):
        if rate[k] > 0 or base_rank[k] <= K:
            i = idx[k]
            out.append(dict(c=rows[i]['c'], n=rows[i]['n'], base=int(base_rank[k]), score=float(100 * base_score[k]),
                            med=float(med[k]), p5=int(p5[k]), p95=int(p95[k]), lo=int(R[:, k].min()), hi=int(R[:, k].max()),
                            rate=float(rate[k]), judge=judge(rate[k]), rL=int(single[0][k]), rT=int(single[1][k]), rA=int(single[2][k])))
    out.sort(key=lambda r: (-r['rate'], r['base']))
    return emit(dict(
        w=[float(x) for x in w0], k=K, trials=trials, mode=mode, delta=(delta if mode == 'near' else None), seed=seed, m=m,
        overlapMean=float(overlap.mean()), overlapMin=int(overlap.min()),
        rhoMean=float(rho.mean()), rhoMin=float(rho.min()),
        nRobust=int((rate >= 90).sum()), nEver=int((rate > 0).sum()),
        nTopStay=int(((rate >= 90) & base_top).sum()), rows=out[:120]))


# ---------------------------------------------------------------- 7. 대응 전략 실험실
# 공급 차질(하류·공급측 Ghosh 모형) 사건에 대해 '아무것도 안 할 때(무대응)'와 대응 전략의 손실을 비교한다.
#   · 대체율 r  : 부족분 중 수입 대체·증산 등 다른 경로로 메우는 몫      → 충격 크기에 (1 − r)을 곱함
#   · 비축 m개월: 재고로 버티는 개월 수                                  → 충격 크기에 (기간 − m) ÷ 기간을 곱함
#   · 보호 산업 P: 산출을 원래 수준으로 지키는 산업(부족한 투입을 외부에서 보전한다고 가정)
#         혼합 Ghosh 모형에서 P의 산출 변화를 0으로 고정(외생)한 것과 같다. 보호 산업은 손실을 입지 않고,
#         따라서 그 산업을 거쳐 하류로 번지던 연쇄도 끊긴다. 이때 외부에서 보태야 하는 투입액(보호 소요액)도 함께 계산한다.
# 대체율·비축은 충격 크기를 줄이는 효과(선형), 보호는 파급 경로를 끊는 효과라서 성격이 다르다.
LAB_MAX_STRATEGIES = 3


def _supply_system(ds, kind, S):
    """공급측 연립방정식 A·y = rhs (y: 차질 산업을 뺀 나머지 부문 N의 산출 변화). S: {부문번호: 감소액(양수, 백만원)}."""
    n, B, Zm = ds['n'], ds['B'], ds['Zm']
    if kind == 'domestic':
        E = sorted(S)
        es = set(E)
        N = [i for i in range(n) if i not in es]
        dE = -np.array([S[i] for i in E], dtype=float)
        rhs = B[np.ix_(E, N)].T @ dE
    else:
        E, N, dE = [], list(range(n)), np.zeros(0)
        dv = np.zeros(n)
        for i, s_ in S.items():
            use = Zm[i]
            dv -= s_ * use / use.sum()                 # 사용 부문별 투입 비중대로 본원적 투입이 줄어든다
        rhs = dv
    A = np.eye(len(N)) - B[np.ix_(N, N)].T
    return E, N, dE, A, rhs


def _supply_down(ds, kind, S, protect):
    """하류 산출 변화 벡터(음수 = 감소). protect: 산출을 지키는 부문 번호 목록(차질 대상이 아닌 부문).
    반환: (보호 반영 결과, 보호 전 결과, 부문별 외부 보전 투입액(음수 = 부족분을 메우는 만큼))."""
    n = ds['n']
    E, N, dE, A, rhs = _supply_system(ds, kind, S)
    pos = {i: k for k, i in enumerate(N)}
    y = np.linalg.solve(A, rhs)
    y_un = y.copy()
    need = np.zeros(n)
    P = [pos[i] for i in protect]
    if P:
        Mc = np.linalg.solve(A, np.eye(len(N))[:, P])        # M = A⁻¹ 의 P열
        try:
            c = np.linalg.solve(Mc[P, :], y[P])                # y'[P] = y[P] − M[P,P]·c = 0 이 되게 하는 보전 투입
        except np.linalg.LinAlgError:
            raise ValueError('선택한 보호 산업의 조합을 계산할 수 없습니다. 보호 산업을 줄여 보세요.')
        y = y - Mc @ c
        for k, i in enumerate(protect):
            need[i] = c[k]
    down, down_un = np.zeros(n), np.zeros(n)
    down[E] = dE
    down_un[E] = dE
    down[N] = y
    down_un[N] = y_un
    return down, down_un, need


def _lab_metrics(ds, kind, S, protect):
    X, v = ds['X'], ds['v']
    down, down_un, need = _supply_down(ds, kind, S, protect)
    tot = float(X.sum())
    prod, va = float(-down.sum()), float(-(v @ down))
    E = sorted(S) if kind == 'domestic' else []
    skip = set(E)
    order = [i for i in np.argsort(down, kind='stable') if down[i] < -1e-9 and i not in skip][:15]
    top = [dict(c=ds['codes'][i], n=ds['names'][i], loss=float(-down[i]), base=float(X[i]),
                pct=(float(-down[i] / X[i] * 100.0) if X[i] > 0 else None)) for i in order]
    shield = [dict(c=ds['codes'][i], n=ds['names'][i], before=float(-down_un[i]), need=float(abs(need[i])))
              for i in protect]
    over = [i for i in range(ds['n']) if i not in skip and X[i] > 0 and down[i] < -X[i] * (1 + 1e-9)]
    return dict(prod=prod, va=va, pct=prod / tot * 100.0, direct=(float(sum(S.values())) if kind == 'domestic' else 0.0),
                impLost=(float(sum(S.values())) if kind == 'import' else 0.0), top=top, shield=shield,
                need=float(np.abs(need).sum()), over=len(over), overNames=[ds['names'][i] for i in over[:3]])


def _protect_candidates(ds, kind, S):
    """무대응 사건에서 한 산업만 지킬 때의 효과(닫힌 형태). M = A⁻¹ 이라 하면
       y' = y − M[:,j]·y_j/M_jj  →  보호 소요 = |y_j|/M_jj,  회피 가능액 = (M의 j열합)·|y_j|/M_jj."""
    E, N, dE, A, rhs = _supply_system(ds, kind, S)
    y = np.linalg.solve(A, rhs)
    M = np.linalg.solve(A, np.eye(len(N)))
    dg, col = np.diag(M), M.sum(0)
    X = ds['X']
    odd = ds['B'].sum(1) > 1.0 + 1e-9
    ymax = max(float(np.abs(y).max()), 1e-300)
    rows, skipped = [], 0
    for k, i in enumerate(N):
        if y[k] >= -1e-9 * ymax or X[i] <= 0:
            continue
        if odd[i] or dg[k] <= 0:
            skipped += 1
            continue
        req = -y[k] / dg[k]
        rows.append(dict(c=ds['codes'][i], n=ds['names'][i], loss=float(-y[k]), pct=float(-y[k] / X[i] * 100.0),
                         need=float(req), avoid=float(col[k] * req), ratio=float(col[k])))
    if rows:
        top_need = max(r['need'] for r in rows)
        rows = [r for r in rows if r['need'] >= 1e-3 * top_need]
    rows.sort(key=lambda r: -r['avoid'])
    return rows[:150], skipped


def strategy_lab(payload):
    ds = _ds()
    p = json.loads(payload)
    kind = p.get('kind')
    if kind not in ('domestic', 'import'):
        raise ValueError('차질 유형은 국내 생산 차질 또는 수입 공급 차질이어야 합니다.')
    ratio, months = float(p['ratio']), float(p['months'])
    if not (np.isfinite(ratio) and 0 < ratio <= 100) or not (np.isfinite(months) and 1 <= months <= 12):
        raise ValueError('감소 비율은 0 초과 100 이하, 지속 기간은 1~12개월이어야 합니다.')
    codes = list(dict.fromkeys(p.get('codes') or []))
    if not codes:
        raise ValueError('차질 대상 산업(상품)을 한 개 이상 고르세요.')
    strategies = p.get('strategies') or []
    if len(strategies) > LAB_MAX_STRATEGIES:
        raise ValueError('전략은 최대 %d개까지 비교할 수 있습니다.' % LAB_MAX_STRATEGIES)
    idx, X, Zm = ds['idx'], ds['X'], ds['Zm']

    S0, tgt, warn = {}, [], []
    for c in codes:
        if c not in idx:
            raise ValueError('알 수 없는 산업 코드입니다: %s' % c)
        i = idx[c]
        if kind == 'domestic':
            base = float(X[i])
            if base <= 0:
                raise ValueError("'%s'은(는) 국내 생산이 없는 부문입니다. '수입 공급 차질' 유형을 쓰세요." % ds['names'][i])
        else:
            base = float(Zm[i].sum())
            if base <= 0:
                raise ValueError("'%s'은(는) 중간투입으로 쓰이는 수입이 없습니다." % ds['names'][i])
        S0[i] = base * ratio / 100.0 * months / 12.0
        tgt.append(dict(c=c, n=ds['names'][i], base=base, S=S0[i]))

    def scaled(sub, stock):
        f = (1.0 - sub / 100.0) * max(0.0, months - stock) / months
        return {i: s * f for i, s in S0.items()}

    base_m = _lab_metrics(ds, kind, S0, [])
    base_m.update(label='무대응')
    out_s = []
    for k, st in enumerate(strategies):
        sub, stock = float(st.get('sub') or 0), float(st.get('stock') or 0)
        name = str(st.get('name') or '전략 %s' % 'ABC'[k])[:30]
        if not (0 <= sub <= 100):
            raise ValueError("'%s': 대체율은 0~100%%여야 합니다." % name)
        if not (0 <= stock <= months):
            raise ValueError("'%s': 비축으로 버티는 기간은 0개월 이상, 차질 지속 기간(%s개월) 이하여야 합니다." % (name, format(months, 'g')))
        cost = st.get('cost')
        cost = None if cost in (None, '') else float(cost)
        if cost is not None and not (np.isfinite(cost) and cost >= 0):
            raise ValueError("'%s': 비용은 0 이상의 숫자(조원)여야 합니다." % name)
        pcodes = list(dict.fromkeys(st.get('protect') or []))
        prot = []
        for c in pcodes:
            if c not in idx:
                raise ValueError('알 수 없는 보호 산업 코드입니다: %s' % c)
            i = idx[c]
            if kind == 'domestic' and i in S0:       # 수입 차질에서는 같은 이름의 국내 산업도 보호할 수 있다
                warn.append("'%s': 차질 대상 「%s」은(는) 보호 산업으로 쓸 수 없어 뺐습니다(대체율·비축으로 다루세요)." % (name, ds['names'][i]))
            elif X[i] <= 0:
                warn.append("'%s': 「%s」은(는) 국내 생산이 없어 보호 산업에서 뺐습니다." % (name, ds['names'][i]))
            else:
                prot.append(i)
        S1 = scaled(0.0, stock)           # 비축만 반영
        S2 = scaled(sub, stock)           # 비축 + 대체 반영
        m1 = _lab_metrics(ds, kind, S1, [])
        m2 = _lab_metrics(ds, kind, S2, [])
        m3 = _lab_metrics(ds, kind, S2, prot) if prot else m2
        steps = [dict(label='무대응', prod=base_m['prod'])]
        if stock > 0:
            steps.append(dict(label='비축 %s개월' % format(stock, 'g'), prod=m1['prod']))
        if sub > 0:
            steps.append(dict(label='대체 %s%%' % format(sub, 'g'), prod=m2['prod']))
        if prot:
            steps.append(dict(label='보호 %d개' % len(prot), prod=m3['prod']))
        avoid = base_m['prod'] - m3['prod']
        cost_m = None if cost is None else cost * 1e6
        m3.update(name=name, sub=sub, stock=stock, cost=cost,
                  avoidProd=avoid, avoidVA=base_m['va'] - m3['va'],
                  avoidPct=(avoid / base_m['prod'] * 100.0 if base_m['prod'] > 0 else 0.0),
                  effNeed=(avoid / m3['need'] if m3['need'] > 0 else None),
                  effCost=(avoid / cost_m if cost_m else None), steps=steps)
        out_s.append(m3)
    if base_m['over']:
        warn.append('무대응 결과에서 하류 감소가 기준 총산출을 넘는 부문이 %d개입니다(예: %s). 공급측 모형이 감소를 과대 추정했을 가능성이 큽니다.' % (
            base_m['over'], ', '.join(base_m['overNames'])))
    cands, skipped = _protect_candidates(ds, kind, S0)
    if skipped:
        warn.append('최종수요가 음수여서 공급측 계수가 비정상인 산업 %d개는 보호 후보에서 뺐습니다.' % skipped)
    return emit(dict(kind=kind, ratio=ratio, months=months, targets=tgt, totalS=float(sum(S0.values())),
                     baseName=('연간 총산출' if kind == 'domestic' else '연간 수입 중간투입액'),
                     totalX=float(X.sum()), baseline=base_m, strategies=out_s, candidates=cands, warnings=warn))


# ---------------------------------------------------------------- 8. 비용 구조 변화 (노동 투입이 줄 때 소득은 어디로 가는가)
# 최종수요는 그대로 두고 '생산 기술(투입계수)'만 바꾼다. 선택한 산업 j의 총산출 1원당 피용자보수 w_j가 τ만큼 줄고,
# 그 절감분 c_j = τ·w_j 중 φ는 노동을 대신하는 투입(구입처 산업 b의 재화·서비스)을 사는 데 쓰고(그중 imp 몫은 수입), 나머지 (1−φ)는 영업잉여가 된다.
#   Ad'[b, j] += φ·c_j·(1−imp),  Am'[b, j] += φ·c_j·imp,  w'_j = w_j − c_j,  op'_j = op_j + (1−φ)·c_j,  v'_j = v_j − φ·c_j
# 열 합(투입계수 + 수입계수 + 부가가치율)이 그대로 1이므로 비용 중립이다(검산 항목 balance). 새 총산출은 x' = (I − Ad')⁻¹ f.
# 소비 환류(선택)는 기준 임금소득 W0에서 벗어난 몫에만 반응한다: x' = Ad'·x' + f + κ·s·(w'·x' − W0). 기준 f에 실제 소비가 이미 들어 있기 때문이다.
TECH_MAX_TARGETS = 12


def _tech_build(ds, targets, tau, phi, imp, buyer, wage_k, op_k):
    Ad2, Am2, vp2, v2 = ds['Ad'].copy(), ds['Am'].copy(), ds['vp'].copy(), ds['v'].copy()
    for j in targets:
        c = tau * vp2[wage_k, j]
        vp2[wage_k, j] -= c
        vp2[op_k, j] += (1.0 - phi) * c
        Ad2[buyer, j] += phi * c * (1.0 - imp)
        Am2[buyer, j] += phi * c * imp
        v2[j] -= phi * c
    return Ad2, Am2, vp2, v2


def _tech_eval(ds, Ad, Am, vp, v, f, kappa, wage_k, op_k, W0=None):
    """계수 묶음(Ad, Am, vp, v)과 최종수요 f에서 총산출·소득 구성을 계산한다.
    한 번의 연립방정식 풀이로 Type-I(환류 없음)과, kappa가 있으면 Type-II(가계 소비 환류 포함)를 함께 얻는다.
    f에는 기준 표의 실제 민간소비가 이미 들어 있으므로, 소비는 '기준 임금소득 W0에서 벗어난 변화분'에만 반응한다.
      C = κ·(w'·x − W0),  x = x_I + g'·C  →  C = κ·(w'·x_I − W0) / (1 − κ·ψ')
    W0를 주지 않으면 기준 상태이므로 C = 0이다."""
    n = ds['n']
    I = np.eye(n)
    w = vp[wage_k]
    am_sum = Am.sum(0)
    out = {}
    if kappa is None:
        x1 = np.linalg.solve(I - Ad, f)
        x2, C = None, 0.0
    else:
        cl = _closure(ds)
        y = np.linalg.solve(I - Ad, np.column_stack([f, cl['s']]))
        x1, g = y[:, 0], y[:, 1]
        psi = float(w @ g)
        if kappa * psi >= 0.999:
            raise ValueError('소비성향이 너무 커서 환류가 수렴하지 않습니다.')
        wi = float(w @ x1)
        C = kappa * (wi - (wi if W0 is None else W0)) / (1.0 - kappa * psi)
        x2 = x1 + g * C

    def metrics(x):
        parts = vp @ x
        return dict(output=float(x.sum()), va=float(v @ x), wage=float(parts[wage_k]), op=float(parts[op_k]),
                    parts=[float(q) for q in parts], imports=float(am_sum @ x))
    out['x1'], out['x2'], out['C'] = x1, x2, C
    out['I'] = metrics(x1)
    out['II'] = metrics(x2) if x2 is not None else None
    return out


def _tech_delta(a, b):
    """두 지표 묶음의 차이(b − a)."""
    d = {k: b[k] - a[k] for k in ('output', 'va', 'wage', 'op', 'imports')}
    d['parts'] = [q - r for q, r in zip(b['parts'], a['parts'])]
    return d


def tech_shift(payload):
    ds = _ds()
    p = json.loads(payload)
    n, idx, X, fd = ds['n'], ds['idx'], ds['X'], ds['fd']
    wage_k = next((k for k, nm in enumerate(ds['va_names']) if '피용자보수' in nm), None)
    op_k = next((k for k, nm in enumerate(ds['va_names']) if '영업잉여' in nm), None)
    if wage_k is None or op_k is None:
        raise ValueError("이 표에는 '피용자보수' 또는 '영업잉여' 항목이 없어 비용 구조 변화 분석을 할 수 없습니다.")
    try:
        tau, phi, imp = float(p['tau']) / 100.0, float(p['phi']) / 100.0, float(p.get('imp') or 0) / 100.0
    except (TypeError, ValueError, KeyError):
        raise ValueError('임금비중 감소율·대체 투입 구입 비율·수입 비중은 숫자여야 합니다.')
    if not (np.isfinite(tau) and 0 < tau <= 1):
        raise ValueError('임금비중 감소율은 0 초과 100 이하여야 합니다.')
    if not (np.isfinite(phi) and 0 <= phi <= 1) or not (np.isfinite(imp) and 0 <= imp <= 1):
        raise ValueError('대체 투입 구입 비율과 수입 비중은 0 이상 100 이하여야 합니다.')
    kappa = _kappa(p.get('kappa'))
    if kappa is not None:
        _need_closure(ds, kappa)
    codes = list(dict.fromkeys(p.get('codes') or []))
    if not codes:
        raise ValueError('노동 투입이 줄어드는 산업을 한 개 이상 고르세요.')
    if len(codes) > TECH_MAX_TARGETS:
        raise ValueError('대상 산업은 최대 %d개까지입니다.' % TECH_MAX_TARGETS)
    bc = p.get('buyer')
    if bc not in idx or any(c not in idx for c in codes):
        raise ValueError('알 수 없는 산업 코드가 있습니다.')
    b = idx[bc]
    w0 = ds['vp'][wage_k]
    warn, targets = [], []
    for c in codes:
        i = idx[c]
        if X[i] <= 0:
            warn.append("'%s'은(는) 국내 생산이 없어 대상에서 뺐습니다." % ds['names'][i])
        elif w0[i] <= 0:
            warn.append("'%s'은(는) 피용자보수가 없어 대상에서 뺐습니다." % ds['names'][i])
        else:
            targets.append(i)
    if not targets:
        raise ValueError('피용자보수가 있는 대상 산업이 없습니다.')
    if phi > 0 and imp < 1 and X[b] <= 0:
        raise ValueError("구입처 '%s'은(는) 국내 생산이 없어 국산 구입으로 둘 수 없습니다. 수입 비중을 100%%로 하거나 다른 산업을 고르세요." % ds['names'][b])
    if b in targets:
        warn.append("구입처 '%s'이(가) 대상 산업에도 들어 있습니다. 이 산업은 임금비중을 줄이면서 자기 자신의 서비스도 더 사는 것으로 계산됩니다." % ds['names'][b])

    Ad, Am, vp, v = ds['Ad'], ds['Am'], ds['vp'], ds['v']
    base = _tech_eval(ds, Ad, Am, vp, v, fd, kappa, wage_k, op_k)
    Ad2, Am2, vp2, v2 = _tech_build(ds, targets, tau, phi, imp, b, wage_k, op_k)
    scn = _tech_eval(ds, Ad2, Am2, vp2, v2, fd, kappa, wage_k, op_k, W0=base['I']['wage'])
    x0, x1 = base['x1'], scn['x1']
    w2, op0, op2 = vp2[wage_k], vp[op_k], vp2[op_k]

    # 소득 변화의 분해(Type-I): 대상 산업의 임금 절감(직접) + 대체 투입 구입이 만든 생산의 임금(산출 변화 경유)
    direct = float((w2 - w0) @ x0)
    via = float(w2 @ (x1 - x0))
    dI = _tech_delta(base['I'], scn['I'])
    decomp = dict(direct=direct, viaOutput=via, feedback=None, net=dI['wage'])
    d2 = None
    if kappa is not None:
        d2 = _tech_delta(base['II'], scn['II'])
        decomp['feedback'] = d2['wage'] - dI['wage']
        decomp['net2'] = d2['wage']

    # 산업별 변화(Type-I): 임금이 가장 크게 줄고 느는 산업
    dx = x1 - x0
    dw = w2 * x1 - w0 * x0
    dop = op2 * x1 - op0 * x0

    def row(i):
        return dict(c=ds['codes'][i], n=ds['names'][i], base=float(x0[i]), dx=float(dx[i]), wage0=float(w0[i] * x0[i]), dwage=float(dw[i]), dop=float(dop[i]),
                    target=i in targets)
    order = np.argsort(dw)
    losers = [row(i) for i in order[:8] if dw[i] < 0]
    gainers = [row(i) for i in order[::-1][:8] if dw[i] > 0]

    # 대상 산업 요약
    tg = [dict(c=ds['codes'][i], n=ds['names'][i], x=float(x0[i]), wageShare=float(w0[i] * 100), wageShare2=float(w2[i] * 100),
               saving=float(tau * w0[i] * x0[i])) for i in targets]
    wage_tot = float((w0 * x0).sum())
    target_wage = float(sum(w0[i] * x0[i] for i in targets))

    # φ·수입 비중 민감도: 절감분을 어디에 쓰느냐가 결과를 얼마나 바꾸는가
    def run(ph, im):
        A2, M2, q2, u2 = _tech_build(ds, targets, tau, ph, im, b, wage_k, op_k)
        r = _tech_eval(ds, A2, M2, q2, u2, fd, kappa, wage_k, op_k, W0=base['I']['wage'])
        di = _tech_delta(base['I'], r['I'])
        out = dict(wage=di['wage'], op=di['op'], output=di['output'], imports=di['imports'], buyer=float(r['x1'][b] - x0[b]))
        if kappa is not None:
            d_ = _tech_delta(base['II'], r['II'])
            out['wage2'] = d_['wage']
        return out
    phis = sorted(set([0.0, 0.2, 0.4, 0.6, 0.8, 1.0] + [round(phi, 6)]))
    imps = sorted(set([0.0, 0.25, 0.5, 0.75, 1.0] + [round(imp, 6)]))
    sens_phi = [dict(phi=ph * 100, cur=abs(ph - phi) < 1e-9, **run(ph, imp)) for ph in phis]
    sens_imp = [dict(imp=im * 100, cur=abs(im - imp) < 1e-9, **run(phi, im)) for im in imps]

    bpct = float(x1[b] - x0[b]) / float(x0[b]) * 100.0 if x0[b] > 0 else None
    if bpct is not None and bpct > 10.0:
        warn.append("구입처 '%s'의 생산이 기준보다 %.1f%% 늘어납니다. 설비·인력 용량 제약을 무시한 결과이므로 대체 투입 구입 비율을 낮춰 보세요." % (ds['names'][b], bpct))
    # 검산: 열 합이 그대로인가(비용 중립), 새 계수에서 연립방정식이 성립하는가
    bal = float(np.abs(Ad2.sum(0) + Am2.sum(0) + v2 - (Ad.sum(0) + Am.sum(0) + v)).max())
    resid = float(np.abs(x1 - Ad2 @ x1 - fd).max())
    res = dict(tau=tau * 100, phi=phi * 100, imp=imp * 100, kappa=kappa, buyer=dict(c=ds['codes'][b], n=ds['names'][b], base=float(x0[b]), delta=float(dx[b]), pct=bpct),
               targets=tg, targetWage=target_wage, totalWage=wage_tot, base=base['I'], scn=scn['I'], delta=dI, decomp=decomp,
               vaNames=ds['va_names'], losers=losers, gainers=gainers, sensPhi=sens_phi, sensImp=sens_imp, warnings=warn,
               check=dict(balance=bal, resid=resid), typeII=None)
    if kappa is not None:
        res['typeII'] = dict(base=base['II'], scn=scn['II'], delta=d2, induced=float(scn['C']))
    return emit(res)


# ---------------------------------------------------------------- 8-6. 재취업 시나리오: 일자리가 병목인가, 연결이 병목인가
def _greedy_wage(c, cap):
    """임금유발계수 c가 큰 산업부터 상한까지 채울 때의 (산업 순서, 누적 예산, 누적 임금). 단조 증가 구간별 선형 곡선이다."""
    elig = np.where((cap > 0) & (c > 1e-15))[0]
    order = elig[np.argsort(-c[elig], kind='stable')]
    cum_u = np.concatenate([[0.0], np.cumsum(cap[order])])
    cum_o = np.concatenate([[0.0], np.cumsum(cap[order] * c[order])])
    return order, cum_u, cum_o


def reemploy(payload):
    """8절 결과(사라진 임금 D, 시장이 새로 만든 임금 V)에서 출발해 재취업 임금 회복률 θ별로 병목을 판정한다.

    실직자가 되찾는 임금 R = θ·D (θ = 재취업률 × 재취업 임금 수준). 새 일자리가 모두 실직자에게 먼저 돌아간다고 보는 최선의 경우다.
    시장이 만든 일자리 V가 R보다 크면 일자리는 충분하고 병목은 연결(취업 지원)이다. 모자라면 부족분 R−V를 재정으로 만든 일자리로 메워야 하고,
    그 재정은 6절과 같은 방식(임금유발계수가 큰 산업부터 상한까지 채움)으로 계산한다. 산업군을 제한하면 직무 근접성의 비용이 드러난다.
    입력: 8절 입력(codes, tau, phi, imp, buyer, kappa)과 theta(%), thetas[], group(선택 산업군), capPct, capBase
    """
    ds = _ds()
    p = json.loads(payload)
    tech = json.loads(tech_shift(payload))           # 입력 검증과 8절 분해값을 그대로 쓴다
    n, X, L = ds['n'], ds['X'], ds['L']
    wage_k = next(k for k, nm in enumerate(ds['va_names']) if '피용자보수' in nm)
    kappa = tech['kappa']
    dec = tech['decomp']
    D = -float(dec['direct'])                        # 사라진 임금(양수)
    V = float(dec['viaOutput']) + float(dec.get('feedback') or 0.0)    # 시장이 새로 만든 임금(순). 소비 환류가 있으면 소비 감소분을 뺀다
    try:
        cap_pct = float(p.get('capPct', 5))
    except (TypeError, ValueError):
        raise ValueError('상한 비율은 숫자여야 합니다.')
    if not (np.isfinite(cap_pct) and cap_pct > 0):
        raise ValueError('상한 비율은 0보다 큰 숫자여야 합니다.')
    cap_base = p.get('capBase', 'total')
    if cap_base == 'total':
        base, base_name = ds['fd'], '최종수요계 (국내 최종수요 합계)'
    else:
        if cap_base not in ds['comps']:
            raise ValueError('알 수 없는 상한 기준 항목입니다.')
        k = ds['comps'].index(cap_base)
        base, base_name = ds['F'][:, k], ds['comp_names'][k]
    try:
        thetas = [float(t) for t in (p.get('thetas') or [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100])]
        sel = float(p.get('theta', 50))
    except (TypeError, ValueError):
        raise ValueError('재취업 임금 회복률 θ는 숫자여야 합니다.')
    if not all(np.isfinite(t) and 0 <= t <= 100 for t in thetas + [sel]):
        raise ValueError('재취업 임금 회복률 θ는 0 이상 100 이하여야 합니다.')
    thetas = sorted(set([round(t, 6) for t in thetas] + [round(sel, 6)]))
    sel_group = p.get('group') or None
    gids = [g['id'] for g in JOB_GROUPS] if ds['level'] == 'basic' else []
    if sel_group is not None and sel_group not in gids:
        _group_codes(ds, sel_group)                  # 알 수 없는 산업군이거나 기본부문 표가 아니면 여기서 ValueError
        raise ValueError('알 수 없는 산업군입니다.')

    # 최종수요 1원당 임금유발계수(소비 환류가 있으면 포함)
    cl = _need_closure(ds, kappa) if kappa is not None else None
    e = ds['vp'][wage_k]
    c = e @ L
    if cl is not None:
        c = c + float(e @ cl['g']) * kappa / (1.0 - kappa * cl['psi']) * cl['h']
    cap_all = np.where((X > 0) & (base > 0), base * cap_pct / 100.0, 0.0)
    scen = ['all'] + gids
    caps, curves, info = {}, {}, []
    for sid in scen:
        if sid == 'all':
            caps[sid] = cap_all
        else:
            allow = _group_codes(ds, sid)
            caps[sid] = np.where(np.array([cd in allow for cd in ds['codes']]), cap_all, 0.0)
        curves[sid] = _greedy_wage(c, caps[sid])
        label = '전체 산업' if sid == 'all' else next(g['label'] for g in JOB_GROUPS if g['id'] == sid)
        nn = int((caps[sid] > 0).sum())
        info.append(dict(id=sid, label=label, nEligible=nn, maxWage=float(curves[sid][2][-1]), maxBudget=float(curves[sid][1][-1])))

    def cost(sid, T):
        if T <= 1e-9:
            return 0.0
        _, cu, co = curves[sid]
        if T > co[-1] * (1 + 1e-12):
            return None
        return float(np.interp(T, co, cu))

    rows = []
    for th in thetas:
        R = th / 100.0 * D
        extra = max(0.0, R - V)
        costs = {sid: cost(sid, extra) for sid in scen}
        mult = {sid: (costs[sid] / costs['all'] if costs[sid] is not None and costs['all'] else None) for sid in gids}
        rows.append(dict(theta=th, cur=abs(th - sel) < 1e-9, recovered=R, extra=extra, bottleneck=('link' if R <= V + 1e-9 else 'jobs'),
                         cost=costs, mult=mult))

    # 선택한 θ·산업군의 배분 내역
    R = sel / 100.0 * D
    extra = max(0.0, R - V)
    sid = sel_group or 'all'
    order, _, _ = curves[sid]
    left, alloc = extra, []
    for i in order:
        if left <= 1e-9:
            break
        w = min(caps[sid][i] * c[i], left)
        f = w / c[i]
        alloc.append(dict(c=ds['codes'][i], n=ds['names'][i], f=float(f), wage=float(w), coef=float(c[i]), fill=float(f / caps[sid][i] * 100.0)))
        left -= w
    detail = dict(theta=sel, recovered=R, extra=extra, group=sel_group, cost=cost(sid, extra), rows=alloc,
                  bottleneck=('link' if R <= V + 1e-9 else 'jobs'))
    warn = []
    if V <= 0:
        warn.append('시장이 만든 일자리의 임금(%s)이 0 이하입니다. 소비 환류의 소비 감소가 새 일자리보다 커서 재취업 일자리가 시장에서는 생기지 않습니다.' % format(V, ',.0f'))
    if detail['cost'] is None:
        g = next(x for x in info if x['id'] == sid)
        warn.append("선택한 산업군에서는 산업별 상한(%s%%)을 모두 채워도 임금 %s백만원까지만 만들 수 있어 필요한 일자리를 다 만들 수 없습니다. 상한 비율을 높이거나 산업군을 넓혀 보세요." % (
            format(cap_pct, 'g'), format(g['maxWage'], ',.0f')))
    return emit(dict(
        D=D, V=V, vShare=(V / D if D > 0 else None), thetaStar=(V / D * 100.0 if D > 0 else None), kappa=kappa,
        tau=tech['tau'], phi=tech['phi'], imp=tech['imp'], buyer=tech['buyer'], targetWage=tech['targetWage'],
        decomp=dec, capPct=cap_pct, capBase=base_name, groups=info, rows=rows, detail=detail, group=sel_group, warnings=warn))

