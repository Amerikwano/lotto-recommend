#!/usr/bin/env python3
"""번호별 인기도(사람들이 많이 고르는 정도)를 회차별 당첨자 수로 추정한다. numpy 필요.

인기 번호가 당첨되면 5등(3개 일치) 당첨자가 예상보다 많아진다. 제300회 이후
log(5등 당첨자 수 / 예상 수) 를 당첨번호 45개 유무로 능형회귀한 계수가 인기도다(양수 = 인기).
출력한 배열을 index.html 의 POP 에 붙여 넣는다. 번호 뽑기 ⑥ 에서 사용.
"""
import json, math, urllib.request
import numpy as np

SRC = "https://raw.githubusercontent.com/smok95/lotto/main/results/all.json"
T = math.comb(45, 6)


def fit(X, y, lam=1.0):
    A = X - 6 / 45
    return np.linalg.solve(A.T @ A + lam * np.eye(45), A.T @ (y - y.mean()))


def main():
    rows = [d for d in json.load(urllib.request.urlopen(SRC, timeout=60))
            if d["draw_no"] >= 300 and d.get("total_sales_amount") and len(d.get("divisions") or []) == 5
            and all("winners" in v for v in d["divisions"])]
    games = np.array([d["total_sales_amount"] / 1000 for d in rows])
    w1 = np.array([d["divisions"][0]["winners"] for d in rows])
    w5 = np.array([d["divisions"][4]["winners"] for d in rows])
    X = np.array([[float(k in d["numbers"]) for k in range(1, 46)] for d in rows])
    y = np.log(w5 / (games * math.comb(6, 3) * math.comb(39, 3) / T))

    # 검증: 앞 절반으로 추정 → 뒤 절반에서 1등 당첨자 수(예상 대비)
    h = len(rows) // 2
    b = fit(X[:h], y[:h])
    s, e = X[h:] @ b, games[h:] / T
    allc = np.array([b[np.random.default_rng(i).choice(45, 6, replace=False)].sum() for i in range(20000)])
    for q in (0.05, 0.10, 0.25, 0.50):
        i = s <= np.quantile(allc, q)
        print(f"# 인기 하위 {q:.0%}: {i.sum()}회, 1등 당첨자 예상 대비 {w1[h:][i].sum() / e[i].sum():.3f}")
    print(f"# {rows[0]['draw_no']}~{rows[-1]['draw_no']}회, {len(rows)}회")
    print(json.dumps([round(v * 1000) for v in fit(X, y)], separators=(",", ":")))


if __name__ == "__main__":
    main()
