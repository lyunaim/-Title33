"""산업연관분석 계산 모듈 (브라우저의 Pyodide에서 실행됩니다.)

구성
  1. 엑셀 읽기: 시트·행·열을 '코드'로 찾는 Sheet 클래스
  2. 데이터셋 만들기(_build): 거래표 → 투입계수 → 역행렬을 직접 계산하고, 엑셀의 계수 시트와 대조
  3. 수요 충격(simulate_demand): 양(+)·음(-)의 최종수요 변화 + 파급 라운드
  4. 공급 차질(simulate_supply): 국내 생산 차질 / 수입 공급 차질, 상류·하류 파급

단위
  거래표·유발액 = 백만원(2023년 경상가격, 생산자가격) / 계수 = 무차원(원/원) / 영향력·감응도 = 지수(전 산업 평균=1)
"""
import io
import json
import re

import numpy as np
import openpyxl

LEVEL_LABEL = {'basic': '기본부문', 'small': '소분류', 'mid': '중분류', 'large': '대분류'}

U_MONEY = '백만원'
U_RATIO = '무차원(원/원)'
U_INDEX = '지수(전 산업 평균=1)'
U_PCT = '%'

# (종류, 시트 이름에 들어 있는 글자, 묶음, 설명, 기본 단위)
KINDS = [
    ('z_total', '총거래표', '거래표', '국산품+수입품을 합친 전체 거래. 중간거래·최종수요·부가가치(피용자보수 등)·총산출·수입이 들어 있음', U_MONEY),
    ('z_import', '수입거래표', '거래표', '수입품만의 거래(중간투입과 최종수요)', U_MONEY),
    ('z_dom', '국산거래표', '거래표', '국산품만의 거래. 국내 생산 파급효과 분석의 기초', U_MONEY),
    ('a_total', '총투입계수', '투입계수표', '총투입(=총산출) 1원당 각 부문 투입액(국산+수입)과 부가가치', U_RATIO),
    ('a_import', '수입투입계수', '투입계수표', '총투입 1원당 수입품 투입액 (Am)', U_RATIO),
    ('a_dom', '국산투입계수', '투입계수표', '총투입 1원당 국산품 투입액 (Ad)', U_RATIO),
    ('l_prod', '생산유발계수', '유발계수표', '국내 최종수요 1원당 생산유발액. 레온티에프 역행렬 L=(I-Ad)^-1', U_RATIO),
    ('l_import', '수입유발계수', '유발계수표', '국내 최종수요 1원당 수입유발액. M=Am·L', U_RATIO),
    ('l_va', '부가가치유발계수', '유발계수표', '국내 최종수요 1원당 부가가치유발액. V=(부가가치율)·L', U_RATIO),
    ('f_prod', '생산유발액', '최종수요 항목별 유발액', '소비·투자·수출 등 최종수요 항목별 생산유발액', U_MONEY),
    ('f_import', '수입유발액', '최종수요 항목별 유발액', '최종수요 항목별 수입유발액', U_MONEY),
    ('f_va', '부가가치유발액', '최종수요 항목별 유발액', '최종수요 항목별 부가가치유발액', U_MONEY),
]
KIND_INFO = {k: dict(key=key, group=g, desc=d, unit=u) for k, key, g, d, u in KINDS}

DATA = {}      # 분류 수준 코드('basic' 등) -> 데이터셋
CUR = None     # 현재 분석에 쓰는 분류 수준


# ---------------------------------------------------------------- 공통 도구
def _status(text):
    """워커로 진행 상황 문구를 보낸다. Pyodide 워커 밖(예: 테스트)에서는 아무 일도 하지 않는다."""
    try:
        import js
        from js import Object
        from pyodide.ffi import to_js
        js.postMessage(to_js({'type': 'status', 'text': text}, dict_converter=Object.fromEntries))
    except Exception:
        pass


def _conv(o):
    if isinstance(o, np.ndarray):
        return o.tolist()
    if isinstance(o, np.floating):
        return float(o)
    if isinstance(o, np.integer):
        return int(o)
    raise TypeError(type(o))


def emit(x):
    return json.dumps(x, ensure_ascii=False, allow_nan=False, default=_conv)


def _code(v):
    if v is None:
        return None
    if isinstance(v, float) and v == int(v):
        v = int(v)
    s = str(v).strip()
    return s or None


def _clean(v):
    return re.sub(r'\s+', ' ', str(v)).strip() if v is not None else ''


def _pick(names, code, kw):
    """코드로 먼저 찾고, 없으면 이름에 kw가 들어 있는 첫 항목의 코드를 돌려준다."""
    if code in names:
        return code
    for c, n in names.items():
        if kw in n:
            return c
    return None


def _detect_level(n):
    # 공식 부문 수: 기본부문 약 380, 소분류 약 165, 중분류 약 83, 대분류 30여 개
    if n >= 250:
        return 'basic'
    if n >= 120:
        return 'small'
    if n >= 50:
        return 'mid'
    return 'large'


