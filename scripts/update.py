#!/usr/bin/env python3
"""최신 로또 당첨번호를 받아 data/draws.js, data/draws.json 을 갱신한다."""
import json, sys, urllib.request, pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
JSON_PATH = ROOT / "data" / "draws.json"
JS_PATH = ROOT / "data" / "draws.js"
SRC = "https://raw.githubusercontent.com/smok95/lotto/main/results/all.json"
DH = "https://www.dhlottery.co.kr/common.do?method=getLottoNumber&drwNo={}"


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "lotto-app-updater"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def load_current():
    if JSON_PATH.exists():
        return json.loads(JSON_PATH.read_text())
    return []


def valid(nums):
    return len(nums) == 6 and len(set(nums)) == 6 and all(1 <= n <= 45 for n in nums)


def main():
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
        if j.get("returnValue") != "success":
            break
        nums = sorted(j[f"drwtNo{i}"] for i in range(1, 7))
        if not valid(nums):
            break
        by_no[no] = nums
        meta[no] = (j.get("bnusNo"), j.get("drwNoDate"))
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
