# A4: 외도민 증가가 기존 숙박업을 잠식하나 — 시군구×연도 패널 (2017~2026), 호텔 운영 지표 (2021~2024)
import sys, json
sys.path.insert(0, __import__("os").path.join(__import__("os").path.dirname(__import__("os").path.abspath(__file__)), "..", "..", "scripts"))
import numpy as np, pandas as pd
import minbak_land as M
S = sys.argv[1]
df = pd.read_csv(f"{S}/lodging.csv.gz", dtype=str)
df["p"], df["c"] = pd.to_datetime(df.인허가일, errors="coerce"), pd.to_datetime(df.폐업일, errors="coerce")
df = df[df.p.notna() & ~((df.영업상태 == "폐업") & df.c.isna())]
df["rooms"] = pd.to_numeric(df.객실수, errors="coerce")
grp = {"외도민": df.업종 == "외국인관광 도시민박업",
       "기존 숙박업 전체": df.업종대분류.isin(["숙박업", "관광숙박업"]),
       "여관·여인숙": df.업종.isin(["여관업", "여인숙업"]),
       "호텔(일반·관광·소형·가족)": df.업종.isin(["일반호텔", "관광호텔", "관광호텔업", "소형호텔업", "가족호텔업"]),
       "호스텔": df.업종 == "호스텔업",
       "농어촌민박": df.업종 == "농어촌민박업"}
Y = range(2016, 2027)
rows = []
for (sd, gg), t in df.groupby(["시도", "시군구"]):
    for y in Y:
        e0, e1 = pd.Timestamp(f"{y-1}-12-31"), pd.Timestamp(f"{y}-12-31")
        r = {"시도": sd, "시군구": gg, "y": y}
        for k, m in grp.items():
            tt = t[m.loc[t.index]]
            alive0 = (tt.p <= e0) & (tt.c.isna() | (tt.c > e0))
            r[f"{k}|stock0"] = int(alive0.sum())
            r[f"{k}|close"] = int((alive0 & (tt.c > e0) & (tt.c <= e1)).sum())
            r[f"{k}|new"] = int(((tt.p > e0) & (tt.p <= e1)).sum())
        rows.append(r)
P = pd.DataFrame(rows)
P["lx"] = np.log1p(P["외도민|stock0"])  # 전년 말 외도민 수 (로그)
P = P[P.y >= 2017]
P["gy"] = P.시도 + P.y.astype(str)
P["g"] = P.시도 + P.시군구
has = P.groupby("g")["외도민|stock0"].transform("max") > 0
out = {}
pc = lambda m, k: [round(float(m.params[k]), 3), round(float(m.bse[k]), 3), round(float(m.tvalues[k]), 2), round(float(m.pvalues[k]), 3)]
out = json.load(open(f"{S}/rs/a4_displace.json")) if len(sys.argv) > 2 else out
for k in ([] if len(sys.argv) > 2 else ["기존 숙박업 전체", "여관·여인숙", "호텔(일반·관광·소형·가족)", "호스텔"]):
    for lab, sub in (("전체 시군구", P), ("외도민이 한 번이라도 있던 시군구", P[has])):
        a = sub[sub[f"{k}|stock0"] >= 5].copy()
        a["cr"] = a[f"{k}|close"] / a[f"{k}|stock0"] * 100  # 폐업률 %
        a["nr"] = a[f"{k}|new"] / a[f"{k}|stock0"] * 100  # 신규율 %
        a["post"] = (a.y >= 2025).astype(float)
        m1 = M.hdfe(a, "cr", ["lx"], ["g", "gy"], "g")
        m2 = M.hdfe(a, "nr", ["lx"], ["g", "gy"], "g")
        out[f"{k} / {lab}"] = {"폐업률(%p) ← log(1+전년말 외도민)": pc(m1, "lx"), "신규율(%p) ← 같은": pc(m2, "lx"),
                               "시군구": int(a.g.nunique()), "관측": int(len(a)), "평균 폐업률": round(float(a.cr.mean()), 2)}
        print(k, lab, out[f"{k} / {lab}"], flush=True)
# 이중차분: 공지 후 급증 (2024→2026 말 로그 증가) × 2025년 이후
st = P.pivot_table(index="g", columns="y", values="외도민|stock0")
jump = (np.log1p(st[2026]) - np.log1p(st[2024])).rename("jump")  # stock0 of 2026 = 2025년 말, of 2024 = 2023년 말
for k in ([] if len(sys.argv) > 2 else ["기존 숙박업 전체", "여관·여인숙", "호텔(일반·관광·소형·가족)"]):
    a = P[P[f"{k}|stock0"] >= 5].join(jump, on="g").copy()
    a["cr"] = a[f"{k}|close"] / a[f"{k}|stock0"] * 100
    a["ep"] = a.jump * (a.y >= 2025)
    for yy in range(2017, 2027):
        a[f"e{yy}"] = a.jump * (a.y == yy)
    m = M.hdfe(a, "cr", ["ep"], ["g", "gy"], "g")
    me = M.hdfe(a, "cr", [f"e{yy}" for yy in range(2017, 2027) if yy != 2023], ["g", "gy"], "g")
    out[f"DID {k}"] = {"폐업률(%p) ← 급증×2025~26": pc(m, "ep"), "사건연구(2023=0)": {str(yy): ([0, 0] if yy == 2023 else pc(me, f"e{yy}")[:2]) for yy in range(2017, 2027)}}
    print("DID", k, out[f"DID {k}"], flush=True)
# 호텔 운영 (문체부 호텔업 운영현황 2021~2024, 시군구×등급): 가동률·ADR·RevPAR
h = pd.read_csv(f"{S}/hotel_ops.csv")
h = h[(h.n > 0) & h.sgg.notna() & (h.grade == "전체")].copy()
h["sido"] = h.sido.map({v[:2] if k != "전남광주통합특별시" else "X": k for k, v in M.SIDO.items()} | {k: v for k, v in M.SIDO.items()})
hs = P[["시도", "시군구", "y", "외도민|stock0"]].copy()
hs["y"] = hs.y - 1; hs = hs.rename(columns={"외도민|stock0": "xd"})  # stock0 of y+1 = y년 말
h = h.merge(hs, left_on=["year", "sido", "sgg"], right_on=["y", "시도", "시군구"], how="inner")
h["lx"] = np.log1p(h.xd); h["g"] = h.sido + h.sgg; h["gy"] = h.sido + h.year.astype(str); h["cl"] = h.sido + h.sgg
for yv in ("occ", "adr", "revpar"):
    a = h[h[yv].notna() & (h[yv] > 0)].copy()
    a["yv"] = np.log(a[yv]) if yv != "occ" else a[yv]
    m = M.hdfe(a, "yv", ["lx"], ["g", "gy"], "cl")
    out[f"호텔 {yv}"] = {"계수 ← log(1+연말 외도민)": pc(m, "lx"), "관측": int(len(a)), "시군구": int(a.cl.nunique()), "단위": "가동률 %p" if yv == "occ" else "로그(×100=%)"}
    print("호텔", yv, out[f"호텔 {yv}"], flush=True)
json.dump(out, open(f"{S}/rs/a4_displace.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
