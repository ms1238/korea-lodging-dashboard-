# 부산 예외 점검: 공지 전(2021 → 2024.6) 외도민 증가와 저층 임대료 +1.77%가 외도민 고유 효과인가
# 입력: lodging.csv.gz, raw/rtms_rent/{SH,RH,Apt}_<부산 코드>.json (minbak_land.py가 받아 둔 국토교통부 전월세)
import os, sys, json
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "scripts"))
import numpy as np, pandas as pd
import minbak_land as M
S, OUT = sys.argv[1], sys.argv[2]
EXTRA = len(sys.argv) > 3  # 추가 점검만 돌리고 기존 결과에 덧붙임
SIDO = "부산광역시"
# 1) 외도민 재고: 법정동별 연말 + 2024-06-30
df = pd.read_csv(f"{S}/lodging.csv.gz", dtype=str)
lod = df[(df.업종 == "외국인관광 도시민박업") & (df.시도 == SIDO)].copy()
lod["p"], lod["c"] = pd.to_datetime(lod.인허가일, errors="coerce"), pd.to_datetime(lod.폐업일, errors="coerce")
lod = lod[lod.p.notna() & ~((lod.영업상태 == "폐업") & lod.c.isna())]
cuts = {f"s{y % 100}": f"{y}-12-31" for y in range(2017, 2026)} | {"s24h": "2024-06-30"}
g = lod.groupby(["시군구", "읍면동"])
st = pd.DataFrame({k: g.apply(lambda t, e=pd.Timestamp(v): int(((t.p <= e) & (t.c.isna() | (t.c > e))).sum())) for k, v in cuts.items()})
st.index.names = ["자치구명", "법정동명"]
X = pd.DataFrame({"X": np.log1p(st.s25) - np.log1p(st.s21), "XE": np.log1p(st.s24h) - np.log1p(st.s21), "XL": np.log1p(st.s25) - np.log1p(st.s24h)})
# 2) 전월세 계약 (부산 16개 구군, 단독다가구·연립다세대·아파트)
parts = []
for lawd, gu in M.RTMS_SGG[SIDO].items():
    for kind, label in M.RTMS_KIND.items():
        path = os.path.join(os.path.dirname(M.CACHE), "rtms_rent", f"{kind}_{lawd}.json")
        if not os.path.exists(path):
            continue
        have = json.load(open(path, encoding="utf-8"))
        f = pd.DataFrame([[it.get("umdNm", "").split(" ")[0], it.get("floor"), int(ym[:4]), it.get("monthlyRent"), it.get("deposit"),
                           it.get("excluUseAr") or it.get("totalFloorAr"), it.get("buildYear")] for ym, items in have.items() for it in items],
                         columns=["법정동명", "floor", "y", "rent", "dep", "area", "built"])
        for c in ("floor", "rent", "dep", "area", "built"):
            f[c] = pd.to_numeric(f[c].astype(str).str.replace(",", "").str.strip(), errors="coerce")
        parts.append(f.assign(자치구명=gu, 건물용도=label))
