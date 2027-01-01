# C 노후 숙박 재고 전국 분석: 시군구별 노후도·갱신(신규 진입)·폐업, 수요 변화와의 관계, 폐업 여관 자리의 재인허가
import sys, json, re
sys.path.insert(0, __import__("os").path.join(__import__("os").path.dirname(__import__("os").path.abspath(__file__)), "..", "..", "scripts"))
import numpy as np, pandas as pd, statsmodels.api as sm
S = sys.argv[1]
df = pd.read_csv(f"{S}/lodging.csv.gz", dtype=str)
df["p"], df["c"] = pd.to_datetime(df.인허가일, errors="coerce"), pd.to_datetime(df.폐업일, errors="coerce")
df = df[df.p.notna() & ~((df.영업상태 == "폐업") & df.c.isna())].copy()
df["rooms"] = pd.to_numeric(df.객실수, errors="coerce")
GEN = ["여관업", "여인숙업", "일반호텔", "숙박업 기타", "숙박업(기타)", "관광호텔"]  # 일반숙박업 (생활숙박 제외)
INN = ["여관업", "여인숙업"]
NEWF = ["일반호텔", "관광호텔", "관광호텔업", "소형호텔업", "가족호텔업", "숙박업(생활)", "호스텔업", "한옥체험업", "외국인관광 도시민박업"]  # 새 형태
E20, E25 = pd.Timestamp("2020-12-31"), pd.Timestamp("2025-12-31")
alive = lambda t, e: (t.p <= e) & (t.c.isna() | (t.c > e))
meta = json.load(open(f"{S}/live/meta.json")); V = json.load(open(f"{S}/live/visits.json"))
qs = V["q"]; i19 = [i for i, q in enumerate(qs) if q.startswith("2019")]; i25 = [i for i, q in enumerate(qs) if q.startswith("2025")]
vis, pop = {}, {}
for si, s in enumerate(meta["sido"]):
    for gi, g in enumerate(s["sgg"]):
        try:
            a = V["sgg"][si][gi]
            vis[(s["name"], g)] = (sum(a[0][i] for i in i19), sum(a[0][i] for i in i25), sum(a[1][i] for i in i19), sum(a[1][i] for i in i25))
        except (IndexError, TypeError):
            pass
        pop[(s["name"], g)] = (s.get("popg") or [None] * len(s["sgg"]))[gi]
rows = []
for (sd, gg), t in df.groupby(["시도", "시군구"]):
    gen, inn = t[t.업종.isin(GEN)], t[t.업종.isin(INN)]
    g25, g20 = gen[alive(gen, E25)], gen[alive(gen, E20)]
    i20 = inn[alive(inn, E20)]
    age = (E25 - g25.p).dt.days / 365.2425
    rm = g25.rooms.fillna(g25.rooms.median() if g25.rooms.notna().any() else 0)
    all20, all25 = t[alive(t, E20)], t[alive(t, E25)]
    newall = t[(t.p > E20) & (t.p <= E25)]
    r = {"시도": sd, "시군구": gg, "일반숙박_2025": len(g25), "평균업력": age.mean() if len(g25) else np.nan,
         "30년이상비중": (age >= 30).mean() if len(g25) else np.nan, "20년이상비중": (age >= 20).mean() if len(g25) else np.nan,
         "30년이상객실비중": (rm[age >= 30].sum() / rm.sum()) if len(g25) and rm.sum() > 0 else np.nan,
         "여관여인숙_2020": len(i20), "여관폐업_21_25": int(((inn.c > E20) & (inn.c <= E25) & (inn.p <= E20)).sum()),
         "숙소_2020": len(all20), "숙소_2025": len(all25), "신규_21_25": len(newall),
         "신규_새형태_21_25": int(newall.업종.isin(NEWF).sum()), "신규_일반숙박_21_25": int(newall.업종.isin(GEN).sum()),
         "객실_2020": t[alive(t, E20)].rooms.sum(), "객실_2025": t[alive(t, E25)].rooms.sum()}
    v = vis.get((sd, gg))
    if v:
        r.update({"외지인19": v[0], "외지인25": v[1], "외국인19": v[2], "외국인25": v[3]})
    r["pop"] = pop.get((sd, gg))
    rows.append(r)
