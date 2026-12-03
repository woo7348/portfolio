---
title: "LLM 도구 응답에서 비밀값 거르기 — 차단 목록보다 출구 설계"
description: "AI 에이전트가 조회한 데이터에는 비밀번호·키가 섞여 있다. 차단 목록을 늘리는 대신 LLM으로 가는 출구를 하나로 모으고, 심어 둔 값으로 시험하는 설계."
date: 2026-12-02
category: Troubleshooting
tags: [LLM, AI 에이전트, Tool Calling, 보안, 데이터 거버넌스]
---

> 무엇을 거를지보다 **어디에서** 거를지가 먼저입니다. 거르는 코드가 있어도, 그 코드를 지나지 않는 길이 하나라도 있으면 막힌 게 아닙니다.

장비 설정 조회 결과를 LLM 에이전트에 넘기는 연동 계층을 점검하고 고친 경험을, 다른 시스템에도 쓸 수 있는 설계로 정리한 글입니다.

## 왜 도구 응답이 문제인가

Tool Calling 에이전트는 도구를 호출해 받은 응답을 그대로 LLM 컨텍스트에 넣고, 그것을 근거로 답을 만듭니다. 그런데 운영 시스템의 조회 API는 사람이 아닌 **관리 도구를 위해** 만들어진 경우가 많습니다. 설정 조회 응답에 이런 필드가 들어 있는 것은 API 입장에서는 정상입니다.

```json
{
  "ssid": "example-5g",
  "security": {
    "akm": "PSK",
    "wpa_psk": "<평문 키>",
    "radius_secret": "<평문 키>"
  }
}
```

이 값이 LLM 입력으로 들어가면 화면에 직접 나오지 않더라도 노출 경로가 여럿 생깁니다.

- LLM이 답변에 인용한다 ("현재 보안 키는 …로 설정되어 있습니다")
- 대화 기록, 추적(trace), 디버그 로그에 남는다
- 외부 LLM API를 쓴다면 그 자체로 데이터가 회사 밖으로 나간다

그래서 걸러야 할 곳은 장비나 API가 아니라, **데이터를 AI로 넘기는 연동 계층**입니다.

## 흔한 구조와 그 구멍

연동 계층에는 보통 LLM 컨텍스트를 줄이는 처리가 먼저 생깁니다. 목록은 요약하고, 필요한 필드만 남기고, 상세 조회는 원본에 가깝게 넘깁니다. 비밀값 차단은 그 처리에 **덧붙여** 들어가기 쉽습니다.

```mermaid
flowchart LR
  Q[도구 호출] --> A{어떤 조회?}
  A -->|목록 조회| S[필드 허용 목록<br/>필요한 필드만]
  A -->|상세 조회| B[원본 + 차단 목록]
  A -->|허용 목록이 아직 없는 자원| R[원본 그대로]
  S --> L[LLM]
  B --> L
  R --> L
  style R fill:#fdd,stroke:#c33
```

이 구조에서는 세 길이 서로 다른 이유로 안전하거나 위험합니다.

- **목록 조회**는 필요한 필드만 남기므로 비밀 필드가 *우연히* 빠진다
- **상세 조회**는 차단 목록을 거친다. 다만 목록에 없는 키 이름은 통과한다
- **새로 추가된 자원**은 아직 어느 처리도 정의되지 않아 원본이 그대로 나간다

제가 점검한 시스템도 이 모양이었습니다. 차단 목록은 이미 있었고 `password`·`secret` 계열 키도 지우고 있었지만, 그 목록은 상세 조회 경로에만 걸려 있었습니다. 허용 목록이 정의되지 않은 무선 설정 자원은 어느 처리도 타지 않았습니다. "키 하나를 목록에 추가"하면 당장은 막히지만, 다음 자원이 추가되면 같은 일이 반복되는 구조였습니다.

## 설계 1 — 차단을 출구 하나에 건다

데이터를 다듬는 기능(요약·축약·캐시)과 비밀 차단을 분리합니다. 어떤 길로 왔든 LLM에 넘기기 직전 마지막 한 곳에서 무조건 거릅니다.

```js
// 모든 도구 응답이 LLM으로 가기 전에 지나는 유일한 함수
function toLlmPayload(resource, body) {
  const shaped = shapeForLlm(resource, body); // 요약·축약: 자원마다 다름
  return redactSecrets(shaped);               // 비밀 차단: 예외 없이 공통
}
```

핵심은 `redactSecrets`가 `shapeForLlm` **안이 아니라 밖**에 있다는 점입니다. 축약 로직을 바꾸거나 새 자원을 추가해도 차단은 빠지지 않습니다. 도구가 늘어나도 출구가 하나면 확인할 곳도 하나입니다.

```mermaid
flowchart LR
  Q[도구 호출] --> A{어떤 조회?}
  A --> S[목록 요약]
  A --> B[상세 원본]
  A --> R[새 자원]
  S --> X[비밀 차단<br/>단일 출구]
  B --> X
  R --> X
  X --> L[LLM]
  style X fill:#dfd,stroke:#3a3
```

## 설계 2 — 키 이름이 아니라 범주로 막는다

차단 목록을 정확한 키 이름으로 관리하면 벤더·모델·버전마다 이름이 달라질 때 뚫립니다(`wpa_psk`, `psk`, `passphrase`, `pre_shared_key` …). 두 가지를 함께 씁니다.