d = pd.concat(parts, ignore_index=True)
d = d[(d.법정동명 != "") & d.y.between(2018, 2025)]
d["전월세구분"] = np.where(d.rent > 0, "월세", "전세")
d = d[d.area.between(10, 200) & (d.dep >= 0) & (d.rent >= 0)].copy()
d["cm"] = d.rent + d.dep * M.RENT_RATE / 12
d = d[d.cm > 0]
d["ly"] = np.log(d.cm / d.area)
d = d[d.groupby("건물용도").ly.transform(lambda v: v.between(v.quantile(.01), v.quantile(.99)))]
d = d.join(X, on=["자치구명", "법정동명"]).fillna({"X": 0, "XE": 0, "XL": 0})
age = (d.y - d.built).where(d.built.between(1900, 2026))
band = lambda v, bins: pd.cut(v, bins).cat.add_categories("미상").fillna("미상")
dm = pd.get_dummies(pd.DataFrame({"a": band(age, [-5, 4, 9, 19, 29, 200]), "f": band(d.floor, [-10, 0, 1, 3, 6, 1000])})).astype(np.float32)
d["lna"] = np.log(d.area)
d = pd.concat([d.drop(columns=["floor", "rent", "dep", "area", "built", "cm"]).reset_index(drop=True), dm.reset_index(drop=True)], axis=1)
ctrl = ["lna"] + list(dm.columns)
d["dong"] = d.groupby(["자치구명", "법정동명"], sort=False).ngroup()
d["fe1"] = d.groupby(["dong", "건물용도"], sort=False).ngroup()
d["fe2"] = d.groupby(["자치구명", "y", "건물용도", "전월세구분"], sort=False).ngroup()
post = d.y >= 2022
d["ep"], d["epE"], d["epL"] = d.X * post, d.XE * post, d.XL * post
d["xtE"] = d.XE * (d.y - 2021)
pc = lambda m, k: [round(float(m.params[k]) * 100, 2), round(float(m.bse[k]) * 100, 2), round(float(m.tvalues[k]), 2), round(float(m.pvalues[k]), 3)]
fit = lambda a, xs, fes=("fe1", "fe2"): M.hdfe(a, "ly", list(xs) + ctrl, list(fes), "dong")
LOW = d.건물용도.isin(["단독다가구", "연립다세대"])
low, apt = d[LOW].copy(), d[d.건물용도 == "아파트"].copy()
R = {"contracts_low": int(len(low)), "contracts_apt": int(len(apt)), "dongs_low": int(low.dong.nunique()),
     "treated_early_dongs": int(low.loc[low.XE > 0, "dong"].nunique()), "stock": {k: int(v) for k, v in st.sum().items()}}
print(R, flush=True)
# 3) 기본과 변형 (EXTRA면 건너뛰고 기존 결과를 읽음)
if EXTRA:
    R |= {k: v for k, v in json.load(open(OUT, encoding="utf-8")).items() if k not in R}
