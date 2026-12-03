// @ts-check
import { defineConfig } from 'astro/config';
import remarkGfm from 'remark-gfm';

// https://astro.build/config
export default defineConfig({
  // GitHub Pages 프로젝트 사이트: https://woo7348.github.io/portfolio/
  site: 'https://woo7348.github.io',
  base: '/portfolio',
  trailingSlash: 'always',
  // 옮긴 글의 옛 주소를 새 주소로 넘긴다
  redirects: {
    '/blog/llm-tool-output-secret-redaction/': '/portfolio/blog/llm-tool-output-secret-redaction/',
  },
  markdown: {
    // "7~14초" 같은 범위 표기가 취소선이 되지 않도록 ~~두 개~~ 일 때만 취소선
    gfm: false,
    remarkPlugins: [[remarkGfm, { singleTilde: false }]],
    syntaxHighlight: {
      type: 'shiki',
      // mermaid 코드 블록은 하이라이트하지 않고 브라우저에서 그림으로 바꾼다
      excludeLangs: ['mermaid'],
    },
    shikiConfig: {
      themes: { light: 'github-light', dark: 'github-dark' },
      wrap: false,
    },
  },
});
