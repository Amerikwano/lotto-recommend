# Leafy Lucky REST API

로또 6/45 · 연금복권720+ 추천/조회/당첨확인 API. 의존성 없이 Node 18+ 만 있으면 돼요.

```bash
node api/_lib/server.js       # http://localhost:8787  (PORT=9000 로 포트 변경)
```

- 데이터는 `data/draws.json`, `data/pension720.json` 을 읽고, 파일이 바뀌면 다시 읽어요(매주 자동 갱신 데이터를 그대로 사용).
- 응답은 JSON, CORS 허용. `?pretty` 를 붙이면 들여쓰기해서 보여줘요.
- `seed` 를 주면 같은 요청이 같은 결과를 돌려줘요(`prob` 방식은 원래 결정적).
- 응답은 CORS 를 허용해서 다른 사이트의 브라우저 코드에서도 바로 호출할 수 있어요(`CORS_ORIGIN` 으로 특정 도메인만 허용 가능).

## 외부에서 쓰기 (배포)

GitHub Pages 는 서버 코드를 못 돌려서, 아래 중 하나로 API 를 따로 올려야 해요. 코드는 이미 두 곳 모두에 맞춰져 있어요.

**A. Vercel** (무료, 항상 켜져 있음, 앱도 같은 주소에서 같이 서비스)
1. vercel.com 에서 `Add New → Project` 로 이 GitHub 저장소를 가져와요. 설정은 건드리지 않아도 돼요(`vercel.json` 이 처리).
2. 배포가 끝나면 `https://<프로젝트>.vercel.app/api/lotto/recommend` 처럼 쓰면 돼요.
3. 데이터는 저장소 `data/` 를 읽어서, 매주 봇이 데이터를 커밋하면 자동으로 다시 배포돼요.

**B. Render** (무료지만 한동안 안 쓰면 잠들었다가 첫 호출이 느려요)
1. render.com 에서 `New → Blueprint` 로 이 저장소를 연결하면 `render.yaml` 대로 만들어져요.

**C. 직접 서버/Docker**: `docker build -f api/Dockerfile -t leafy-api . && docker run -p 8787:8787 -e API_KEY=내키 leafy-api`

### 공개할 때 보호 장치 (환경변수)

| 변수 | 기본 | 설명 |
|---|---|---|
| `API_KEY` | 없음 | 설정하면 `/api/*` 호출에 `X-API-Key: 값` 헤더(또는 `?key=값`)가 필요해요. 없거나 틀리면 401 |
| `RATE_LIMIT` | 60 | IP 하나가 1분에 쓸 수 있는 요청 점수. 일반 요청은 1점, `method=pool` 은 계산이 무거워 6점. 넘으면 429 와 `Retry-After`. 0 이면 끔 |
| `CORS_ORIGIN` | `*` | 호출을 허용할 사이트(예: `https://내사이트.com`) |

요청 제한은 서버 메모리 기준이라 서버가 여러 대로 늘어나면 대수만큼 느슨해져요. 엄격한 제한이 필요하면 앞단(Cloudflare 등)에서 거세요.
- 인증·요청 제한이 없는 기본 상태로 공개하면 누구나 계산을 시킬 수 있으니, 공개 배포에는 `API_KEY` 를 권장해요.

## 로또 6/45

| 메서드·경로 | 설명 |
|---|---|
| `GET /api/lotto/latest` | 최신 회차 당첨번호와 다음 추첨 회차·일시 |
| `GET /api/lotto/next` | 다음 추첨 회차(토 20:00 마감 기준, 서버 시간) |
| `GET /api/lotto/draws?from=&to=&limit=` | 회차 목록(기본 최근 50개, 최대 2000) |
| `GET /api/lotto/draws/{round}` | 한 회차 |
| `GET /api/lotto/stats?range=0` | 번호별 출현 횟수, 차이값 분포와 이론 곡선 |
| `GET /api/lotto/recommend` | 번호 추천 (아래) |
| `POST /api/lotto/check` | `{"numbers":[...6개],"round":1254}` → 몇 등인지 (round 생략 시 최신) |

### `GET /api/lotto/recommend`

| 파라미터 | 기본 | 설명 |
|---|---|---|
| `method` | `prob` | `prob` 확률 최고 순 · `random` 가중 랜덤 · `pool` 상위 N개 조합에서 균등 추출 · `prime` 소수 개수 맞추기 · `fourier` 푸리에(실험용) · `unpopular` 덜 나눠 갖는 번호 · `combo` 종합 5세트(파트별 1세트씩) |
| `count` | 5 | 세트 수 1~10. `combo` 는 항상 파트별 1세트라 무시 |
| `overlap` | 3 | 세트끼리 겹칠 수 있는 최대 번호 수 0~5 |
| `range` | 0 | 최근 N회만 분석(0=전체). `pool` 은 항상 전체 회차, `fourier` 는 직전 256회, `unpopular` 는 고정값 |
| `n` | 1000000 | `pool` 의 상위 N개(5~8,145,060) |
| `primes` | `auto` | `prime` 의 소수 개수 `0`~`6`. `auto` 는 실제 확률대로 섞기 |
| `weight` | `even` | `prime` 의 번호 고르는 방식 `even` 균등 / `freq` 출현 빈도 가중 |
| `percent` | 25 | `unpopular` 의 인기 하위 몇 % 안에서 뽑을지(5~50) |
| `model` | `prob` | `combo` 의 두 번째 세트(상위 N개 파트) 기준 모델 `prob` / `prime` / `fourier` |
| `seed` | - | 난수 시드 |

```bash
curl 'localhost:8787/api/lotto/recommend?method=random&count=3&seed=1&pretty'
curl 'localhost:8787/api/lotto/recommend?method=pool&n=100000'
curl 'localhost:8787/api/lotto/recommend?method=prime&primes=2'
curl 'localhost:8787/api/lotto/recommend?method=unpopular&percent=10'
curl 'localhost:8787/api/lotto/recommend?method=combo'
curl -X POST localhost:8787/api/lotto/check -H 'Content-Type: application/json' -d '{"numbers":[24,33,36,39,41,43],"round":1254}'
```

각 세트는 `numbers`, `gaps`(차이값), `score`, 그리고 `pool` 이면 `modelRank`(전체 8,145,060개 중 모델 순위)를 담아요. `prime` 은 `primeCount`, `fourier` 는 `rule`(`fixed` 점수 상위 6개 / `weighted` 가중 추첨), `unpopular` 는 `popularityPercent`(인기 하위 몇 %)가 붙어요. `combo` 는 어느 파트인지 `part`·`label` 이 붙고, 겹침 제한이 작으면 5세트보다 적을 수 있어요.

## 연금복권720+

| 메서드·경로 | 설명 |
|---|---|
| `GET /api/pension/latest` | 최신 회차(조, 6자리, 보너스)와 다음 추첨(목 19:05) |
| `GET /api/pension/draws?from=&to=&limit=` · `/draws/{round}` | 회차 조회 |
| `GET /api/pension/recommend?method=top\|random&count=5&range=0&seed=` | 조+6자리 추천(최대 5세트) |
| `POST /api/pension/check` | `{"group":4,"digits":"408182","round":345}` → 1~7등·보너스 판정 |

## 오류

잘못된 파라미터 400, 없는 회차·주소 404, 지원 안 하는 메서드 405. 본문은 `{"error":"..."}` 예요.

> 추첨은 매 회차 독립적인 무작위라 어떤 번호든 당첨 확률은 같아요. 추천은 재미·참고용이에요.