G = pd.DataFrame(rows)
G = G[G.일반숙박_2025 >= 10].copy()
G["신규율"] = G.신규_21_25 / G.숙소_2020.clip(lower=1) * 100
G["새형태신규율"] = G.신규_새형태_21_25 / G.숙소_2020.clip(lower=1) * 100
G["여관폐업률"] = G.여관폐업_21_25 / G.여관여인숙_2020.clip(lower=1) * 100
G["외지인증가"] = np.log(G.외지인25 / G.외지인19) * 100
G["외국인증가"] = np.log(G.외국인25.clip(lower=1) / G.외국인19.clip(lower=1)) * 100
G["객실증감"] = np.log(G.객실_2025.clip(lower=1) / G.객실_2020.clip(lower=1)) * 100
G["metro"] = G.시도.isin(["서울특별시", "부산광역시", "대구광역시", "인천광역시", "대전광역시", "울산광역시"]) | G.시군구.str.endswith("구")
print("시군구", len(G), flush=True)
out = {"n_sgg": int(len(G))}
# 전국 요약
g25 = df[df.업종.isin(GEN) & alive(df, E25)]; a25 = (E25 - g25.p).dt.days / 365.2425
out["전국"] = {"일반숙박업 2025년 말": int(len(g25)), "평균 업력": round(float(a25.mean()), 1), "20년 이상": round(float((a25 >= 20).mean() * 100), 1),
              "30년 이상": round(float((a25 >= 30).mean() * 100), 1),
              "업종별 평균 업력": {k: round(float(((E25 - x.p).dt.days / 365.2425).mean()), 1) for k, x in g25.groupby("업종") if len(x) >= 30}}
print(out["전국"], flush=True)
# 상관: 객실 증감 ~ 30년 이상 객실 비중 (C2의 전국판)
from scipy import stats
for lab, sub in (("전체", G), ("비대도시", G[~G.metro])):
    s = sub.dropna(subset=["30년이상객실비중", "객실증감"])
    rho = stats.spearmanr(s["30년이상객실비중"], s["객실증감"])
    rho2 = stats.spearmanr(s["30년이상비중"], s["신규율"])
    out[f"상관 {lab}"] = {"객실증감 vs 30년 이상 객실 비중 ρ": [round(float(rho.statistic), 2), round(float(rho.pvalue), 4)],
                          "신규율 vs 30년 이상 비중 ρ": [round(float(rho2.statistic), 2), round(float(rho2.pvalue), 4)], "n": int(len(s))}
    print(lab, out[f"상관 {lab}"], flush=True)
# 회귀: 신규율 ~ 수요 증가 × 노후 비중 (수요가 늘어도 노후 재고가 많은 곳은 갱신이 덜 되나)
s = G.dropna(subset=["외지인증가", "30년이상비중", "신규율", "pop"]).copy()
s["old_c"] = s["30년이상비중"] - s["30년이상비중"].mean(); s["dem_c"] = s.외지인증가 - s.외지인증가.mean()
s["inter"] = s.old_c * s.dem_c; s["lpop"] = np.log(s["pop"].astype(float)); s["metro_d"] = s.metro.astype(float)
for yv in ("신규율", "새형태신규율"):
    X = sm.add_constant(s[["dem_c", "old_c", "inter", "lpop", "metro_d"]])
    m = sm.OLS(s[yv], X).fit(cov_type="HC1")
    out[f"회귀 {yv}"] = {k: [round(float(m.params[k]), 3), round(float(m.bse[k]), 3), round(float(m.pvalues[k]), 3)] for k in ("dem_c", "old_c", "inter")} | {"n": int(m.nobs), "r2": round(float(m.rsquared), 3)}
    print(yv, out[f"회귀 {yv}"], flush=True)
