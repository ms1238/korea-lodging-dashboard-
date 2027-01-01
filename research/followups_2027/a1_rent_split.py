# A1 보강: 외도민 증가를 에어비앤비 공지(2024-07-10) 전·후로 나눠 저층 주거 임대료 이중차분을 다시 추정.
# 공지 전 증가(2022~2024.6)는 강제 등록(양성화)이 섞일 여지가 적은 증가. minbak_land.py의 자료·추정기를 그대로 씀.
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
out = {"n": int(len(d)), "dongs": int(d.dong.nunique())}
for lab, xs in (("원래 (2021→2025 전체 증가)", ["ep"]), ("공지 전 증가만", ["epE"]), ("공지 전·후 함께", ["epE", "epL"]), ("공지 전 + 공지 후(2025년만 사후)", ["epE", "epL25"])):
    m = M.hdfe(d, "ly", xs + ctrl, ["fe1", "fe2"], "dong")
    out[lab] = {x: pc(m, x) for x in xs}
    print(lab, out[lab], flush=True)
# 사건연구: 공지 전 증가 × 연도 (2021 기준)
for y in M.YEARS:
    d[f"e{y}"] = d.XE * (d.y == y)
m = M.hdfe(d, "ly", [f"e{y}" for y in M.YEARS if y != 2021] + ctrl, ["fe1", "fe2"], "dong")
out["es_early"] = {str(y): ([0, 0] if y == 2021 else pc(m, f"e{y}")[:2]) for y in M.YEARS}
print("사건연구(공지 전 증가)", out["es_early"], flush=True)
# 시도 나눠: 서울, 부산, 그 밖
for name, part in (("서울", d.시도 == "서울특별시"), ("부산", d.시도 == "부산광역시"), ("서울·부산 밖", ~d.시도.isin(["서울특별시", "부산광역시"]))):
    sub = d[part]
    if sub.loc[sub.XE > 0, "dong"].nunique() >= 10:
        m = M.hdfe(sub, "ly", ["epE", "epL"] + ctrl, ["fe1", "fe2"], "dong")
        out[f"{name}: 공지 전·후 함께"] = {x: pc(m, x) for x in ("epE", "epL")} | {"n": int(len(sub)), "treated_dongs_early": int(sub.loc[sub.XE > 0, "dong"].nunique())}
        print(name, out[f"{name}: 공지 전·후 함께"], flush=True)
json.dump(out, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("done", flush=True)
