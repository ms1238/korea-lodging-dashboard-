"""민박 증가와 지가변동률 (2022년 엔데믹 이후): writes site/minbak_land.json for the 정책 맥락 › 민박과 지가 tab.

Run by hand, like vworld_land.py (the daily workflow does not run it); needs pandas, scipy and statsmodels on top of
requirements.txt:

    pip install pandas scipy statsmodels requests
    DATA_GO_KR_KEY=... python scripts/minbak_land.py

Inputs
- The deployed dashboard: data/download/lodging.csv.gz (인허가 records with 법정동, 인허가일, 폐업일) for the year-end stock of
  외국인관광 도시민박업 + 농어촌민박업 per 법정동, and data/meta.json + data/visits.json for 시군구 방문자 연인원 (외지인 + 외국인).
- 한국부동산원 R-ONE (연) 지역별 지가변동률 (A_2024_00902, 시도 > 시군구 > 읍면동). Without a key R-ONE only answers a
  sample of five rows, except when one class ID is asked for, so the class IDs in RANGES are asked one by one (two calls each:
  2021~2025, then 2018~2020). The IDs follow the 시도 > 시군구 > 읍면동 order; RANGES holds every 시군구 and every 읍면동
  (about 5,500 IDs, 40 minutes the first time). Answers are kept in raw/minbak_land_reb.json.
- The 건물용도·용도지역 of each 외도민 record (from its 인허가 data) for the building mix of 외도민. The housing mix and age
  of the dongs themselves (건축물대장, data.go.kr 건축HUB 건축물대장정보 서비스) are not used yet.
- 서울시 부동산 전월세가 정보 (서울 열린데이터광장 OA-21276, one zip per year, no key; kept in raw/seoul_rent_<year>.zip) for
  the rent of 단독다가구·연립다세대 (아파트·오피스텔 as checks) per 법정동.
- 국토교통부 연립다세대·단독다가구·아파트 전월세 실거래 API (data.go.kr RTMSDataSvcRHRent/SHRent/AptRent; DATA_GO_KR_KEY must be
  registered for all three) for 부산·대전, the same rent outside Seoul: about 6,100 calls, 15 minutes the first time, kept in
  raw/rtms_rent/. Without the key the rent is Seoul only.

R-ONE gives many 읍면동 the same series (dongs with few sample parcels are priced as one group), so the panel treats each
group of dongs with an identical 2018~2025 series in one 시군구 as one unit, and a control may not share the treated dong's series.
"""
import codecs
import io
import json
import os
import threading
import time
import xml.etree.ElementTree as ET
import zipfile
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pandas as pd
import requests
import statsmodels.api as sm
import statsmodels.formula.api as smf
from scipy import linalg, stats

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
SITE = "https://ms1238.github.io/korea-lodging-dashboard-/data/"
REB = "https://www.reb.or.kr/r-one/openapi/SttsApiTblData.do"
CACHE = os.path.join(ROOT, "raw", "minbak_land_reb.json")
OUT = os.path.join(ROOT, "site", "minbak_land.json")
RANGES = [(510000, 510430), (530000, 536100)]  # 시도·시군구, 전국 읍면동
YEARS, PRE, POST = list(range(2018, 2026)), [2018, 2019, 2020, 2021], [2022, 2023, 2024, 2025]
RENT = "https://datafile.seoul.go.kr/bigfile/iot/inf/nio_download.do?&useCache=false"
RENT_SEQ = {2018: 31, 2019: 32, 2020: 33, 2021: 34, 2022: 36, 2023: 38, 2024: 39, 2025: 40}  # OA-21276 file numbers (서울특별시_전월세가_<연도>.zip)
RENT_RATE = 0.05  # 보증금 → 월세 전환율 (연): 환산 월세 = 월세 + 보증금 × 5% / 12
RENT_SIDO = {"서울특별시": 10, "부산광역시": 5, "대전광역시": 5}  # 임대료를 보는 시도: 외도민 순증 상위 몇 개 동을 표에 보일지
RTMS = "https://apis.data.go.kr/1613000/RTMSDataSvc{0}Rent/getRTMSDataSvc{0}Rent"  # 국토교통부 전월세 실거래 (data.go.kr, DATA_GO_KR_KEY)
RTMS_KIND = {"RH": "연립다세대", "SH": "단독다가구", "Apt": "아파트"}
RTMS_SGG = {"부산광역시": {"26110": "중구", "26140": "서구", "26170": "동구", "26200": "영도구", "26230": "부산진구", "26260": "동래구", "26290": "남구",
                          "26320": "북구", "26350": "해운대구", "26380": "사하구", "26410": "금정구", "26440": "강서구", "26470": "연제구", "26500": "수영구",
                          "26530": "사상구", "26710": "기장군"},
            "대전광역시": {"30110": "동구", "30140": "중구", "30170": "서구", "30200": "유성구", "30230": "대덕구"}}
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


