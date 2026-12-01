---
title: "에러 한 줄 없이 멈춘 서비스"
description: "asyncio.gather 에서 하나만 빠진 타임아웃이 분석 파이프라인을 영구 정지시킨 이야기."
date: 2026-12-01
category: Troubleshooting
tags: [Python, asyncio, 장애 대응]
---

> 로그에는 "성공"만 찍히는데 결과가 영영 나오지 않았습니다. 병렬로 묶은 작업 중 하나에만 타임아웃이 없었고, 그 하나가 안에서 LLM을 부르고 있었습니다.

## 증상

알람이 들어오면 AI가 원인을 분석해 결과를 저장하는 서비스가 있었습니다. 어느 날 현장에서 "AI 분석이 안 나온다"는 보고가 왔습니다.

- 서비스 프로세스는 살아 있다
- 로그에는 데이터 수집 도구 5종이 모두 `ok=True` 로 찍혀 있다
- **에러도, Traceback 도, 타임아웃 메시지도 없다**
- 그런데 분석 결과는 저장되지 않는다

## 환경

- Python asyncio 기반 분석 파이프라인
- 분석 전에 두 가지 맥락을 **병렬로** 모은다
  - 지식 문서 검색(RAG). 검색 키워드는 **LLM으로 추출**한다
  - 장비 데이터 조회(도구 호출)
- 두 맥락이 모이면 LLM 호출 쿼터를 얻은 뒤 최종 분석을 생성한다

## 처음 의심한 것과 틀린 이유

| 의심 | 확인해 보니 |
| --- | --- |
| 장비 데이터 조회가 실패했다 | 도구 5종 전부 `ok=True` |
| 최종 분석 LLM 호출이 실패했다 | 그 호출의 **시작 로그조차** 없었다 |
| 결과 저장 단계 문제 | 저장 요청이 아예 나가지 않았다 |

"실패한 곳"을 찾고 있었는데, 실제로는 **아무것도 실패하지 않고 기다리는 중**이었습니다.

## 원인을 좁힌 방법 — "다음 단계 로그가 없다"

에러를 찾는 대신, **찍혀야 하는데 안 찍힌 로그**를 찾았습니다. 정상이라면 맥락 수집 다음에 이런 로그가 순서대로 나옵니다.

```text
[TOOL] ... ok=True          ← 있음
[LLM_QUOTA] acquire         ← 없음
[SYNTHESIS] start           ← 없음
ANALYSIS_RESULT sent        ← 없음
```

```bash
# 도구 로그는 계속 찍히는데 아래 grep 이 빈손이면 → 맥락 수집 단계에서 멈춘 것
grep -E 'LLM_QUOTA|SYNTHESIS|ANALYSIS_RESULT' service.log | tail
```

멈춘 지점은 두 맥락을 모으는 `gather` 였습니다.

```python
rag_ctx, device_ctx = await asyncio.gather(
    build_rag_context(alarm),      # ← 타임아웃 없음. 안에서 LLM으로 키워드 추출
    build_device_context(alarm),   # ← 안쪽 도구마다 wait_for(25초) 있음
)
```

같은 파이프라인의 다른 경로에는 제한이 모두 있었습니다. 장비 도구는 `wait_for(25초)`, 최종 분석 HTTP 호출은 90초였습니다. **RAG 경로 하나만 빠져 있었습니다.** 평소에는 LLM이 빨라서 드러나지 않았고, LLM 서버가 느려진 날 그대로 영구 대기에 빠졌습니다.

## 재현 — 20줄

```python
import asyncio, logging
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")

async def slow_llm_keywords():
    await asyncio.sleep(10_000)          # LLM 서버가 응답을 안 줌
    return ["kw"]

async def rag_context():
    return await slow_llm_keywords()     # 타임아웃 없음

async def device_context():
    r = await asyncio.wait_for(asyncio.sleep(0.1, "ok"), 25)
    logging.info("[TOOL] device ok=True")
    return r

async def analyze():
    rag, dev = await asyncio.gather(rag_context(), device_context())
    logging.info("[SYNTHESIS] start")    # 영원히 안 찍힘

asyncio.run(analyze())
```

실행하면 `[TOOL] device ok=True` 한 줄만 나오고 멈춥니다. 예외는 없습니다.

## 왜 이렇게 조용한가

- `gather` 는 **모든** 작업이 끝나야 돌아온다. 하나가 안 끝나면 나머지가 성공해도 소용없다
- 기다리는 것은 에러가 아니다. 예외가 없으니 except 블록도, 에러 로그도 안 탄다
- 타임아웃이 "바깥"에만 있으면 안에 숨은 LLM 호출이 보이지 않는다. 키워드 추출이 LLM을 쓴다는 사실이 함수 이름에 드러나지 않았다

## 고치는 방법

**1. 병렬로 묶는 작업마다 시간 제한을 건다** — 바깥 `gather` 하나가 아니라 각각에.

```python
async def bounded(coro, sec, name, default):
    try:
        return await asyncio.wait_for(coro, sec)
    except asyncio.TimeoutError:
        log.warning("[CTX_TIMEOUT] %s > %ss, 없이 진행", name, sec)
        return default

rag_ctx, device_ctx = await asyncio.gather(
    bounded(build_rag_context(alarm), 20, "rag", default=""),
    bounded(build_device_context(alarm), 30, "device", default={}),
)
```

**2. 부가 맥락은 없어도 진행한다** — RAG는 분석 품질을 높이는 재료이지 필수 조건이 아닙니다. 늦으면 빼고 분석하고, 결과에 "지식 문서 없이 분석함"을 표시합니다.

**3. 단계 시작·끝을 로그로 남긴다** — `[CTX] start` / `[CTX] done 3.2s` 처럼 경계마다 남기면 "어디서 멈췄는지"가 grep 한 줄로 나옵니다.

**4. 전체 예산도 하나 둔다** — 파이썬 3.11 이상이면 `async with asyncio.timeout(120):` 으로 분석 한 건 전체에 상한을 겁니다.

## 같은 증상, 다른 층

같은 "AI 분석이 안 보인다" 증상이 **조회 쪽**에서도 따로 있었습니다. 화면은 한국 시각 기준 날짜(`00:00:00`)를 보내는데, 서버는 시간대 표시가 없으면 UTC로 읽었습니다. 그래서 **매일 0시~9시에는 모든 결과가 조회 범위 밖**이 됐습니다. 로그에는 `files=328 scanned=0` 이 찍혔습니다. 파일은 많은데 하나도 훑지 않았다면 날짜 필터가 전부 걸러낸 것입니다.

생성이 멈춘 것인지, 조회가 못 찾는 것인지부터 나누면 추적 시간이 크게 줄어듭니다.

## 다시 겪지 않으려면

- 코드 리뷰 체크: `gather` / `TaskGroup` 에 넣는 코루틴마다 **시간 제한이 있는가**
- 외부 호출(특히 LLM)을 하는 함수는 이름이나 독스트링에 드러낸다. "키워드 추출기"가 LLM을 부르는지 리뷰어가 알 수 있어야 한다
- 장애 대응 습관: 에러 로그를 찾기 전에 **"다음에 찍혀야 할 로그"가 있는지**부터 본다
- 시간 처리: API가 받는 날짜 문자열에 시간대가 없으면 기본값을 문서와 코드 양쪽에 명시한다