# 유형: 노후 고착 (30년 이상 비중 상위 1/3, 신규율 하위 1/3) × 수요 증가
q_old, q_new = G["30년이상비중"].quantile(2 / 3), G.신규율.quantile(1 / 3)
G["고착"] = (G["30년이상비중"] >= q_old) & (G.신규율 <= q_new)
fix = G[G.고착]
out["고착형"] = {"기준": {"30년 이상 비중 ≥": round(float(q_old) * 100, 1), "신규율 ≤": round(float(q_new), 1)}, "시군구 수": int(len(fix)),
                "그중 외지인 증가": int((fix.외지인증가 > 0).sum()), "그중 비대도시": int((~fix.metro).sum()),
                "수요 증가 상위 15": fix.sort_values("외지인증가", ascending=False).head(15)[["시도", "시군구", "일반숙박_2025", "평균업력", "30년이상비중", "신규율", "외지인증가", "외국인증가"]].round(2).values.tolist()}
print(json.dumps(out["고착형"], ensure_ascii=False)[:1500], flush=True)
# 폐업 여관 자리의 재인허가 (같은 지번주소·도로명주소)
norm_j = lambda a: (re.match(r"^(.*?\s(?:산\s?)?\d+(?:-\d+)?)", a if isinstance(a, str) else "") or [None, None])[1]
norm_r = lambda a: (re.match(r"^(.*?(?:로|길)\s?\d+(?:-\d+)?)", (a if isinstance(a, str) else "").split(",")[0].split("(")[0]) or [None, None])[1]
df["kj"], df["kr"] = df.지번주소.map(norm_j), df.도로명주소.map(norm_r)
closed = df[df.업종.isin(INN) & df.c.between("2011-01-01", "2023-12-31")].copy()
succ = []
for key in ("kj", "kr"):
    idx = df[df[key].notna()].groupby(key)
    d = {k: v[["관리번호", "업종", "p"]].values.tolist() for k, v in idx}
    succ.append(d)
res = []
for _, r in closed.iterrows():
    cands = []
    for key, d in zip(("kj", "kr"), succ):
        if r[key] and r[key] in d:
            cands += [x for x in d[r[key]] if x[0] != r.관리번호 and r.c - pd.Timedelta(days=180) <= x[2] <= r.c + pd.Timedelta(days=3 * 365)]
    types = {x[1] for x in cands}
    res.append({"시도": r.시도, "시군구": r.시군구, "상업": "상업" in str(r["용도지역(VWorld)"]), "y": r.c.year,
                "any": bool(cands), "same": bool(types & set(INN)), "conv": bool(types - set(INN)), "to": "|".join(sorted(types - set(INN)))})
R = pd.DataFrame(res)
R["metro"] = R.시도.isin(["서울특별시", "부산광역시", "대구광역시", "인천광역시", "대전광역시", "울산광역시"]) | R.시군구.str.endswith("구")
R = R.merge(G[["시도", "시군구", "외지인증가"]], on=["시도", "시군구"], how="left")
R["dem3"] = pd.qcut(R.외지인증가, 3, labels=["하위", "중간", "상위"])
to = pd.Series([t for x in R.to if x for t in x.split("|")]).value_counts()
out["폐업 여관 재인허가"] = {"폐업 여관·여인숙 (2011~2023)": int(len(R)), "3년 안 같은 자리 재인허가 %": round(float(R["any"].mean() * 100), 1),
                          "같은 업종(여관·여인숙) %": round(float(R.same.mean() * 100), 1), "다른 숙박 업종으로 전환 %": round(float(R.conv.mean() * 100), 1),
                          "전환 업종": to.head(8).to_dict(),
                          "대도시 / 비대도시 전환 %": [round(float(R[R.metro].conv.mean() * 100), 1), round(float(R[~R.metro].conv.mean() * 100), 1)],
                          "외지인 증가 3분위별 전환 %": R.groupby("dem3", observed=True).conv.mean().mul(100).round(1).to_dict(),
                          "외지인 증가 3분위별 재인허가(any) %": R.groupby("dem3", observed=True)["any"].mean().mul(100).round(1).to_dict(),
                          "폐업 연도별 전환 %": R.groupby("y").conv.mean().mul(100).round(1).to_dict()}
print(json.dumps(out["폐업 여관 재인허가"], ensure_ascii=False), flush=True)
G.to_csv(f"{S}/rs/c_old_sgg.csv", index=False)
json.dump(out, open(f"{S}/rs/c_old.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1, default=str)