def seoul_rent():
    """서울 전월세 계약 one row per contract, 계약일 2018~2025. A year's file also holds contracts filed late from earlier
    years, so contracts in two files are kept once."""
    cols = ["자치구명", "법정동명", "층", "계약일", "전월세구분", "임대면적", "보증금(만원)", "임대료(만원)", "건축년도", "건물용도"]
    out = []
    for y, seq in RENT_SEQ.items():
        path = os.path.join(ROOT, "raw", f"seoul_rent_{y}.zip")
        if not os.path.exists(path):
            r = requests.post(RENT, data={"infId": "OA-21276", "seqNo": "", "seq": seq, "infSeq": 3}, timeout=600,
                              headers={"Referer": "https://data.seoul.go.kr/dataList/OA-21276/S/1/datasetView.do"})
            r.raise_for_status()
            if not r.content.startswith(b"PK"):
                raise RuntimeError(f"서울 전월세 {y}: 파일 번호 {seq}가 zip이 아님 (열린데이터광장 파일 목록이 바뀌었을 수 있음)")
            open(path, "wb").write(r.content)
        z = zipfile.ZipFile(path)
        raw = z.read(z.namelist()[0])
        try:  # 2023 is UTF-8, the other years CP949
            codecs.getincrementaldecoder("utf-8")().decode(raw[:200000], final=False)
            enc = "utf-8-sig"
        except UnicodeDecodeError:
            enc = "cp949"
        df = pd.read_csv(io.BytesIO(raw), encoding=enc, dtype=str, usecols=lambda c: c.strip('" ') in cols)
        df.columns = [c.strip('" ') for c in df.columns]
        out.append(df)
    d = pd.concat(out, ignore_index=True)
    for c in ("자치구명", "법정동명", "건물용도", "전월세구분", "계약일"):
        d[c] = d[c].str.strip()
    for c, k in (("층", "floor"), ("임대면적", "area"), ("보증금(만원)", "dep"), ("임대료(만원)", "rent"), ("건축년도", "built")):
        d[k] = pd.to_numeric(d[c].str.replace(",", "").str.strip(), errors="coerce")
    d["area"] = d.area.round(2)
    d = d.drop_duplicates(["자치구명", "법정동명", "floor", "계약일", "전월세구분", "area", "dep", "rent", "built", "건물용도"])
    d["y"] = pd.to_numeric(d.계약일.str[:4], errors="coerce")
    return d[d.y.between(2018, 2025) & d.자치구명.notna() & d.법정동명.notna() & d.전월세구분.isin(["전세", "월세"])]


_rtms = threading.local()


def rtms_month(key, kind, lawd, ym):
    """Every 전월세 contract of one 유형, 시군구 and month: list of item dicts (pages of 1,000). Each thread keeps one connection open:
    a new connection through the proxy often stalls, a kept one answers in about a second."""
    _rtms.s = getattr(_rtms, "s", None) or requests.Session()
    items, page = [], 1
    while True:
        for attempt in range(10):
            try:
                root = ET.fromstring(_rtms.s.get(RTMS.format(kind), params={"serviceKey": key, "LAWD_CD": lawd, "DEAL_YMD": ym, "numOfRows": 1000,
                                                                             "pageNo": page}, timeout=(5, 60)).content)
                break
            except (requests.RequestException, ET.ParseError):
                time.sleep(1 + 2 * attempt)
        else:
            raise RuntimeError(f"전월세 {kind} {lawd} {ym}: 연결 실패")
        code = root.findtext(".//resultCode") or root.findtext(".//returnReasonCode")
        if code not in ("000", "00"):
            raise RuntimeError(f"전월세 {kind} {lawd} {ym}: {root.findtext('.//resultMsg') or root.findtext('.//errMsg')} (DATA_GO_KR_KEY에 활용신청이 필요할 수 있음)")
        items += [{c.tag: (c.text or "").strip() for c in it} for it in root.iter("item")]
        if page * 1000 >= int(root.findtext(".//totalCount") or 0):
            return items
        page += 1


