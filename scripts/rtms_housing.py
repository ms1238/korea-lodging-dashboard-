"""국토교통부 실거래가 API로 법정동별 집값·소형 임대(원룸촌 근사) 지표를 만든다 (PM 이용 분석 브리프용).

    DATA_GO_KR_KEY=... python scripts/rtms_housing.py

대상: 아래 LAWD 시군구의 최근 12개월. 결과: analysis/housing_bjd.json (법정동별 집계만, 개별 거래는 저장 안 함).
"""
import json
import os
import statistics as st
import sys
import time
import requests
import xml.etree.ElementTree as ET
from datetime import date

KEY = os.environ["DATA_GO_KR_KEY"]
HTTP = requests.Session()
HTTP.headers["User-Agent"] = "korea-lodging-dashboard (github.com/ms1238/korea-lodging-dashboard-)"
API = "https://apis.data.go.kr/1613000/RTMSDataSvc{0}/getRTMSDataSvc{0}"
LAWD = {
    "서울": ["11710", "11440", "11410", "11680", "11740", "11545"],
    "대구": ["27290", "27230", "27260", "27710", "27110", "27140", "27200", "27170", "47290"],
    "청주": ["43111", "43112", "43113", "43114"],
    "익산": ["52140"],
    "용인·수원": ["41465", "41463", "41117", "41111", "41115", "41135"],
}
KINDS = ["AptTrade", "RHTrade", "OffiRent", "RHRent", "SHRent"]
SMALL = 30.0  # 원룸 근사: 전용(계약) 면적 30㎡ 이하
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "analysis", f"housing_bjd_{os.environ.get('CITY_KEY', 'all')}.json")


def months():
    y, m = date.today().year, date.today().month
    out = []
    for _ in range(12):
        m -= 1
        if m == 0:
            y, m = y - 1, 12
        out.append(f"{y}{m:02d}")
    return out


def call(kind, lawd, ym, probe=False):
    """한 시군구·한 달의 거래 목록 (딕셔너리 리스트). 페이지를 끝까지 받음. 키·권한 오류는 바로 멈춤."""
    rows, page = [], 1
    while True:
        params = {"serviceKey": KEY, "LAWD_CD": lawd, "DEAL_YMD": ym, "numOfRows": 1000, "pageNo": page}
        for attempt in range(3):
            try:
                r = HTTP.get(API.format(kind), params=params, timeout=30)
                root = ET.fromstring(r.content)
                break
            except ET.ParseError:
                sys.exit(f"{kind} 응답이 XML이 아님 (HTTP {r.status_code}): {r.text[:200]}")
            except requests.RequestException as e:
                if attempt == 2:
                    print(f"::warning::{kind} {lawd} {ym} 연결 실패: {type(e).__name__}", flush=True)
                    return rows
                time.sleep(3 * (attempt + 1))
        code = root.findtext(".//resultCode") or root.findtext(".//returnReasonCode")
        if code == "30" and probe:
            return None  # 이 API는 키에 등록 안 됨
        if code not in ("00", "000"):
            msg = root.findtext(".//resultMsg") or root.findtext(".//errMsg") or root.findtext(".//returnAuthMsg")
            sys.exit(f"{kind} 오류 {code}: {msg} (HTTP {r.status_code})")
        items = [{c.tag: (c.text or "").strip() for c in it} for it in root.iter("item")]
        rows += items
        total = int(root.findtext(".//totalCount") or 0)
        if page * 1000 >= total or not items:
            return rows
        page += 1


def num(x):
    try:
        return float(str(x).replace(",", ""))
    except ValueError:
        return None


def main():
    ms, res, seen = months(), {}, set()
    only = os.environ.get("CITY")
    kinds = []
    for kind in KINDS:  # 활용신청이 반영 안 된 API는 건너뜀
        ok = call(kind, "11440", ms[0], probe=True) is not None
        print(kind, "사용 가능" if ok else "키 미등록 → 건너뜀", flush=True)
        if ok:
            kinds.append(kind)
    if not kinds:
        sys.exit("쓸 수 있는 API가 없음 (활용신청 반영 여부 확인)")
    for city, codes in LAWD.items():
        if only and city != only:
            continue
        for lawd in codes:
            for kind in kinds:
                for ym in ms:
                    rows = call(kind, lawd, ym)
                    if not rows and lawd.startswith("52"):  # 전북특별자치도 전환 전 코드(45)로 남은 경우
                        rows = call(kind, "45" + lawd[2:], ym)
                    for r in rows:
                        if kind not in seen:
                            seen.add(kind)
                            print(kind, "필드:", sorted(r), flush=True)
                        if r.get("cdealType"):  # 해제된 거래 제외
                            continue
                        k = f"{lawd}|{r.get('umdNm', '')}"
                        b = res.setdefault(k, {"city": city, "lawd": lawd, "dong": r.get("umdNm", "")})
                        b.setdefault(kind, []).append(r)
            print(city, lawd, "완료", sum(len(v.get(k, [])) for v in res.values() for k in KINDS), flush=True)
    out = []
    for b in res.values():
        o = {"city": b["city"], "lawd": b["lawd"], "dong": b["dong"]}
        for kind in ("AptTrade", "RHTrade"):
            p = [num(r.get("dealAmount")) / num(r.get("excluUseAr")) for r in b.get(kind, [])
                 if num(r.get("dealAmount")) and num(r.get("excluUseAr"))]
            o[kind] = {"n": len(p), "med_manwon_m2": round(st.median(p), 1) if p else None}
        for kind, area in (("OffiRent", "excluUseAr"), ("RHRent", "excluUseAr"), ("SHRent", "totalFloorAr")):
            rs = b.get(kind, [])
            a = [num(r.get(area)) for r in rs]
            monthly = [r for r in rs if (num(r.get("monthlyRent")) or 0) > 0]
            o[kind] = {"n": len(rs), "small": sum(1 for x in a if x and x <= SMALL), "monthly": len(monthly)}
            if kind == "SHRent":
                o[kind]["dagagu"] = sum(1 for r in rs if "다가구" in r.get("houseType", ""))
        out.append(o)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump({"months": [ms[-1], ms[0]], "small_m2": SMALL, "kinds": kinds, "rows": out}, open(OUT, "w", encoding="utf-8"),
              ensure_ascii=False, indent=0)
    print("법정동", len(out), "곳 저장")


if __name__ == "__main__":
    main()
