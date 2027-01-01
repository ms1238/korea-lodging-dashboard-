# A 편익: 서울 행정동별 외도민 증가와 상권 추정매출 (서울 열린데이터광장 OA-22175, 2021Q1~2025Q4) 이중차분
import sys, json, zipfile, io, csv, gzip
sys.path.insert(0, __import__("os").path.join(__import__("os").path.dirname(__import__("os").path.abspath(__file__)), "..", "..", "scripts"))
import numpy as np, pandas as pd
from matplotlib.path import Path
import minbak_land as M
S = sys.argv[1]
gj = json.load(open(f"{S}/dl_sales/adm_ver20250401.geojson", encoding="utf-8"))
polys = []
for f in gj["features"]:
    p = f["properties"]
    if not p["adm_nm"].startswith("서울"):
        continue
    g = f["geometry"]; rings = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
    polys.append((p["adm_cd2"][:8], p["adm_nm"], [Path(np.array(poly[0])) for poly in rings]))
print("서울 행정동 경계", len(polys), flush=True)
df = pd.read_csv(f"{S}/lodging.csv.gz", dtype=str)
df = df[(df.업종 == "외국인관광 도시민박업") & (df.시도 == "서울특별시")].copy()
df["p"], df["c"] = pd.to_datetime(df.인허가일, errors="coerce"), pd.to_datetime(df.폐업일, errors="coerce")
df = df[df.p.notna() & ~((df.영업상태 == "폐업") & df.c.isna())]
exact = df.위치근사 == "0"
pts = df[["경도", "위도"]].astype(float).to_numpy()
code = np.array([None] * len(df), dtype=object)
for cd, nm, ps in polys:
    inside = np.zeros(len(df), bool)
    for pp in ps:
        inside |= pp.contains_points(pts)
    code[inside & (code == None)] = cd
df["adm"] = code
print("서울 외도민", len(df), "정확 좌표", int(exact.sum()), "행정동 배정", int(df.adm.notna().sum()), flush=True)
df = df[df.adm.notna()]
qs = [f"{y}{q}" for y in range(2020, 2026) for q in range(1, 5)]
qend = {q: pd.Timestamp(f"{q[:4]}-{int(q[4])*3:02d}-01") + pd.offsets.MonthEnd(0) for q in qs}
stk = pd.DataFrame({q: df.groupby("adm").apply(lambda t, e=e: int(((t.p <= e) & (t.c.isna() | (t.c > e))).sum())) for q, e in qend.items()})
# 매출
rows = []
for seq in (3, 4, 5, 6, 7):
    z = zipfile.ZipFile(f"{S}/dl_sales/s{seq}.zip")
    d = pd.read_csv(io.BytesIO(z.read(z.namelist()[0])), encoding="cp949", dtype={"기준_년분기_코드": str, "행정동_코드": str, "서비스_업종_코드": str},
                    usecols=["기준_년분기_코드", "행정동_코드", "행정동_코드_명", "서비스_업종_코드", "서비스_업종_코드_명", "당월_매출_금액", "주말_매출_금액", "시간대_21~24_매출_금액"])
    rows.append(d)
d = pd.concat(rows, ignore_index=True)
d["grp"] = d.서비스_업종_코드.str[:3].map({"CS1": "외식", "CS2": "서비스", "CS3": "소매"})
print("업종", d.groupby("grp").서비스_업종_코드_명.unique().map(lambda v: list(v)[:12]).to_dict(), flush=True)
agg = d.groupby(["행정동_코드", "기준_년분기_코드", "grp"]).당월_매출_금액.sum().unstack("grp").fillna(0)
agg["전체"] = agg.sum(axis=1)
night = d[d.grp == "외식"].groupby(["행정동_코드", "기준_년분기_코드"])["시간대_21~24_매출_금액"].sum()
agg["외식 21~24시"] = night
agg = agg.reset_index().rename(columns={"행정동_코드": "adm", "기준_년분기_코드": "q"})
full = agg.groupby("adm").q.nunique()
agg = agg[agg.adm.isin(full[full == 20].index)]  # 20분기 모두 있는 행정동만 (개편된 동 제외)
agg["gu"] = agg.adm.str[:5]
s = stk.reindex(agg.adm.unique()).fillna(0)
X = pd.DataFrame({"XL": np.log1p(s["20254"]) - np.log1p(s["20242"]), "XE": np.log1p(s["20242"]) - np.log1p(s["20204"]),
                  "n24": s["20242"], "n25": s["20254"]})
agg = agg.join(X, on="adm")
print("행정동", agg.adm.nunique(), "외도민 있는 동(2025Q4)", int((X.n25 > 0).sum()), "공지 후 증가 동", int((X.XL > 0).sum()), flush=True)
agg["post"] = (agg.q >= "20243").astype(float)
agg["t"] = pd.factorize(agg.q, sort=True)[0]
agg["gq"] = agg.gu + agg.q
out = {"dongs": int(agg.adm.nunique()), "treated_late": int((X.XL > 0).sum()), "stock_2024Q2": int(X.n24.sum()), "stock_2025Q4": int(X.n25.sum())}
pc = lambda m, k: [round(float(m.params[k]) * 100, 2), round(float(m.bse[k]) * 100, 2), round(float(m.tvalues[k]), 2), round(float(m.pvalues[k]), 3)]

res = {}
for y in ["전체", "외식", "소매", "서비스", "외식 21~24시"]:
    base = agg[agg[y] > 0].copy()
    base["ly"] = np.log(base[y])
    r = {}
    for lab, a in (("2021~2025 전체", base), ("2023~2025 (코로나 이후)", base[base.q >= "20231"].copy())):
        a["ep"] = a.XL * a.post; a["pre"] = a.XE * a.post; a["tr"] = a.XL * a.t; a["trE"] = a.XE * a.t
        m1 = M.hdfe(a, "ly", ["ep", "pre"], ["adm", "gq"], "adm")
        m2 = M.hdfe(a, "ly", ["ep", "pre", "tr", "trE"], ["adm", "gq"], "adm")
        r[lab] = {"기본": pc(m1, "ep"), "증가 정도별 선형 추세 통제": pc(m2, "ep"), "n": int(len(a))}
    a = base[base.q >= "20231"].copy()
    qq = sorted(a.q.unique())
    for q in qq:
        a[f"e{q}"] = a.XL * (a.q == q)
    me = M.hdfe(a, "ly", [f"e{q}" for q in qq if q != "20242"], ["adm", "gq"], "adm")
    r["분기 사건연구 (2024Q2=0)"] = {q: ([0, 0] if q == "20242" else pc(me, f"e{q}")[:2]) for q in qq}
    res[y] = r
    print(y, json.dumps(r, ensure_ascii=False), flush=True)
out["specs"] = res
json.dump(out, open(f"{S}/rs/a2_sales.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