else:
    spec = {}
    spec["기본: 공지 전·후 함께"] = {k: pc(m := fit(low, ["epE", "epL"]), k) for k in ("epE", "epL")}
    spec["공지 전만"] = pc(fit(low, ["epE"]), "epE")
    spec["공지 전 + 증가 정도별 선형 추세"] = pc(fit(low, ["epE", "epL", "xtE"]), "epE")
    for lab, sub in (("단독다가구", low[low.건물용도 == "단독다가구"]), ("연립다세대", low[low.건물용도 == "연립다세대"]),
                     ("전세만", low[low.전월세구분 == "전세"]), ("월세만", low[low.전월세구분 == "월세"]), ("아파트 (비교)", apt)):
        spec[lab] = pc(fit(sub, ["epE", "epL"]), "epE")
    # 동마다 같은 무게 (특성·구×연도 효과 뺀 잔차의 동×연도 평균)
    r1 = M.hdfe(low, "ly", ctrl, ["fe2"], "dong")
    low["res"] = r1.resid.values
    dy = low.groupby(["dong", "자치구명", "법정동명", "y"]).agg(res=("res", "mean"), n=("res", "size"), XE=("XE", "first"), XL=("XL", "first")).reset_index()
    dy = dy[dy.n >= 5].copy()
    dy["epE"], dy["epL"], dy["gy"] = dy.XE * (dy.y >= 2022), dy.XL * (dy.y >= 2022), pd.factorize(dy.자치구명 + dy.y.astype(str))[0]
    spec["동마다 같은 무게"] = pc(M.hdfe(dy, "res", ["epE", "epL"], ["dong", "gy"], "dong"), "epE")
    # 가짜 처치 (2018~2021만, 2020~21을 사후로)
    pre = low[low.y <= 2021].copy(); pre["ef"] = pre.XE * (pre.y >= 2020)
    spec["가짜 처치 (2020~21을 사후로)"] = pc(fit(pre, ["ef"]), "ef")
    R["spec"] = spec
    print(json.dumps(spec, ensure_ascii=False), flush=True)
    # 4) 사건연구: 저층 이중차분, 아파트, 삼중차분
    for y in M.YEARS:
        low[f"e{y}"] = low.XE * (low.y == y); apt[f"e{y}"] = apt.XE * (apt.y == y)
    E = [f"e{y}" for y in M.YEARS if y != 2021]
    es = lambda m: {str(y): ([0, 0] if y == 2021 else pc(m, f"e{y}")[:2]) for y in M.YEARS}
    R["es_low"], R["es_apt"] = es(fit(low, E)), es(fit(apt, E))
    both = d[d.groupby("dong").건물용도.transform(lambda v: (v == "아파트").any() and (v != "아파트").any())].copy()
    both["lo"] = LOW[both.index].astype(np.float32)
    both["fe3"] = pd.factorize(both.dong * 10000 + both.y)[0]
    both["ddd"], both["dddL"] = both.epE * both.lo, both.epL * both.lo
    cl = []
    for c in ctrl:
        both[f"c{c}"] = both[c] * both.lo; cl.append(f"c{c}")
    m = M.hdfe(both, "ly", ["ddd", "dddL"] + ctrl + cl, ["fe1", "fe2", "fe3"], "dong")
    R["삼중차분 (저층−아파트, 같은 동·해)"] = {"공지 전": pc(m, "ddd"), "공지 후": pc(m, "dddL"), "n": int(len(both)), "dongs": int(both.dong.nunique())}
    for y in M.YEARS:
        if y != 2021:
            both[f"d{y}"] = both.XE * (both.y == y) * both.lo
    m = M.hdfe(both, "ly", [f"d{y}" for y in M.YEARS if y != 2021] + ctrl + cl, ["fe1", "fe2", "fe3"], "dong")
    R["es_ddd"] = {str(y): ([0, 0] if y == 2021 else pc(m, f"d{y}")[:2]) for y in M.YEARS}
    print("사건연구 저층", R["es_low"], "\n아파트", R["es_apt"], "\n삼중차분", R["삼중차분 (저층−아파트, 같은 동·해)"], R["es_ddd"], flush=True)
    # 5) 어느 동·구가 끌고 가나: 구 하나씩 빼기, 동 하나씩 빼기 (공지 전 증가 상위 동)
    loo = {}
    for gu in sorted(low.자치구명.unique()):
        sub = low[low.자치구명 != gu]
        loo[gu] = pc(fit(sub, ["epE", "epL"]), "epE")
    R["구 하나씩 빼기"] = loo
    tr = dy[dy.XE > 0].groupby(["자치구명", "법정동명"]).agg(XE=("XE", "first"), n=("n", "sum")).reset_index()
    tr = tr.join(st[["s21", "s24h", "s25"]], on=["자치구명", "법정동명"])
    chg = dy.assign(post=dy.y >= 2022).groupby(["자치구명", "법정동명", "post"]).res.mean().unstack()
    tr = tr.join(((chg[True] - chg[False]) * 100).rename("잔차변화%"), on=["자치구명", "법정동명"])
    tr["기여"] = tr.XE * tr.n
    top = tr.sort_values("기여", ascending=False).head(12)
    lod1 = {}
    for _, r in top.iterrows():
        sub = low[~((low.자치구명 == r.자치구명) & (low.법정동명 == r.법정동명))]
        lod1[f"{r.자치구명} {r.법정동명}"] = pc(fit(sub, ["epE", "epL"]), "epE")
    R["동 하나씩 빼기 (기여 상위 12)"] = lod1
    R["공지 전 증가 동"] = tr.sort_values("기여", ascending=False).round(2).values.tolist()
    print("구 빼기", json.dumps(loo, ensure_ascii=False), "\n동 빼기", json.dumps(lod1, ensure_ascii=False), flush=True)
    print(tr.sort_values("기여", ascending=False).head(20).round(2).to_string(), flush=True)
# 6) 추가 점검
X2 = {}
# a) 기준 연도: 2021년(코로나 저점)을 빼고 2018~2020년을 사전으로
X2["2021년 빼고 (사전 2018~2020)"] = pc(fit(low[low.y != 2021], ["epE", "epL"]), "epE")
# b) 사건연구를 2018~2020 평균 기준으로 다시 읽기 (저층, 아파트)
for k in ("es_low", "es_apt", "es_ddd"):
    e = R[k]; base = np.mean([e[str(y)][0] for y in (2018, 2019, 2020)])
    X2[f"{k} (2018~20 평균 기준)"] = {y: round(e[y][0] - base, 2) for y in ("2022", "2023", "2024", "2025")}
