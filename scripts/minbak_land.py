"""민박 증가와 지가변동률 (2022년 엔데믹 이후): writes site/minbak_land.json for the 정책 맥락 › 민박과 지가 tab.

Run by hand, like vworld_land.py (the daily workflow does not run it); needs pandas, scipy and statsmodels on top of
requirements.txt:

    pip install pandas scipy statsmodels requests
    python scripts/minbak_land.py

Inputs
- The deployed dashboard: data/download/lodging.csv.gz (인허가 records with 법정동, 인허가일, 폐업일) for the year-end stock of
  외국인관광 도시민박업 + 농어촌민박업 per 법정동, and data/meta.json + data/visits.json for 시군구 방문자 연인원 (외지인 + 외국인).
- 한국부동산원 R-ONE (연) 지역별 지가변동률 (A_2024_00902, 시도 > 시군구 > 읍면동). Without a key R-ONE only answers a
  sample of five rows, except when one class ID is asked for, so the class IDs in RANGES are asked one by one (two calls each:
  2021~2025, then 2018~2020). The IDs follow the 시도 > 시군구 > 읍면동 order; RANGES holds every 시군구 and every 읍면동
  (about 5,500 IDs, 40 minutes the first time). Answers are kept in raw/minbak_land_reb.json.
- The 건물용도·용도지역 of each 외도민 record (from its 인허가 data) for the building mix of 외도민. The housing mix and age
  of the dongs themselves (건축물대장, data.go.kr 건축HUB 건축물대장정보 서비스) are not used yet.

R-ONE gives many 읍면동 the same series (dongs with few sample parcels are priced as one group), so the panel treats each
group of dongs with an identical 2018~2025 series in one 시군구 as one unit, and a control may not share the treated dong's series.
"""
import json
import os
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pandas as pd
import requests
import statsmodels.api as sm
import statsmodels.formula.api as smf
from scipy import stats

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
SITE = "https://ms1238.github.io/korea-lodging-dashboard-/data/"
REB = "https://www.reb.or.kr/r-one/openapi/SttsApiTblData.do"
CACHE = os.path.join(ROOT, "raw", "minbak_land_reb.json")
OUT = os.path.join(ROOT, "site", "minbak_land.json")
RANGES = [(510000, 510430), (530000, 536100)]  # 시도·시군구, 전국 읍면동
YEARS, PRE, POST = list(range(2018, 2026)), [2018, 2019, 2020, 2021], [2022, 2023, 2024, 2025]
MINBAK = {"외국인관광 도시민박업": "외도민", "농어촌민박업": "농어촌"}
METRO = ["서울특별시", "부산광역시", "대전광역시"]
SIDO = {"서울": "서울특별시", "부산": "부산광역시", "대구": "대구광역시", "인천": "인천광역시", "광주": "전남광주통합특별시", "전남": "전남광주통합특별시",
        "대전": "대전광역시", "울산": "울산광역시", "세종": "세종특별자치시", "경기": "경기도", "강원": "강원특별자치도", "충북": "충청북도",
        "충남": "충청남도", "전북": "전북특별자치도", "경북": "경상북도", "경남": "경상남도", "제주": "제주특별자치도"}


def get(name):
    r = requests.get(SITE + name, timeout=120)
    r.raise_for_status()
    return r


def stock():
    """Year-end operating 민박 per (시도, 시군구, 읍면동, 연도) and 업종, 2017~2026 (the current year = today).
    Closed records without a closing date are left out, as in build.py."""
    path = os.path.join(ROOT, "raw", "lodging_download.csv.gz")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, "wb").write(get("download/lodging.csv.gz").content)
    df = pd.read_csv(path, dtype=str)
    df = df[df["업종대분류"].isin(MINBAK)].copy()
    df["p"], df["c"] = pd.to_datetime(df["인허가일"], errors="coerce"), pd.to_datetime(df["폐업일"], errors="coerce")
    df = df[df["p"].notna() & ~((df["영업상태"] == "폐업") & df["c"].isna())]
    df["읍면동"] = df["읍면동"].fillna("")
    rows = []
    for (cat, s, g, e), grp in df.groupby(["업종대분류", "시도", "시군구", "읍면동"]):
        for y in range(2017, 2027):
            end = pd.Timestamp(f"{y}-12-31")
            rows.append([MINBAK[cat], s, g, e, y, int(((grp.p <= end) & (grp.c.isna() | (grp.c > end))).sum())])
    st = pd.DataFrame(rows, columns=["업종", "시도", "시군구", "읍면동", "연도", "n"])
    st = st.pivot_table(index=["시도", "시군구", "읍면동", "연도"], columns="업종", values="n", fill_value=0).reset_index()
    st["민박"] = st["외도민"] + st["농어촌"]
    return st


