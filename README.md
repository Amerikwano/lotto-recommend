# Leafy Lucky (로또 번호 추천)

역대 당첨번호의 **번호별 출현 확률**과 **이웃 번호 간 차이값 분포**를 합쳐 5세트를 추천하는 웹앱입니다. 과거 회차로 검증하는 백테스트도 들어 있어요.

> 로또는 매 회차 독립적인 무작위 추첨이라 통계로 당첨 확률이 높아지지 않습니다 (백테스트 결과도 무작위와 차이 없음). 참고·재미용입니다.

## 사용
- 배포 주소를 휴대폰 브라우저로 열고 "홈 화면에 추가"하면 앱처럼 쓸 수 있어요.
- 로컬: `python3 -m http.server` 후 http://localhost:8000 (또는 `index.html` 직접 열기)

## 자동 업데이트
`.github/workflows/pages.yml` 이 **매주 일요일 10:00(KST)** 에 `scripts/update.py` 를 실행해 `data/` 를 갱신하고 GitHub Pages 에 다시 배포합니다. Actions 탭에서 수동 실행(workflow_dispatch)도 가능합니다.

## 구조
- `index.html` 앱 전체 (분석·추천·백테스트)
- `data/draws.js|json` 회차별 당첨번호 (자동 갱신)
- `scripts/update.py` 데이터 갱신
- `sw.js`, `manifest.webmanifest`, `icons/` PWA

## REST API

추천·조회·당첨확인을 JSON 으로 받는 API 가 `api/` 에 있어요. 실행법과 엔드포인트는 [api/README.md](api/README.md) 를 보세요.
