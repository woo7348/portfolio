// 검색 엔진용 사이트맵. 빌드 때 /portfolio/sitemap.xml 로 만들어진다.
// Google Search Console 에 이 주소를 제출하면 새 글이 빨리 색인된다.
import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { u } from '../site';

export const GET: APIRoute = async ({ site }) => {
  const abs = (path: string) => new URL(u(path), site).href;
  const day = (d: Date) => d.toISOString().slice(0, 10);

  const posts = (await getCollection('blog', ({ data }) => !data.draft)).sort(
    (a, b) => b.data.date.valueOf() - a.data.date.valueOf(),
  );
  const work = await getCollection('work');
  const latest = posts[0] ? day(posts[0].data.date) : undefined;

  const entries: { loc: string; lastmod?: string }[] = [
    { loc: abs('/'), lastmod: latest },
    { loc: abs('/blog/'), lastmod: latest },
    { loc: abs('/work/') },
    ...posts.map((p) => ({ loc: abs(`/blog/${p.id}/`), lastmod: day(p.data.date) })),
    ...work.map((w) => ({ loc: abs(`/work/${w.id}/`) })),
  ];

  const body =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    entries
      .map(
        (e) =>
          `  <url><loc>${e.loc}</loc>${e.lastmod ? `<lastmod>${e.lastmod}</lastmod>` : ''}</url>`,
      )
      .join('\n') +
    '\n</urlset>\n';

  return new Response(body, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
};