class Sheet:
    """엑셀 한 시트. 머리글 행(산업 코드가 늘어선 행)을 찾아 행·열을 코드로 접근한다."""

    def __init__(self, name, rows):
        self.name, self.rows = name, rows
        h = next((i for i, r in enumerate(rows[:20])
                  if r and sum(1 for c in r[2:] if (_code(c) or '').isdigit()) >= 3), None)
        if h is None:
            raise ValueError("'%s': 산업 코드 머리글 행을 찾지 못했습니다." % name)
        hdr = rows[h]
        nm = rows[h + 1] if h + 1 < len(rows) else ()
        self.col, self.colname = {}, {}
        for j in range(2, len(hdr)):
            c = _code(hdr[j])
            if c:
                self.col[c] = j
                self.colname[c] = _clean(nm[j] if j < len(nm) else '')
        self.row, self.rowname = {}, {}
        for i in range(h + 2, len(rows)):
            r = rows[i]
            c = _code(r[0]) if r else None
            if c:
                self.row[c] = i
                self.rowname[c] = _clean(r[1] if len(r) > 1 else '')
        self.unit_text = ''
        for r in rows[:h]:
            for c in r or ():
                if isinstance(c, str) and '단위' in c:
                    self.unit_text = c.split(':')[-1].strip()

    def mat(self, rcodes, ccodes):
        js = [self.col[c] for c in ccodes]
        out = np.zeros((len(rcodes), len(ccodes)))
        for a, rc in enumerate(rcodes):
            r = self.rows[self.row[rc]]
            for b, j in enumerate(js):
                v = r[j] if j < len(r) else None
                if v is None:
                    continue
                if isinstance(v, (int, float)):
                    out[a, b] = v
                else:
                    try:
                        out[a, b] = float(str(v).replace(',', ''))
                    except ValueError:
                        raise ValueError("'%s' 시트에 숫자가 아닌 값('%s')이 있습니다." % (self.name, v))
        if not np.isfinite(out).all():
            raise ValueError("'%s' 시트에 결측 또는 비정상 숫자가 있습니다." % self.name)
        return out


def _cell_unit(kind, rname, cname, sheet_unit):
    if '구성비' in rname or '(%)' in rname:
        return U_PCT
    if kind.startswith('f_') and '유발계수' in rname:
        return U_RATIO
    if kind == 'l_prod' and ('영향력계수' in rname or '감응도계수' in cname):
        return U_INDEX
    return sheet_unit


# ---------------------------------------------------------------- 데이터셋 만들기
def load_dataset(raw):
    """엑셀 바이트를 읽어 한 분류 수준의 데이터셋을 만들고 현재 수준으로 지정한다."""
    global CUR
    _status('엑셀 파일을 읽는 중… (시트가 많아 수십 초 걸릴 수 있습니다)')
    wb = openpyxl.load_workbook(io.BytesIO(bytes(raw)), read_only=True, data_only=True)
    book = {s: list(wb[s].values) for s in wb.sheetnames}
    wb.close()
    _status('거래표에서 계수와 역행렬을 계산하고 엑셀 값과 대조하는 중…')
    ds = _build(book)
    DATA[ds['level']] = ds
    CUR = ds['level']
    return emit(_info(ds))


def activate(level):
    global CUR
    if level not in DATA:
        raise ValueError('아직 불러오지 않은 분류 수준입니다.')
    CUR = level
    return emit(_info(DATA[level]))


def _ds():
    if CUR is None:
        raise ValueError('먼저 투입산출표를 불러오세요.')
    return DATA[CUR]


