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
  registered for all three) for the same rent outside Seoul, every month: 부산·대전 and the other 시군구 with 민박 (RTMS_MORE;
  아파트 there only where there is 외도민). About 60,000 calls the first time, over the 10,000 a day of each API, so it takes
  about three days: a run stopped by the limit goes on from raw/rtms_rent/ the next day. Without the key the rent is Seoul only.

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
from types import SimpleNamespace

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
RENT_SIDO = {"서울특별시": 10, "부산광역시": 5, "대전광역시": 5}  # 임대료를 따로 보는 시도: 외도민 순증 상위 몇 개 동을 표에 보일지
RENT_OTHER_TOP = 10  # 그 밖의 지역을 묶어 보일 상위 동 수
RTMS = "https://apis.data.go.kr/1613000/RTMSDataSvc{0}Rent/getRTMSDataSvc{0}Rent"  # 국토교통부 전월세 실거래 (data.go.kr, DATA_GO_KR_KEY)
RTMS_KIND = {"RH": "연립다세대", "SH": "단독다가구", "Apt": "아파트"}
RTMS_SGG = {"부산광역시": {"26110": "중구", "26140": "서구", "26170": "동구", "26200": "영도구", "26230": "부산진구", "26260": "동래구", "26290": "남구",
                          "26320": "북구", "26350": "해운대구", "26380": "사하구", "26410": "금정구", "26440": "강서구", "26470": "연제구", "26500": "수영구",
                          "26530": "사상구", "26710": "기장군"},
            "대전광역시": {"30110": "동구", "30140": "중구", "30170": "서구", "30200": "유성구", "30230": "대덕구"}}
