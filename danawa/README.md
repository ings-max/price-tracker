# 다나와 가격비교 API 시스템

다나와 공식 API가 없고 Akamai가 직접 요청을 403으로 차단하므로,
**로컬 Chrome(puppeteer-core)으로 세션을 확보한 뒤 DOM에서 파싱**하는 방식.

## 핵심 원리 (실측 검증됨)

1. `www.danawa.com` 먼저 방문 → 쿠키 확보 (`__cf_bm`, `NWSW`, `NAC`, `DNW_SID` 등)
2. `Referer: https://search.danawa.com/` 를 붙여 상품 페이지 진입
3. 3.5초 대기 + 6회 스크롤(지연 로딩 해제)
4. `document.body.innerText` 에서 정규식 파싱

> ⚠️ 쿠키 없이 / Referer 없이 / Node https 직접 요청 → 모두 403.

## 사용법

```bash
# 등록
node danawa-price/cli.mjs watch --pcode 32486177 --target 1300000 --label "그램14 프리도스"

# 일괄 수집 (등록된 watch 전부, 3~5초 간격 스로틀)
node danawa-price/cli.mjs run
# → 목표가 도달 시 data/alerts.jsonl 에 기록 + stdout "ALERT [...]"

# 단건 조회
node danawa-price/cli.mjs price --pcode 32486177

# 모델명 → pcode 탐색
node danawa-price/cli.mjs search --q "14ZD90S-GX56K WIN11 512GB"

# 이력
node danawa-price/cli.mjs history --pcode 32486177 --limit 20

# 등록 목록
node danawa-price/cli.mjs list
```

환경변수: `HEADFUL=1` (브라우저 창 표시), `CHROME_PATH` (Chrome 경로 변경)

## 구조

```
lib/browser.mjs   브라우저 기동 + 쿠키 워밍업 + 스크롤/슬립
lib/parse.mjs     DOM 파서 (상품 상세 / 검색) + SKU 정규화 + 구성변경상품 판별
lib/store.mjs     node:sqlite(내장) 이력 저장소
cli.mjs           명령행 인터페이스
data/danawa.db    SQLite (WAL)
data/alerts.jsonl 목표가 도달 알림 로그
```

## DB 스키마

- `products` — pcode, title, model, os, ssd, ram, modified(구성변경 여부)
- `snapshots` — 수집 시점별 최저가/현금가/판매처수
- `mall_prices` — 스냅샷별 판매처·가격
- `watches` — 감시 대상 + 목표가

## 파서 주의점

- `최저가 N,NNN,NNN 원` → 표시 최저가
- `현금 N,NNN,NNN 원` → 현금 최저가
- 판매처는 `업체명 N,NNN,NNN원` 패턴. 10만원 미만은 주변기기로 간주해 제외
- `교체_`, `자체제작`, `업그레이드` 포함 상품은 `modified=1` 로 표시 (구매 회피 대상)
- **프리도스 상품은 제목에 OS 표기가 없어 os=UNKNOWN** → 사용자가 SKU로 판단해야 함

## 알려진 한계

- 다나와 개편 시 셀렉터/정규식 깨짐 → `lib/parse.mjs` 수정으로 대응
- 과도한 요청 시 IP 차단(403 고착). 반드시 3~5초 간격 유지
- 카드할인·쿠폰 미반영. 표시가 기준
- 이용약관상 개인 참고용 수집에 한정. 재배포/서비스화 금지

## 2026-11-30 초기 수집 실측

| pcode | 상품 | 최저가 | 현금 |
|---|---|---|---|
| 32486177 | 그램14 14ZD90S-GX56K 512GB 프리도스 | 1,565,990원 | 1,379,000원 |
| 41415143 | 그램14 14ZD90S-GX56K WIN11 512GB | 1,655,210원 | 1,380,000원 |

※ 같은 모델인데 **프리도스와 WIN11의 현금가 차이가 1,000원뿐** (1,379,000 vs 1,380,000).
  카드가만 9만원 차이. 구매 시 WIN11판이 실질적으로 유리할 수 있음 → 재검토 필요.