def _build(book):
    # 1) 시트 찾기
    found, sheets, skipped = {}, {}, []
    for name, rows in book.items():
        try:
            sheets[name] = Sheet(name, rows)
        except ValueError:
            skipped.append(name)
    for kind, key, _g, _d, _u in KINDS:
        for name in sheets:
            if key in name.replace(' ', ''):
                found[kind] = name
                break
    need = [k for k in ('z_total', 'z_import', 'z_dom') if k not in found]
    if need:
        raise ValueError('필수 시트(%s)를 찾지 못했습니다. 이 파일의 시트: %s' % (
            ', '.join(KIND_INFO[k]['key'] for k in need), ', '.join(book)))
    S = {k: sheets[v] for k, v in found.items()}

    # 2) 산업(부문) 목록: 국산거래표에서 '중간수요계' 열보다 왼쪽에 있고, 같은 코드의 행도 있는 열
    #    (이름이 '계'로 끝나는 정상 부문이 있어 이름으로 걸러내지 않는다)
    zd, zm, zt = S['z_dom'], S['z_import'], S['z_total']
    ordered = sorted(zd.col, key=zd.col.get)
    c_mid = _pick(zd.colname, '9090', '중간수요계')
    c_fd = _pick(zd.colname, '9190', '최종수요계')
    if c_mid is None or c_fd is None:
        raise ValueError("국산거래표에서 '중간수요계'·'최종수요계' 열을 찾지 못했습니다.")
    codes = [c for c in ordered if zd.col[c] < zd.col[c_mid] and c in zd.row]
    n = len(codes)
    if n < 5:
        raise ValueError('산업 부문을 5개 이상 찾지 못했습니다.')
    names = [zd.rowname[c] or zd.colname[c] for c in codes]
    level = _detect_level(n)

    # 3) 거래표에서 필요한 값 읽기 (단위: 백만원)
    comps = [c for c in ordered if zd.col[c_mid] < zd.col[c] < zd.col[c_fd]]   # 소비·투자·수출 등
    comp_names = [zd.colname[c] for c in comps]
    Zd = zd.mat(codes, codes)
    Zm = zm.mat(codes, codes)
    Zt = zt.mat(codes, codes)
    F = zd.mat(codes, comps)
    fd = zd.mat(codes, [c_fd])[:, 0]
    r_x = _pick(zt.rowname, '9790', '총투입계')
    r_va = _pick(zt.rowname, '9690', '부가가치계')
    if r_x is None:
        raise ValueError("총거래표에서 '총투입계' 행을 찾지 못했습니다.")
    X = zt.mat([r_x], codes)[0]
    part_defs = [('9610', '피용자보수'), ('9621', '영업잉여'), ('9622', '고정자본소모'), ('9630', '생산세')]
    part_rows = [(_pick(zt.rowname, c, kw), kw) for c, kw in part_defs]
    part_rows = [(r, kw) for r, kw in part_rows if r is not None]
    VAp = zt.mat([r for r, _ in part_rows], codes) if part_rows else np.zeros((0, n))
    va_names = [kw if kw != '생산세' else '생산세(보조금 공제)' for _, kw in part_rows]
    VA = zt.mat([r_va], codes)[0] if r_va else VAp.sum(0)

    # 4) 계수 직접 계산: 총산출이 0인 부문(국내 생산 없음)은 계수를 0으로 둔다
    pos = X > 0
    inv = np.zeros(n)
    inv[pos] = 1.0 / X[pos]
    Ad = Zd * inv[None, :]                 # 국산투입계수: 열 j의 총투입 1원당 국산품 i 투입액
    Am = Zm * inv[None, :]                 # 수입투입계수
    v = VA * inv                           # 부가가치율
    vp = VAp * inv[None, :]                # 부가가치 항목별 비율
    B = Zd * inv[:, None]                  # 배분계수(Ghosh): 행 i의 총산출 1원 중 부문 j로 간 비중
    I = np.eye(n)
    L = np.linalg.solve(I - Ad, I)         # 레온티에프 역행렬
    try:
        rho = float(np.max(np.abs(np.linalg.eigvals(Ad))))
    except Exception:
        rho = None

    # 5) 엑셀의 계수 시트와 대조
    checks = []

    def chk(label, val, unit, ok, warn, note=''):
        status = '통과' if val <= ok else ('주의' if val <= warn else '불일치')
        checks.append(dict(label=label, value=float(val), unit=unit, status=status, note=note))

    def skip(label, why):
        checks.append(dict(label=label, value=None, unit='', status='대조 생략', note=why))

    chk('국산+수입 거래표 = 총거래표', np.abs(Zt - Zd - Zm).max(), U_MONEY, 1.0, 1000.0, '최대 절대 차이')
    chk('최종수요 항목 합 = 최종수요계', np.abs(F.sum(1) - fd).max(), U_MONEY, 1.0, 1000.0, '최대 절대 차이')
    c_out = _pick(zt.colname, '9310', '총산출')
    if c_out:
        chk('총투입계 = 총산출', np.abs(zt.mat(codes, [c_out])[:, 0] - X).max(), U_MONEY, 1.0, 1000.0, '최대 절대 차이')
    res = (X - Ad @ X - fd)[pos]
    chk('수급균형 X = Ad·X + 최종수요', (np.abs(res) / X[pos]).max() if pos.any() else 0.0, '상대오차', 1e-6, 1e-3,
        '생산 = 중간수요 + 최종수요')
    chk('(I-Ad)·L = I', np.abs((I - Ad) @ L - I).max(), U_RATIO, 1e-8, 1e-4, '역행렬 자체 검증')

    L_sheet = None
    for kind, label, calc in (('a_dom', '국산투입계수 Ad (직접 계산 vs 시트)', lambda: Ad),
                              ('a_import', '수입투입계수 Am (직접 계산 vs 시트)', lambda: Am),
                              ('l_prod', '생산유발계수 L (역행렬 직접 계산 vs 시트)', lambda: L),
                              ('l_import', '수입유발계수 M=Am·L (직접 계산 vs 시트)', lambda: Am @ L),
                              ('l_va', '부가가치유발계수 V (직접 계산 vs 시트)', lambda: v[:, None] * L)):
        if kind in S:
            try:
                sm = S[kind].mat(codes, codes)
            except KeyError:
                skip(label, '시트의 산업 코드가 거래표와 달라 대조하지 못함')
                continue
            if kind == 'l_prod':
                L_sheet = sm
            chk(label, np.abs(calc() - sm).max(), U_RATIO, 1e-8, 1e-4, '최대 절대 차이')
        else:
            skip(label, '파일에 해당 시트가 없음')
    if 'f_prod' in S and all(c in S['f_prod'].col for c in comps):
        chk('최종수요 항목별 생산유발액 (L·최종수요 vs 시트)',
            np.abs(L @ F - S['f_prod'].mat(codes, comps)).max(), U_MONEY, 1.0, 1000.0, '최대 절대 차이')
    bad = [c['label'] for c in checks if c['status'] == '불일치']
    if bad:
        raise ValueError('표 구조 검증에 실패했습니다(불일치): ' + '; '.join(bad))

    # 6) 산업별 요약 지표
    tot = L.sum()
    mult = L.sum(0)                         # 열합: 최종수요 1원당 전 산업 생산유발액(원/원)
    infl = mult / n / (tot / n ** 2)        # 영향력계수(지수)
    sens = L.sum(1) / n / (tot / n ** 2)    # 감응도계수(지수)
    exp_k = next((k for k, nme in enumerate(comp_names) if '수출' in nme), None)
    profile = []
    for i in range(n):
        profile.append(dict(
            c=codes[i], n=names[i], x=X[i], fd=fd[i], f=F[i], ex=(F[i, exp_k] if exp_k is not None else None),
            imp0=Zm[i].sum(),
            va=v[i] * 100, ir=Am[:, i].sum() * 100, mult=mult[i], infl=infl[i], sens=sens[i], zero=bool(not pos[i])))

    # 7) 시트 목록(카탈로그)
    kind_of = {name: k for k, name in found.items()}
    catalog = []
    for name, sh in sheets.items():
        k = kind_of.get(name)
        info = KIND_INFO.get(k, {})
        catalog.append(dict(name=name, kind=k or '', group=info.get('group', '기타'), desc=info.get('desc', ''),
                            unit=sh.unit_text or info.get('unit', '확인 필요'), rows=len(sh.row), cols=len(sh.col)))
    for name in skipped:
        catalog.append(dict(name=name, kind='', group='기타', desc='표 형태를 인식하지 못해 탐색에서 제외', unit='-', rows=0, cols=0))

    return dict(level=level, n=n, codes=codes, names=names, idx={c: i for i, c in enumerate(codes)},
                X=X, fd=fd, F=F, comps=comps, comp_names=comp_names, Ad=Ad, Am=Am, am_sum=Am.sum(0), Zm=Zm,
                v=v, vp=vp, va_names=va_names, B=B, L=L, L_sheet=L_sheet, rho=rho, sheets=sheets, kind_of=kind_of,
                catalog=catalog, checks=checks, profile=profile)