# 그 밖에 외도민·농어촌민박이 있는 시군구: 국토교통부가 지금 쓰는 시군구 코드 (2026년 인천 개편 구, 화성시 일반구, 전남광주통합특별시
# 12xxx; 과거 계약도 이 코드로 옮겨져 있음). 일반구는 인허가 자료처럼 시 이름으로 묶음. 하루 호출 한도 때문에 분기 마지막 달만 받음
RTMS_MORE = {
    "대구광역시": {"27110": "중구", "27140": "동구", "27170": "서구", "27200": "남구", "27230": "북구", "27260": "수성구", "27290": "달서구", "27710": "달성군",
              "27720": "군위군"},
    "인천광역시": {"28125": "제물포구", "28155": "영종구", "28177": "미추홀구", "28185": "연수구", "28200": "남동구", "28237": "부평구", "28245": "계양구", "28275": "서해구",
              "28290": "검단구", "28710": "강화군", "28720": "옹진군"},
    "울산광역시": {"31110": "중구", "31140": "남구", "31170": "동구", "31200": "북구", "31710": "울주군"},
    "세종특별자치시": {"36110": "세종특별자치시"},
    "경기도": {"41111": "수원시", "41113": "수원시", "41115": "수원시", "41117": "수원시", "41131": "성남시", "41133": "성남시", "41135": "성남시", "41150": "의정부시",
            "41171": "안양시", "41173": "안양시", "41192": "부천시", "41194": "부천시", "41196": "부천시", "41210": "광명시", "41220": "평택시", "41250": "동두천시",
            "41271": "안산시", "41273": "안산시", "41281": "고양시", "41285": "고양시", "41287": "고양시", "41290": "과천시", "41310": "구리시", "41360": "남양주시",
            "41370": "오산시", "41390": "시흥시", "41410": "군포시", "41430": "의왕시", "41450": "하남시", "41461": "용인시", "41463": "용인시", "41465": "용인시",
            "41480": "파주시", "41500": "이천시", "41550": "안성시", "41570": "김포시", "41591": "화성시", "41593": "화성시", "41595": "화성시", "41597": "화성시",
            "41610": "광주시", "41630": "양주시", "41650": "포천시", "41670": "여주시", "41800": "연천군", "41820": "가평군", "41830": "양평군"},
    "강원특별자치도": {"51110": "춘천시", "51130": "원주시", "51150": "강릉시", "51170": "동해시", "51190": "태백시", "51210": "속초시", "51230": "삼척시", "51720": "홍천군",
                "51730": "횡성군", "51750": "영월군", "51760": "평창군", "51770": "정선군", "51780": "철원군", "51790": "화천군", "51800": "양구군", "51810": "인제군",
                "51820": "고성군", "51830": "양양군"},
    "충청북도": {"43111": "청주시", "43112": "청주시", "43113": "청주시", "43114": "청주시", "43130": "충주시", "43150": "제천시", "43720": "보은군", "43730": "옥천군",
             "43740": "영동군", "43745": "증평군", "43750": "진천군", "43760": "괴산군", "43770": "음성군", "43800": "단양군"},
    "충청남도": {"44131": "천안시", "44133": "천안시", "44150": "공주시", "44180": "보령시", "44200": "아산시", "44210": "서산시", "44230": "논산시", "44250": "계룡시",
             "44270": "당진시", "44710": "금산군", "44760": "부여군", "44770": "서천군", "44790": "청양군", "44800": "홍성군", "44810": "예산군", "44825": "태안군"},
    "전북특별자치도": {"52111": "전주시", "52113": "전주시", "52130": "군산시", "52140": "익산시", "52180": "정읍시", "52190": "남원시", "52210": "김제시", "52710": "완주군",
                "52720": "진안군", "52730": "무주군", "52740": "장수군", "52750": "임실군", "52770": "순창군", "52790": "고창군", "52800": "부안군"},
    "전남광주통합특별시": {"12110": "목포시", "12130": "여수시", "12150": "순천시", "12170": "나주시", "12190": "광양시", "12210": "동구", "12240": "서구", "12270": "남구",
                  "12300": "북구", "12330": "광산구", "12710": "담양군", "12720": "곡성군", "12730": "구례군", "12740": "고흥군", "12750": "보성군", "12760": "화순군",
                  "12770": "장흥군", "12780": "강진군", "12790": "해남군", "12800": "영암군", "12810": "무안군", "12820": "함평군", "12830": "영광군", "12840": "장성군",
                  "12850": "완도군", "12860": "진도군", "12870": "신안군"},
    "경상북도": {"47111": "포항시", "47113": "포항시", "47130": "경주시", "47150": "김천시", "47170": "안동시", "47190": "구미시", "47210": "영주시", "47230": "영천시",
             "47250": "상주시", "47280": "문경시", "47290": "경산시", "47730": "의성군", "47750": "청송군", "47760": "영양군", "47770": "영덕군", "47820": "청도군",
             "47830": "고령군", "47840": "성주군", "47850": "칠곡군", "47900": "예천군", "47920": "봉화군", "47930": "울진군", "47940": "울릉군"},
    "경상남도": {"48121": "창원시", "48123": "창원시", "48125": "창원시", "48127": "창원시", "48129": "창원시", "48170": "진주시", "48220": "통영시", "48240": "사천시",
             "48250": "김해시", "48270": "밀양시", "48310": "거제시", "48330": "양산시", "48720": "의령군", "48730": "함안군", "48740": "창녕군", "48820": "고성군",
             "48840": "남해군", "48850": "하동군", "48860": "산청군", "48870": "함양군", "48880": "거창군", "48890": "합천군"},
    "제주특별자치도": {"50110": "제주시", "50130": "서귀포시"},
}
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


class RtmsLimit(RuntimeError):
    """The data.go.kr daily call limit of one API is used up (it resets at midnight KST)."""


