---
title: "200 OK인데 답이 비어 있다"
description: "추론형 모델의 reasoning_content, 무시되는 reasoning_effort, 반복 루프까지. 빈 응답의 세 겹 원인."
date: 2026-12-01
category: Troubleshooting
tags: [LLM, 추론 모델, 디버깅]
---

> 에러도, 예외도, 로그도 없이 LLM 답이 빈 문자열로 옵니다. 원인은 세 겹이었습니다.

## 증상

추론형(thinking) 모델로 바꾼 뒤 세 가지 문제가 따로따로 보고됐습니다.

1. 챗봇이 도구로 자료를 다 모아 놓고 "최종 답변을 생성하지 못했습니다" 한 줄만 낸다
2. 문서에서 정보를 뽑는 기능이 `EXTRACTION_FAILED` 로 실패한다. 서버 로그에는 LLM 호출이 전부 **200 OK** 로만 찍혀 있다
3. 같은 질문이 어떨 때는 되고 어떨 때는 빈 답이 나온다

## 환경

- `llama-server` (llama.cpp, `--jinja`), OpenAI 호환 `/v1/chat/completions`
- 모델: Qwen3.6-35B-A3B 기반 추론 증류(reasoning-distilled) GGUF
- 클라이언트는 `choices[0].message.content` 만 읽고 있었다

## 처음 의심한 것과 틀린 이유

- **모델이 답을 거부한다** → 거부 문구조차 없었다. 진짜 빈 문자열이었다
- **네트워크·타임아웃** → 응답은 정상 시간 안에 200으로 왔다
- **파서 버그** → 파서에 들어온 값 자체가 `""` 였다

로그만 봐서는 더 좁힐 수 없었습니다. 그래서 **응답 원문을 직접** 봤습니다.

## 원인을 좁힌 방법 — 응답 원문 보기

```bash
curl -s http://<llm-host>:<port>/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen3.6-35b-a3b","max_tokens":16,
       "messages":[{"role":"user","content":"1+1은?"}]}' \
| jq '.choices[0] | {finish_reason, content: .message.content,
                     reasoning_len: (.message.reasoning_content|length)}'
```

```jsonc
// 출력 예시 (추론 길이는 매번 다름)
{ "finish_reason": "length", "content": "", "reasoning_len": 60 }
```

`max_tokens=16` 으로 바로 재현됩니다. 운영 코드가 원문을 남기지 않는 경우에는 LLM 서버로 가는 트래픽을 `tcpdump` 로 떠서 응답 본문을 확인했습니다.

## 원인 1 — 추론이 출력 예산을 먼저 다 쓴다

추론형 모델은 답을 쓰기 전에 생각을 `reasoning_content` 에 먼저 씁니다. `max_tokens` 는 **추론과 답을 합친 예산**입니다. 추론이 예산을 다 쓰면 `content` 는 비고 `finish_reason` 은 `length` 가 됩니다. HTTP는 200입니다.

입력이 클수록 심해졌습니다. 9천~1.3만 토큰짜리 조회 결과를 주면, 모델이 추론 안에서 표를 **행마다 옮겨 적으며** 시각 변환을 반복했습니다. 추론만 5천~1.5만 자가 나와 실제 한도 4,096 토큰을 넘겼습니다. 같은 질문이 성공·실패로 갈린 이유입니다.

## 원인 2 — `reasoning_effort: low` 가 무시되고 있었다

"추론 강도를 low로 낮추면 되겠다"고 생각했고, 코드에도 이미 `reasoning_effort` 를 보내고 있었습니다. 그런데 low와 high의 결과가 똑같았습니다.

`llama-server` 의 `/props` 로 모델의 채팅 템플릿을 확인하면 이유가 보입니다.

```bash
curl -s "http://<llm-host>:<port>/props?model=qwen3.6-35b-a3b" \
| jq '.chat_template_caps.supports_reasoning_effort'
# false
```

이 모델의 템플릿에는 `enable_thinking` (켜기/끄기)만 있고 강도 조절이 없습니다. **설정이 있는 것처럼 보여도 서버가 조용히 무시**합니다.

길이를 실제로 제한한 것은 요청 필드 `thinking_budget_tokens` 였습니다(이 빌드 기준, `reasoning_budget` 등 다른 이름은 무시됨).

| `thinking_budget_tokens` | 추론 길이 | 답 정확도 |
| --- | --- | --- |
| 256 | 약 550자 | 유지 |
| 1024 | 약 2,200자 | 유지 |
| 2048 | 약 4,800자 | 유지 |

## 원인 3 — 예산을 늘려도 안 끝나는 경우: 반복 루프

문서 추출 실패는 예산 문제가 아니었습니다. 예산을 6,000에서 16,000 토큰으로 늘리자 추론이 **83,797자**까지 늘어났을 뿐입니다.

추론 내용을 열어 보니 같은 문장 하나를 **358번** 되풀이하다 잘려 있었습니다(degeneration).

- **촉발 지점**: 코드가 문서 템플릿의 안내문(머리말)을 떼고 사용자 작성 부분만 잘라 보내고 있었습니다. "하나만 [x]로 선택하라"는 안내가 사라진 채 체크된 `RESOLVED` 줄이 남자, 그 줄에서 루프에 빠졌습니다. 같은 서버에 원문 전체를 주면 13초 만에 정상으로 끝났습니다
- **결정적이다**: 온도 0이라 매번 글자 수까지 똑같이 실패했습니다. 재시도 5회(4분)는 시간 낭비였습니다
- **`repetition_penalty` 는 효과 없음**: 이 서버에서는 결과가 같았습니다
- **서버를 탄다**: 같은 입력이 다른 LLM 서버(다른 빌드·양자화)에서는 10초에 통과했습니다

추론을 끄면(`enable_thinking: false`) 통과는 하지만, 뽑아내는 항목이 3건에서 1건으로 줄었습니다. 해법은 아니었습니다.

## 해결

**클라이언트 코드**
- `content` 가 비면 `finish_reason` 과 `reasoning_content` 길이를 **반드시 로그로 남긴다**. 원래는 사유 없이 "실패"만 찍혀서 처음에는 원인을 "추론 폭주"로 잘못 짚었습니다
- 빈 답이면 모아 둔 도구 결과로 대체 답변(fallback)을 만든다. 자료를 통째로 버리지 않는다
- `finish_reason == "length"` 인데 온도 0이면 **같은 요청을 재시도하지 않는다**

**요청 설정**
- 추론 길이는 `reasoning_effort` 대신, 서버가 실제로 지키는 `thinking_budget_tokens` 로 제한한다
- 큰 입력을 요약해야 하는 최종 답변 단계는 추론을 끄거나 예산을 작게 준다

**입력**
- 문서를 잘라 보낼 때 안내문·섹션 제목 같은 **문맥을 함께 보낸다**
- 체크박스처럼 규칙으로 파싱할 수 있는 부분은 LLM에 맡기지 않고 코드로 읽는다

## 다시 겪지 않으려면

- 추론형 모델을 붙일 때 `max_tokens=16` 한 번으로 빈 응답 처리를 시험한다
- 새 LLM 서버를 붙이면 `/props` 로 `supports_reasoning_effort` 와 템플릿 변수부터 본다
- 같은 모델이라도 **서버마다 채팅 템플릿이 다를 수 있다**. 예를 들어 한 서버는 대화 중간의 system 메시지를 받아 주고, 다른 서버는 400을 냈다
- 품질 문제를 재현할 때 LLM 응답 원문(추론 포함)을 남기는 디버그 스위치를 미리 만들어 둔다