def buildings(picks):
    """외도민 인허가 기록의 건물용도 구성 (%, 미상 제외) by 인허가 시기 (전국) and of the open ones in the picked 대도시 동,
    each row [단독·다가구, 다세대·연립, 아파트, 기타 %, 건물용도가 있는 업소, 전체 업소, 주거지역 % of those with a 용도지역]."""
    df = pd.read_csv(os.path.join(ROOT, "raw", "lodging_download.csv.gz"), dtype=str)
    df = df[df["업종대분류"] == "외국인관광 도시민박업"].copy()
    df["y"] = pd.to_datetime(df["인허가일"], errors="coerce").dt.year
    kinds = ["단독·다가구", "다세대·연립", "아파트", "기타"]

    def mix(x):
        b, z = x[x["건물용도"].isin(kinds)], x[x["용도지역"].notna() & (x["용도지역"] != "미상")]
        sh = [round(float((b["건물용도"] == k).mean() * 100), 1) if len(b) else None for k in kinds]
        return sh + [int(len(b)), int(len(x)), round(float((z["용도지역"] == "주거지역").mean() * 100), 1) if len(z) else None]
    rows = [[lab, mix(df[df.y.between(a, b)])] for lab, a, b in (("~2021년 인허가", 0, 2021), ("2022~23년 인허가", 2022, 2023), ("2024년~ 인허가", 2024, 2026))]
    live = df[df["영업상태"].isin(["영업", "휴업"])]
    rows += [[f"{t.시군구} {t.읍면동} (영업 중)", mix(live[(live["시도"] == t.시도) & (live["시군구"] == t.시군구) & (live["읍면동"] == t.읍면동)])]
             for lab, t in picks if t.kind == "외도민"]
    return {"kinds": kinds, "rows": rows}


def visitors():
    """외지인·외국인 방문자 연인원 per (시도, 시군구, 연도) for whole years (visits.json is quarterly)."""
    meta, v = get("meta.json").json(), get("visits.json").json()
    rows = []
    for si, sm_ in enumerate(meta["sido"]):
        for gi, g in enumerate(sm_["sgg"]):
            ser = v["sgg"][si][gi]
            if not ser:
                continue
            for y in range(2018, 2027):
                ix = [i for i, q in enumerate(v["q"]) if q.startswith(str(y))]
                full = sum(v["qdays"][i] for i in ix) >= 360
                dom, fr = [ser[0][i] for i in ix], [ser[1][i] for i in ix]
                rows.append([sm_["name"], g, y, sum(dom) if full and None not in dom else None, sum(fr) if full and None not in fr else None])
    return pd.DataFrame(rows, columns=["시도", "시군구", "연도", "외지인", "외국인"])


def reb_one(cid, y0, y1):
    """[[year, full name, %], …] of one R-ONE class ID, [] when the ID is not a class of the table."""
    for attempt in range(5):
        try:
            r = requests.get(REB, params={"Type": "json", "STATBL_ID": "A_2024_00902", "DTACYCLE_CD": "YY", "START_WRTTIME": y0,
                                          "END_WRTTIME": y1, "CLS_ID": cid}, headers={"Connection": "close"}, timeout=(8, 30)).json()
            d = r.get("SttsApiTblData")
            return [[int(x["WRTTIME_IDTFR_ID"]), x["CLS_FULLNM"], x["DTA_VAL"]] for x in (d[1]["row"] if d and len(d) > 1 else [])]
        except (requests.RequestException, ValueError):
            time.sleep(3 + 3 * attempt)
    raise RuntimeError(f"R-ONE {cid} failed")