# c) 전월세 구성: 동×건물용도×전월세 고정효과, 월세 비중 선형확률
low["fe1w"] = low.groupby(["dong", "건물용도", "전월세구분"], sort=False).ngroup()
X2["동×건물용도×전월세 고정효과"] = pc(fit(low, ["epE", "epL"], ("fe1w", "fe2")), "epE")
low["wol"] = (low.전월세구분 == "월세").astype(float)
low["fe2b"] = low.groupby(["자치구명", "y", "건물용도"], sort=False).ngroup()
m = M.hdfe(low, "wol", ["epE", "epL"], ["fe1", "fe2b"], "dong")
X2["월세 비중 (%p, 선형확률)"] = {"공지 전": pc(m, "epE"), "공지 후": pc(m, "epL")}
X2["월세 비중 (사후 − 사전, 공지 전 증가 동 / 그 밖)"] = [round(float((low[(low.XE > 0) & (low.y >= 2022)].wol.mean() - low[(low.XE > 0) & (low.y < 2022)].wol.mean()) * 100), 1),
                                              round(float((low[(low.XE == 0) & (low.y >= 2022)].wol.mean() - low[(low.XE == 0) & (low.y < 2022)].wol.mean()) * 100), 1)]
# d) 삼중차분 변형: 단독다가구 − 아파트, 단독다가구 − 연립다세대 (같은 동·같은 해)
def ddd(sub, treat):
    sub = sub[sub.groupby("dong").건물용도.transform(lambda v: v.nunique() == 2)].copy()
    sub["lo"] = (sub.건물용도 == treat).astype(np.float32)
    sub["fe3"] = pd.factorize(sub.dong * 10000 + sub.y)[0]
    sub["ddd"], sub["dddL"] = sub.epE * sub.lo, sub.epL * sub.lo
    cl = []
    for c in ctrl:
        sub[f"c{c}"] = sub[c] * sub.lo; cl.append(f"c{c}")
    m = M.hdfe(sub, "ly", ["ddd", "dddL"] + ctrl + cl, ["fe1", "fe2", "fe3"], "dong")
    return {"공지 전": pc(m, "ddd"), "공지 후": pc(m, "dddL"), "n": int(len(sub)), "dongs": int(sub.dong.nunique())}
X2["삼중차분 단독다가구 − 아파트"] = ddd(d[d.건물용도.isin(["단독다가구", "아파트"])], "단독다가구")
X2["삼중차분 단독다가구 − 연립다세대"] = ddd(d[d.건물용도.isin(["단독다가구", "연립다세대"])], "단독다가구")
# d′) 단독다가구 − 연립다세대를 월세·전세로 나눔 (빌라 전세사기는 연립다세대 전세에 몰림)
for rt in ("월세", "전세"):
    X2[f"삼중차분 단독다가구 − 연립다세대, {rt}만"] = ddd(d[d.건물용도.isin(["단독다가구", "연립다세대"]) & (d.전월세구분 == rt)], "단독다가구")
# d″) 단독다가구 월세 신호 점검: 사건연구, 대학가 제외 (2021년 비대면 수업 → 2022년 대면 복귀로 원룸 월세가 먼저 빠졌다 오른 곳)
UNIV = {("금정구", "장전동"), ("남구", "대연동"), ("남구", "용당동"), ("금정구", "남산동"), ("부산진구", "가야동"), ("사상구", "주례동"),
        ("사하구", "하단동"), ("영도구", "동삼동"), ("금정구", "부곡동")}  # 부산대, 부경대·경성대, 부경대 용당, 부산외대, 동의대, 동서대, 동아대 승학, 해양대, 부산가톨릭대
