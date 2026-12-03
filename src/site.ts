// 사이트 공통 정보. 연락처는 공개해도 되는 값만 넣는다.
export const SITE = {
  name: '강민우',
  role: 'AI 솔루션 · AX 엔지니어',
  description:
    'LLM 에이전트를 실제 운영 현장에 심고, 실데이터로 원인을 좁혀 안정화하는 백엔드 엔지니어 강민우의 포트폴리오와 기술 블로그.',
  email: 'mynooo7688@gmail.com', // 공개 메일을 쓰려면 여기에 넣는다 (비우면 메일 버튼이 숨겨짐)
  github: 'https://github.com/woo7348',
  // Google Search Console "HTML 태그" 인증값(content 부분만). 비우면 태그를 넣지 않는다.
  googleVerification: '',
  // GoatCounter 코드 이름(https://<코드>.goatcounter.com). 비우면 방문 통계 스크립트를 넣지 않는다.
  goatcounter: 'woo7348',
};

/** 사이트 내부 경로에 배포 경로(base, 예: /portfolio)를 붙인다. u('/blog/') → '/portfolio/blog/' */
export const u = (path: string) => `${import.meta.env.BASE_URL.replace(/\/$/, '')}${path}`;
