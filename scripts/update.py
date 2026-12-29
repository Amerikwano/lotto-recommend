#!/usr/bin/env python3
"""최신 로또 당첨번호를 받아 data/draws.js, data/draws.json 을 갱신한다."""
import json, sys, urllib.request, pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
JSON_PATH = ROOT / "data" / "draws.json"
JS_PATH = ROOT / "data" / "draws.js"
SRC = "https://raw.githubusercontent.com/smok95/lotto/main/results/all.json"
DH = "https://www.dhlottery.co.kr/lt645/selectPstLt645Info.do?srchLtEpsd={}"   # 동행복권 신규 공식 주소 (옛 common.do 방식은 이전됨)


def get(url, tries=3):
    import time
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "lotto-app-updater"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(2 * (i + 1))   # 일시적인 연결 끊김은 잠깐 쉬고 다시 시도


def load_current():
    if JSON_PATH.exists():
        return json.loads(JSON_PATH.read_text())
    return []


def valid(nums):
    return len(nums) == 6 and len(set(nums)) == 6 and all(1 <= n <= 45 for n in nums)


P_JSON = ROOT / "data" / "pension720.json"
P_JS = ROOT / "data" / "pension720.js"
P_SRC = "https://www.dhlottery.co.kr/pt720/selectPstPt720WnList.do?srchPsltEpsd={}"


def update_pension():
    """연금복권720+ 전체 회차(조 + 6자리, 보너스 6자리)를 동행복권 목록에서 받아 갱신한다. 실패해도 로또 갱신은 계속."""
    try:
        cur = json.loads(P_JSON.read_text()) if P_JSON.exists() else []
        last = max((d["no"] for d in cur), default=0)
        res = get(P_SRC.format(last + 1 + 400))["data"]["result"]  # 최신 회차 이상을 넘기면 가장 최근 목록이 온다
        by = {d["no"]: d for d in cur}
        for r in res:
            n, b = r["wnRnkVl"], r["bnsRnkVl"]
            if len(n) != 6 or len(b) != 6 or not (n + b).isdigit():
                continue
            ymd = r["psltRflYmd"]
            by[r["psltEpsd"]] = {"no": r["psltEpsd"], "d": f"{ymd[:4]}-{ymd[4:6]}-{ymd[6:]}", "g": int(r["wnBndNo"]),
                                 "n": [int(c) for c in n], "b": [int(c) for c in b]}
        top = max(by)
        if [i for i in range(1, top + 1) if i not in by]:
            print("pension: missing rounds, skip", file=sys.stderr)
            return
        out = [by[i] for i in range(1, top + 1)]
        if out == cur:
            print(f"pension already up to date (round {top})")
            return
        P_JSON.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False) + "\n")
        P_JS.write_text("window.PENSION_DRAWS=" + json.dumps(out, separators=(",", ":"), ensure_ascii=False) + ";\n")
        print(f"pension updated: round {top}")
    except Exception as e:
        print("pension update failed:", e, file=sys.stderr)


def main():
    update_pension()
    cur = load_current()  # [{"no":1,"n":[...],"b":보너스,"d":"YYYY-MM-DD"}]
    by_no = {d["no"]: d["n"] for d in cur}
    meta = {d["no"]: (d.get("b"), d.get("d")) for d in cur}

    try:
        for x in get(SRC):
            nums = sorted(x["numbers"])
            if valid(nums):
                by_no[x["draw_no"]] = nums
                meta[x["draw_no"]] = (x.get("bonus_no"), (x.get("date") or "")[:10] or None)
    except Exception as e:
        print("primary source failed:", e, file=sys.stderr)

    # 보조: 동행복권 API 로 다음 회차들을 이어서 확인
    no = max(by_no, default=0) + 1
    while True:
        try:
            j = get(DH.format(no))
        except Exception as e:
            print("dhlottery check stopped:", e, file=sys.stderr)
            break
        rows = ((j or {}).get("data") or {}).get("list") or []
        r = next((x for x in rows if x.get("ltEpsd") == no), None)
        if not r:
            break   # 아직 추첨 전이거나 없는 회차
        nums = sorted(r[f"tm{i}WnNo"] for i in range(1, 7))
        if not valid(nums):
            break
        ymd = str(r.get("ltRflYmd") or "")
        by_no[no] = nums
        meta[no] = (r.get("bnsWnNo"), f"{ymd[:4]}-{ymd[4:6]}-{ymd[6:]}" if len(ymd) == 8 else None)
        no += 1

    if not by_no:
        sys.exit("no data")
    # 연속성 검사
    last = max(by_no)
    missing = [i for i in range(1, last + 1) if i not in by_no]
    if missing:
        sys.exit(f"missing draws: {missing[:10]}")

    out = []
    for i in range(1, last + 1):
        row = {"no": i, "n": by_no[i]}
        b, d = meta.get(i, (None, None))
        if b:
            row["b"] = b
        if d:
            row["d"] = d
        out.append(row)
    if out == cur:
        print(f"already up to date (draw {last})")
        return
    JSON_PATH.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    JS_PATH.write_text("window.LOTTO_DRAWS=" + json.dumps(out, separators=(",", ":")) + ";\n")
    print(f"updated: {len(cur)} -> {len(out)} draws (latest {last})")


if __name__ == "__main__":
    main()