uni = lambda t: [(g, n) in UNIV or (g == "서구" and n.startswith("부민동")) for g, n in zip(t.자치구명, t.법정동명)]  # 동아대 부민
w2 = d[d.건물용도.isin(["단독다가구", "연립다세대"]) & (d.전월세구분 == "월세")].copy()
X2["삼중차분 단독다가구 − 연립다세대, 월세만, 대학가 10개 동 제외"] = ddd(w2[~np.array(uni(w2))], "단독다가구")
X2["대학가 동 공지 전 외도민 (2021 → 2024.6)"] = {f"{g} {n}": [int(st.s21.get((g, n), 0)), int(st.s24h.get((g, n), 0))] for g, n in sorted(UNIV)}
w2 = w2[w2.groupby("dong").건물용도.transform(lambda v: v.nunique() == 2)].copy()
w2["lo"] = (w2.건물용도 == "단독다가구").astype(np.float32)
w2["fe3"] = pd.factorize(w2.dong * 10000 + w2.y)[0]
cl = []
for c in ctrl:
    w2[f"c{c}"] = w2[c] * w2.lo; cl.append(f"c{c}")
for y in M.YEARS:
    if y != 2021:
        w2[f"d{y}"] = w2.XE * (w2.y == y) * w2.lo
m = M.hdfe(w2, "ly", [f"d{y}" for y in M.YEARS if y != 2021] + ctrl + cl, ["fe1", "fe2", "fe3"], "dong")
X2["사건연구 단독다가구 − 연립다세대, 월세만"] = {str(y): ([0, 0] if y == 2021 else pc(m, f"d{y}")[:2]) for y in M.YEARS}
for lab in ("단독다가구", "연립다세대"):
    sub = low[(low.건물용도 == lab) & (low.전월세구분 == "월세")]
    X2[f"이중차분 {lab} 월세만"] = pc(fit(sub, ["epE", "epL"]), "epE")
X2["삼중차분 단독다가구 − 아파트, 월세만"] = ddd(d[d.건물용도.isin(["단독다가구", "아파트"]) & (d.전월세구분 == "월세")], "단독다가구")
X2["이중차분 아파트 월세만"] = pc(fit(apt[apt.전월세구분 == "월세"], ["epE", "epL"]), "epE")
# d‴) 원룸 분리: 게스트룸 전환은 다가구 소형 호실에서 일어날 가능성이 큼 (전용 40㎡ 이하)
sm_ = lambda t: np.exp(t.lna) <= 40
for lab, cond in (("40㎡ 이하", True), ("40㎡ 초과", False)):
    sub = low[(low.건물용도 == "단독다가구") & (low.전월세구분 == "월세") & (sm_(low) == cond)]
    X2[f"이중차분 단독다가구 월세 {lab}"] = pc(fit(sub, ["epE", "epL"]), "epE") + [int(len(sub))]
    w3 = d[d.건물용도.isin(["단독다가구", "연립다세대"]) & (d.전월세구분 == "월세") & (sm_(d) == cond)]
    X2[f"삼중차분 단독다가구 − 연립다세대, 월세 {lab}"] = ddd(w3, "단독다가구")
# e) 공지 전 증가와 공지 후 증가는 같은 동인가
dd = low.groupby("dong")[["XE", "XL"]].first()
X2["동별 공지 전·후 증가 상관"] = round(float(dd.XE.corr(dd.XL)), 2)
# f) 부산 외도민이 든 건물 (건물용도 확인분)
lod["기간"] = np.select([lod.p <= "2021-12-31", lod.p <= "2024-06-30"], ["2021년까지", "2022~2024.6"], "2024.7~")
bu = lod[lod.건물용도 != "미상"].groupby("기간").건물용도.value_counts(normalize=True).mul(100).round(1)
X2["부산 외도민 건물용도 (%)"] = {k: bu[k].to_dict() for k in bu.index.get_level_values(0).unique()}
X2["부산 외도민 건물용도 확인 비율 (%)"] = round(float((lod.건물용도 != "미상").mean() * 100), 1)
R["추가 점검"] = X2
print(json.dumps(X2, ensure_ascii=False, indent=1), flush=True)
json.dump(R, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1, default=str)
