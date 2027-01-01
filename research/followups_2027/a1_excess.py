import csv, gzip, json, sys, collections
S = sys.argv[1]
rows = list(csv.DictReader(gzip.open(f"{S}/lodging.csv.gz", "rt", encoding="utf-8-sig")))
A = dict(zip(*[json.load(open(f"{S}/live/arrivals.json"))[k] for k in ("months", "total")]))
P = collections.Counter(r["인허가일"][:4] + r["인허가일"][5:7] for r in rows if r["업종"] == "외국인관광 도시민박업" and r["인허가일"])
rng = lambda a, b: [m for m in sorted(A) if a <= m <= b and A[m] > 0]
rate = lambda ms: sum(P[m] for m in ms) / sum(A[m] for m in ms)
post = rng("202407", "202611")
act = sum(P[m] for m in post)
print("사후 2024.07~2026.11 실제 인허가", act, "개월", len(post))
for lab, ms in (("코로나 전 2018~2019", rng("201801", "201912")), ("회복기 2023.01~2024.06", rng("202301", "202406")), ("회복기 후반 2024.01~2024.06", rng("202401", "202406"))):
    r = rate(ms); exp = r * sum(A[m] for m in post)
    print(f"{lab}: 외래객 10만 명당 {r*1e5:.2f}건 → 기대 {exp:.0f}건, 초과 {act-exp:.0f}건 ({(act-exp)/act*100:.0f}%)")
# 단계별: 공지 전 / 신규 숙소 규정(2024.10) 후 / 기존 숙소 마감(2025.10.16) 후
for lab, a, b in (("2024.01~06 (공지 전)", "202401", "202406"), ("2024.07~10 (공지~신규 규정 전)", "202407", "202410"), ("2024.11~2025.10 (신규 숙소 규정 후)", "202411", "202510"), ("2025.11~2026.11 (기존 숙소 마감 후)", "202511", "202611")):
    ms = rng(a, b); print(lab, "월평균", round(sum(P[m] for m in ms) / len(ms)), "건, 외래객 10만 명당", round(rate(ms) * 1e5, 1))
