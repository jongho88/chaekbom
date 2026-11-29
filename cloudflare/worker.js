/**
 * 책봄 책 검색 중간 서버 (Cloudflare Worker)
 * - 카카오 REST API 키는 Cloudflare 비밀값(KAKAO_KEY)에만 보관하고, 앱 코드에는 들어가지 않아요.
 * - 책봄 주소에서 온 요청만 받아요.
 * - 같은 검색은 하루 동안 저장해 두어 카카오 검색 횟수를 아껴요.
 *
 * 사용: GET https://<워커주소>/search?query=어린왕자&target=isbn(선택)
 *       GET https://<워커주소>/img?url=<카카오 표지 주소>  (서평 카드에 표지를 넣기 위해)
 */
const ALLOWED_ORIGINS = [
  'https://jongho88.github.io',
  'http://localhost:8765', // 개발용
];
const TARGETS = new Set(['', 'title', 'isbn', 'publisher', 'person']);

function cors(origin) {
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
}
function json(body, status, origin, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors(origin), ...extra },
  });
}

// 카카오·다음 표지 그림만 대신 받아 와요
async function coverImage(url, origin, ctx) {
  if (origin && !ALLOWED_ORIGINS.includes(origin)) return json({ error: 'origin' }, 403, origin);
  let src;
  try { src = new URL(url.searchParams.get('url') || ''); } catch { return json({ error: 'url' }, 400, origin); }
  if (!/^https?:$/.test(src.protocol) || !/(^|\.)(kakaocdn\.net|daumcdn\.net)$/.test(src.hostname)) {
    return json({ error: 'host' }, 403, origin);
  }
  const cache = caches.default;
  const cacheKey = new Request('https://chaekbom-cover.cache/' + encodeURIComponent(src.toString()));
  let res = await cache.match(cacheKey);
  if (!res) {
    const r = await fetch(src.toString());
    const type = r.headers.get('Content-Type') || '';
    if (!r.ok || !type.startsWith('image/')) return json({ error: 'image', status: r.status }, 502, origin);
    res = new Response(await r.arrayBuffer(), { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=604800' } });
    ctx.waitUntil(cache.put(cacheKey, res.clone()));
  }
  return new Response(res.body, { status: 200, headers: { 'Content-Type': res.headers.get('Content-Type') || 'image/jpeg', 'Cache-Control': 'public, max-age=604800', ...cors(origin) } });
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    if (request.method !== 'GET') return json({ error: 'method' }, 405, origin);

    const url = new URL(request.url);
    if (url.pathname === '/img') return coverImage(url, origin, ctx);
    if (url.pathname !== '/search') return json({ ok: true, app: 'chaekbom-search' }, 200, origin);
    if (origin && !ALLOWED_ORIGINS.includes(origin)) return json({ error: 'origin' }, 403, origin);
    if (!env.KAKAO_KEY) return json({ error: 'nokey' }, 500, origin);

    const query = (url.searchParams.get('query') || '').trim().slice(0, 100);
    const target = url.searchParams.get('target') || '';
    if (!query) return json({ error: 'query' }, 400, origin);
    if (!TARGETS.has(target)) return json({ error: 'target' }, 400, origin);

    const kakao = new URL('https://dapi.kakao.com/v3/search/book');
    kakao.searchParams.set('query', query);
    kakao.searchParams.set('size', '20');
    if (target) kakao.searchParams.set('target', target);

    // 같은 검색은 하루 동안 저장
    const cache = caches.default;
    const cacheKey = new Request(kakao.toString(), { method: 'GET' });
    let res = await cache.match(cacheKey);
    if (!res) {
      const r = await fetch(kakao, { headers: { Authorization: 'KakaoAK ' + env.KAKAO_KEY } });
      if (!r.ok) return json({ error: 'kakao', status: r.status }, 502, origin);
      res = new Response(await r.text(), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=86400' } });
      ctx.waitUntil(cache.put(cacheKey, res.clone()));
    }
    return new Response(res.body, { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors(origin) } });
  },
};
