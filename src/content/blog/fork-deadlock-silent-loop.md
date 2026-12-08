---
title: "알람은 계속 오는데 분석은 3주째 멈춰 있었다"
description: "스레드가 도는 프로세스에서 fork로 프로세스 풀을 만들면 자식이 영원히 잠금을 기다릴 수 있다. 다른 스레드의 알람이 정지를 가려 3주간 아무도 몰랐던 교착을 /proc 로 찾은 과정."
date: 2026-12-08
category: Troubleshooting
tags: [Python, multiprocessing, 장애 대응, 모니터링]
---

> 프로세스는 살아 있었고, 알람도 계속 나가고 있었습니다. 그래서 주 분석 루프가 3주 전에 멈췄다는 사실을 아무도 몰랐습니다.

## 증상

현장 장비의 지표를 주기적으로 분석해 이상을 알리는 엣지 분석 데몬이 있었습니다. 시험 중 장비 한 대의 광 수신 세기를 일부러 10dB 떨어뜨렸는데 알람이 오지 않았습니다.

- 이상탐지 엔진은 그 변화를 1분 안에 **최고 등급 이상**으로 판정했다
- 데몬 컨테이너는 실행 중이고, 재시작 기록도 없다
- 트래픽(패킷 수) 알람은 평소처럼 계속 나가고 있다
- **오류 로그는 한 줄도 없다**

판정은 났는데 알람만 안 나간 것이라, 처음에는 알람 발송 쪽을 의심했습니다.

## "마지막으로 끝난 사이클"부터 본다

에러를 찾는 대신, 주기적으로 찍혀야 하는 로그가 **마지막으로 언제 찍혔는지**를 봤습니다.

```bash
docker logs edge-agent 2>&1 | grep "사이클 #" | tail -3
```

```text
... 사이클 #75 완료 (소요 212초)
... 사이클 #76 시작
```

마지막 줄이 3주 전의 "사이클 #76 시작"이었습니다. 시작만 있고 완료가 없었습니다. 그동안 나간 트래픽 알람은 **주 루프와 별도 스레드**에서 돌던 작업이 보낸 것이었습니다. 광·CPU·메모리·온도·오류율 등 나머지 알람은 3주 동안 하나도 나가지 않았습니다.

## 어디서 기다리는가 — /proc 의 wchan

멈춘 프로세스가 무엇을 기다리는지는 커널이 알고 있습니다. 스레드마다 `wchan`(잠든 커널 함수 이름)을 찍어 봤습니다.

```bash
for t in /proc/1/task/*; do echo "$t $(cat $t/comm) $(cat $t/wchan)"; done
# 자식 프로세스도 같은 방식으로
for p in $(pgrep -P 1); do echo "$p $(cat /proc/$p/wchan) threads=$(ls /proc/$p/task | wc -l)"; done
```

| 위치 | 상태 | 뜻 |
| --- | --- | --- |
| 주 프로세스의 주 스레드 | `do_wait` | 자식 프로세스가 끝나기를 기다림 |
| 자식 프로세스 (스레드 1개) | `futex_do_wait` | 잠금(lock)을 기다림 |

자식은 스레드가 하나뿐인데 잠금을 기다리고 있었습니다. 잠금을 풀어 줄 다른 스레드가 자식 안에는 없으니, 이 대기는 끝나지 않습니다.

## 원인 — 스레드가 도는 프로세스에서 fork

주 루프는 사이클마다 예측 작업을 `ProcessPoolExecutor` 로 병렬 실행했습니다. Linux에서 파이썬 3.10의 기본 프로세스 시작 방식은 `fork` 입니다. 그런데 부모 프로세스에는 이미 버퍼 비우기, 상태 보고, 임계값 계산, 트래픽 감시 같은 상주 스레드가 여럿 돌고 있었습니다.

`fork` 는 **fork를 부른 스레드 하나만** 자식에 복제하고, 메모리는 통째로 복사합니다. 그 순간 다른 스레드가 쥐고 있던 잠금은 "잠긴 상태"로 자식에 복사됩니다. 잠금을 쥔 스레드는 자식에 존재하지 않으므로 그 잠금은 영원히 풀리지 않습니다. 자식이 그 잠금을 건드리면 그대로 멈춥니다.

여기에 결과 대기에 시간 제한이 없었습니다.

```python
with ProcessPoolExecutor(max_workers=n) as executor:      # fork
    futures = [executor.submit(forecast, job) for job in jobs]
    for f in as_completed(futures):                        # 제한 없음
        ...
```

자식이 멈추면 `as_completed` 가 영원히 기다리고, 주 루프 전체가 멈춥니다. 예외가 없으니 에러 로그도 없습니다. 프로세스가 죽지 않으니 `on-failure` 재시작 정책도 동작하지 않습니다.

평소에는 잠금이 잡혀 있는 순간과 fork 순간이 우연히 겹쳐야 하므로 드물게 일어납니다. 하지만 이상이 생겨 **예측 작업이 매 사이클 만들어지자** 재시작 직후 두 번째 사이클에서 다시 멈췄습니다. 장애가 날 때 더 잘 멈추는 구조였습니다.

## 재현 — 30줄

상주 스레드가 잠금을 자주 쥐고 있고, 자식 작업이 같은 잠금을 건드리는 상황입니다. 실제 코드에서는 이 잠금이 라이브러리 안에 숨어 있어 눈에 보이지 않았습니다.

