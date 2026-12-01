# 강민우 포트폴리오 · 블로그

Astro 7 정적 사이트입니다. 글과 사례는 마크다운 파일로 관리합니다.

## 실행

```bash
npm install
npm run dev      # http://localhost:4321
npm run build    # dist/ 에 정적 파일 생성
```

## 블로그 글 추가

`src/content/blog/<영문-주소>.md` 파일을 만들면 `/blog/<영문-주소>/` 로 게시됩니다.

```markdown
---
title: "글 제목"
description: "목록에 보일 한두 줄 요약"
date: 2026-12-01
category: Troubleshooting   # Troubleshooting | TIL | Projects | Study
tags: [LLM, 성능]
draft: false                # true 면 게시하지 않음
---

본문은 ## 소제목부터 씁니다. (제목은 위 title 이 자동으로 들어감)
```

- 구조도는 ```` ```mermaid ```` 코드 블록으로 쓰면 그림으로 그려집니다.
- `7~14초` 처럼 물결표 하나는 그대로 보입니다. 취소선은 `~~두 개~~`.
- `## 소제목` 이 3개 이상이면 목차가 자동으로 생깁니다.

## 사례 추가

`src/content/work/<영문-주소>.md` — 머리말의 `problem / decision / contribution / result` 가 카드의 문제 → 판단 → 직접 한 일 → 결과로 보입니다. `order` 가 작을수록 앞에 나옵니다.

## 공통 정보

이름, 직함, 공개 이메일, GitHub 주소는 `src/site.ts` 에서 바꿉니다.