# 일자리를 만들 대상으로 삼을 수 있는 산업군. 기본부문 산업 코드의 앞 두 자리로 묶는다(다른 분류 수준에서는 쓰지 않는다).
JOB_GROUPS = [
    dict(id='info_pro', label='정보·전문기술 서비스', prefixes=('61', '62', '70', '71', '72')),
    dict(id='info_fin_pro', label='정보·금융·전문·사업지원 서비스', prefixes=('61', '62', '65', '66', '67', '70', '71', '72', '73', '74')),
    dict(id='private_svc', label='서비스업 전체(정부·교육·의료·복지·건설 제외)',
         prefixes=tuple('%02d' % k for k in list(range(52, 75)) + list(range(79, 83)))),
]


def _group_codes(ds, gid):
    g = next((g for g in JOB_GROUPS if g['id'] == gid), None)
    if g is None:
        raise ValueError('알 수 없는 산업군입니다.')
    if ds['level'] != 'basic':
        raise ValueError('산업군 지정은 기본부문 표에서만 쓸 수 있습니다.')
    return {c for c in ds['codes'] if str(c)[:2] in g['prefixes']}


def _group_info(ds):
    if ds['level'] != 'basic':
        return []
    return [dict(id=g['id'], label=g['label'], n=len(_group_codes(ds, g['id']))) for g in JOB_GROUPS]


def _closure_info(ds):
    cl = _closure(ds)
    return dict(ok=cl is not None, ref=(cl['ref'] if cl else None), psi=(cl['psi'] if cl else None))


def _info(ds):
    return dict(level=ds['level'], label=LEVEL_LABEL[ds['level']], n=ds['n'], rho=ds['rho'],
                sheets=ds['catalog'], checks=ds['checks'], sectors=ds['profile'],
                comps=[dict(code=c, name=nm) for c, nm in zip(ds['comps'], ds['comp_names'])],
                va_names=ds['va_names'], closure=_closure_info(ds), groups=_group_info(ds))