def land():
    """지가변동률 (%) per class ID and year: long table (cid, level sgg|dong, 시도, 시군구, 읍면동, 연도, 지가)."""
    have = json.load(open(CACHE, encoding="utf-8")) if os.path.exists(CACHE) else {}
    todo = [i for a, b in RANGES for i in range(a, b) if str(i) not in have]
    if todo:
        print(f"R-ONE: {len(todo)} class IDs to ask (two calls each)", flush=True)
        with ThreadPoolExecutor(4) as p:
            late = dict(zip(todo, p.map(lambda c: reb_one(c, 2021, 2025), todo)))
            found = [c for c, v in late.items() if v]
            early = dict(zip(found, p.map(lambda c: reb_one(c, 2018, 2020), found)))
        have.update({str(c): early.get(c, []) + v for c, v in late.items()})
        json.dump(have, open(CACHE, "w", encoding="utf-8"), ensure_ascii=False)
    rows = []
    for cid, v in have.items():
        name = next((x[1] for x in v if x[1]), None)
        if not name:
            continue
        p = name.split(">")
        if p[0] == "전남광주":  # the merged 시도 row and its former 시도 parts
            p = p[1:]
        if len(p) < 2 or p[0] not in SIDO or p[1] in ("시지역", "군지역") or p[1].startswith("(구)"):
            continue
        rest = p[2:]
        if len(rest) == 1 and rest[0].endswith("구") and p[1].endswith("시"):
            continue  # 구 of a 시 (the dashboard counts the 시)
        for y, _, val in v:
            rows.append([int(cid), "dong" if rest else "sgg", SIDO[p[0]], p[1], rest[-1] if rest else None, y, val])
    return pd.DataFrame(rows, columns=["cid", "level", "시도", "시군구", "읍면동", "연도", "지가"])


def hdfe(df, y, xs, fes, cl):
    """OLS of y on xs after absorbing the fixed effects `fes` (alternating projections); SE clustered by `cl`."""
    z = df[[y] + xs].astype(float).copy()
    for _ in range(500):
        prev = z.copy()
        for f in fes:
            z = z - z.groupby(df[f]).transform("mean")
        if (z - prev).abs().max().max() < 1e-10:
            break
    return sm.OLS(z[y], z[xs]).fit(cov_type="cluster", cov_kwds={"groups": df[cl]})


def est(m, k):
    return [round(float(m.params[k]), 3), round(float(m.bse[k]), 3), round(float(m.tvalues[k]), 2), round(float(m.pvalues[k]), 3)]