def rtms_month(key, kind, lawd, ym):
    """Every 전월세 contract of one 유형, 시군구 and month: list of item dicts (pages of 1,000). Each thread keeps one connection open:
    a new connection through the proxy often stalls, a kept one answers in about a second, and one that failed is replaced."""
    _rtms.s = getattr(_rtms, "s", None) or requests.Session()
    items, page = [], 1
    while True:
        for attempt in range(10):
            try:
                root = ET.fromstring(_rtms.s.get(RTMS.format(kind), params={"serviceKey": key, "LAWD_CD": lawd, "DEAL_YMD": ym, "numOfRows": 1000,
                                                                             "pageNo": page}, timeout=(5, 60)).content)
                break
            except (requests.RequestException, ET.ParseError):
                _rtms.s = requests.Session()  # a connection that failed once tends to keep failing
                time.sleep(1 + 2 * attempt)
        else:
            raise RuntimeError(f"전월세 {kind} {lawd} {ym}: 연결 실패")
        code = root.findtext(".//resultCode") or root.findtext(".//returnReasonCode")
        if code == "22":
            raise RtmsLimit(f"전월세 {kind}: 오늘 호출 한도를 다 씀")
        if code not in ("000", "00"):
            raise RuntimeError(f"전월세 {kind} {lawd} {ym}: {root.findtext('.//resultMsg') or root.findtext('.//errMsg')} (DATA_GO_KR_KEY에 활용신청이 필요할 수 있음)")
        items += [{c.tag: (c.text or "").strip() for c in it} for it in root.iter("item")]
        if page * 1000 >= int(root.findtext(".//totalCount") or 0):
            return items
        page += 1


def rtms_rent(apt_sgg):
    """전월세 계약 (2018~2025년 계약월) outside Seoul from the 국토교통부 API, in the columns of seoul_rent() plus 시도; None without
    DATA_GO_KR_KEY. Every month of 부산·대전 and the 시군구 of RTMS_MORE, and 아파트 in RTMS_MORE only for the (시도, 시군구) in
    apt_sgg. Each 유형·시군구 코드 is kept in raw/rtms_rent/<유형>_<코드>.json, so a run stopped by the daily limit
    goes on from there the next day (the rest of that 유형 is skipped for this run). 읍·면 contracts name 읍면 and 리; the 읍면 is kept."""
    key = os.environ.get("DATA_GO_KR_KEY")
    if not key:
        print("DATA_GO_KR_KEY가 없어 서울 밖 임대료는 건너뜀", flush=True)
        return None
    os.makedirs(os.path.join(ROOT, "raw", "rtms_rent"), exist_ok=True)
    plan = [*RTMS_SGG.items(), *RTMS_MORE.items()]
    parts, spent = [], set()
    with ThreadPoolExecutor(4) as p:
        for sido, sggs in plan:
            for lawd, gu in sggs.items():
                for kind, label in RTMS_KIND.items():
                    if kind == "Apt" and sido in RTMS_MORE and (sido, gu) not in apt_sgg:
                        continue
                    path = os.path.join(ROOT, "raw", "rtms_rent", f"{kind}_{lawd}.json")
                    have = json.load(open(path, encoding="utf-8")) if os.path.exists(path) else {}
                    todo = [f"{y}{m:02d}" for y in YEARS for m in range(1, 13) if f"{y}{m:02d}" not in have]
                    if todo and kind not in spent:
                        try:
                            have.update(zip(todo, p.map(lambda ym: rtms_month(key, kind, lawd, ym), todo)))
                        except RtmsLimit as e:
                            spent.add(kind)
                            print(f"{e}: {label}의 남은 시군구는 내일 다시 돌리면 이어서 받음", flush=True)
                        json.dump(have, open(path, "w", encoding="utf-8"), ensure_ascii=False)
                        print(f"전월세 {label} {sido} {gu} ({lawd}): {sum(map(len, have.values())):,}건", flush=True)
                    f = pd.DataFrame([[it.get("umdNm", "").split(" ")[0], it.get("floor"), int(ym[:4]), it.get("monthlyRent"), it.get("deposit"),
                                       it.get("excluUseAr") or it.get("totalFloorAr"), it.get("buildYear")] for ym, items in have.items() for it in items],
                                     columns=["법정동명", "floor", "y", "rent", "dep", "area", "built"])
                    if len(f):  # 파일마다 숫자로 바꿔 둠 (계약 천만 건을 문자열로 다 쥐고 있으면 메모리가 모자람)
                        for c in ("floor", "rent", "dep", "area", "built"):
                            f[c] = pd.to_numeric(f[c].astype(str).str.replace(",", "").str.strip(), errors="coerce")
                        parts.append(f.assign(시도=sido, 자치구명=gu, 법정동명=f.법정동명.astype("category"), 건물용도=label))
    if spent:
        print(f"호출 한도로 일부 빠짐: {', '.join(RTMS_KIND[k] for k in spent)}", flush=True)
    d = pd.concat(parts, ignore_index=True)
    d["전월세구분"] = np.where(d.rent > 0, "월세", "전세")
    return d[d.법정동명 != ""]