def rtms_rent():
    """부산·대전 전월세 계약 (2018~2025년 계약월) from the 국토교통부 API, in the columns of seoul_rent() plus 시도; None without
    DATA_GO_KR_KEY. Each 유형·시군구 is kept in raw/rtms_rent/<유형>_<시군구코드>.json, so a stopped run continues."""
    key = os.environ.get("DATA_GO_KR_KEY")
    if not key:
        print("DATA_GO_KR_KEY가 없어 부산·대전 임대료는 건너뜀", flush=True)
        return None
    os.makedirs(os.path.join(ROOT, "raw", "rtms_rent"), exist_ok=True)
    months = [f"{y}{m:02d}" for y in YEARS for m in range(1, 13)]
    rows = []
    with ThreadPoolExecutor(4) as p:
        for sido, sggs in RTMS_SGG.items():
            for lawd, gu in sggs.items():
                for kind, label in RTMS_KIND.items():
                    path = os.path.join(ROOT, "raw", "rtms_rent", f"{kind}_{lawd}.json")
                    have = json.load(open(path, encoding="utf-8")) if os.path.exists(path) else {}
                    todo = [ym for ym in months if ym not in have]
                    if todo:
                        have.update(zip(todo, p.map(lambda ym: rtms_month(key, kind, lawd, ym), todo)))
                        json.dump(have, open(path, "w", encoding="utf-8"), ensure_ascii=False)
                        print(f"전월세 {label} {sido} {gu}: {sum(map(len, have.values())):,}건", flush=True)
                    for ym, items in have.items():
                        for it in items:
                            rows.append([sido, gu, it.get("umdNm", ""), it.get("floor"), int(ym[:4]), it.get("monthlyRent"), it.get("deposit"),
                                         it.get("excluUseAr") or it.get("totalFloorAr"), it.get("buildYear"), label])
    d = pd.DataFrame(rows, columns=["시도", "자치구명", "법정동명", "floor", "y", "rent", "dep", "area", "built", "건물용도"])
    for c in ("floor", "rent", "dep", "area", "built"):
        d[c] = pd.to_numeric(d[c].astype(str).str.replace(",", "").str.strip(), errors="coerce")
    d["전월세구분"] = np.where(d.rent > 0, "월세", "전세")
    return d[d.법정동명 != ""]