# ---------------------------------------------------------------- 원자료 탐색
def explore(sheet, rowcode):
    ds = _ds()
    sh = ds['sheets'][sheet]
    kind = ds['kind_of'].get(sheet, '')
    sheet_unit = sh.unit_text or KIND_INFO.get(kind, {}).get('unit', '확인 필요')
    order = sorted(sh.row, key=sh.row.get)
    choices = [dict(code=c, name=sh.rowname[c]) for c in order if sh.rowname[c]]
    chosen = rowcode if rowcode in sh.row else (choices[0]['code'] if choices else None)
    if chosen is None:
        raise ValueError('이 시트에서 행을 찾지 못했습니다.')
    r = sh.rows[sh.row[chosen]]
    rname = sh.rowname[chosen]
    cells = []
    for cc in sorted(sh.col, key=sh.col.get):
        j = sh.col[cc]
        val = r[j] if j < len(r) else None
        if isinstance(val, (int, float)):
            val = float(val)
        elif val is not None:
            val = str(val)
        cells.append(dict(code=cc, name=sh.colname[cc], value=val,
                          unit=_cell_unit(kind, rname, sh.colname[cc], sheet_unit)))
    return emit(dict(rows=choices, selected=chosen, name=rname, unit=sheet_unit,
                     desc=KIND_INFO.get(kind, {}).get('desc', ''), cells=cells))


# ---------------------------------------------------------------- 파급 라운드
def _rounds(seq, exact, ds, show=6):
    """seq: 라운드별 산출 변화 벡터 목록 [x0, x1, ...]. exact: 닫힌 형태(역행렬) 정답 벡터."""
    S = np.array(seq)
    out = S.sum(1)
    imp = S @ ds['am_sum']
    va = S @ ds['v']
    total = float(exact.sum())
    cum = np.cumsum(out)
    share = (cum / total * 100.0) if abs(total) > 1e-12 else np.zeros_like(cum)
    reach = {}
    for p in (90, 95, 99, 99.9):
        hit = np.where(share >= p)[0]
        reach[str(p)] = int(hit[0]) if len(hit) else None
    rows = [dict(k=k, out=out[k], imp=imp[k], va=va[k], cum=share[k]) for k in range(len(seq))]
    tops = []
    for k in range(min(show, len(seq))):
        o = np.argsort(-np.abs(S[k]))[:6]
        tops.append([dict(code=ds['codes'][i], name=ds['names'][i], value=S[k][i]) for i in o if S[k][i] != 0])
    return dict(rows=rows, tops=tops, reach=reach, resid=float(np.abs(S.sum(0) - exact).max()), total=total)


def _series(x0, step, tol=1e-12, kmax=80):
    """x0에서 시작해 x_{k+1}=step(x_k)를 반복(노이만 급수). 합이 충분히 작아지면 멈춘다."""
    seq, cur = [x0], x0
    base = max(np.abs(x0).sum(), 1e-300)
    for _ in range(kmax):
        cur = step(cur)
        seq.append(cur)
        if np.abs(cur).sum() < tol * base:
            break
    return seq


# ---------------------------------------------------------------- 수요 충격 (양/음)
# ---------------------------------------------------------------- 가계 소비 환류(Type-II, 소비 내생화)
# 가계를 한 산업처럼 모형에 넣는다: 생산이 늘면 임금(피용자보수)이 늘고, 임금의 κ만큼이 국산 재화·서비스 소비로 돌아와 다시 생산을 늘린다.
#   x = Ad·x + f + κ·s·(w·x)      s: 국산 민간소비의 산업별 구성비(합 1), w: 총산출 1원당 피용자보수
#   (충격 Δf에 대한 변화량 식이다. 기준 f에는 실제 소비가 이미 들어 있으므로 κ는 임금소득 '변화분' 중 국산 소비 지출로 이어지는 몫, 즉 한계소비성향이다)
# 닫힌 형태(Sherman–Morrison): x_II = x_I + g·C,  g = L·s,  C = κ·(w·x_I) / (1 − κ·ψ),  ψ = w·g = 소비 1원이 만드는 임금
#   → C는 환류로 늘어나는 가계 소비 지출 총액(백만원). 1/(1 − κψ)는 '임금→소비→생산→임금' 되먹임이 무한히 이어진 합이다.
def _kappa(val):
    """소비성향 입력을 검사한다: None(환류 없음) 또는 0 이상 1 이하의 숫자."""
    if val is None or val == '':
        return None
    try:
        k = float(val)
    except (TypeError, ValueError):
        raise ValueError('소비성향 κ는 0 이상 1 이하의 숫자여야 합니다.')
    if not np.isfinite(k) or k < 0 or k > 1:
        raise ValueError('소비성향 κ는 0 이상 1 이하의 숫자여야 합니다.')
    return k


def _closure(ds):
    """환류 계산에 쓰는 벡터를 데이터셋마다 한 번만 만든다. 민간소비·피용자보수 항목이 없으면 None."""
    if 'closure' in ds:
        return ds['closure']
    cons_k = next((k for k, nm in enumerate(ds['comp_names']) if '민간소비' in nm), None)
    wage_k = next((k for k, nm in enumerate(ds['va_names']) if '피용자보수' in nm), None)
    out = None
    if cons_k is not None and wage_k is not None:
        cons = ds['F'][:, cons_k]
        tot = float(cons.sum())
        wage_tot = float((ds['vp'][wage_k] * ds['X']).sum())
        if tot > 0 and wage_tot > 0:
            s = cons / tot
            w = ds['vp'][wage_k]
            g = ds['L'] @ s
            out = dict(s=s, w=w, g=g, h=w @ ds['L'], psi=float(w @ g), cons_k=cons_k, wage_k=wage_k, ref=tot / wage_tot)
    ds['closure'] = out
    return out


