# B 축제 통합: 2026년 축제 달의 체류·소비 지표 (관광수요지수, 시군구×월), 축제 유형·주변 객실별 차이
import sys, json, re, datetime as dt, collections
sys.path.insert(0, __import__("os").path.join(__import__("os").path.dirname(__import__("os").path.abspath(__file__)), "..", "..", "scripts"))
import numpy as np, pandas as pd
import minbak_land as M
S = sys.argv[1]
F = json.load(open(f"{S}/live/festivals.json"))["f"]
meta = json.load(open(f"{S}/live/meta.json"))
K = json.load(open(f"{S}/live/kto_index.json"))
MS, IX = K["months"], [c for c, _ in K["ix"]]
d8 = lambda x: dt.date(x // 10000, x // 100 % 100, x % 100)
FOOD = re.compile(r"음식|먹거리|맛|푸드|food|김밥|라면|만두|떡볶이|빵|막걸리|와인|맥주|치맥|한우|대게|굴|전어|새우|딸기|사과|포도|고추|마늘|인삼|곶감|한과|쌀|송이|버섯|수박|참외|토마토|멜론|감자|옥수수|커피|녹차|젓갈|김치|떡|국수|냉면|순대|대하|꽃게|오징어|멸치|미역|전복|장어|한돈|치킨|고기|바비큐|알밤|대추|블루베리|복숭아|매실|유자|한라봉|감귤|고구마|호박|양파|두부|굴비|과메기|홍어|한방|약초|약령|디저트|야시장|푸드트럭", re.I)
NATURE = re.compile(r"꽃|벚|유채|튤립|장미|국화|단풍|억새|철쭉|매화|산수유|해바라기|연꽃|코스모스|수국|라벤더|진달래|동백|핑크뮬리|메밀|갈대|얼음|빙어|송어|반딧불|나비|눈|바다|해변|해수욕|갯벌|머드|산천어")
CULT = re.compile(r"문화제|전통|민속|역사|예술제|음악|재즈|국악|영화제|불꽃|빛|등축제|미디어아트|록|락|뮤직|합창|농악|탈춤|제례")
ev = []
for f in F:
    name, si, gi = f[2], f[3], f[4]
    if si is None or gi is None:
        continue
    for a, b in f[5]:
        da, db = d8(a), d8(b)
        days = (db - da).days + 1
        if days > 15 or not (dt.date(2026, 1, 1) <= da <= dt.date(2026, 11, 30)):
            continue
        cnt = collections.Counter(f"{(da + dt.timedelta(i)).year}{(da + dt.timedelta(i)).month:02d}" for i in range(days))
        ym = cnt.most_common(1)[0][0]
        ev.append({"key": f"{si}:{gi}", "ym": ym, "name": name, "days": days, "night": (f[11] or [None])[0],
                   "food": bool(FOOD.search(name)), "nature": bool(NATURE.search(name)), "cult": bool(CULT.search(name)),
                   "r10": (f[10] or [None, None])[1]})
E = pd.DataFrame(ev)
print("2026년 1~11월, 15일 이하 회차", len(E), "| 먹거리", int(E.food.sum()), "자연", int(E.nature.sum()), "문화", int(E.cult.sum()),
      "야간", int((E.night == 1).sum()), "3일 이상", int((E.days >= 3).sum()), flush=True)
r10med = E.r10.median()
E["lowroom"] = E.r10 < r10med
# 시군구×월 패널
keys = [k for k in K["v"] if ":" in k]
sidos = [s["name"] for s in meta["sido"]]
metro = lambda k: sidos[int(k.split(":")[0])] in ("서울특별시", "부산광역시", "대구광역시", "인천광역시", "대전광역시", "울산광역시") or meta["sido"][int(k.split(":")[0])]["sgg"][int(k.split(":")[1])].endswith("구")
mi = [i for i, m in enumerate(MS) if "202601" <= m <= "202611"]
rows = []
for k in keys:
    v = K["v"][k]
    for i in mi:
        r = {"key": k, "ym": MS[i], "sido": k.split(":")[0], "metro": metro(k)}
        for c in ("2102", "2103", "2104", "21", "2201"):
            r[c] = v[IX.index(c)][i]
        rows.append(r)
P = pd.DataFrame(rows)
g = E.groupby(["key", "ym"])
agg = pd.DataFrame({"F": g.size().clip(upper=1), "Ffood": g.food.max(), "Fnonfood": g.apply(lambda t: (~t.food).any()),
                    "Fnight": g.apply(lambda t: (t.night == 1).any()), "Fday": g.apply(lambda t: (t.night == 0).all()),
                    "Flong": g.apply(lambda t: (t.days >= 3).any()), "Fshort": g.apply(lambda t: (t.days <= 2).all()),
                    "Fnature": g.nature.max(), "Fcult": g.cult.max(),
                    "Flow": g.apply(lambda t: t.lowroom.all()), "Fhigh": g.apply(lambda t: (~t.lowroom).any())}).astype(float).reset_index()
P = P.merge(agg, on=["key", "ym"], how="left").fillna({c: 0 for c in agg.columns if c not in ("key", "ym")})
P["sm"] = P.sido + P.ym
print("시군구", P.key.nunique(), "시군구×월", len(P), "축제 있는 시군구×월", int(P.F.sum()), flush=True)
pc = lambda m, k: [round(float(m.params[k]), 2), round(float(m.bse[k]), 2), round(float(m.tvalues[k]), 2), round(float(m.pvalues[k]), 3)]
NAMES = {"2102": "숙박 비중", "2103": "1박 방문자", "2104": "2박 방문자", "21": "관광 체류 강도", "2201": "외지인 소비액"}
out = {"events": int(len(E)), "cells": int(P.F.sum()), "r10_median": float(r10med)}
specs = {"축제 있음": ["F"], "먹거리 / 그 밖": ["Ffood", "Fnonfood"], "야간 운영 / 낮만": ["Fnight", "Fday"], "3일 이상 / 1~2일": ["Flong", "Fshort"],
         "자연·계절": ["Fnature"], "문화·예술": ["Fcult"], "주변 10km 객실 적음(중앙값 미만) / 많음": ["Flow", "Fhigh"]}
for samp, sub in (("전체 시군구", P), ("비대도시 시·군", P[~P.metro])):
    for c, nm in NAMES.items():
        a = sub[sub[c].notna()].copy()
        # 지표 수준이 시군구마다 달라 시군구 고정효과 + 시도×월 고정효과, 표준오차는 시군구 군집
        res = {}
        for lab, xs in specs.items():
            m = M.hdfe(a, c, xs, ["key", "sm"], "key")
            res[lab] = {x: pc(m, x) for x in xs}
        sd = float(a.groupby("key")[c].transform(lambda v: v - v.mean()).std())
        out[f"{samp} | {nm}"] = {"시군구 안 표준편차": round(sd, 2), **res}
        print(samp, nm, "sd", round(sd, 2), json.dumps(res, ensure_ascii=False), flush=True)
json.dump(out, open(f"{S}/rs/b_fest.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
E.to_csv(f"{S}/rs/b_fest_events.csv", index=False)