def rent(st):
    """서울·부산·대전 법정동의 외도민 증가 (2021→2025 로그)와 ㎡당 환산 월세 (로그) 헤도닉 이중차분: 면적·건물 나이·층 통제, 법정동×유형 및
    자치구×연도×유형×전세/월세 고정효과, 법정동 군집 표준오차. 도시마다 따로, 그리고 세 도시를 합쳐서."""
    s = st[st.시도.isin(RENT_SIDO)].pivot_table(index=["시도", "시군구", "읍면동"], columns="연도", values="외도민", fill_value=0)
    X = (np.log1p(s[2025]) - np.log1p(s[2021])).rename("X")
    d = pd.concat([seoul_rent().assign(시도="서울특별시"), rtms_rent()], ignore_index=True)
    d = d[d.area.between(10, 200) & (d.dep >= 0) & (d.rent >= 0)].copy()
    d["cm"] = d.rent + d.dep * RENT_RATE / 12
    d = d[d.cm > 0]
    d["ly"] = np.log(d.cm / d.area)
    d = d[d.groupby(["시도", "건물용도"]).ly.transform(lambda v: v.between(v.quantile(.01), v.quantile(.99)))]
    d = d.join(X, on=["시도", "자치구명", "법정동명"]).fillna({"X": 0})
    age = (d.y - d.built).where(d.built.between(1900, 2026))
    band = lambda v, bins: pd.cut(v, bins).cat.add_categories("미상").fillna("미상")  # 건축년도·층이 빈 계약도 한 구간 (단독다가구는 층이 모두 빔)
    dm = pd.get_dummies(pd.DataFrame({"a": band(age, [-5, 4, 9, 19, 29, 200]), "f": band(d.floor, [-10, 0, 1, 3, 6, 1000])})).astype(float)
    d = pd.concat([d, dm], axis=1)
    d["lna"] = np.log(d.area)
    ctrl = ["lna"] + list(dm.columns)  # 겹치는 구간 더미는 hdfe가 뺌
    d["dong"] = pd.factorize(d.시도 + d.자치구명 + " " + d.법정동명)[0]
    d["fe1"] = pd.factorize(d.시도 + d.자치구명 + " " + d.법정동명 + d.건물용도)[0]
    d["fe2"] = pd.factorize(d.시도 + d.자치구명 + d.y.astype(str) + d.건물용도 + d.전월세구분)[0]
    d["ep"] = d.X * (d.y >= 2022)
    for y in YEARS:
        d[f"e{y}"] = d.X * (d.y == y)
    fit = lambda df, xs: hdfe(df, "ly", xs + ctrl, ["fe1", "fe2"], "dong")
    pc = lambda m, k: [round(float(m.params[k]) * 100, 2), round(float(m.bse[k]) * 100, 2), round(float(m.tvalues[k]), 2), round(float(m.pvalues[k]), 3)]  # % (로그×100)
    row = lambda df, m: pc(m, "ep") + [int(len(df)), int(df.dong.nunique())]

    def did(d):
        low = d[d.건물용도.isin(["단독다가구", "연립다세대"])]
        specs = {"저층 주거(단독다가구+연립다세대)": row(low, fit(low, ["ep"]))}
        for lab, sub in (("단독다가구", d[d.건물용도 == "단독다가구"]), ("연립다세대", d[d.건물용도 == "연립다세대"]),
                         ("저층 주거 전세만", low[low.전월세구분 == "전세"]), ("저층 주거 월세만", low[low.전월세구분 == "월세"])):
            specs[lab] = row(sub, fit(sub, ["ep"]))
        # 거래가 많은 동에 끌리지 않게: 특성·자치구×연도 효과를 뺀 잔차를 법정동×연도 평균으로 모아 동마다 같은 무게로
        r1 = hdfe(low, "ly", ctrl, ["fe2"], "dong")
        low = low.assign(res=r1.resid)
        dy = low.groupby(["dong", "시도", "자치구명", "법정동명", "y"]).agg(res=("res", "mean"), n=("res", "size"), X=("X", "first")).reset_index()
        dy = dy[dy.n >= 5]
        dy["ep"], dy["gy"] = dy.X * (dy.y >= 2022), pd.factorize(dy.시도 + dy.자치구명 + dy.y.astype(str))[0]
        specs["저층 주거, 동×연도 평균(동마다 같은 무게)"] = pc(hdfe(dy, "res", ["ep"], ["dong", "gy"], "dong"), "ep") + [int(dy.n.sum()), int(dy.dong.nunique())]
        for lab, sub in (("아파트 (외도민이 거의 없는 비교 대상)", d[d.건물용도 == "아파트"]), ("오피스텔", d[d.건물용도 == "오피스텔"])):
            if len(sub):  # 부산·대전은 오피스텔을 받지 않음
                specs[lab] = row(sub, fit(sub, ["ep"]))
        m_es = fit(low, [f"e{y}" for y in YEARS if y != 2021])
        es = {str(y): ([0, 0] if y == 2021 else pc(m_es, f"e{y}")[:2]) for y in YEARS}
        return {"specs": specs, "es": es}, low

    regions, top = {}, []
    for sido, n_top in RENT_SIDO.items():
        if not (d.시도 == sido).any():
            continue
        regions[sido[:2]], low = did(d[d.시도 == sido])
        # 외도민 순증 상위 동: 자치구 평균 대비 저층 임대료(잔차)의 사전(2018~21) → 사후(2022~25) 변화
        v = s.loc[sido].assign(순증=lambda t: t[2025] - t[2021])
        for (g, e), r in v.sort_values("순증", ascending=False).head(n_top).iterrows():
            x = low[(low.자치구명 == g) & (low.법정동명 == e)]
            pre, post = x[x.y <= 2021].res.mean(), x[x.y >= 2022].res.mean()
            top.append([sido[:2], g, e, int(r[2021]), int(r[2025]), round(float((post - pre) * 100), 1) if len(x) else None, int(len(x))])
    if len(regions) > 1:
        regions["세 도시 합산"] = did(d[d.건물용도 != "오피스텔"])[0]  # 오피스텔은 서울만 받음
    return {"rate": RENT_RATE * 100, "regions": regions, "top": top}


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
    """OLS of y on xs after absorbing the fixed effects `fes` (alternating projections); SE clustered by `cl`.
    Controls that the fixed effects and the other columns already span are left out (pivoted QR), which keeps the fit."""
    z = df[[y] + xs].astype(float).copy()
    for _ in range(500):
        prev = z.copy()
        for f in fes:
            z = z - z.groupby(df[f]).transform("mean")
        if (z - prev).abs().max().max() < 1e-10:
            break
    _, r, piv = linalg.qr(z[xs].values, mode="economic", pivoting=True)
    xs = [xs[i] for i in sorted(piv[:int((np.abs(np.diag(r)) > 1e-8 * abs(r[0, 0])).sum())])]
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
           "bldg": buildings(picks), "rent": rent(st)}
    json.dump(out, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print(json.dumps({k: out[k] for k in ("pooled",)}, ensure_ascii=False), json.dumps(panel["cdid"]), json.dumps(sgg["med"], ensure_ascii=False))
    for p in pairs:
        print(p["grp"], p["sgg"], p["treat"], p["tn"], "vs", p["ctrl"], p["cn"], "DID", p["did"], p["did_t"], p["did_p"])


if __name__ == "__main__":
    main()
