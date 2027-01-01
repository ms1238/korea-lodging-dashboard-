# 부산에서 나온 "같은 동 단독다가구 월세 > 연립다세대 월세" 신호가 다른 지역에도 있는가.
# 외도민 공지 전 증가(2021 → 2024.6) 기준, 저층 주거를 단독다가구·연립다세대 × 전세·월세로 나눈 이중차분과 같은 동·같은 해 삼중차분.
import os, sys, json
sys.path.insert(0, __import__("os").path.join(__import__("os").path.dirname(__import__("os").path.abspath(__file__)), "..", "..", "scripts"))
import numpy as np, pandas as pd
import minbak_land as M

df = pd.read_csv(sys.argv[1], dtype=str)
df = df[df["업종대분류"] == "외국인관광 도시민박업"].copy()
df["p"], df["c"] = pd.to_datetime(df["인허가일"], errors="coerce"), pd.to_datetime(df["폐업일"], errors="coerce")
df = df[df["p"].notna() & ~((df["영업상태"] == "폐업") & df["c"].isna())]
df["읍면동"] = df["읍면동"].fillna("")
cuts = {"s21": "2021-12-31", "s24": "2024-06-30", "s25": "2025-12-31"}
g = df.groupby(["시도", "시군구", "읍면동"])
st = pd.DataFrame({k: g.apply(lambda t, e=pd.Timestamp(v): int(((t.p <= e) & (t.c.isna() | (t.c > e))).sum())) for k, v in cuts.items()})
st.index.names = ["시도", "자치구명", "법정동명"]
X = pd.DataFrame({"X": np.log1p(st.s25) - np.log1p(st.s21), "XE": np.log1p(st.s24) - np.log1p(st.s21), "XL": np.log1p(st.s25) - np.log1p(st.s24)})
print("동 수", len(st), "증가 동: 전체", int((X.X > 0).sum()), "공지 전", int((X.XE > 0).sum()), "공지 후", int((X.XL > 0).sum()),
      "| 순증 합계 공지 전", int((st.s24 - st.s21).sum()), "공지 후", int((st.s25 - st.s24).sum()), flush=True)

cols = ["시도", "자치구명", "법정동명", "floor", "y", "rent", "dep", "area", "built", "건물용도", "전월세구분"]
sgg = set(df[["시도", "시군구"]].itertuples(index=False, name=None))
d = pd.concat([M.seoul_rent().assign(시도="서울특별시")[cols], M.rtms_rent(sgg)], ignore_index=True)
d = d[d.건물용도.isin(["단독다가구", "연립다세대"])]
d = d[d.area.between(10, 200) & (d.dep >= 0) & (d.rent >= 0)].copy()
d["cm"] = d.rent + d.dep * M.RENT_RATE / 12
d = d[d.cm > 0]
d["ly"] = np.log(d.cm / d.area)
d = d[d.groupby(["시도", "건물용도"]).ly.transform(lambda v: v.between(v.quantile(.01), v.quantile(.99)))]
d = d.join(X, on=["시도", "자치구명", "법정동명"]).fillna({"X": 0, "XE": 0, "XL": 0})
age = (d.y - d.built).where(d.built.between(1900, 2026))
band = lambda v, bins: pd.cut(v, bins).cat.add_categories("미상").fillna("미상")
dm = pd.get_dummies(pd.DataFrame({"a": band(age, [-5, 4, 9, 19, 29, 200]), "f": band(d.floor, [-10, 0, 1, 3, 6, 1000])})).astype(np.float32)
d["lna"] = np.log(d.area)
d = pd.concat([d.drop(columns=["floor", "rent", "dep", "area", "built", "cm"]), dm], axis=1)
ctrl = ["lna"] + list(dm.columns)
d["dong"] = d.groupby(["시도", "자치구명", "법정동명"], sort=False).ngroup()
d["fe1"] = d.groupby(["dong", "건물용도"], sort=False).ngroup()
d["fe2"] = d.groupby(["시도", "자치구명", "y", "건물용도", "전월세구분"], sort=False).ngroup()
post = (d.y >= 2022)
d["ep"], d["epE"], d["epL"] = d.X * post, d.XE * post, d.XL * post
d["epL25"] = d.XL * (d.y >= 2025)  # 공지 후 증가는 2024년 하반기~2025년에 일어났으므로 2025년만 사후로 둔 변형
pc = lambda m, k: [round(float(m.params[k]) * 100, 3), round(float(m.bse[k]) * 100, 3), round(float(m.tvalues[k]), 2), round(float(m.pvalues[k]), 3)]
post = (d.y >= 2022)
d["epE"], d["epL"] = d.XE * post, d.XL * post
pc = lambda m, k: [round(float(m.params[k]) * 100, 2), round(float(m.bse[k]) * 100, 2), round(float(m.tvalues[k]), 2), round(float(m.pvalues[k]), 3)]
fit = lambda a: M.hdfe(a, "ly", ["epE", "epL"] + ctrl, ["fe1", "fe2"], "dong")
def ddd(sub):
    sub = sub[sub.groupby("dong").건물용도.transform(lambda v: v.nunique() == 2)].copy()
    sub["lo"] = (sub.건물용도 == "단독다가구").astype(np.float32)
    sub["fe3"] = pd.factorize(sub.dong.astype(np.int64) * 10000 + sub.y)[0]
    sub["ddd"], sub["dddL"] = sub.epE * sub.lo, sub.epL * sub.lo
    cl = []
    for c in ctrl:
        sub[f"c{c}"] = sub[c] * sub.lo; cl.append(f"c{c}")
    m = M.hdfe(sub, "ly", ["ddd", "dddL"] + ctrl + cl, ["fe1", "fe2", "fe3"], "dong")
    return {"공지 전": pc(m, "ddd"), "공지 후": pc(m, "dddL"), "n": int(len(sub)), "dongs": int(sub.dong.nunique())}
out = {}
REG = (("부산", d.시도 == "부산광역시"), ("서울", d.시도 == "서울특별시"), ("서울·부산 밖", ~d.시도.isin(["서울특별시", "부산광역시"])), ("부산 밖 전체", d.시도 != "부산광역시"))
for name, part in REG:
    r = {"공지 전 증가 동": int(d[part & (d.XE > 0)].dong.nunique())}
    for bt in ("단독다가구", "연립다세대"):
        for rt in ("월세", "전세"):
            r[f"{bt} {rt}"] = pc(fit(d[part & (d.건물용도 == bt) & (d.전월세구분 == rt)]), "epE")
    r["삼중차분 단독다가구 − 연립다세대, 월세"] = ddd(d[part & (d.전월세구분 == "월세")])
    r["삼중차분 단독다가구 − 연립다세대, 전세"] = ddd(d[part & (d.전월세구분 == "전세")])
    out[name] = r
    print(name, json.dumps(r, ensure_ascii=False), flush=True)
    json.dump(out, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False, indent=1)