- **경로 범주:** 이름에 `security`, `auth`, `credential`, `radius`가 들어간 하위 구조 아래의 값은 기본적으로 가린다. 분석에 필요한 필드(`akm` 같은 인증 방식 이름)만 예외로 허용한다
- **키 패턴:** `pass`, `secret`, `psk`, `token`, `communit`, `private_key` 등을 포함하는 키를 대소문자 무시로 잡는다
- **값의 모양은 따지지 않는다:** 비밀 키나 범주 아래라면 문자열뿐 아니라 숫자(`pin: 1234`)와 리스트(`keys: ["a", "b"]`)도 가린다. 참/거짓은 비밀이 아니므로 남긴다

```python
SECRET_KEY_RE = re.compile(r"(pass|secret|psk|pre_?shared|token|communit|private_?key|api_?key|pin$)", re.I)
SECRET_SCOPE_RE = re.compile(r"(security|auth|credential|radius)", re.I)
ALLOWED_IN_SCOPE = {"akm", "auth_type", "cipher"}  # 분석에 필요한 비밀 아닌 값

def redact(node, in_scope=False):
    if isinstance(node, dict):
        out = {}
        for k, v in node.items():
            name = k.lower()
            if name in ALLOWED_IN_SCOPE:
                out[k] = v
                continue
            secret = in_scope or bool(SECRET_SCOPE_RE.search(name) or SECRET_KEY_RE.search(name))
            out[k] = redact(v, secret)  # 비밀 표시는 리스트·하위 구조까지 따라 내려간다
        return out
    if isinstance(node, list):
        return [redact(v, in_scope) for v in node]
    if in_scope and isinstance(node, (str, int, float)) and not isinstance(node, bool):
        return "[REDACTED]"
    return node
```

처음 공개한 버전은 "문자열 값"만 가렸습니다. 그래서 `community: ["public", "private"]` 같은 리스트와 `pin: 1234` 같은 숫자가 그대로 통과했습니다. 범주 이름도 정확히 일치할 때만 잡아서 `security_extra` 같은 변형을 놓쳤습니다. 카나리 시험에 리스트·숫자·변형 이름을 심자 세 구멍이 모두 드러났고, 위처럼 "비밀 표시를 값까지 따라 내려보내는" 구조로 고쳤습니다. 아래 설계 4가 왜 필요한지 보여 준 사례입니다.

값을 지울 때 키는 남기고 `[REDACTED]`로 바꿉니다. 키까지 지우면 LLM이 "보안 설정이 없다"고 잘못 추론할 수 있습니다. "설정은 있으나 값은 가려짐"이 정확한 정보입니다.

## 설계 3 — 새 자원은 기본 거부

허용 목록이 기본이고 차단 목록은 안전망입니다. 새 자원이 추가되면 필드 허용 목록이 정의되기 전까지는 **요약 정보만** 넘기거나 아예 넘기지 않도록 둡니다. "정의가 없으면 원본 통과"가 기본값이면, 자원이 늘 때마다 구멍이 하나씩 생깁니다.

## 설계 4 — 시험은 심어 둔 값으로

키 이름으로 시험하면 이름이 다른 비밀은 통과합니다. 대신 **눈에 띄는 가짜 비밀값**을 모든 자원의 응답에 심고, 출력 어디에도 그 값이 없는지 확인합니다.

```python
CANARY = "canary-7f3a9c"  # 실제로 나올 리 없는 값

@pytest.mark.parametrize("resource", ALL_RESOURCES)
def test_no_secret_reaches_llm(resource):
    body = fixture_with_secrets(resource, value=CANARY)
    out = json.dumps(to_llm_payload(resource, body))
    assert CANARY not in out
```

- `ALL_RESOURCES`는 손으로 적지 않고 도구 레지스트리에서 읽는다. 새 도구가 추가되면 시험도 자동으로 늘어난다
- 같은 카나리 값을 LLM 요청 로그와 추적 데이터에서도 검색한다. 출구를 지난 뒤에 다른 곳에 원본이 저장되는 경우를 잡는다

## 정리 — 점검 체크리스트

- [ ] 도구 응답이 LLM 컨텍스트로 들어가는 길이 **한 함수로 모이는가**
- [ ] 비밀 차단이 요약·축약 로직과 **분리되어** 있는가
- [ ] 차단이 키 이름 정확 일치가 아니라 **범주·패턴** 기반인가
- [ ] 가린 값은 키를 남기고 `[REDACTED]`로 표시하는가
- [ ] 정의되지 않은 새 자원은 **기본 거부**인가
- [ ] 모든 도구에 대해 **카나리 값** 시험이 돌고, 도구 목록에서 자동 생성되는가
- [ ] LLM 요청 로그·추적에도 원본 비밀이 남지 않는가

## AX·FDE 업무와 이어지는 점

고객 데이터를 LLM에 연결하는 일은 결국 "무엇을 넘기고 무엇을 넘기지 않을지"를 정하는 일입니다. 현장 시스템은 도구와 자원이 계속 늘어나서, "지금 아는 키를 막는 것"으로는 오래 버티지 못합니다. 그래서 연동을 설계할 때 모델 선택보다 먼저 **데이터가 AI로 나가는 출구를 하나로 만들고**, 그 출구에 기본 거부 규칙과 카나리 시험을 겁니다. 고객 보안 담당자에게 "어디서 막히는지"를 한 곳으로 보여 줄 수 있다는 점도 이 구조의 장점입니다.

이 글의 설계(단일 출구, 범주 차단, 기본 거부, 카나리 시험)는 시험 코드와 함께 [llm-agent-guardrails](https://github.com/woo7348/llm-agent-guardrails)에 공개해 두었습니다.