def main():
    st, vis, L = stock(), visitors(), land()
    vg = vis.copy()
    vg["v"] = vg.외지인 + vg.외국인
    vw = vg.pivot_table(index=["시도", "시군구"], columns="연도", values=["외지인", "v"])
    dom_g = (vw[("외지인", 2025)] / vw[("외지인", 2022)] - 1).rename("외지인증가")
    all_g = (vw[("v", 2025)] / vw[("v", 2022)] - 1).rename("방문증가")

    # ---- 1. 선정: 서울·부산·대전은 외도민 순증 1위 법정동, 그 외는 외지인이 5% 넘게 는 시군구에서 농어촌민박 순증 상위 3곳(시군구당 1곳) ----
    sw = st.pivot_table(index=["시도", "시군구", "읍면동"], columns="연도", values=["외도민", "농어촌", "민박"]).reset_index()
    cand = []
    for kind, col in (("외도민", "외도민"), ("농어촌민박", "농어촌")):
        c = pd.DataFrame({"시도": sw.시도, "시군구": sw.시군구, "읍면동": sw.읍면동, "n2021": sw[(col, 2021)], "n2025": sw[(col, 2025)], "n2026": sw[(col, 2026)]})
        c["순증"] = c.n2025 - c.n2021
        c = c.join(dom_g, on=["시도", "시군구"]).join(all_g, on=["시도", "시군구"])
        c["kind"] = kind
        cand.append(c)
    fm, rural = cand
    picks, evidence = [], {}
    for s, lab in zip(METRO, ("서울", "부산", "대전")):
        x = fm[(fm.시도 == s) & (fm.외지인증가 > 0)].sort_values("순증", ascending=False)
        picks.append((lab, x.iloc[0]))
        evidence[lab] = x.head(5)
    x = rural[~rural.시도.isin(METRO) & (rural.외지인증가 > 0.05)].sort_values("순증", ascending=False).drop_duplicates(["시도", "시군구"])
    for k in range(3):
        picks.append((f"기타{k + 1}", x.iloc[k]))
    evidence["기타"] = rural[~rural.시도.isin(METRO)].sort_values("순증", ascending=False).head(10)

    # ---- 2. 동 단위 지가 + 민박 (지가 산정 묶음) ----
    dl = L[L.level == "dong"].merge(st, how="left", on=["시도", "시군구", "읍면동", "연도"]).fillna({"외도민": 0, "농어촌": 0, "민박": 0})
    w = dl.pivot_table(index=["cid", "시도", "시군구", "읍면동"], columns="연도", values="지가").reset_index().dropna(subset=YEARS)
    nw = dl.pivot_table(index="cid", columns="연도", values="민박")
    n26 = st[st.연도 == 2026].set_index(["시도", "시군구", "읍면동"]).민박
    w["n2021"], w["n2025"] = w.cid.map(nw[2021]), w.cid.map(nw[2025])
    w["n2026"] = [n26.get(tuple(k), 0) for k in w[["시도", "시군구", "읍면동"]].values]
    w["순증"] = w.n2025 - w.n2021
    w["key"] = w[YEARS].round(3).astype(str).agg("|".join, axis=1)
    is_rural = lambda s: s.endswith(("읍", "면"))
    cum = lambda vals: round((np.prod(1 + np.array(vals, float) / 100) - 1) * 100, 2)
    pairs = []
    for lab, t in picks:
        x = w[(w.시도 == t.시도) & (w.시군구 == t.시군구)]
        tr = x[x.읍면동 == t.읍면동].iloc[0]
        c = x[(x.key != tr.key) & (x.순증 <= tr.순증 * 0.1) & (x.읍면동.map(is_rural) == is_rural(tr.읍면동))].copy()
        c["rmse"] = np.sqrt(((c[PRE].values - tr[PRE].values.astype(float)) ** 2).mean(axis=1))
        cb = c.sort_values(["rmse", "순증"]).iloc[0]
        dd = tr[YEARS].values.astype(float) - cb[YEARS].values.astype(float)
        tt = stats.ttest_ind(dd[4:], dd[:4], equal_var=False)
        pairs.append({"grp": lab, "kind": t.kind, "sido": t.시도, "sgg": t.시군구, "treat": tr.읍면동, "ctrl": cb.읍면동, "ctrl_n": int(len(c)),
                      "shared": sorted(x[(x.key == tr.key) & (x.읍면동 != tr.읍면동)].읍면동), "pre_rmse": round(float(cb.rmse), 2),
                      "tn": [int(tr.n2021), int(tr.n2025), int(tr.n2026)], "cn": [int(cb.n2021), int(cb.n2025), int(cb.n2026)],
                      "tl": [round(float(v), 3) for v in tr[YEARS]], "cl": [round(float(v), 3) for v in cb[YEARS]],
                      "t_pre": cum(tr[PRE]), "c_pre": cum(cb[PRE]), "t_cum": cum(tr[POST]), "c_cum": cum(cb[POST]),
                      "did": round(float(dd[4:].mean() - dd[:4].mean()), 3), "did_t": round(float(tt.statistic), 2), "did_p": round(float(tt.pvalue), 3),
                      "vis_g": round(float(t.방문증가) * 100, 1), "dom_g": round(float(t.외지인증가) * 100, 1)})
    pdid = np.array([p["did"] for p in pairs])
    t1 = stats.ttest_1samp(pdid, 0)

    # ---- 3. 묶음 패널: 연속 처리 DID, 이벤트 스터디, 시차 (묶음·시군구×연도 고정효과) ----
    d2 = dl[dl.연도.between(2017, 2025)].copy()
    d2["key"] = d2.cid.map(w.set_index("cid").key)
    G = d2.dropna(subset=["key"]).groupby(["시도", "시군구", "key", "연도"]).agg(
        지가=("지가", "first"), 민박=("민박", "sum"), 외도민=("외도민", "sum"), 농어촌=("농어촌", "sum")).reset_index()
    G["gid"] = G.groupby(["시도", "시군구", "key"]).ngroup()
    G = G.sort_values(["gid", "연도"])
    G["sy"], G["post"] = G.시군구 + "_" + G.연도.astype(str), (G.연도 >= 2022).astype(int)
    for col in ("민박", "외도민", "농어촌"):
        e = np.log1p(G.pivot_table(index="gid", columns="연도", values=col))
        G[f"x_{col}"] = G.gid.map(e[2025] - e[2021])
    G["lnm"] = np.log1p(G.민박)
    G["dlnm"] = G.groupby("gid").lnm.diff()
    for k in (1, 2, 3):
        G[f"dlnm_l{k}"] = G.groupby("gid").dlnm.shift(k)
    P = G[G.연도.between(2018, 2025)].copy()
    P["ep"] = P.x_민박 * P.post
    P["treat"] = (P.x_민박 >= np.log(2)).astype(int)  # 2021→2025 민박 2배 이상
    P["tp"] = P.treat * P.post
    for col in ("외도민", "농어촌"):
        P[f"p_{col}"] = P[f"x_{col}"] * P.post
    for y in YEARS:
        P[f"e{y}"] = P.x_민박 * (P.연도 == y)
    P["xt"] = P.x_민박 * (P.연도 - 2021)  # 민박 증가 정도별 선형 추세 (사전 추세가 이어진 것인지)
    fe = ["gid", "sy"]
    m_c, m_b, m_t = hdfe(P, "지가", ["ep"], fe, "gid"), hdfe(P, "지가", ["tp"], fe, "gid"), hdfe(P, "지가", ["ep", "xt"], fe, "gid")
    m_es = hdfe(P, "지가", [f"e{y}" for y in YEARS if y != 2021], fe, "gid")
    metro = P.시도.isin(METRO)
    m_k = hdfe(P, "지가", ["p_외도민", "p_농어촌"], fe, "gid")
    m_m, m_r, m_x = hdfe(P[metro], "지가", ["ep"], fe, "gid"), hdfe(P[~metro], "지가", ["ep"], fe, "gid"), hdfe(P[P.연도 != 2020], "지가", ["ep"], fe, "gid")
    LG = G[G.연도.between(2021, 2025)].dropna(subset=["dlnm", "dlnm_l1", "dlnm_l2", "dlnm_l3"])
    P["res"] = P.지가 - P.groupby("sy").지가.transform("mean")
    panel = {"groups": int(P.gid.nunique()), "dongs": int(len(w)), "sgg": int(P.시군구.nunique()), "treated": int(P[P.treat == 1].gid.nunique()),
             "cdid": est(m_c, "ep"), "bdid": est(m_b, "tp"),
             "es": {str(y): ([0, 0] if y == 2021 else [round(float(m_es.params[f"e{y}"]), 3), round(float(m_es.bse[f"e{y}"]), 3)]) for y in YEARS},
             "lags": {str(k): est(hdfe(LG, "지가", [v], fe, "gid"), v) for k, v in enumerate(["dlnm", "dlnm_l1", "dlnm_l2", "dlnm_l3"])},
             "het": {"대도시(서울·부산·대전)": est(m_m, "ep") + [int(P[metro].gid.nunique())], "그 외 시군": est(m_r, "ep") + [int(P[~metro].gid.nunique())],
                     "외도민 증가(동시 투입)": est(m_k, "p_외도민"), "농어촌민박 증가(동시 투입)": est(m_k, "p_농어촌"), "2020년 제외": est(m_x, "ep"),
                     "민박 증가 정도별 선형 추세 통제": est(m_t, "ep")},
             "raw": {str(y): [round(float(P[(P.연도 == y) & (P.treat == 1)].res.mean()), 3), round(float(P[(P.연도 == y) & (P.treat == 0)].res.mean()), 3)] for y in YEARS}}

    # ---- 4. 시군구 패널: 시차, 방문자 매개·조절 ----
    sl = L[L.level == "sgg"]
    sgg_st = st.groupby(["시도", "시군구", "연도"])[["민박"]].sum().reset_index()
    S = sl.merge(sgg_st, how="left", on=["시도", "시군구", "연도"]).fillna({"민박": 0}).merge(vis, how="left", on=["시도", "시군구", "연도"])
    S = S.sort_values(["cid", "연도"])
    S["lnm"], S["lnv"] = np.log1p(S.민박), np.log(S.외지인 + S.외국인)
    S["dlnm"] = S.groupby("cid").lnm.diff()
    for k in (1, 2, 3):
        S[f"dlnm_l{k}"] = S.groupby("cid").dlnm.shift(k)
    S["sy"] = S.시도 + "_" + S.연도.astype(str)
    SL = S[S.연도.between(2021, 2025)].dropna(subset=["dlnm", "dlnm_l1", "dlnm_l2", "dlnm_l3", "lnv"])
    X = S.pivot_table(index=["cid", "시도", "시군구"], columns="연도", values=["lnm", "lnv", "지가"]).dropna(subset=[("lnv", 2019), ("lnv", 2022), ("lnv", 2025)])
    cs = pd.DataFrame({"X": X[("lnm", 2025)] - X[("lnm", 2021)], "M": X[("lnv", 2025)] - X[("lnv", 2022)], "M19": X[("lnv", 2025)] - X[("lnv", 2019)],
                       "Y": sum(X[("지가", y)] for y in POST), "PRE": sum(X[("지가", y)] for y in PRE)}).reset_index().dropna()
    cs["XM"] = (cs.X - cs.X.mean()) * (cs.M - cs.M.mean())

    def med(M, B=2000):
        f_a, f_b, f_c = f"{M} ~ X + PRE + C(시도)", f"Y ~ X + {M} + PRE + C(시도)", "Y ~ X + PRE + C(시도)"
        a, b, c = (smf.ols(f, cs).fit(cov_type="HC1") for f in (f_a, f_b, f_c))
        rng, ab = np.random.default_rng(1), []
        for _ in range(B):
            s = cs.sample(len(cs), replace=True, random_state=int(rng.integers(1e9)))
            ab.append(smf.ols(f_a, s).fit().params["X"] * smf.ols(f_b, s).fit().params[M])
        r = lambda m, k: [round(float(m.params[k]), 3), round(float(m.tvalues[k]), 2)]
        return {"n": int(len(cs)), "c": r(c, "X"), "a": r(a, "X"), "b": r(b, M), "cp": r(b, "X"),
                "ab": round(float(a.params["X"] * b.params[M]), 3), "ab_ci": [round(float(v), 3) for v in np.percentile(ab, [2.5, 97.5])]}
    mod = smf.ols("Y ~ X + M + XM + PRE + C(시도)", cs).fit(cov_type="HC1")
    sgg = {"n": int(SL.cid.nunique()), "lags": {str(k): est(hdfe(SL, "지가", [v], ["cid", "sy"], "cid"), v) for k, v in enumerate(["dlnm", "dlnm_l1", "dlnm_l2", "dlnm_l3"])},
           "med": med("M"), "med19": med("M19"), "mod": {k: [round(float(mod.params[k]), 3), round(float(mod.tvalues[k]), 2)] for k in ("X", "M", "XM")}}

    tot = st.groupby("연도")[["외도민", "농어촌"]].sum()
    ev = lambda df: [[r.시도, r.시군구, r.읍면동, int(r.n2021), int(r.n2025), int(r.n2026), int(r.순증), round(float(r.외지인증가) * 100, 1) if pd.notna(r.외지인증가) else None]
                     for r in df.itertuples()]
    out = {"made": time.strftime("%Y-%m-%d"), "years": YEARS, "stock_years": [2021, 2025, 2026],
           "national": {k: [int(tot.loc[y, k]) for y in (2021, 2025, 2026)] for k in ("외도민", "농어촌")},
           "evidence": {k: ev(v) for k, v in evidence.items()}, "pairs": pairs,
           "pooled": [round(float(pdid.mean()), 3), round(float(t1.statistic), 2), round(float(t1.pvalue), 3)], "panel": panel, "sgg": sgg,
           "bldg": buildings(picks)}
    json.dump(out, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print(json.dumps({k: out[k] for k in ("pooled",)}, ensure_ascii=False), json.dumps(panel["cdid"]), json.dumps(sgg["med"], ensure_ascii=False))
    for p in pairs:
        print(p["grp"], p["sgg"], p["treat"], p["tn"], "vs", p["ctrl"], p["cn"], "DID", p["did"], p["did_t"], p["did_p"])


if __name__ == "__main__":
    main()