def _need_closure(ds, kappa):
    cl = _closure(ds)
    if cl is None:
        raise ValueError("이 표에는 '민간소비지출' 또는 '피용자보수' 항목이 없어 소비 환류를 계산할 수 없습니다.")
    if kappa * cl['psi'] >= 0.999:
        raise ValueError('소비성향이 너무 커서 환류가 수렴하지 않습니다.')
    return cl


def _induced(cl, kappa, f):
    """최종수요 변화 f가 임금을 거쳐 일으키는 가계 소비 지출 변화 C(백만원)."""
    return kappa * float(cl['h'] @ f) / (1.0 - kappa * cl['psi'])


def _closed_result(ds, f, x1, kappa):
    cl = _need_closure(ds, kappa)
    Am, vp, v, X = ds['Am'], ds['vp'], ds['v'], ds['X']
    sf = float(f.sum())

    def pack(k):
        C = _induced(cl, k, f)
        x2 = x1 + cl['g'] * C
        return C, x2

    C, x2 = pack(kappa)
    parts = vp @ x2
    after = X + x2
    under = np.where(after < -1e-6)[0]
    warn = []
    if len(under):
        warn.append('소비 환류까지 더하면 총산출이 음수가 되는 부문이 %d개 있습니다(예: %s). 선형 모형의 적용 범위를 벗어난 충격입니다.' % (
            len(under), ', '.join(ds['names'][i] for i in under[:3])))
    # 검산: 연립방정식 (I − Ad − κ·s·wᵀ)x = f 를 닫힌 형태 해에 대입한 잔차
    resid = float(np.abs(x2 - ds['Ad'] @ x2 - kappa * cl['s'] * float(cl['w'] @ x2) - f).max())
    # 환류 정도에 따른 민감도(κ 격자). 닫힌 형태라 즉시 계산된다.
    grid = [0.0, 0.2, 0.4, 0.6, 0.8, 1.0]
    sens = []
    for k in grid:
        if k * cl['psi'] >= 0.999:
            continue
        Ck, xk = pack(k)
        pk = vp @ xk
        sens.append(dict(kappa=k, induced=Ck, production=float(xk.sum()), valueAdded=float((v * xk).sum()), imports=float((Am @ xk).sum()),
                         wage=float(pk[cl['wage_k']]), multiplier=(float(xk.sum()) / sf if abs(sf) > 1e-12 else None)))
    order = np.argsort(-np.abs(x2))[:30]
    rows = [dict(code=ds['codes'][i], name=ds['names'][i], base=X[i], direct=float(f[i]), typeI=float(x1[i]), induced=float(cl['g'][i] * C), total=float(x2[i]),
                 pct=(float(x2[i] / X[i] * 100.0) if X[i] > 0 else None)) for i in order]
    return dict(kappa=kappa, ref=cl['ref'], psi=cl['psi'], loop=1.0 / (1.0 - kappa * cl['psi']), induced=float(C),
                production=float(x2.sum()), imports=float((Am @ x2).sum()), valueAdded=float((v * x2).sum()),
                multiplier=(float(x2.sum()) / sf if abs(sf) > 1e-12 else None),
                wage=float(parts[cl['wage_k']]), parts=[dict(name=nm, value=float(p)) for nm, p in zip(ds['va_names'], parts)],
                rows=rows, sens=sens, warnings=warn, resid=resid)



