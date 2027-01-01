# A1: 외도민 인허가 급증이 양성화(등록 전환)인지 수요 반응인지 — 인허가 시점과 외래객 대비 비율
import csv, gzip, json, sys, collections, datetime as dt
S = sys.argv[1]
rows = list(csv.DictReader(gzip.open(f"{S}/lodging.csv.gz", "rt", encoding="utf-8-sig")))
arr = json.load(open(f"{S}/live/arrivals.json"))
A = dict(zip(arr["months"], arr["total"]))
def ym(d): return d[:4] + d[5:7] if d else None
per = collections.defaultdict(lambda: collections.Counter())
for r in rows:
    m = ym(r["인허가일"])
    if m: per[r["업종"]][m] += 1
types = ["외국인관광 도시민박업", "농어촌민박업", "한옥체험업", "관광펜션업", "호스텔업", "숙박업(생활)"]
# half-year: permits/month, arrivals/month, permits per 100k arrivals
def half(m): return m[:4] + ("H1" if int(m[4:]) <= 6 else "H2")
H = collections.defaultdict(lambda: collections.Counter()); HA = collections.Counter(); HN = collections.Counter()
for m, a in A.items():
    if m >= "201801": HA[half(m)] += a; HN[half(m)] += 1
for t in types:
    for m, c in per[t].items():
        if m in A and m >= "201801": H[t][half(m)] += c
print("half | months | arrivals/mo(만) | " + " | ".join(f"{t[:6]} /mo" for t in types) + " | 외도민 per 10만 arrivals")
for h in sorted(HN):
    n = HN[h]
    print(h, n, round(HA[h] / n / 1e4, 1), *[round(H[t][h] / n, 1) for t in types], round(H[types[0]][h] / HA[h] * 1e5, 2))
# monthly 외도민 around the key dates
print("\nmonthly 외도민 2024-01..2026-12 (permits, arrivals만, per10만)")
for y in (2024, 2025, 2026):
    print(y, " ".join(f"{m:02d}:{per[types[0]][f'{y}{m:02d}']}/{round(A.get(f'{y}{m:02d}',0)/1e4)}" for m in range(1, 13)))
# weekly around 2025-10-16 deadline and 2024-07-10 announcement
w = collections.Counter()
for r in rows:
    if r["업종"] == types[0] and r["인허가일"]:
        d = dt.date.fromisoformat(r["인허가일"])
        for key, day in (("공지 2024-07-10", dt.date(2024, 7, 10)), ("기존숙소 마감 2025-10-16", dt.date(2025, 10, 16))):
            k = (d - day).days // 7
            if -12 <= k < 12: w[(key, k)] += 1
for key in ("공지 2024-07-10", "기존숙소 마감 2025-10-16"):
    print("\nweekly", key, " ".join(f"{k:+d}:{w[(key,k)]}" for k in range(-12, 12)))
print("\nlast permit date", max(r["인허가일"] for r in rows if r["인허가일"]))