def rent(st):
    """법정동 외도민 증가 (2021→2025 로그)와 ㎡당 환산 월세 (로그) 헤도닉 이중차분: 면적·건물 나이·층 통제, 법정동×유형 및
    자치구×연도×유형×전세/월세 고정효과, 법정동 군집 표준오차. 서울·부산·대전, 그 밖의 지역, 전국을 따로 보고, 지역마다
    선택효과 검정 (사전 기간 가짜 처치, 증가 정도별 추세, 사전 임대료 수준·추세, 사전 수준·추세 매칭)과 같은 동·연도 안 저층과
    아파트의 삼중차분을 더함. 그 밖의 지역·전국과 시도별 표는 농어촌민박 증가를 함께 넣음."""
    piv = lambda v: st.pivot_table(index=["시도", "시군구", "읍면동"], columns="연도", values=v, fill_value=0)
    s = piv("외도민")
    X = pd.DataFrame({k: np.log1p(t[2025]) - np.log1p(t[2021]) for k, t in (("X", s), ("XN", piv("농어촌")))})
    cols = ["시도", "자치구명", "법정동명", "floor", "y", "rent", "dep", "area", "built", "건물용도", "전월세구분"]  # 서울 원자료의 문자열 열은 버림
    d = pd.concat([seoul_rent().assign(시도="서울특별시")[cols], rtms_rent(set(st.loc[st.외도민 > 0, ["시도", "시군구"]].itertuples(index=False, name=None)))], ignore_index=True)
    d = d[d.area.between(10, 200) & (d.dep >= 0) & (d.rent >= 0)].copy()
    d["cm"] = d.rent + d.dep * RENT_RATE / 12
    d = d[d.cm > 0]
    d["ly"] = np.log(d.cm / d.area)
    d = d[d.groupby(["시도", "건물용도"]).ly.transform(lambda v: v.between(v.quantile(.01), v.quantile(.99)))]
    d = d.join(X, on=["시도", "자치구명", "법정동명"]).fillna({"X": 0, "XN": 0})
    age = (d.y - d.built).where(d.built.between(1900, 2026))
    band = lambda v, bins: pd.cut(v, bins).cat.add_categories("미상").fillna("미상")  # 건축년도·층이 빈 계약도 한 구간 (단독다가구는 층이 모두 빔)
    dm = pd.get_dummies(pd.DataFrame({"a": band(age, [-5, 4, 9, 19, 29, 200]), "f": band(d.floor, [-10, 0, 1, 3, 6, 1000])})).astype(np.float32)  # 0/1이라 float32로 충분 (계약 수백만 건의 메모리)
    d["lna"] = np.log(d.area)
    d = pd.concat([d.drop(columns=["floor", "rent", "dep", "area", "built", "cm"]), dm], axis=1)  # 통제 변수를 만든 뒤 원자료 숫자 열은 버림
    ctrl = ["lna"] + list(dm.columns)  # 겹치는 구간 더미는 hdfe가 뺌
    d["dong"] = d.groupby(["시도", "자치구명", "법정동명"], sort=False).ngroup()  # 문자열을 이어 붙이지 않고 묶음 번호 (계약 천만 건)
    d["fe1"] = d.groupby(["dong", "건물용도"], sort=False).ngroup()
    d["fe2"] = d.groupby(["시도", "자치구명", "y", "건물용도", "전월세구분"], sort=False).ngroup()
    d["ep"], d["epN"] = d.X * (d.y >= 2022), d.XN * (d.y >= 2022)
    for c in ("법정동명", "건물용도", "전월세구분"):  # 시도·자치구명은 아래에서 문자열로 이어 붙여 그대로 둠
        d[c] = d[c].astype("category")
    es_cols = lambda df: df.assign(xt=df.X * (df.y - 2021), **{f"e{y}": df.X * (df.y == y) for y in YEARS})  # 쓰는 부분 표본에만 만듦
    fit = lambda df, xs: hdfe(df, "ly", xs + ctrl, ["fe1", "fe2"], "dong")
    pc = lambda m, k: [round(float(m.params[k]) * 100, 2), round(float(m.bse[k]) * 100, 2), round(float(m.tvalues[k]), 2), round(float(m.pvalues[k]), 3)]  # % (로그×100)
    row = lambda df, m, k="ep": pc(m, k) + [int(len(df)), int(df.dong.nunique())]
    varies = lambda df, c: df.loc[df[c] != 0, "dong"].nunique() >= 10  # 증가가 있는 동이 10곳은 되어야 추정
    LOW = "저층 주거(단독다가구+연립다세대)"

    def did(d):
        # 삼중차분: 같은 동·같은 해 안에서 저층 주거와 아파트를 비교 (동×연도 고정효과가 동네 전체의 수요 변화를 흡수).
        # 가장 큰 표본이라 저층 표본(low)을 만들기 전에 하고, 쓰는 열만 가져와 제자리에서 열을 더함 (전국은 계약 천만 건이 넘음)
        both = d.loc[d.건물용도.isin(["단독다가구", "연립다세대", "아파트"]), ["ly", "y", "X", "ep", "dong", "fe1", "fe2", "건물용도"] + ctrl]
        both = both[both.groupby("dong").건물용도.transform(lambda v: (v == "아파트").any() and (v != "아파트").any())]
        both["lo"] = (both.건물용도 != "아파트").astype(np.float32)
        both["fe3"] = pd.factorize(both.dong * 10000 + both.y)[0]  # 동×연도
        both["ddd"] = both.ep * both.lo
        for c in ctrl:
            both[f"c{c}"] = both[c] * both.lo
        for y in YEARS:
            if y != 2021:
                both[f"d{y}"] = both.X * (both.y == y) * both.lo
        cl = ctrl + [f"c{c}" for c in ctrl]
        ddd = row(both, hdfe(both, "ly", ["ddd"] + cl, ["fe1", "fe2", "fe3"], "dong"), "ddd")
        m_d = hdfe(both, "ly", [f"d{y}" for y in YEARS if y != 2021] + cl, ["fe1", "fe2", "fe3"], "dong")
        ddd_es = {str(y): ([0, 0] if y == 2021 else pc(m_d, f"d{y}")[:2]) for y in YEARS}
        del both

        low = es_cols(d[d.건물용도.isin(["단독다가구", "연립다세대"])])
        specs = {LOW: row(low, fit(low, ["ep"]))}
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
        if varies(low, "epN"):  # 농어촌민박이 있는 지역: 두 업종을 함께 넣음
            m2 = fit(low, ["ep", "epN"])
            specs["저층 주거, 외도민 (농어촌민박과 함께 넣음)"] = row(low, m2, "ep")
            specs["저층 주거, 농어촌민박 (외도민과 함께 넣음)"] = row(low, m2, "epN")
        for lab, sub in (("아파트 (외도민이 거의 없는 비교 대상)", d[d.건물용도 == "아파트"]), ("오피스텔", d[d.건물용도 == "오피스텔"])):
            if len(sub) and varies(sub, "ep"):  # 서울 밖은 오피스텔을 받지 않음
                specs[lab] = row(sub, fit(sub, ["ep"]))
        m_es = fit(low, [f"e{y}" for y in YEARS if y != 2021])
        es = {str(y): ([0, 0] if y == 2021 else pc(m_es, f"e{y}")[:2]) for y in YEARS}

        # 선택효과: 외도민이 원래 임대료가 오르던 동에 들어갔다면 아래 검정이 드러냄
        sel = {}
        pre = low[low.y <= 2021].assign(ef=lambda t: t.X * (t.y >= 2020))
        sel["사전 기간 가짜 처치 (2020~2021년을 사후로)"] = row(pre, fit(pre, ["ef"]), "ef")
        sel["외도민 증가 정도별 선형 추세 통제"] = row(low, fit(low, ["ep", "xt"]))
        # 동마다 사전(2018~2021) 임대료 수준·연 추세와 사전→사후 변화 (자치구×연도 평균 대비 잔차, 연도마다 같은 무게)
        g = dy.pivot_table(index=["dong", "시도", "자치구명"], columns="y", values="res")
        g = g[g[[2018, 2019, 2020, 2021]].notna().sum(axis=1).ge(3) & g[[2022, 2023, 2024, 2025]].notna().any(axis=1)]
        pre_y = g[[2018, 2019, 2020, 2021]]
        k = pre_y.notna()
        t = np.where(k, np.array([2018, 2019, 2020, 2021]) - 2019.5, np.nan)
        dd = pd.DataFrame({"lev": pre_y.mean(axis=1), "chg": g[[2022, 2023, 2024, 2025]].mean(axis=1) - pre_y.mean(axis=1),
                           "slope": np.nansum((t - np.nanmean(t, axis=1, keepdims=True)) * pre_y.values, axis=1)
                           / np.nansum((t - np.nanmean(t, axis=1, keepdims=True)) ** 2, axis=1)}).reset_index()
        dd = dd.join(dy.groupby("dong").X.first(), on="dong")
        dd["gu"] = pd.factorize(dd.시도 + dd.자치구명)[0]
        for lab, c in (("사전 임대료 연 추세 차이 (%/년)", "slope"), ("사전 임대료 수준 차이 (%)", "lev")):
            sel[lab] = pc(hdfe(dd, c, ["X"], ["gu"], "dong"), "X") + [int(len(dd)), int(len(dd))]
        # 사전 수준·추세가 가장 비슷한, 외도민이 없는 같은 시도의 동 3곳과 사전→사후 변화를 비교 (복원 추출)
        tr, co = dd[dd.X > 0], dd[dd.X == 0]
        z = (dd[["lev", "slope"]] - dd[["lev", "slope"]].mean()) / dd[["lev", "slope"]].std()
        gap = []
        for i, r in tr.iterrows():
            c = co[co.시도 == r.시도]
            if len(c) < 3:
                continue
            dist = ((z.loc[c.index] - z.loc[i]) ** 2).sum(axis=1)
            gap.append([r.X, r.chg - c.loc[dist.nsmallest(3).index, "chg"].mean()])
        gap = pd.DataFrame(gap, columns=["X", "gap"])
        mm = sm.OLS(gap.gap, gap[["X"]]).fit(cov_type="HC1")
        sel["사전 수준·추세 매칭 이중차분 (외도민 없는 동 3곳씩)"] = pc(mm, "X") + [None, int(len(gap))]

        return {"specs": specs, "es": es, "sel": sel, "ddd": ddd, "ddd_es": ddd_es}, low

    short = {v: k for k, v in SIDO.items()} | {"전남광주통합특별시": "전남광주"}
    regions, top = {}, []
    other = ~d.시도.isin(RENT_SIDO)
    for name, part, n_top in [(sido[:2], d.시도 == sido, k) for sido, k in RENT_SIDO.items()] + [("그 외 지역", other, RENT_OTHER_TOP)]:
        if not part.any():
            continue
        print(f"임대료 {name}", flush=True)
        regions[name], low = did(d[part])
        # 외도민 순증 상위 동: 자치구 평균 대비 저층 임대료(잔차)의 사전(2018~21) → 사후(2022~25) 변화
        v = s[s.index.get_level_values(0).isin(low.시도.unique())].assign(순증=lambda t: t[2025] - t[2021])
        for (sd, g, e), r in v.sort_values("순증", ascending=False).head(n_top).iterrows():
            x = low[(low.시도 == sd) & (low.자치구명 == g) & (low.법정동명 == e)]
            pre, post = x[x.y <= 2021].res.mean(), x[x.y >= 2022].res.mean()
            top.append([short[sd], g, e, int(r[2021]), int(r[2025]), round(float((post - pre) * 100), 1) if len(x) else None, int(len(x))])
    if len(regions) > 1:
        print("임대료 전국", flush=True)
        del low  # 그 외 지역의 저층 표본은 더 쓰지 않음
        d = d[d.건물용도 != "오피스텔"]  # 오피스텔은 서울만 받음 (자리를 바꿔 끼워 복사본을 하나 덜 둠)
        regions["전국"] = did(d)[0]
    # 시도별: 저층 주거에 외도민·농어촌민박 증가를 함께 (증가한 동이 10곳 미만인 업종은 빼고)
    by_sido = []
    for sido, part in d[d.건물용도.isin(["단독다가구", "연립다세대"])].groupby("시도"):
        xs = [c for c in ("ep", "epN") if varies(part, c)]
        m = fit(part, xs) if xs else None
        by_sido.append([short[sido], int(len(part)), int(part.dong.nunique()), int(part.loc[part.X > 0, "dong"].nunique()), int(part.loc[part.XN > 0, "dong"].nunique()),
                        pc(m, "ep") if "ep" in xs else None, pc(m, "epN") if "epN" in xs else None])
    return {"rate": RENT_RATE * 100, "regions": regions, "top": top, "by_sido": sorted(by_sido, key=lambda r: -r[1])}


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
    z = np.empty((len(df), 1 + len(xs)), order="F")  # 열 단위로 다루므로 열 우선
    for j, c in enumerate([y] + xs):  # 열마다 채움 (df[[...]]는 복사본을 하나 더 만듦)
        z[:, j] = df[c].to_numpy()
    codes = [pd.factorize(df[f])[0] for f in fes]
    sizes = [np.bincount(c) for c in codes]

    def sweep(v):  # subtract the group mean of each fixed effect in turn (np.bincount: the same as groupby().transform("mean"), faster)
        for c, n in zip(codes, sizes):
            v = v - (np.bincount(c, weights=v) / n)[c]
        return v
    for j in range(z.shape[1]):  # column by column, each to its own fixed point; Irons–Tuck steps (as in R fixest) for crossed effects
        x = z[:, j]
        for _ in range(1000):
            tx = sweep(x)
            if np.abs(tx - x).max() < 1e-10:
                break
            ttx = sweep(tx)
            dg, d2 = ttx - tx, ttx - 2 * tx + x
            ssq = d2 @ d2
            x = ttx - (dg @ d2 / ssq) * dg if ssq > 0 else ttx
        else:
            print(f"hdfe: {([y] + xs)[j]} 고정효과 제거가 수렴하지 않음", flush=True)
        z[:, j] = tx
    k = len(xs)  # 50만 행씩 QR한 R을 쌓아 다시 QR: 전체를 한 번에 QR한 것과 같은 R을, 계약 천만 건의 복사본 없이
    R = np.vstack([linalg.qr(z[i:i + 500_000, 1:], mode="r")[0][:k] for i in range(0, len(z), 500_000)])
    r, piv = linalg.qr(R, mode="r", pivoting=True)
    keep = sorted(piv[:int((np.abs(np.diag(r)) > 1e-8 * abs(r[0, 0])).sum())])
    for j, i in enumerate(keep):  # 남길 열을 앞으로 당겨 복사본 없이 넘김
        z[:, j + 1] = z[:, i + 1]
    return cluster_ols(z[:, 0], z[:, 1:len(keep) + 1], [xs[i] for i in keep], df[cl], df.index)


def cluster_ols(yv, X, names, groups, index):
    """OLS with SE clustered by `groups`, as statsmodels OLS(...).fit(cov_type="cluster") gives them (small-sample factor
    G/(G-1)·(N-1)/(N-K), normal p-values), without its copies of the data, which a few million contracts do not fit beside."""
    inv = np.linalg.pinv(X.T @ X)
    beta = inv @ (X.T @ yv)
    u = yv - X @ beta
    g = pd.factorize(groups)[0]
    G, (N, K) = g.max() + 1, X.shape
    S = np.column_stack([np.bincount(g, weights=X[:, j] * u, minlength=G) for j in range(K)])
    bse = np.sqrt(np.diag(inv @ (S.T @ S) @ inv) * G / (G - 1) * (N - 1) / (N - K))
    tv = beta / bse
    se = lambda v: pd.Series(v, index=names)
    return SimpleNamespace(params=se(beta), bse=se(bse), tvalues=se(tv), pvalues=se(2 * stats.norm.sf(np.abs(tv))), resid=pd.Series(u, index=index))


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