def simulate_demand(payload):
    ds = _ds()
    n, idx = ds['n'], ds['idx']
    items = json.loads(payload)
    kappa = None
    if isinstance(items, dict):                 # {items: [...], kappa: 0~1 또는 null} — kappa가 있으면 가계 소비 환류(Type-II)도 계산
        kappa = _kappa(items.get('kappa'))
        items = items.get('items') or []
    f = np.zeros(n)
    warn = []
    lines = []
    for it in items:
        i = idx[it['code']]
        val = float(it['value'])
        if not np.isfinite(val) or val < 0:
            raise ValueError('충격 크기는 0 이상의 숫자여야 합니다. (방향은 증가/감소로 선택)')
        sign = -1.0 if it.get('dir') == 'down' else 1.0
        if it.get('mode') == 'percent':
            comp = it.get('comp', 'total')
            base = ds['fd'][i] if comp == 'total' else ds['F'][i, ds['comps'].index(comp)]
            if base == 0:
                raise ValueError("'%s'의 기준 금액이 0이라 비율로 충격을 줄 수 없습니다. 금액으로 입력하세요." % ds['names'][i])
            if base < 0:
                warn.append("'%s'의 기준 금액이 음수(%s 백만원)라 비율 충격의 방향이 반대로 계산됩니다." % (ds['names'][i], format(base, ',.0f')))
            delta = sign * base * val / 100.0
        else:
            delta = sign * val
        f[i] += delta
        lines.append(dict(code=it['code'], delta=delta))
    if not np.any(f):
        raise ValueError('0이 아닌 충격을 한 개 이상 입력하세요.')
    for i in np.where(ds['X'] <= 0)[0]:
        if f[i] != 0:
            warn.append("'%s'은(는) 2023년 국내 생산이 없는 부문입니다. 이 부문의 국내 수요 충격은 의미가 작습니다." % ds['names'][i])
    neg_fd = [i for i in range(n) if f[i] < 0 and ds['fd'][i] + f[i] < 0]
    for i in neg_fd[:3]:
        warn.append("'%s': 감소 후 국내 최종수요가 음수(%s 백만원)가 됩니다. 기준 최종수요(%s 백만원)보다 크게 줄였습니다." % (
            ds['names'][i], format(ds['fd'][i] + f[i], ',.0f'), format(ds['fd'][i], ',.0f')))

    x = ds['L'] @ f                         # 생산 변화 = L·f
    m = ds['Am'] @ x                        # 수입 변화 (= M·f)
    va = ds['v'] * x                        # 부가가치 변화 (= V·f)
    parts = ds['vp'] @ x                    # 부가가치 항목별 변화
    after = ds['X'] + x
    under = np.where(after < -1e-6)[0]
    if len(under):
        warn.append('생산 감소가 기준 총산출을 넘어 총산출이 음수가 되는 부문이 %d개 있습니다(예: %s). 선형 모형의 적용 범위를 벗어난 충격입니다.' % (
            len(under), ', '.join(ds['names'][i] for i in under[:3])))

    # 파급 라운드: x = f + Ad f + Ad² f + ...
    seq = _series(f.copy(), lambda a: ds['Ad'] @ a)
    rounds = _rounds(seq, x, ds)
    sheet_diff = float(np.abs(ds['L_sheet'] @ f - x).max()) if ds['L_sheet'] is not None else None
    sol = np.linalg.solve(np.eye(n) - ds['Ad'], f)       # 역행렬을 쓰지 않고 연립방정식으로 직접 풀이
    direct_diff = float(np.abs(sol - x).max())

    order = np.argsort(-np.abs(x))
    rows = [dict(code=ds['codes'][i], name=ds['names'][i], direct=f[i], production=x[i], imports=m[i],
                 valueAdded=va[i], base=ds['X'][i], pct=(x[i] / ds['X'][i] * 100.0 if ds['X'][i] > 0 else None))
            for i in order]
    sf = f.sum()
    out = dict(demand=sf, production=x.sum(), imports=m.sum(), valueAdded=va.sum(),
               multiplier=(x.sum() / sf if abs(sf) > 1e-12 else None),
               parts=[dict(name=nm, value=p) for nm, p in zip(ds['va_names'], parts)],
               rows=rows, rounds=rounds, warnings=warn,
               check=dict(series=rounds['resid'], solve=direct_diff, sheet=sheet_diff, rho=ds['rho']),
               closed=None)
    if kappa is not None:
        out['closed'] = _closed_result(ds, f, x, kappa)
    return emit(out)