```python
import sys, threading, time
import multiprocessing as mp
from concurrent.futures import ProcessPoolExecutor, as_completed
from concurrent.futures import TimeoutError as PoolTimeout  # 3.10 에선 내장 TimeoutError 와 다름

lock = threading.Lock()

def background():                 # 상주 스레드: 잠금을 쥔 채 일한다
    while True:
        with lock:
            time.sleep(0.5)
        time.sleep(0.001)

def forecast(x):                  # 자식 프로세스에서 도는 작업
    with lock:
        return x * 2

if __name__ == "__main__":
    threading.Thread(target=background, daemon=True).start()
    time.sleep(0.1)
    ctx = mp.get_context(sys.argv[1])            # "fork" 또는 "spawn"
    ex = ProcessPoolExecutor(2, mp_context=ctx)
    futures = [ex.submit(forecast, i) for i in range(4)]
    try:
        for f in as_completed(futures, timeout=5):
            print("result", f.result())
        print("cycle done")
    except PoolTimeout:
        print("timeout: 자식이 끝나지 않음")
        for p in ex._processes.values():          # 멈춘 자식 정리
            p.kill()
    ex.shutdown(wait=False, cancel_futures=True)
```

Linux, 파이썬 3.10에서 각 3회씩 돌린 결과입니다.

| 시작 방식 | 결과 |
| --- | --- |
| `fork` | 3/3 시간 초과 — 4건 모두 끝나지 않음 |
| `spawn` | 3/3 `cycle done` |

`timeout` 을 빼면 `fork` 쪽은 영원히 멈춥니다. 현장에서 3주 동안 일어난 일이 이것입니다.

## 고친 것

**1. 프로세스 시작 방식을 `spawn` 으로** — 자식이 새 인터프리터로 시작하므로 부모의 잠금 상태를 물려받지 않습니다.

```python
ctx = multiprocessing.get_context("spawn")
with ProcessPoolExecutor(max_workers=n, mp_context=ctx) as executor:
    ...
```

시작이 조금 느려지고, 자식에 넘기는 함수와 인자는 pickle 가능해야 합니다. 분 단위로 도는 예측 작업에서 시작 비용은 문제가 되지 않았습니다.

**2. 결과 대기에 시간 제한을 걸고, 넘으면 자식을 정리한다** — 원인이 무엇이든 한 사이클이 영원히 멈추지 않게 합니다. 제한 시간은 환경 변수로 뺐습니다(기본 180초). 시간을 넘기면 오류 로그를 남기고, 남은 작업을 취소하고, 자식을 종료한 뒤 다음 단계로 넘어갑니다.

**3. 루프가 살아 있는지 밖에서 볼 수 있게 한다** — 이번 정지가 3주간 드러나지 않은 진짜 이유는 이것입니다. 다음을 함께 제안했습니다.

- 마지막 사이클 완료 시각과 소요 시간을 상태 보고에 싣는다
- 사이클이 정해진 시간(예: 10분) 안에 끝나지 않으면 스스로 비정상 종료해, 재시작 정책이 동작하게 한다
- 또는 컨테이너 헬스체크가 "마지막 사이클 완료 시각"을 본다

1·2는 현장 장비에 임시 패치로 먼저 넣었고, 정식 수정은 그 데몬을 맡은 동료에게 재현 방법, 원인, 수정안을 정리해 넘겼습니다.

## 파이썬 버전이 바뀌며 달라진 점

이 문제는 파이썬 쪽에서도 알려진 함정입니다.

- 3.12부터는 스레드가 여러 개인 프로세스에서 fork하면 `DeprecationWarning` 이 나옵니다
- 3.14부터 Linux의 기본 시작 방식이 `fork` 에서 `forkserver` 로 바뀌었습니다

다만 버전만 올린다고 끝나지는 않습니다. `get_context("fork")` 를 명시한 코드와 `os.fork()` 를 직접 부르는 라이브러리는 그대로 남습니다. 3.10이나 3.11처럼 경고조차 없는 버전에서는 직접 찾아야 합니다.

## 다시 겪지 않으려면

- 코드 리뷰 체크: **스레드를 띄운 뒤** 프로세스 풀이나 `fork` 를 쓰는 곳이 있는가. 있다면 시작 방식을 명시한다
- 모든 대기(`as_completed`, `future.result()`, `join()`)에는 시간 제한을 둔다. 기다리는 것은 에러가 아니라서 아무 흔적도 남기지 않는다
- "살아 있음"과 "일하고 있음"을 구분해서 감시한다. 프로세스 생존, 다른 스레드의 출력, 헬스체크 200은 주 루프가 돈다는 증거가 아니다
- 장애 대응 습관: 에러를 찾기 전에 **주기적으로 찍혀야 할 로그가 마지막으로 언제 찍혔는지**부터 본다. 멈춘 곳은 `/proc/<pid>/task/*/wchan` 이 알려 준다

[에러 한 줄 없이 멈춘 서비스](/portfolio/blog/asyncio-gather-timeout/)와 같은 계열의 장애입니다. 그때는 asyncio의 `gather`, 이번에는 프로세스 풀이었고, 둘 다 **시간 제한 없는 대기 하나**가 시스템 전체를 조용히 세웠습니다.