# ---------------------------------------------------------------- 공급 차질
def simulate_supply(payload):
    """공급 차질 시나리오.

    국내 생산 차질(부문 s의 총산출이 S만큼 감소):
      상류(수요측, 혼합 레온티에프): s의 산출을 외생으로 고정하고 나머지 부문은 수요에 맞춰 조정
          dx_N = (I - A_NN)^-1 · A_NE · dx_E
      하류(공급측, 혼합 Ghosh): s의 산출 감소가 판매처의 투입 부족으로 이어짐
          dx_N' = dx_E · B_EN · (I - B_NN)^-1
    수입 공급 차질(수입 상품 i의 중간투입 사용량이 감소): 사용 부문의 본원적 투입이 줄어든다고 보고 Ghosh로 하류 파급만 계산.
    """
    ds = _ds()
    n, idx = ds['n'], ds['idx']
    items = json.loads(payload)
    dxE_up = {}          # 국내 생산 차질: 부문 -> 산출 변화(음수, 백만원)
    dxE_down = {}
    dv = np.zeros(n)     # 수입 공급 차질로 줄어드는 부문별 투입(음수, 백만원)
    warn = []
    imp_total = 0.0
    for it in items:
        i = idx[it['code']]
        val = float(it['value'])
        months = float(it.get('months') or 12)
        subst = float(it.get('subst') or 0) / 100.0
        if not np.isfinite(val) or val < 0 or not (0 < months <= 12) or not (0 <= subst <= 1):
            raise ValueError('입력값(크기 0 이상, 기간 1~12개월, 대체율 0~100%)을 확인하세요.')
        if it['kind'] == 'domestic':
            base = ds['X'][i]
            if base <= 0:
                raise ValueError("'%s'은(는) 국내 생산이 없는 부문입니다. '수입 공급 차질' 유형을 사용하세요." % ds['names'][i])
            S = base * val / 100.0 * months / 12.0 if it['mode'] == 'percent' else val
            if S > base * (1 + 1e-9):
                raise ValueError("'%s': 차질액(%s 백만원)이 연간 총산출(%s 백만원)보다 큽니다." % (
                    ds['names'][i], format(S, ',.0f'), format(base, ',.0f')))
            dxE_up[i] = dxE_up.get(i, 0.0) - S
            dxE_down[i] = dxE_down.get(i, 0.0) - S * (1 - subst)
        else:
            use = ds['Zm'][i]                       # 수입 상품 i를 중간투입으로 쓰는 부문별 사용액(백만원)
            base = use.sum()
            if base <= 0:
                raise ValueError("'%s'은(는) 중간투입으로 쓰이는 수입이 없습니다." % ds['names'][i])
            S = base * val / 100.0 * months / 12.0 if it['mode'] == 'percent' else val
            if S > base * (1 + 1e-9):
                raise ValueError("'%s': 수입 차질액(%s 백만원)이 연간 중간투입 수입액(%s 백만원)보다 큽니다." % (
                    ds['names'][i], format(S, ',.0f'), format(base, ',.0f')))
            dv -= S * (1 - subst) * use / base      # 사용 부문별 투입 비중대로 감소
            imp_total += S
    if not dxE_up and not dv.any():
        raise ValueError('시나리오가 비어 있습니다.')

    E = sorted(dxE_up)
    N = [i for i in range(n) if i not in dxE_up]
    Ad, B = ds['Ad'], ds['B']
    eN = np.eye(len(N))
    dE_up = np.array([dxE_up[i] for i in E])
    dE_dn = np.array([dxE_down[i] for i in E])

    # 상류 (수요측)
    up = np.zeros(n)
    if E:
        up[E] = dE_up
        up[N] = np.linalg.solve(eN - Ad[np.ix_(N, N)], Ad[np.ix_(N, E)] @ dE_up)
    # 하류 (공급측)
    down = np.zeros(n)
    rhs = dv[N].copy()
    if E:
        down[E] = dE_dn
        rhs = rhs + B[np.ix_(E, N)].T @ dE_dn
    down[N] = np.linalg.solve(eN - B[np.ix_(N, N)].T, rhs)

    # 라운드 (노이만 급수)
    AdN = Ad.copy()
    BN = B.copy()
    if E:
        AdN[E, :] = 0
        AdN[:, E] = 0
        BN[E, :] = 0
        BN[:, E] = 0
    r_up = None
    if E:
        x0 = np.zeros(n)
        x0[E] = dE_up
        x1 = np.zeros(n)
        x1[N] = Ad[np.ix_(N, E)] @ dE_up
        r_up = _rounds([x0] + _series(x1, lambda a: AdN @ a), up, ds)
    y0 = np.zeros(n)
    y0[E] = dE_dn if E else 0
    y0[N] = dv[N]
    y1 = np.zeros(n)
    y1[N] = (B[np.ix_(E, N)].T @ dE_dn if E else 0) + B[np.ix_(N, N)].T @ dv[N]
    r_dn = _rounds([y0] + _series(y1, lambda a: BN.T @ a), down, ds)

    base_x = ds['X']
    over = [i for i in N if base_x[i] > 0 and down[i] < -base_x[i] * (1 + 1e-9)]
    if over:
        warn.append('하류(공급측) 감소가 기준 총산출을 넘는 부문이 %d개입니다(예: %s). 공급측 모형이 감소를 과대 추정했을 가능성이 큽니다.' % (
            len(over), ', '.join(ds['names'][i] for i in over[:3])))
    for i in E:
        if base_x[i] <= 0:
            warn.append("'%s'은(는) 국내 생산이 없습니다." % ds['names'][i])
    dir_vec = np.zeros(n)
    for i, d in dxE_up.items():
        dir_vec[i] = d
    key = np.abs(dir_vec) + np.abs(up) + np.abs(down)
    order = np.argsort(-key)
    rows = [dict(code=ds['codes'][i], name=ds['names'][i], base=base_x[i],
                 direct=(dxE_up[i] if i in dxE_up else 0.0),
                 up=(up[i] if i not in dxE_up else 0.0), down=(down[i] if i not in dxE_up else 0.0),
                 upPct=(up[i] / base_x[i] * 100 if base_x[i] > 0 and i not in dxE_up else None),
                 downPct=(down[i] / base_x[i] * 100 if base_x[i] > 0 and i not in dxE_up else None))
            for i in order]
    return emit(dict(
        directDomestic=float(dE_up.sum()) if E else 0.0, directImport=-imp_total,
        upTotal=float(up.sum()), upVA=float(ds['v'] @ up), upCount=int(np.count_nonzero(up)),
        downTotal=float(down.sum()), downVA=float(ds['v'] @ down), downCount=int(np.count_nonzero(down)),
        rows=rows, roundsUp=r_up, roundsDown=r_dn, warnings=warn, hasUp=bool(E)))
