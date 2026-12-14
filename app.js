'use strict';
/* =========================================================
   책봄 — 나만의 봄 책장 (개인용 PWA)
   데이터는 이 기기의 IndexedDB에만 저장됩니다.
   ========================================================= */

/* ---------- 작은 도우미 ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = (n) => String(n).padStart(2, '0');
const isoDate = (d = new Date()) => { d = new Date(d); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const today = () => isoDate();
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const hash = (s) => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const fmtDate = (s) => { if (!s) return ''; const [y, m, d] = s.split('-'); return `${y}. ${+m}. ${+d}.`; };
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

/* ---------- 상수 ---------- */
const STATUS = {
  want: { label: '읽고 싶은 책', short: '읽고 싶은', color: '#F4A3B6' },
  reading: { label: '읽는 중', short: '읽는 중', color: '#7DB860' },
  done: { label: '다 읽음', short: '다 읽음', color: '#FFD455' },
  stopped: { label: '중단', short: '중단', color: '#C9BFB2' },
};
const STATUS_KEYS = ['want', 'reading', 'done', 'stopped'];
const DEFAULT_GENRES = ['소설', '에세이', '시', '인문', '역사', '과학', '경제·경영', '자기계발', '신앙', '어린이', '기타'];
const DEFAULT_SETTINGS = {
  goals: {}, genres: DEFAULT_GENRES, lastBackupAt: null, booksAtBackup: 0,
  backupSnoozeUntil: 0, shelfView: 'shelf', installDismissed: false, theme: 'store',
};
const COVER_PALETTES = [
  ['#FDE3EA', '#F4A3B6'], ['#E3F2D3', '#7DB860'], ['#FFF2BF', '#F2C230'],
  ['#DDF0F3', '#7CC2CF'], ['#F1E6FA', '#C2A0DC'], ['#FFE6D5', '#F2A779'],
];
// 책 검색 중간 서버(Cloudflare Worker). 카카오 키는 서버에만 있어요.
const SEARCH_PROXY = 'https://chaekbom-search.jongho88.workers.dev';
const canSearch = () => !!SEARCH_PROXY;
const APP_VERSION = '2.8';
// 카카오톡 공유 (JavaScript 키는 웹에 공개해도 되는 키예요)
const KAKAO_JS_KEY = 'f15dc7f92a79c3dae7855c1140eb819b';
const KAKAO_SDK = 'https://t1.kakaocdn.net/kakao_js_sdk/2.8.2/kakao.min.js';
const KAKAO_SDK_SRI = 'sha384-zt/G7/KfaRQ9dT/QIkS0ujMtzouJqzuSJcXVQu50x0rl/+mD1dc70AeOejVbMD9E';
let kakaoReady = false, kakaoLoading = false;
function prepKakao() {
  if (kakaoReady || kakaoLoading) return;
  kakaoLoading = true;
  const s = document.createElement('script');
  s.src = KAKAO_SDK; s.integrity = KAKAO_SDK_SRI; s.crossOrigin = 'anonymous';
  s.onload = () => { try { if (!Kakao.isInitialized()) Kakao.init(KAKAO_JS_KEY); kakaoReady = true; } catch (e) { console.warn(e); } kakaoLoading = false; };
  s.onerror = () => { kakaoLoading = false; };
  document.head.appendChild(s);
}
const viaProxy = (u) => SEARCH_PROXY.replace(/\/$/, '') + '/img?url=' + encodeURIComponent(u);
const ZXING_URL = 'https://unpkg.com/@zxing/library@0.21.3/umd/index.min.js';

/* ---------- 상태 ---------- */
const S = {
  books: [], quotes: [], settings: { ...DEFAULT_SETTINGS },
  shelf: { status: 'all', q: '', sort: 'recent', genre: '', tag: '' },
  quoteQ: '', statsYear: new Date().getFullYear(), quoteShift: 0,
  lastRoute: '', form: null, sheetClose: null,
};

/* =========================================================
   저장소 (IndexedDB)
   ========================================================= */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('chaekbom', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('books')) d.createObjectStore('books', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('quotes')) d.createObjectStore('quotes', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
      };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  run(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode);
      let out;
      const req = fn(t.objectStore(store));
      if (req) req.onsuccess = () => { out = req.result; };
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  },
  all: (s) => DB.run(s, 'readonly', (st) => st.getAll()),
  get: (s, k) => DB.run(s, 'readonly', (st) => st.get(k)),
  put: (s, v, k) => DB.run(s, 'readwrite', (st) => (k === undefined ? st.put(v) : st.put(v, k))),
  del: (s, k) => DB.run(s, 'readwrite', (st) => st.delete(k)),
  clear: (s) => DB.run(s, 'readwrite', (st) => st.clear()),
};

async function loadAll() {
  S.books = (await DB.all('books')) || [];
  S.quotes = (await DB.all('quotes')) || [];
  const st = await DB.get('kv', 'settings');
  S.settings = { ...DEFAULT_SETTINGS, ...(st || {}) };
  if (!Array.isArray(S.settings.genres) || !S.settings.genres.length) S.settings.genres = [...DEFAULT_GENRES];
}
const saveSettings = () => DB.put('kv', S.settings, 'settings').catch(dbErr);
const getBook = (id) => S.books.find((b) => b.id === id);
async function saveBook(b) {
  b.updatedAt = Date.now();
  const i = S.books.findIndex((x) => x.id === b.id);
  if (i >= 0) S.books[i] = b; else S.books.push(b);
  try { await DB.put('books', b); } catch (e) { dbErr(e); }
}
async function saveQuote(q) {
  q.updatedAt = Date.now();
  const i = S.quotes.findIndex((x) => x.id === q.id);
  if (i >= 0) S.quotes[i] = q; else S.quotes.push(q);
  try { await DB.put('quotes', q); } catch (e) { dbErr(e); }
}
function dbErr(e) { console.error(e); toast('저장에 실패했어요. 저장 공간을 확인해 주세요.'); }

/* =========================================================
   일러스트 (손그림 SVG)
   ========================================================= */
const INK = '#4A3F35';
const LEAF = (x, y, s, a, flip = false, fill = '#8CC56B') =>
  `<path transform="translate(${x} ${y}) rotate(${a}) scale(${flip ? -s : s} ${s})" d="M0 0 Q12 -13 30 -4 Q15 9 0 0Z" fill="${fill}"/>`;
const FLOWER = (cx, cy, r, petal, center = '#FFD455', n = 5) => {
  let p = '';
  for (let i = 0; i < n; i++) {
    const a = (Math.PI * 2 * i) / n - Math.PI / 2;
    p += `<ellipse cx="${(cx + Math.cos(a) * r).toFixed(1)}" cy="${(cy + Math.sin(a) * r).toFixed(1)}" rx="${(r * 0.78).toFixed(1)}" ry="${(r * 0.62).toFixed(1)}" transform="rotate(${((a * 180) / Math.PI + 90).toFixed(0)} ${(cx + Math.cos(a) * r).toFixed(1)} ${(cy + Math.sin(a) * r).toFixed(1)})" fill="${petal}"/>`;
  }
  return p + `<circle cx="${cx}" cy="${cy}" r="${(r * 0.55).toFixed(1)}" fill="${center}"/>`;
};
const G = (inner, sw = 2.4) =>
  `<g filter="url(#wobble)" stroke="${INK}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${inner}</g>`;

function sproutSVG(stage = 0) {
  const pot = `<path d="M60 140 L140 140 L131 186 Q130 192 124 192 L76 192 Q70 192 69 186Z" fill="#F7C3AE"/>
    <rect x="52" y="127" width="96" height="18" rx="7" fill="#F2A98E"/>
    <ellipse cx="100" cy="129" rx="40" ry="5" fill="#9C7656"/>
    <path d="M78 160 q8 -5 16 0 t16 0" fill="none" stroke-width="2"/>`;
  let plant = '';
  if (stage === 0) {
    plant = `<ellipse cx="100" cy="125" rx="7" ry="4.5" fill="#B48558"/>
      <path d="M86 112 l-4 -4 M114 112 l4 -4 M100 106 v-6" stroke-width="2"/>`;
  } else {
    const top = [0, 108, 76, 56, 58, 58][stage];
    plant += `<path d="M100 129 C98 ${top + 30} 102 ${top + 14} 100 ${top}" fill="none" stroke-width="2.8"/>`;
    if (stage === 1) plant += LEAF(100, 112, 0.75, -150, false) + LEAF(100, 112, 0.75, -30, false);
    if (stage >= 2) plant += LEAF(100, 114, 1.05, -165, false) + LEAF(100, 110, 1.05, -15, false) + LEAF(100, 88, 0.85, -150) + LEAF(100, 86, 0.85, -30);
    if (stage === 3) plant += `<path d="M93 60 Q100 46 107 60 Q100 64 93 60Z" fill="#8CC56B"/><ellipse cx="100" cy="46" rx="9" ry="13" fill="#F4A3B6"/>`;
    if (stage >= 4) plant += FLOWER(100, 46, 13, '#F4A3B6');
    if (stage === 5) {
      plant += `<path d="M100 96 Q120 86 132 70 M100 102 Q80 92 68 76" fill="none" stroke-width="2.4"/>` +
        FLOWER(134, 66, 9, '#FFD455', '#F2A779') + FLOWER(66, 72, 9, '#FFFFFF', '#FFD455') +
        `<g transform="translate(148 30) rotate(15)"><ellipse cx="-7" cy="0" rx="8" ry="6" fill="#BFE2E8"/><ellipse cx="7" cy="0" rx="8" ry="6" fill="#BFE2E8"/><path d="M0 -6 v12" stroke-width="2.4"/></g>`;
    }
  }
  return `<svg viewBox="0 0 200 200" class="sprout" aria-hidden="true">
    <ellipse cx="100" cy="112" rx="86" ry="80" fill="${stage >= 4 ? '#FDE3EA' : '#E3F2D3'}" opacity=".75" filter="url(#wash)"/>
    ${G(pot + plant)}</svg>`;
}

let logoGrown = false; // 앱을 열 때 한 번만 자라는 모습
function logoSVG() {
  const grow = !logoGrown && route().view === 'home';
  if (grow) logoGrown = true;
  // 홈 화면 아이콘과 같은 그림 (책에서 피어난 꽃)
  const petals = [[256, 104, 0], [296, 133, 72], [281, 180, 144], [231, 180, 216], [216, 133, 288]]
    .map(([x, y, r]) => `<ellipse cx="${x}" cy="${y}" rx="30" ry="24" transform="rotate(${r} ${x} ${y})"/>`).join('');
  const leaf = 'M0 0 Q12 -13 30 -4 Q15 9 0 0Z';
  return `<svg class="logo-mark${grow ? ' grow' : ''}" viewBox="52 62 408 384" aria-hidden="true">
    <g stroke="#1E2320" stroke-width="16" stroke-linecap="round" stroke-linejoin="round">
      <g class="lg-plant">
        <path class="lg-stem" d="M256 340 C250 280 262 230 256 168" fill="none"/>
        <g class="lg-leaf1"><path transform="translate(256 286) rotate(-165) scale(3.3)" d="${leaf}" fill="#8CC56B" stroke-width="4.6"/></g>
        <g class="lg-leaf2"><path transform="translate(256 262) rotate(-18) scale(3.3)" d="${leaf}" fill="#8CC56B" stroke-width="4.6"/></g>
        <g class="lg-flower"><g fill="#F4A3B6">${petals}</g><circle cx="256" cy="144" r="22" fill="#FFD455"/></g>
      </g>
      <path d="M70 348 Q160 306 256 348 Q352 306 442 348 L442 430 Q352 388 256 430 Q160 388 70 430Z" fill="#FFFDF8"/>
      <path d="M256 348 V430"/>
    </g></svg>`;
}

function decoSVG(kind) {
  if (kind === 0) // 화분
    return `<svg viewBox="0 0 80 120">${G(`
      <path d="M40 76 C38 60 40 46 40 34" fill="none"/>
      ${LEAF(40, 70, 1, -170)}${LEAF(40, 64, 1, -12)}${LEAF(40, 50, 0.85, -150)}${LEAF(40, 46, 0.85, -35)}${LEAF(40, 36, 0.6, -95)}
      <path d="M20 80 H60 L55 114 Q54 118 50 118 H30 Q26 118 25 114Z" fill="#F7C3AE"/>
      <rect x="16" y="74" width="48" height="11" rx="5" fill="#F2A98E"/>`, 2)}</svg>`;
  if (kind === 1) // 튤립 꽃병
    return `<svg viewBox="0 0 80 120">${G(`
      <path d="M32 70 Q30 50 24 34 M40 70 V28 M48 70 Q52 52 58 38" fill="none" stroke-width="2"/>
      ${LEAF(38, 62, 0.7, -120, false)}
      <path d="M18 36 Q16 22 22 18 L25 24 L28 17 Q34 22 30 36 Q24 40 18 36Z" fill="#F4A3B6"/>
      <path d="M34 30 Q32 16 37 11 L40 17 L44 10 Q49 16 46 30 Q40 34 34 30Z" fill="#FFD455"/>
      <path d="M52 40 Q51 27 56 23 L59 29 L62 22 Q67 28 64 40 Q58 44 52 40Z" fill="#F2A779"/>
      <path d="M26 72 Q24 92 28 112 Q30 118 40 118 Q50 118 52 112 Q56 92 54 72Z" fill="#DDF0F3"/>
      <path d="M26 74 H54" stroke-width="2"/>`, 2)}</svg>`;
  return `<svg viewBox="0 0 80 120">${G(`
      <path d="M40 80 Q38 60 34 44 M40 80 Q44 62 50 50 M40 80 V40" fill="none" stroke-width="1.8"/>
      ${FLOWER(34, 42, 7, '#FFFFFF')}${FLOWER(50, 48, 6, '#FFFFFF')}${FLOWER(40, 32, 7, '#FFFFFF')}
      <rect x="20" y="78" width="40" height="40" rx="10" fill="#E3F2D3"/>
      <path d="M22 90 H58" stroke-width="1.8"/>`, 2)}</svg>`;
}

function springSVG() {
  return `<svg viewBox="0 0 220 150" aria-hidden="true">
    <ellipse cx="110" cy="92" rx="100" ry="56" fill="#E3F2D3" opacity=".8" filter="url(#wash)"/>
    ${G(`
    <path d="M110 92 C108 70 112 56 110 40" fill="none"/>
    ${LEAF(110, 66, 1.1, -160)}${LEAF(110, 60, 1.1, -20)}${FLOWER(110, 36, 9, '#F4A3B6')}
    <path d="M30 100 Q70 84 110 100 Q150 84 190 100 L190 132 Q150 116 110 132 Q70 116 30 132Z" fill="#FFFDF8"/>
    <path d="M110 100 V132" />
    <path d="M48 104 Q72 96 96 106 M48 114 Q72 106 96 116 M124 106 Q148 96 172 104 M124 116 Q148 106 172 114" fill="none" stroke-width="1.6" stroke="#C9B9A6"/>
    ${FLOWER(38, 70, 7, '#FFD455', '#F2A779')}${FLOWER(184, 64, 7, '#FFFFFF')}
    <g transform="translate(160 30) rotate(-12)"><ellipse cx="-7" cy="0" rx="8" ry="6" fill="#FDE3EA"/><ellipse cx="7" cy="0" rx="8" ry="6" fill="#FDE3EA"/><path d="M0 -6 v12" stroke-width="2"/></g>`, 2.2)}
  </svg>`;
}


/* 섹션 제목용 손그림 아이콘 */
const SI = (inner) => `<svg viewBox="0 0 32 32" aria-hidden="true"><g stroke="${INK}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${inner}</g></svg>`;
const SEC = {
  book: SI('<path d="M4 9 Q10 6 16 9 Q22 6 28 9 V25 Q22 22 16 25 Q10 22 4 25Z" fill="#E3F2D3"/><path d="M16 9V25"/>'),
  flower: SI(FLOWER(16, 16, 6, '#F4A3B6')),
  sprout: SI('<path d="M16 28 V15" fill="none"/>' + LEAF(16, 19, 0.5, -160) + LEAF(16, 16, 0.5, -20)),
  star: SI(`<path transform="translate(4 4)" d="${'M12 2.8l2.8 5.8 6.3.9-4.6 4.4 1.1 6.3L12 17.2l-5.6 3 1.1-6.3L2.9 9.5l6.3-.9z'}" fill="#FFD455"/>`),
  calendar: SI('<rect x="5" y="7" width="22" height="20" rx="4" fill="#FDE3EA"/><path d="M5 13H27M11 4V9M21 4V9"/><circle cx="12" cy="19" r="1.3" fill="#4A3F35"/><circle cx="20" cy="19" r="1.3" fill="#4A3F35"/>'),
  ribbon: SI('<circle cx="16" cy="12" r="7" fill="#FFD455"/><path d="M11 17 L8 28 L13 25 L16 29 L18 19 M21 17 L24 28 L19 25" fill="#F4A3B6"/>'),
  key: SI('<circle cx="11" cy="16" r="6" fill="#FFF2BF"/><path d="M17 16H28M24 16V20M27 16V19" fill="none"/>'),
  tag: SI('<path d="M5 6H15L27 18L18 27L5 14Z" fill="#DDF0F3"/><circle cx="10.5" cy="11.5" r="1.8" fill="#FFFDF8"/>'),
  box: SI('<path d="M6 11L16 6L26 11V23L16 28L6 23Z" fill="#FFF2BF"/><path d="M6 11L16 16L26 11M16 16V28"/>'),
  phone: SI('<rect x="9" y="4" width="14" height="24" rx="3.5" fill="#E3F2D3"/><path d="M14 24H18"/>'),
  bell: SI('<path d="M9 21V15a7 7 0 0 1 14 0v6l2 3H7z" fill="#FFF2BF"/><path d="M14 27h4"/>'),
};

const ICON = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11l8-6.5 8 6.5V20a1 1 0 0 1-1 1h-4.5v-5.5h-5V21H5a1 1 0 0 1-1-1z"/></svg>',
  shelf: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 4h3.5v16H4.5zM10 6h3.5v14H10zM15.6 6.2l3-.8 3.4 13.6-3 .8zM3 21h18"/></svg>',
  stats: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5 20v-7M12 20V6M19 20v-10M3 21h18"/></svg>',
  quote: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 7h5v5c0 3-1.6 5-4.5 6M14 7h5v5c0 3-1.6 5-4.5 6"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h9M18 7h2M4 17h3M11 17h9"/><circle cx="15.5" cy="7" r="2.3"/><circle cx="8.5" cy="17" r="2.3"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
  barcode: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M10 8v8M13 8v8M16.5 8v8"/></svg>',
  pencil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20l1-4L16 5l3 3L8 19z M14 7l3 3"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M7.5 7.5L12 3l4.5 4.5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>',
  grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.2"/><circle cx="4.5" cy="12" r="1.2"/><circle cx="4.5" cy="18" r="1.2"/></svg>',
  back: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  card: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="3"/><path d="M8 15h8M8 18h5"/><circle cx="12" cy="9" r="2.6"/></svg>',
  camera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
};
const STAR_PATH = 'M12 2.8l2.8 5.8 6.3.9-4.6 4.4 1.1 6.3L12 17.2l-5.6 3 1.1-6.3L2.9 9.5l6.3-.9z';
const STAR_E = `<svg viewBox="0 0 24 24"><path d="${STAR_PATH}" fill="#FFF7DA" stroke="#EBC54E" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
const STAR_F = `<svg viewBox="0 0 24 24"><path d="${STAR_PATH}" fill="#FFD455" stroke="#E0A91F" stroke-width="1.6" stroke-linejoin="round"/></svg>`;

/* =========================================================
   조각 UI
   ========================================================= */
function palette(key) { return COVER_PALETTES[hash(key) % COVER_PALETTES.length]; }
const STORE_COVERS = ['#1F4D3A', '#2C3A55', '#7A2E2E', '#9A7536', '#46574F', '#5E4636', '#2E5866'];
const isStore = () => S.settings.theme === 'store';
const storeCover = (key) => STORE_COVERS[hash(key) % STORE_COVERS.length];
function coverHTML(b) {
  const [bg, ac] = palette(b.title || b.id || '');
  const authors = (b.authors || []).join(', ');
  const img = b.cover ? `<img src="${esc(b.cover)}" alt="" loading="lazy" style="position:absolute;inset:0;z-index:1" onerror="this.remove()">` : '';
  if (isStore()) return `<div class="cover">${img}<div class="gen-cover store" style="background:${storeCover(b.title || b.id || '')}">
      <div class="gt">${esc(b.title || '제목 없음')}</div><div class="rule"></div><div class="ga">${esc(authors)}</div></div></div>`;
  return `<div class="cover">
    ${img}
    <div class="gen-cover" style="background:${bg}">
      <div class="gt">${esc(b.title || '제목 없음')}</div>
      <svg viewBox="0 0 40 30">${FLOWER(14, 15, 5, ac)}${LEAF(26, 20, 0.45, -40, false, '#8CC56B')}</svg>
      <div class="ga">${esc(authors)}</div>
    </div></div>`;
}
function starsHTML(v = 0, interactive = false, size = 15) {
  let h = `<span class="stars${interactive ? ' big' : ''}"${interactive ? '' : ` style="--s:${size}px"`}>`;
  for (let i = 1; i <= 5; i++) {
    const w = v >= i ? 100 : v >= i - 0.5 ? 50 : 0;
    h += `<span class="star" style="--w:${w}%">${STAR_E}<span class="f">${STAR_F}</span>${interactive
      ? `<button class="h l" data-act="rate" data-v="${i - 0.5}" aria-label="${i - 0.5}점"></button><button class="h r" data-act="rate" data-v="${i}" aria-label="${i}점"></button>` : ''}</span>`;
  }
  return h + '</span>';
}
const pill = (st) => `<span class="pill st-${st}">${STATUS[st]?.short || ''}</span>`;
function progressOf(b) {
  const pages = +b.pages || 0;
  const cur = b.status === 'done' ? pages || +b.currentPage || 0 : +b.currentPage || 0;
  const pct = pages ? Math.round((clamp(cur, 0, pages) / pages) * 100) : b.status === 'done' ? 100 : 0;
  return { pages, cur, pct };
}
function progressHTML(b, pink = false) {
  const { pages, cur, pct } = progressOf(b);
  return `<div class="progress${pink ? ' pink' : ''}"><i style="width:${pct}%"></i></div>
    <div class="progress-txt"><span>${pages ? `${cur} / ${pages}쪽` : cur ? `${cur}쪽까지` : '쪽수를 기록해 보세요'}</span><span>${pages ? pct + '%' : ''}</span></div>`;
}
const sheetHead = (title) => `<div class="grab"></div><div class="sheet-h"><h3>${title}</h3><button class="x" data-act="closeSheet" aria-label="닫기">✕</button></div>`;
const finishedDate = (b) => (b.status === 'done' ? b.endDate || isoDate(b.updatedAt) : null);

/* =========================================================
   화면들
   ========================================================= */
const VIEWS = {};

/* ----- 홈 ----- */
VIEWS.home = () => {
  const d = new Date();
  const reading = S.books.filter((b) => b.status === 'reading').sort((a, b) => b.updatedAt - a.updatedAt);
  const year = d.getFullYear();
  const goal = +S.settings.goals[year] || 0;
  const doneCount = S.books.filter((b) => (finishedDate(b) || '').startsWith(String(year))).length;
  const q = todayQuote();
  const qb = q && getBook(q.bookId);

  let banners = '';
  if (showInstallTip()) banners += `<div class="banner pink"><div class="bi">${SEC.phone}</div><div class="bt"><b>홈 화면에 추가해 주세요</b>Safari 아래 <b style="display:inline">공유 버튼 → 홈 화면에 추가</b>를 누르면 앱처럼 쓰고, 기록도 더 안전하게 보관돼요.</div><button class="x" data-act="dismissInstall" aria-label="닫기">✕</button></div>`;
  if (backupDue()) banners += `<div class="banner"><div class="bi">${SEC.bell}</div><div class="bt"><b>백업할 때가 됐어요</b>기록을 파일로 저장해 두면 폰을 바꿔도 안심이에요.<div class="btn-row" style="margin-top:8px"><button class="btn sm sun" data-act="exportBackup">지금 백업</button><button class="btn sm ghost" data-act="snoozeBackup">나중에</button></div></div></div>`;

  return `
  <header class="top">
    <div class="logo">${logoSVG()}책봄</div>
    <div class="date-chip">${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEK[d.getDay()]}요일</div>
  </header>
  ${banners}
  <section class="sec">
    <div class="sec-h"><h2>${SEC.book}읽는 중</h2>${reading.length ? `<a class="more" href="#/shelf" data-act="shelfFilter" data-st="reading">모두 보기</a>` : ''}</div>
    ${reading.length ? `<div class="reading-scroll${reading.length === 1 ? ' only' : ''}">${reading.map((b) => `
      <div class="card reading-card washed" style="--wash:rgba(125,184,96,.20)">
        <a href="#/book/${b.id}">${coverHTML(b)}</a>
        <div class="info">
          <a href="#/book/${b.id}"><div class="t">${esc(b.title)}</div><div class="a">${esc((b.authors || []).join(', '))}</div></a>
          <div class="bottom">${progressHTML(b)}
            <button class="btn sm block" style="margin-top:8px" data-act="openProgress" data-id="${b.id}">${ICON.pencil}오늘 읽은 쪽수</button></div>
        </div>
      </div>`).join('')}</div>`
      : `<div class="card empty">${springSVG()}<p>${S.books.length ? '지금 읽고 있는 책이 없어요.<br>책장에서 한 권 골라 볼까요?' : '책봄에 오신 걸 환영해요!<br>첫 책을 책장에 꽂아 보세요.'}</p>
        ${S.books.length ? `<a class="btn" href="#/shelf">책장 열기</a>` : `<button class="btn pink" data-act="openAdd">${ICON.plus}첫 책 추가하기</button>`}</div>`}
  </section>

  <section class="sec">
    <div class="sec-h"><h2>${SEC.flower}오늘의 문장</h2>${S.quotes.length > 1 ? `<button class="more" data-act="nextQuote">다른 문장 ↻</button>` : ''}</div>
    ${q ? `<div class="quote-card"><div class="qm">“</div>
        <blockquote>${esc(q.text)}</blockquote>
        <div class="src">— <a href="#/book/${qb ? qb.id : ''}">${esc(qb ? qb.title : '')}</a>${q.page ? ` · ${esc(q.page)}쪽` : ''}</div></div>`
      : `<div class="quote-card center"><svg viewBox="0 0 120 60" style="width:120px;margin:0 auto">${G(FLOWER(30, 32, 9, '#F4A3B6') + FLOWER(60, 26, 11, '#FFD455', '#F2A779') + FLOWER(90, 34, 8, '#FFFFFF'), 2)}</svg>
        <p class="muted" style="margin:8px 0 0;position:relative">마음에 드는 문장을 저장하면<br>여기에 매일 하나씩 피어나요.</p></div>`}
  </section>

  <section class="sec">
    <div class="sec-h"><h2>${SEC.sprout}${year}년 독서 목표</h2><a class="more" href="#/stats">통계 보기</a></div>
    <div class="card goal-card">
      ${sproutSVG(goalStage(doneCount, goal))}
      <div style="flex:1">
        ${goal ? `<div class="num">${doneCount}<small> / ${goal}권</small></div><div class="progress pink"><i style="width:${Math.min(100, Math.round((doneCount / goal) * 100))}%"></i></div>
          <div class="small muted">${goalMessage(doneCount, goal)}</div>`
        : `<div class="num">${doneCount}<small>권 읽었어요</small></div><p class="small muted" style="margin:6px 0 10px">목표를 정하면 새싹이 꽃으로 자라요.</p><button class="btn sm" data-act="openGoal">목표 정하기</button>`}
      </div>
    </div>
  </section>`;
};
function goalStage(n, goal) {
  if (!goal) return n > 0 ? 1 : 0;
  const r = n / goal;
  return n === 0 ? 0 : r < 0.25 ? 1 : r < 0.5 ? 2 : r < 0.75 ? 3 : r < 1 ? 4 : 5;
}
function goalMessage(n, goal) {
  const left = goal - n;
  if (left <= 0) return '목표 달성! 꽃이 활짝 피었어요 🌸';
  if (n === 0) return '씨앗을 심었어요. 첫 완독을 기다려요.';
  return `${left}권 더 읽으면 꽃이 활짝 피어요.`;
}
function todayQuote() {
  if (!S.quotes.length) return null;
  const sorted = [...S.quotes].sort((a, b) => a.createdAt - b.createdAt);
  return sorted[(hash(today()) + S.quoteShift) % sorted.length];
}
function backupDue() {
  if (!S.books.length || Date.now() < (S.settings.backupSnoozeUntil || 0)) return false;
  const base = S.settings.lastBackupAt || Math.min(...S.books.map((b) => b.createdAt || Date.now()));
  const days = (Date.now() - base) / 864e5;
  return days >= 30 || S.books.length - (S.settings.booksAtBackup || 0) >= 10;
}
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const showInstallTip = () => isIOS() && !isStandalone() && !S.settings.installDismissed;

/* ----- 책장 ----- */
VIEWS.shelf = () => {
  const counts = { all: S.books.length };
  STATUS_KEYS.forEach((k) => (counts[k] = S.books.filter((b) => b.status === k).length));
  const tags = [...new Set(S.books.flatMap((b) => b.tags || []))].sort((a, b) => a.localeCompare(b, 'ko'));
  const usedGenres = [...new Set(S.books.map((b) => b.genre).filter(Boolean))];
  const f = S.shelf;
  const view = S.settings.shelfView;
  return `
  <header class="top"><div><h1 class="page-title">내 책장</h1><p class="page-sub">${S.books.length}권의 책이 꽂혀 있어요</p></div>
    <div class="views" role="group" aria-label="보기 방식">
      <button class="${view === 'shelf' ? 'on' : ''}" data-act="shelfView" data-v="shelf" aria-label="책장 보기">${ICON.shelf}</button>
      <button class="${view === 'grid' ? 'on' : ''}" data-act="shelfView" data-v="grid" aria-label="격자 보기">${ICON.grid}</button>
      <button class="${view === 'list' ? 'on' : ''}" data-act="shelfView" data-v="list" aria-label="목록 보기">${ICON.list}</button>
    </div></header>
  <label class="search">${ICON.search}<input id="shelfQ" type="search" placeholder="제목, 저자, 태그로 찾기" value="${esc(f.q)}" autocomplete="off"></label>
  <div class="chips">
    <button class="chip${f.status === 'all' ? ' on' : ''}" data-act="shelfStatus" data-st="all">전체<span class="n">${counts.all}</span></button>
    ${STATUS_KEYS.map((k) => `<button class="chip${f.status === k ? ' on' : ''}" data-act="shelfStatus" data-st="${k}">${STATUS[k].label}<span class="n">${counts[k]}</span></button>`).join('')}
    ${S.books.some((b) => b.gift) ? `<button class="chip${f.status === 'gift' ? ' on' : ''}" data-act="shelfStatus" data-st="gift">받은 추천<span class="n">${S.books.filter((b) => b.gift).length}</span></button>` : ''}
  </div>
  <div class="toolbar">
    <select class="sel" data-shelf="sort" aria-label="정렬">
      ${[['recent', '최근 추가순'], ['title', '제목순'], ['rating', '별점 높은순'], ['finished', '완독일순']].map(([v, l]) => `<option value="${v}"${f.sort === v ? ' selected' : ''}>${l}</option>`).join('')}
    </select>
    ${usedGenres.length ? `<select class="sel" data-shelf="genre" aria-label="장르"><option value="">모든 장르</option>${usedGenres.map((g) => `<option${f.genre === g ? ' selected' : ''}>${esc(g)}</option>`).join('')}</select>` : ''}
    ${tags.length ? `<select class="sel" data-shelf="tag" aria-label="태그"><option value="">모든 태그</option>${tags.map((t) => `<option value="${esc(t)}"${f.tag === t ? ' selected' : ''}>#${esc(t)}</option>`).join('')}</select>` : ''}
  </div>
  <div id="shelfList"></div>`;
};
function filteredBooks() {
  const f = S.shelf;
  let arr = [...S.books];
  if (f.status === 'gift') arr = arr.filter((b) => b.gift);
  else if (f.status !== 'all') arr = arr.filter((b) => b.status === f.status);
  if (f.genre) arr = arr.filter((b) => b.genre === f.genre);
  if (f.tag) arr = arr.filter((b) => (b.tags || []).includes(f.tag));
  if (f.q.trim()) {
    const q = f.q.trim().toLowerCase();
    arr = arr.filter((b) => [b.title, (b.authors || []).join(' '), b.publisher, b.oneLine, (b.tags || []).join(' '), b.genre].join(' ').toLowerCase().includes(q));
  }
  const by = {
    recent: (a, b) => (b.createdAt || 0) - (a.createdAt || 0),
    title: (a, b) => (a.title || '').localeCompare(b.title || '', 'ko'),
    rating: (a, b) => (b.rating || 0) - (a.rating || 0) || (b.createdAt || 0) - (a.createdAt || 0),
    finished: (a, b) => (finishedDate(b) || '').localeCompare(finishedDate(a) || ''),
  };
  return arr.sort(by[f.sort] || by.recent);
}
function renderShelfList() {
  const el = $('#shelfList');
  if (!el) return;
  if (S.shelf.status === 'gift') { el.innerHTML = giftListHTML(); return; }
  if (!S.books.length) {
    el.innerHTML = `<div class="card empty">${springSVG()}<p>아직 책장이 비어 있어요.<br>바코드를 찍거나 제목으로 찾아 첫 책을 꽂아 보세요.</p><button class="btn pink" data-act="openAdd">${ICON.plus}책 추가하기</button></div>`;
    return;
  }
  const books = filteredBooks();
  const view = S.settings.shelfView;
  if (view === 'grid') {
    el.innerHTML = books.length ? `<div class="grid">${books.map((b) => `<a class="grid-item" href="#/book/${b.id}">${coverHTML(b)}<div class="t">${esc(b.title)}</div>${b.rating ? starsHTML(b.rating, false, 13) : `<div class="small">${pill(b.status)}</div>`}</a>`).join('')}</div>`
      : `<p class="center muted">조건에 맞는 책이 없어요.</p>`;
    return;
  }
  if (view === 'list') {
    el.innerHTML = books.length ? `<div class="list">${books.map((b) => `<a class="list-item" href="#/book/${b.id}">${coverHTML(b)}<div class="info">
      <div class="t">${esc(b.title)} ${pill(b.status)}</div><div class="a">${esc((b.authors || []).join(', '))}${b.genre ? ` · ${esc(b.genre)}` : ''}</div>
      ${b.rating ? starsHTML(b.rating, false, 14) : ''}${b.oneLine ? `<div class="ol">“${esc(b.oneLine)}”</div>` : ''}
      ${b.status === 'reading' ? progressHTML(b) : ''}</div></a>`).join('')}</div>`
      : `<p class="center muted">조건에 맞는 책이 없어요.</p>`;
    return;
  }
  // 일러스트 책장
  const per = matchMedia('(min-width:480px)').matches ? 5 : 4;
  const rows = [];
  if (!books.length) rows.push([], [{ deco: 0 }, { deco: 1 }, { deco: 2 }]);
  else {
    const items = [];
    books.forEach((b, i) => { items.push({ b }); if ((i + 1) % 7 === 0) items.push({ deco: Math.floor(i / 7) % 3 }); });
    if (books.length < per) items.push({ deco: 1 });
    for (let i = 0; i < items.length; i += per) rows.push(items.slice(i, i + per));
    if (rows.length === 1) rows.push([{ deco: 2 }, { deco: 0 }]);
  }
  el.innerHTML = `<div class="bookcase">${rows.map((row) => `<div class="shelf-row">${row.map((it) => {
    if (it.deco !== undefined) return `<div class="shelf-deco" aria-hidden="true">${decoSVG(it.deco)}</div>`;
    const b = it.b; const h = hash(b.id);
    const tilt = h % 5 === 0 ? -3 : h % 7 === 0 ? 2.5 : 0;
    return `<a class="shelf-book" href="#/book/${b.id}" style="transform:rotate(${tilt}deg)" aria-label="${esc(b.title)}"><span class="mark m-${b.status}"></span>${coverHTML(b)}</a>`;
  }).join('')}${row.length === 0 ? `<div class="shelf-empty">조건에 맞는 책이 없어요</div>` : ''}</div>`).join('')}</div>
  <p class="small muted center shelf-legend" style="margin-top:10px">책 위 리본 색: <span style="color:#5E9A45">●</span> 읽는 중 <span style="color:#E07D97">●</span> 읽고 싶은 <span style="color:#E5B62E">●</span> 다 읽음 <span style="color:#B3A898">●</span> 중단</p>`;
}

/* ----- 책 상세 ----- */
VIEWS.book = (id) => {
  const b = getBook(id);
  if (!b) return `<button class="back" data-act="goBack">${ICON.back}뒤로</button><div class="card empty">${springSVG()}<p>책을 찾을 수 없어요.</p><a class="btn" href="#/shelf">책장으로</a></div>`;
  const quotes = S.quotes.filter((q) => q.bookId === id).sort((a, c) => (+a.page || 9e9) - (+c.page || 9e9) || a.createdAt - c.createdAt);
  return `
  <button class="back" data-act="goBack">${ICON.back}뒤로</button>
  <div class="detail-hero">
    <svg class="blob" viewBox="0 0 200 200" aria-hidden="true"><circle cx="100" cy="100" r="80" fill="${palette(b.title)[0]}" filter="url(#wash)"/></svg>
    ${coverHTML(b)}
    <div style="min-width:0">
      <h1>${esc(b.title)}</h1>
      <div class="meta">${esc((b.authors || []).join(', '))}</div>
      <div class="meta small">${esc([b.publisher, b.pages ? `${b.pages}쪽` : ''].filter(Boolean).join(' · '))}</div>
      <div class="tags">${b.genre ? `<span class="tag genre">${esc(b.genre)}</span>` : ''}${(b.tags || []).map((t) => `<span class="tag">#${esc(t)}</span>`).join('')}</div>
    </div>
  </div>
  <div class="status-picker">${STATUS_KEYS.map((k) => `<button class="${k}${b.status === k ? ' on' : ''}" data-act="setStatus" data-st="${k}">${STATUS[k].short}</button>`).join('')}</div>

  ${b.status !== 'want' ? `<section class="sec"><div class="card">${progressHTML(b)}
    ${b.status !== 'done' ? `<button class="btn sm block" style="margin-top:10px" data-act="openProgress" data-id="${b.id}">${ICON.pencil}쪽수 기록</button>` : ''}
    <div class="two" style="margin-top:14px">
      <div class="field" style="margin:0"><label for="f-start">시작한 날</label><input class="inp" id="f-start" type="date" data-bf="startDate" value="${esc(b.startDate || '')}"></div>
      <div class="field" style="margin:0"><label for="f-end">다 읽은 날</label><input class="inp" id="f-end" type="date" data-bf="endDate" value="${esc(b.endDate || '')}"></div>
    </div></div></section>` : ''}

  ${b.gift ? `<section class="sec"><div class="card gift-note"><div class="small muted">${b.gift.from ? `<span class="hand-name">${esc(b.gift.from)}</span>님이 추천한 책` : '추천받은 책'}</div>
    ${b.gift.rating ? starsHTML(b.gift.rating, false, 15) : ''}${b.gift.oneLine ? `<div class="gift-q">“${esc(b.gift.oneLine)}”</div>` : ''}
    ${b.gift.thanked ? `<div class="small" style="color:var(--leaf);font-weight:700;margin-top:6px">✓ 고마워요를 보냈어요</div><button class="btn sm ghost" style="margin-top:6px" data-act="openThanks" data-id="${b.id}">고마워요 다시 보내기</button>`
      : `<button class="btn block" style="margin-top:10px" data-act="openThanks" data-id="${b.id}">${b.gift.from ? `${esc(b.gift.from)}님에게 ` : ''}고마워요 보내기</button>`}</div></section>` : ''}
  ${(b.readers || []).length ? `<section class="sec"><div class="sec-h"><h2>${SEC.flower}이 책을 읽은 친구</h2></div>
    ${b.readers.map((r) => `<div class="card reader"><div><span class="hand-name">${esc(r.name || '친구')}</span><span class="small muted"> · ${fmtDate(isoDate(r.at))}</span></div>
      ${r.rating ? starsHTML(r.rating, false, 14) : ''}${r.oneLine ? `<div class="gift-q">“${esc(r.oneLine)}”</div>` : ''}</div>`).join('')}</section>` : ''}

  <section class="sec">
    <div class="sec-h"><h2>${SEC.star}나의 서평</h2><span class="saved" id="savedMark">저장됨 ✓</span></div>
    <div class="card">
      <div class="center" id="rateBox" style="margin-bottom:12px">${starsHTML(b.rating || 0, true)}<div class="small muted" style="margin-top:2px">${b.rating ? `${b.rating}점` : '별을 눌러 평가해 주세요 (반 별도 돼요)'}</div></div>
      <div class="field"><label for="f-one">한 줄 평</label><input class="inp hand" id="f-one" data-bf="oneLine" maxlength="80" placeholder="예) 여름밤에 다시 읽고 싶은 책" value="${esc(b.oneLine || '')}"></div>
      <div class="field" style="margin:0"><label for="f-review">서평</label><textarea class="inp read" id="f-review" data-bf="review" placeholder="읽으며 느낀 점, 기억에 남는 장면을 자유롭게 적어 보세요.">${esc(b.review || '')}</textarea></div>
    </div>
  </section>

  <section class="sec">
    <div class="sec-h"><h2>${SEC.flower}마음에 든 문장</h2><button class="more" data-act="openQuote" data-book="${b.id}">+ 문장 추가</button></div>
    ${quotes.length ? quotes.map(quoteItemHTML).join('') : `<div class="card center muted small">밑줄 긋고 싶은 문장을 쪽수와 함께 남겨 보세요.<br><button class="btn sm pink" style="margin-top:10px" data-act="openQuote" data-book="${b.id}">${ICON.plus}첫 문장 남기기</button></div>`}
  </section>

  <section class="sec">
    <div class="card">
      <div class="field"><label for="f-genre">장르</label><select class="inp" id="f-genre" data-bf="genre"><option value="">선택 안 함</option>${genreOptions(b.genre)}</select></div>
      <div class="field" style="margin:0"><label for="f-tags">태그</label><input class="inp" id="f-tags" data-bf="tags" placeholder="예) 여름에읽기, 추천받은책" value="${esc((b.tags || []).join(', '))}"><div class="hint">쉼표나 띄어쓰기로 여러 개를 나눠 적어요.</div></div>
    </div>
  </section>

  <div class="btn-row" style="margin-top:8px">
    <button class="btn pink" data-act="openCard" data-book="${b.id}">${ICON.card}서평 카드 만들기</button>
  </div>
  <div class="btn-row" style="margin-top:10px">
    <button class="btn ghost" data-act="editBook" data-id="${b.id}">${ICON.pencil}책 정보 수정</button>
    <button class="btn danger" data-act="deleteBook" data-id="${b.id}">${ICON.trash}삭제</button>
  </div>
  <p class="small muted center" style="margin-top:16px">${b.isbn ? `ISBN ${esc(b.isbn)} · ` : ''}${fmtDate(isoDate(b.createdAt))} 책장에 꽂음</p>`;
};
function genreOptions(sel) {
  const list = [...S.settings.genres];
  if (sel && !list.includes(sel)) list.push(sel);
  return list.map((g) => `<option${g === sel ? ' selected' : ''}>${esc(g)}</option>`).join('');
}
function quoteItemHTML(q, showBook = false) {
  const b = getBook(q.bookId);
  return `<div class="mini-quote"><div class="qt">${esc(q.text)}</div>
    ${q.note ? `<div class="note">— ${esc(q.note)}</div>` : ''}
    <div class="qm2"><span>${showBook && b ? `<a href="#/book/${b.id}"><b>${esc(b.title)}</b></a>` : ''}${q.page ? `${showBook && b ? ' · ' : ''}${esc(q.page)}쪽` : ''}</span>
      <span class="icon-btns">
        <button data-act="openCard" data-quote="${q.id}" aria-label="문장 카드 만들기">${ICON.card}</button>
        <button data-act="openQuote" data-quote="${q.id}" aria-label="수정">${ICON.pencil}</button>
        <button data-act="deleteQuote" data-quote="${q.id}" aria-label="삭제">${ICON.trash}</button>
      </span></div></div>`;
}

/* ----- 통계 ----- */
VIEWS.stats = () => {
  const y = S.statsYear;
  const done = S.books.filter((b) => (finishedDate(b) || '').startsWith(String(y)));
  const goal = +S.settings.goals[y] || 0;
  const pages = done.reduce((s, b) => s + (+b.pages || 0), 0);
  const rated = done.filter((b) => b.rating);
  const avg = rated.length ? (rated.reduce((s, b) => s + b.rating, 0) / rated.length).toFixed(1) : '-';
  const months = Array(12).fill(0);
  done.forEach((b) => { const m = +finishedDate(b).slice(5, 7); if (m) months[m - 1]++; });
  const thisYear = new Date().getFullYear();
  return `
  <header class="top"><div><h1 class="page-title">독서 통계</h1><p class="page-sub">한 권 한 권이 봄을 키워요</p></div></header>
  <div class="year-sel"><button data-act="year" data-d="-1" aria-label="이전 해">‹</button>${y}년<button data-act="year" data-d="1" aria-label="다음 해"${y >= thisYear ? ' disabled style="opacity:.3"' : ''}>›</button></div>
  <div class="card center washed" style="--wash:rgba(244,163,182,.25)">
    <div class="big-sprout">${sproutSVG(goalStage(done.length, goal))}</div>
    ${goal ? `<div class="goal-card" style="display:block"><div class="num">${done.length}<small> / ${goal}권</small></div></div>
      <div class="progress pink" style="max-width:300px;margin:8px auto"><i style="width:${Math.min(100, Math.round((done.length / goal) * 100))}%"></i></div>
      <p class="small muted" style="margin:4px 0 10px">${goalMessage(done.length, goal)}</p>`
      : `<div class="goal-card" style="display:block"><div class="num">${done.length}<small>권</small></div></div><p class="small muted">${y}년 목표를 정하면 새싹이 자라요.</p>`}
    <button class="btn sm ghost" data-act="openGoal">${goal ? '목표 바꾸기' : '목표 정하기'}</button>
  </div>
  <div class="stat-boxes sec">
    <div class="stat-box"><div class="v">${done.length}</div><div class="l">다 읽은 책</div></div>
    <div class="stat-box"><div class="v">${pages.toLocaleString()}</div><div class="l">읽은 쪽수</div></div>
    <div class="stat-box"><div class="v">${avg}</div><div class="l">평균 별점</div></div>
  </div>
  <section class="sec"><div class="sec-h"><h2>${SEC.calendar}월별 완독</h2></div>
    <div class="card chart">${monthChart(months, y === thisYear ? new Date().getMonth() : -1)}</div></section>
  ${done.length ? `<section class="sec"><div class="sec-h"><h2>${SEC.ribbon}${y}년에 다 읽은 책</h2></div>
    <div class="grid">${done.sort((a, b) => finishedDate(b).localeCompare(finishedDate(a))).map((b) => `<a class="grid-item" href="#/book/${b.id}">${coverHTML(b)}<div class="t">${esc(b.title)}</div>${b.rating ? starsHTML(b.rating, false, 12) : ''}</a>`).join('')}</div></section>` : ''}`;
};
function monthChart(m, cur) {
  const W = 340, H = 170, base = 140, top = 22, max = Math.max(3, ...m);
  const bw = 18, gap = (W - 20 - bw * 12) / 11;
  let bars = '';
  m.forEach((v, i) => {
    const x = 10 + i * (bw + gap);
    const h = v ? Math.max(8, ((base - top) * v) / max) : 0;
    const col = i === cur ? '#F4A3B6' : '#8CC56B';
    bars += `<rect x="${x}" y="${base - 4}" width="${bw}" height="4" rx="2" fill="#EADFCB"/>`;
    if (v) bars += `<rect class="bar${i === cur ? ' cur' : ''}" x="${x}" y="${base - h}" width="${bw}" height="${h}" rx="${isStore() ? 3 : 7}" fill="${col}" stroke="${INK}" stroke-width="1.6" filter="url(#wobble)"/>
      <text x="${x + bw / 2}" y="${base - h - 6}" text-anchor="middle" font-family="${isStore() ? 'Gowun Batang, serif' : 'Jua, sans-serif'}" font-weight="${isStore() ? 700 : 400}" font-size="15" fill="${INK}">${v}</text>`;
    bars += `<text x="${x + bw / 2}" y="${base + 20}" text-anchor="middle" font-size="11" fill="${i === cur ? '#E07D97' : '#8A7B6C'}" font-weight="${i === cur ? 700 : 400}">${i + 1}월</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="월별 완독 권수">${bars}</svg>`;
}

/* ----- 문장 모음 ----- */
VIEWS.quotes = () => `
  <header class="top"><div><h1 class="page-title">마음에 든 문장</h1><p class="page-sub">${S.quotes.length}개의 문장이 모여 있어요</p></div></header>
  <label class="search">${ICON.search}<input id="quoteQ" type="search" placeholder="문장이나 책 제목으로 찾기" value="${esc(S.quoteQ)}" autocomplete="off"></label>
  ${S.quotes.length ? `<button class="qbook-entry" data-act="openQBook"><span class="qb-ic">${SEC.book}</span><span><b>문장집 만들기</b><span class="small muted">모은 문장을 PDF 책으로 엮어요</span></span><span class="qb-go">›</span></button>` : ''}
  <div id="quoteList" style="margin-top:14px"></div>`;
function renderQuoteList() {
  const el = $('#quoteList');
  if (!el) return;
  if (!S.quotes.length) {
    el.innerHTML = `<div class="card empty">${springSVG()}<p>책을 읽다 밑줄 긋고 싶은 문장이 있으면<br>여기에 모아 두세요.</p>
      <p class="small" style="margin-top:-6px">팁: 아이폰 카메라로 책 페이지를 비추고 <b>텍스트 인식</b> 버튼을 누르면 문장을 복사해서 붙여 넣을 수 있어요.</p>
      <button class="btn pink" data-act="openQuote">${ICON.plus}문장 남기기</button></div>`;
    return;
  }
  const q = S.quoteQ.trim().toLowerCase();
  const list = [...S.quotes].sort((a, b) => b.createdAt - a.createdAt).filter((x) => {
    if (!q) return true;
    const b = getBook(x.bookId);
    return [x.text, x.note, b && b.title, b && (b.authors || []).join(' ')].join(' ').toLowerCase().includes(q);
  });
  el.innerHTML = list.length ? list.map((x) => quoteItemHTML(x, true)).join('') : `<p class="center muted">찾는 문장이 없어요.</p>`;
}

/* ----- 문장집 PDF ----- */
function loadJS(src, ready) {
  return new Promise((res, rej) => {
    if (ready()) return res();
    const s = document.createElement('script');
    s.src = src; s.onload = () => res(); s.onerror = () => rej(new Error('script'));
    document.head.appendChild(s);
  });
}
const qbYears = () => [...new Set(S.quotes.map((q) => new Date(q.createdAt).getFullYear()))].sort((a, b) => b - a);
const qbQuotes = (y) => S.quotes.filter((q) => new Date(q.createdAt).getFullYear() === y && (q.text || '').trim());
function openQBook() {
  const years = qbYears();
  const now = new Date().getFullYear();
  const y = years.includes(S.qb?.year) ? S.qb.year : (years.includes(now) ? now : years[0]);
  S.qb = { year: y, url: null, blob: null };
  openSheet(`${sheetHead('문장집 만들기')}
    <p class="small muted" style="margin:-4px 0 14px">모은 문장을 날짜 순서대로 엮어 Letter 1/2 크기(5.5×8.5인치) PDF 책으로 만들어요. 표지, 차례, 마지막 쪽이 함께 들어가요.</p>
    ${years.length > 1 ? `<div class="chips" style="padding-top:0">${years.map((yy) => `<button class="chip${yy === y ? ' on' : ''}" data-act="qbYear" data-y="${yy}">${yy}년</button>`).join('')}</div>` : ''}
    <div class="field"><label for="qb-title">책 제목</label><input class="inp read" id="qb-title" maxlength="20" value="${esc(S.settings.qbookTitle || '나의 문장집')}"></div>
    <div class="field"><label for="qb-name">표지에 들어갈 이름 (선택)</label><input class="inp hand" id="qb-name" maxlength="14" placeholder="예) 종호" value="${esc(S.settings.cardFrom || '')}"></div>
    <p class="small center" id="qbCount" style="margin:4px 0 12px">${qbCountText(y)}</p>
    <button class="btn block" data-act="makeQBook" id="qbMake">PDF 만들기</button>
    <div id="qbDone" hidden style="margin-top:12px">
      <div class="btn-row"><button class="btn" data-act="shareQBook">${ICON.share}저장·공유</button><a class="btn ghost" id="qbOpen" target="_blank" rel="noopener">열어 보기</a></div>
      <p class="small muted center" id="qbInfo" style="margin:8px 0 0"></p>
    </div>
    <p class="small muted center" style="margin-top:12px">처음 만들 때는 글꼴(약 20MB)을 한 번 내려받아요. 와이파이에서 만들면 좋아요.</p>`,
  () => { if (S.qb?.url) URL.revokeObjectURL(S.qb.url); S.qb = { year: S.qb?.year }; });
}
function qbCountText(y) {
  const qs = qbQuotes(y);
  const nb = new Set(qs.map((q) => q.bookId)).size;
  return qs.length ? `${y}년, <b>${nb}권</b>의 책에서 모은 <b>${qs.length}개</b>의 문장이 들어가요.` : `${y}년에 모은 문장이 없어요.`;
}
async function makeQBook() {
  const btn = $('#qbMake'); if (!btn || btn.disabled) return;
  const qs = qbQuotes(S.qb.year);
  if (!qs.length) { toast('이 해에 모은 문장이 없어요'); return; }
  const title = ($('#qb-title').value.trim() || '나의 문장집').slice(0, 20);
  const name = $('#qb-name').value.trim();
  S.settings.qbookTitle = title; if (name) S.settings.cardFrom = name; saveSettings();
  btn.disabled = true; $('#qbDone').hidden = true;
  const say = (m) => { btn.textContent = m; };
  try {
    say('준비하고 있어요…');
    await loadJS('vendor/pdf-lib.min.js', () => window.PDFLib);
    await loadJS('qbook.js?v=' + APP_VERSION, () => window.makeQuoteBook);
    const quotes = qs.map((q) => { const b = getBook(q.bookId) || {}; return { ...q, book: { title: b.title || '', authors: b.authors || [] } }; });
    const r = await window.makeQuoteBook({ title, name, year: S.qb.year, quotes }, say);
    if (!S.qb) return;
    if (S.qb.url) URL.revokeObjectURL(S.qb.url);
    S.qb.blob = new Blob([r.bytes], { type: 'application/pdf' });
    S.qb.url = URL.createObjectURL(S.qb.blob);
    S.qb.name = `${title.replace(/[\\/:*?"<>|\s]+/g, '_')}-${S.qb.year}.pdf`;
    $('#qbOpen').href = S.qb.url;
    $('#qbInfo').textContent = `${r.pages}쪽 · ${Math.max(1, Math.round(r.bytes.length / 1024))}KB`;
    $('#qbDone').hidden = false;
    say('다시 만들기');
    toast('문장집이 완성됐어요 📖');
  } catch (e) {
    console.error(e);
    say('PDF 만들기');
    toast(navigator.onLine ? '문장집을 만들지 못했어요. 다시 해 볼까요?' : '처음 만들 때는 인터넷 연결이 필요해요');
  } finally { if ($('#qbMake')) $('#qbMake').disabled = false; }
}
async function shareQBook() {
  if (!S.qb?.blob) return;
  const file = new File([S.qb.blob], S.qb.name, { type: 'application/pdf' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: S.qb.name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  downloadBlob(S.qb.blob, S.qb.name);
}

/* ----- 설정 ----- */
VIEWS.settings = () => {
  const st = S.settings;
  const y = new Date().getFullYear();
  return `
  <header class="top"><div><h1 class="page-title">설정</h1><p class="page-sub">책봄을 내 손에 맞게</p></div></header>

  <section class="sec"><div class="sec-h"><h2>${SEC.flower}디자인</h2></div>
    <div class="theme-pick">
      <button class="theme-opt${st.theme === 'store' ? ' on' : ''}" data-act="setTheme" data-t="store" aria-pressed="${st.theme === 'store'}">
        <span class="sw" style="background:linear-gradient(90deg,#FFFFFF 0 58%,#1F4D3A 58% 72%,#7A2E2E 72% 84%,#B08A4A 84%)"></span>
        <b>깔끔한 서점</b><span class="small muted">명조 제목, 차분한 서점 초록</span></button>
      <button class="theme-opt${st.theme === 'spring' ? ' on' : ''}" data-act="setTheme" data-t="spring" aria-pressed="${st.theme === 'spring'}">
        <span class="sw" style="background:radial-gradient(circle at 25% 35%,#F4A3B6 0 14%,transparent 15%),radial-gradient(circle at 70% 60%,#FFD455 0 12%,transparent 13%),linear-gradient(135deg,#FDE3EA,#FFF8EC 50%,#E3F2D3)"></span>
        <b>봄 들판</b><span class="small muted">수채화 일러스트, 둥근 서체</span></button>
    </div></section>

  <section class="sec"><div class="card coffee-card">
      <b class="coffee-h">책봄이 마음에 드셨나요?</b>
      <p class="small muted" style="margin:4px 0 12px">책봄은 무료예요. 마음이 닿으면 응원해 주세요.</p>
      <a class="coffee" href="https://buymeacoffee.com/jongho88" target="_blank" rel="noopener"><span aria-hidden="true">☕</span>커피 한 잔 사주기</a>
    </div></section>

  <section class="sec"><div class="sec-h"><h2>${SEC.phone}친구에게 알려 주기</h2></div>
    <div class="card share-card">
      <img class="qr" src="icons/qr.svg" alt="책봄 주소 QR 코드" width="180" height="180">
      <p class="small muted" style="margin:0 0 14px">친구 폰 카메라로 QR 코드를 비추면 책봄이 바로 열려요.</p>
      <div class="btn-row">
        <button class="btn" data-act="shareApp">${ICON.share}카톡으로 보내기</button>
        <button class="btn ghost" data-act="copyLink">링크 복사</button>
      </div>
      <p class="small muted" style="margin:10px 0 0">카카오톡이 열리면 보낼 사람이나 채팅방을 고르면 돼요.</p>
    </div></section>

  <section class="sec"><div class="sec-h"><h2>${SEC.sprout}독서 목표</h2></div>
    <div class="card"><div class="set-row"><span>${y}년 목표</span>
      <span class="inline" style="align-items:center"><input class="inp" style="width:90px;text-align:center" type="number" inputmode="numeric" min="0" max="999" data-goal="${y}" value="${st.goals[y] || ''}" placeholder="0">권</span></div></div></section>

  <section class="sec"><div class="sec-h"><h2>${SEC.tag}장르 목록</h2></div>
    <div class="card">
      <div class="genre-edit">${st.genres.map((g, i) => `<span class="tag genre">${esc(g)}<button data-act="delGenre" data-i="${i}" aria-label="${esc(g)} 지우기">×</button></span>`).join('')}</div>
      <form class="inline" data-form="addGenre"><input class="inp" id="newGenre" placeholder="새 장르 이름" maxlength="12"><button class="btn sm" type="submit">추가</button></form>
    </div></section>

  <section class="sec"><div class="sec-h"><h2>${SEC.box}백업</h2></div>
    <div class="card">
      <p class="small muted" style="margin-top:0">기록은 이 기기 안에만 있어요. 가끔 백업 파일을 만들어 <b>iCloud Drive</b>나 메일에 보관해 두세요. 표지 사진과 문장도 함께 담겨요.</p>
      <div class="set-row"><span>마지막 백업</span><b>${st.lastBackupAt ? fmtDate(isoDate(st.lastBackupAt)) : '아직 없음'}</b></div>
      <div class="btn-row" style="margin-top:10px">
        <button class="btn sun" data-act="exportBackup">${ICON.share}백업 만들기</button>
        <button class="btn ghost" data-act="importBackup">가져오기</button>
      </div>
    </div></section>

  <section class="sec"><div class="sec-h"><h2>${SEC.phone}홈 화면에 추가하기</h2></div>
    <div class="card small">
      ${isStandalone() ? '<p style="margin:0">홈 화면 앱으로 쓰고 계세요.</p>' : `<ol class="steps" style="margin-top:0">
        <li>아이폰 <b>Safari</b>에서 책봄 주소를 열어요.</li>
        <li>아래쪽 <b>공유 버튼</b>(네모에서 화살표가 올라간 모양)을 눌러요.</li>
        <li><b>홈 화면에 추가</b>를 누르면 앱 아이콘이 생겨요.</li></ol>
        <p class="muted" style="margin-bottom:0">홈 화면 앱으로 쓰면 오랫동안 열지 않아도 기록이 지워지지 않아요.</p>`}
    </div></section>

  <section class="sec"><div class="card">
    <div class="set-row"><span>책 ${S.books.length}권 · 문장 ${S.quotes.length}개</span><button class="btn sm danger" data-act="resetAll">모든 기록 지우기</button></div>
  </div></section>
  <p class="center small muted">책봄 ${APP_VERSION} · 봄처럼 한 페이지씩</p>`;
};

/* =========================================================
   라우팅·렌더
   ========================================================= */
function route() {
  const h = location.hash || '#/home';
  const [view, id] = h.replace(/^#\/?/, '').split('/');
  return { h, view: VIEWS[view] ? view : 'home', id };
}
function render() {
  const { h, view, id } = route();
  const main = $('#main');
  main.innerHTML = VIEWS[view](id);
  main.dataset.view = view;
  $$('.tabbar a').forEach((a) => a.classList.toggle('on', a.dataset.tab === (view === 'book' ? 'shelf' : view)));
  $('#fab').hidden = !['home', 'shelf', 'quotes'].includes(view);
  $('#fab').dataset.act = view === 'quotes' ? 'openQuote' : 'openAdd';
  $('#fab').setAttribute('aria-label', view === 'quotes' ? '문장 추가하기' : '책 추가하기');
  if (view === 'shelf') renderShelfList();
  if (view === 'quotes') renderQuoteList();
  if (view === 'settings') prepKakao();
  prepKakao();
  if (h !== S.lastRoute) { window.scrollTo(0, 0); S.lastRoute = h; }
}

/* =========================================================
   시트·토스트
   ========================================================= */
function openSheet(html, onClose = null) {
  if (S.sheetClose) { const f = S.sheetClose; S.sheetClose = null; f(); }
  $('#sheet').innerHTML = html;
  $('#sheetWrap').hidden = false;
  document.body.style.overflow = 'hidden';
  S.sheetClose = onClose;
  $('#sheet').scrollTop = 0;
}
function closeSheet() {
  $('#sheetWrap').hidden = true;
  $('#sheet').innerHTML = '';
  document.body.style.overflow = '';
  if (S.sheetClose) { const f = S.sheetClose; S.sheetClose = null; f(); }
}
let toastT;
function toast(msg, ms = 2400) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), ms);
}
function flashSaved() {
  const m = $('#savedMark');
  if (!m) return;
  m.classList.add('show');
  clearTimeout(m._t);
  m._t = setTimeout(() => m.classList.remove('show'), 1400);
}

/* =========================================================
   카카오 책 검색
   ========================================================= */
async function kakaoSearch(query, target) {
  if (!SEARCH_PROXY) throw new Error('NOKEY');
  const u = new URL(SEARCH_PROXY.replace(/\/$/, '') + '/search');
  u.searchParams.set('query', query);
  if (target) u.searchParams.set('target', target);
  let r;
  try { r = await fetch(u); } catch { throw new Error('NET'); }
  if (!r.ok) throw new Error('HTTP' + r.status);
  const j = await r.json();
  return (j.documents || []).map((d) => ({
    title: d.title || '', authors: d.authors || [], publisher: d.publisher || '',
    isbn: pickIsbn(d.isbn), cover: d.thumbnail || '', translators: d.translators || [],
  }));
}
function pickIsbn(s) { const parts = String(s || '').split(/\s+/).filter(Boolean); return parts.find((p) => p.length === 13) || parts[0] || ''; }
function kakaoErrMsg(e) {
  return { NET: '인터넷 연결을 확인해 주세요.' }[e.message] || '지금은 검색이 잘 안 돼요. 잠시 후 다시 하거나 직접 입력해 주세요.';
}

/* =========================================================
   책 추가 흐름
   ========================================================= */
function openAdd() {
  openSheet(`${sheetHead('책 추가하기')}
    <form data-form="search"><label class="search">${ICON.search}<input id="addQ" type="search" placeholder="책 제목이나 저자" autocomplete="off" enterkeyhint="search"></label></form>
    <div class="add-actions">
      <button class="btn" data-act="openScan">${ICON.barcode}바코드 찍기</button>
      <button class="btn ghost" data-act="manualAdd">${ICON.pencil}직접 입력</button>
    </div>
    <div class="results" id="results"></div>`);
  setTimeout(() => $('#addQ')?.focus(), 250);
}
async function doSearch(q) {
  const box = $('#results');
  if (!q.trim() || !box) return;
  box.innerHTML = `<p class="center muted">찾고 있어요…</p>`;
  try {
    const res = await kakaoSearch(q.trim());
    S.lastResults = res;
    box.innerHTML = res.length ? res.map((r, i) => {
      const have = S.books.some((b) => r.isbn && b.isbn === r.isbn);
      return `<button class="result" data-act="pickResult" data-i="${i}">${coverHTML(r)}<div style="min-width:0"><div class="t">${esc(r.title)}</div>
        <div class="a">${esc(r.authors.join(', '))}${r.publisher ? ` · ${esc(r.publisher)}` : ''}</div>${have ? '<div class="have">✓ 이미 책장에 있어요</div>' : ''}</div></button>`;
    }).join('') : `<p class="center muted">검색 결과가 없어요. 다른 낱말로 찾거나 직접 입력해 주세요.</p>`;
  } catch (e) {
    box.innerHTML = `<p class="center muted">${esc(kakaoErrMsg(e))}</p>`;
  }
}

/* ----- 바코드 ----- */
function loadScript(src) {
  return new Promise((res, rej) => {
    if (window.ZXing) return res();
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('script'));
    document.head.appendChild(s);
  });
}
function zxHints() {
  const hints = new Map();
  hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, [ZXing.BarcodeFormat.EAN_13]);
  hints.set(ZXing.DecodeHintType.TRY_HARDER, true);
  return hints;
}
// 캔버스 한 장에서 책 바코드 읽기: 1차원 바코드에 강한 방식 → 일반 방식 순서로 시도
let zxReader = null;
function decodeCanvas(c) {
  if (!zxReader) { zxReader = new ZXing.MultiFormatReader(); zxReader.setHints(zxHints()); }
  const src = new ZXing.HTMLCanvasElementLuminanceSource(c);
  for (const B of [ZXing.GlobalHistogramBinarizer, ZXing.HybridBinarizer]) {
    try {
      const code = zxReader.decode(new ZXing.BinaryBitmap(new B(src))).getText();
      if (/^97[89]\d{10}$/.test(code)) return code;
    } catch { /* 못 찾음 */ } finally { try { zxReader.reset(); } catch { /* 무시 */ } }
  }
  return null;
}
// 아이폰에 기본 바코드 판독기가 있으면 먼저 사용
let nativeDetector;
async function decodeNative(source) {
  try {
    if (nativeDetector === undefined) {
      nativeDetector = ('BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats()).includes('ean_13')) ? new BarcodeDetector({ formats: ['ean_13'] }) : null;
    }
    if (!nativeDetector) return null;
    const found = await nativeDetector.detect(source);
    const hit = found.map((b) => b.rawValue).find((v) => /^97[89]\d{10}$/.test(v));
    return hit || null;
  } catch { return null; }
}
// 바코드 찍기: 아이폰 기본 카메라로 사진 한 장 → 번호 읽기 (카메라 허용 창이 뜨지 않아요)
function openScan() {
  $('#fileBarcode').click();
  loadScript(ZXING_URL).catch(() => {});
}
function scanResultSheet(html) {
  openSheet(`${sheetHead('바코드 찍기')}
    <div class="card center" style="margin-bottom:14px"><p style="margin:6px 0">${html}</p></div>
    <button class="btn block" data-act="openScan" style="margin-bottom:10px">${ICON.camera}다시 찍기</button>
    <div class="btn-row"><button class="btn ghost" data-act="openAdd">제목으로 찾기</button><button class="btn ghost" data-act="manualIsbn">번호 직접 입력</button></div>`);
}
async function handleBarcodePhoto(file) {
  openSheet(`${sheetHead('바코드 찍기')}<p class="center muted" style="padding:24px 0">사진에서 바코드를 찾고 있어요…</p>`);
  try {
    const code = await decodeBarcodePhoto(file);
    if (code) { navigator.vibrate?.(60); onIsbn(code); return; }
    scanResultSheet('사진에서 바코드를 찾지 못했어요.<br><span class="small muted">책 뒷면 바코드가 사진 가운데에 크고 또렷하게, 가로로 나오도록 다시 찍어 주세요.</span>');
  } catch (e) {
    scanResultSheet(e.message === 'script' ? '바코드 판독기를 불러오지 못했어요.<br><span class="small muted">인터넷 연결을 확인하고 다시 해 주세요.</span>' : '사진을 읽지 못했어요. 다시 찍어 주세요.');
  }
}
// 사진 한 장에서 바코드 읽기 (가운데 띠 → 전체, 가로 → 세로 순서로 시도)
async function decodeBarcodePhoto(file) {
  try { await loadScript(ZXING_URL); } catch { throw new Error('script'); }
  const url = URL.createObjectURL(file);
  const img = await loadOne(url, false);
  URL.revokeObjectURL(url);
  if (!img) throw new Error('img');
  const native = await decodeNative(img);
  if (native) return native;
  const W = img.naturalWidth, H = img.naturalHeight;
  const c = document.createElement('canvas');
  const x = c.getContext('2d', { willReadFrequently: true });
  for (const rot of [0, 90]) {
    for (const band of [0.5, 1]) {
      for (const w of [1100, 1600, 800]) {
        // 회전한 그림 기준으로 가운데 band 높이만큼 잘라서 판독
        const rw = rot ? H : W, rh = rot ? W : H;
        const ch = rh * band, s = Math.min(1, w / rw);
        c.width = Math.round(rw * s); c.height = Math.round(ch * s);
        x.save();
        x.scale(s, s);
        x.translate(0, -(rh - ch) / 2);
        if (rot) { x.translate(H, 0); x.rotate(Math.PI / 2); }
        x.drawImage(img, 0, 0);
        x.restore();
        const code = decodeCanvas(c);
        if (code) return code;
      }
    }
  }
  return null;
}
function manualIsbn() {
  openSheet(`${sheetHead('ISBN 번호 입력')}
    <form data-form="isbn"><div class="field"><label for="isbnIn">책 뒷면 바코드 아래 13자리 번호</label>
    <input class="inp" id="isbnIn" inputmode="numeric" placeholder="9788936434120" maxlength="17"></div>
    <button class="btn block" type="submit">찾기</button></form>`);
  setTimeout(() => $('#isbnIn')?.focus(), 250);
}
async function onIsbn(code) {
  code = code.replace(/[^0-9Xx]/g, '');
  const have = S.books.find((b) => b.isbn === code);
  if (have) { closeSheet(); toast('이미 책장에 있는 책이에요 📚'); location.hash = '#/book/' + have.id; return; }
  openSheet(`${sheetHead('책을 찾고 있어요')}<p class="center muted">ISBN ${esc(code)}</p>`);
  try {
    const res = await kakaoSearch(code, 'isbn');
    if (res.length) openBookForm({ ...res[0], isbn: res[0].isbn || code });
    else { toast('검색 결과가 없어 직접 입력해 주세요'); openBookForm({ isbn: code }); }
  } catch (e) { toast(kakaoErrMsg(e)); openBookForm({ isbn: code }); }
}

/* ----- 책 정보 입력 폼 ----- */
function openBookForm(pre = {}, editId = null) {
  const b = editId ? getBook(editId) : null;
  S.form = {
    editId, cover: (b ? b.cover : pre.cover) || '',
    status: (b ? b.status : pre.status) || 'want',
  };
  const v = b || pre;
  openSheet(`${sheetHead(editId ? '책 정보 수정' : '책장에 꽂기')}
    <form data-form="book">
      <div class="cover-edit"><div id="formCover">${coverHTML({ ...v, cover: S.form.cover })}</div>
        <div><button type="button" class="btn sm ghost" data-act="pickCover">${ICON.camera}표지 사진</button>
        ${S.form.cover ? `<button type="button" class="btn sm ghost" style="margin-top:6px" data-act="clearCover">표지 지우기</button>` : ''}
        <p class="small muted" style="margin:6px 0 0">사진을 찍거나 앨범에서 골라요.</p></div></div>
      <div class="field"><label for="bf-title">제목 *</label><input class="inp" id="bf-title" required value="${esc(v.title || '')}"></div>
      <div class="field"><label for="bf-auth">저자</label><input class="inp" id="bf-auth" placeholder="여러 명이면 쉼표로" value="${esc((v.authors || []).join(', '))}"></div>
      <div class="field"><label for="bf-pub">출판사</label><input class="inp" id="bf-pub" value="${esc(v.publisher || '')}"></div>
      <div class="two">
        <div class="field"><label for="bf-pages">전체 쪽수</label><input class="inp" id="bf-pages" type="number" inputmode="numeric" min="0" value="${esc(v.pages || '')}" placeholder="예) 320"></div>
        <div class="field"><label for="bf-isbn">ISBN</label><input class="inp" id="bf-isbn" inputmode="numeric" value="${esc(v.isbn || '')}"></div>
      </div>
      ${!editId ? `<p class="hint small muted" style="margin:-6px 2px 14px">카카오 검색에는 쪽수가 없어요. 책 마지막 장의 쪽 번호를 적으면 진행률을 보여 드려요.</p>` : ''}
      <div class="field"><span class="lab">상태</span><div class="status-picker" id="formStatus">${STATUS_KEYS.map((k) => `<button type="button" class="${k}${S.form.status === k ? ' on' : ''}" data-act="formStatus" data-st="${k}">${STATUS[k].short}</button>`).join('')}</div></div>
      <div class="two">
        <div class="field"><label for="bf-genre">장르</label><select class="inp" id="bf-genre"><option value="">선택 안 함</option>${genreOptions(v.genre || '')}</select></div>
        <div class="field"><label for="bf-tags">태그</label><input class="inp" id="bf-tags" placeholder="쉼표로 구분" value="${esc((v.tags || []).join(', '))}"></div>
      </div>
      <button class="btn pink block" type="submit">${editId ? '저장하기' : '책장에 꽂기'}</button>
    </form>`);
}
const parseTags = (s) => [...new Set(String(s || '').split(/[,#\s]+/).map((t) => t.trim()).filter(Boolean))].slice(0, 20);
const parseAuthors = (s) => String(s || '').split(',').map((t) => t.trim()).filter(Boolean);

function applyStatus(b, st) {
  const prev = b.status;
  b.status = st;
  if (st === 'reading' && !b.startDate) b.startDate = today();
  if (st === 'done') {
    if (!b.endDate) b.endDate = today();
    if (+b.pages) b.currentPage = +b.pages;
  }
  return prev !== st && st === 'done';
}
async function submitBookForm() {
  const title = $('#bf-title').value.trim();
  if (!title) { toast('제목을 적어 주세요'); $('#bf-title').focus(); return; }
  const f = S.form;
  const isNew = !f.editId;
  const b = isNew ? { id: uid(), createdAt: Date.now(), status: 'want', startDate: '', endDate: '', currentPage: 0, rating: 0, oneLine: '', review: '' } : { ...getBook(f.editId) };
  Object.assign(b, {
    title, authors: parseAuthors($('#bf-auth').value), publisher: $('#bf-pub').value.trim(),
    pages: +$('#bf-pages').value || 0, isbn: $('#bf-isbn').value.replace(/[^0-9Xx]/g, ''),
    genre: $('#bf-genre').value, tags: parseTags($('#bf-tags').value), cover: f.cover,
  });
  const finished = applyStatus(b, f.status);
  await saveBook(b);
  closeSheet();
  toast(finished ? '완독을 축하해요! 🌸' : isNew ? '책장에 꽂았어요 🌱' : '저장했어요');
  if (isNew && b.cover && !b.cover.startsWith('data:')) cacheCover(b.id, b.cover);
  if (location.hash === '#/book/' + b.id) render(); else location.hash = '#/book/' + b.id;
}
// 검색 표지를 기기에 저장(가능할 때만): 오프라인·카드 만들기용
async function cacheCover(id, url) {
  const big = url.replace(/\/R\d+x\d+(\.q\d+)?\//, '/R300x430.q85/');
  const tries = [viaProxy(big), viaProxy(url), url];
  for (const u of tries) {
    try {
      const r = await fetch(u, { mode: 'cors' });
      if (!r.ok) continue;
      const blob = await r.blob();
      if (!blob.type.startsWith('image/')) continue;
      const data = await resizeImage(blob, 420);
      const b = getBook(id);
      if (b && b.cover === url) { b.coverUrl = url; b.cover = data; await saveBook(b); }
      return;
    } catch { /* 이 서버가 허용하지 않으면 주소 그대로 둠 */ }
  }
}
// 인터넷 주소로만 남아 있는 표지를 기기에 저장 (카드 만들기·오프라인용)
async function saveRemoteCovers() {
  for (const b of S.books.filter((x) => x.cover && /^https?:/.test(x.cover))) await cacheCover(b.id, b.cover);
}
function resizeImage(blob, maxW = 420) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, maxW / img.naturalWidth);
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      res(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('img')); };
    img.src = url;
  });
}

/* ----- 진행 기록 ----- */
function openProgress(id) {
  const b = getBook(id);
  if (!b) return;
  openSheet(`${sheetHead('오늘은 어디까지?')}
    <p class="muted" style="margin-top:-4px">${esc(b.title)}</p>
    <form data-form="progress" data-id="${b.id}">
      <div class="two">
        <div class="field"><label for="pg-cur">지금 읽은 쪽</label><input class="inp" id="pg-cur" type="number" inputmode="numeric" min="0" value="${+b.currentPage || ''}" placeholder="0" style="font-size:22px;text-align:center"></div>
        <div class="field"><label for="pg-total">전체 쪽수</label><input class="inp" id="pg-total" type="number" inputmode="numeric" min="0" value="${+b.pages || ''}" placeholder="예) 320" style="font-size:22px;text-align:center"></div>
      </div>
      <div class="btn-row" style="margin-bottom:12px">${[10, 20, 50].map((n) => `<button type="button" class="btn sm ghost" data-act="addPages" data-n="${n}">+${n}쪽</button>`).join('')}</div>
      <button class="btn block" type="submit">기록하기</button>
      <button class="btn sun block" type="button" style="margin-top:10px" data-act="finishBook" data-id="${b.id}">다 읽었어요</button>
    </form>`);
  setTimeout(() => $('#pg-cur')?.select(), 250);
}
async function submitProgress(id) {
  const b = getBook(id);
  if (!b) return;
  const total = +$('#pg-total').value || 0;
  let cur = +$('#pg-cur').value || 0;
  if (total) cur = clamp(cur, 0, total);
  b.pages = total; b.currentPage = cur;
  let finished = false;
  if (b.status === 'want' || b.status === 'stopped') applyStatus(b, 'reading');
  if (total && cur >= total) finished = applyStatus(b, 'done');
  await saveBook(b);
  closeSheet();
  toast(finished ? '마지막 쪽까지! 완독을 축하해요 🌸' : '오늘의 독서를 기록했어요 🌱');
  render();
}

/* ----- 문장 ----- */
function openQuote({ bookId, quoteId } = {}) {
  const q = quoteId ? S.quotes.find((x) => x.id === quoteId) : null;
  bookId = q ? q.bookId : bookId;
  if (!S.books.length) { toast('먼저 책을 책장에 추가해 주세요'); return; }
  const books = [...S.books].sort((a, b) => (a.status === 'reading' ? -1 : 0) - (b.status === 'reading' ? -1 : 0) || b.updatedAt - a.updatedAt);
  openSheet(`${sheetHead(q ? '문장 고치기' : '마음에 든 문장')}
    <form data-form="quote" data-quote="${q ? q.id : ''}">
      <div class="field"><label for="q-book">어느 책?</label><select class="inp" id="q-book">${books.map((b) => `<option value="${b.id}"${b.id === bookId ? ' selected' : ''}>${esc(b.title)}</option>`).join('')}</select></div>
      <div class="field"><label for="q-text">문장 *</label><textarea class="inp hand" id="q-text" required placeholder="밑줄 긋고 싶은 문장을 적어 주세요">${esc(q ? q.text : '')}</textarea>
        <div class="hint">팁: 아이폰 카메라로 책을 비추고 오른쪽 아래 <b>텍스트 인식</b> 버튼을 누르면, 글자를 골라 복사해서 여기에 붙여 넣을 수 있어요.</div></div>
      <div class="two">
        <div class="field"><label for="q-page">쪽</label><input class="inp" id="q-page" type="number" inputmode="numeric" min="0" value="${esc(q ? q.page : '')}" placeholder="예) 87"></div>
        <div></div>
      </div>
      <div class="field"><label for="q-note">나의 생각 (선택)</label><input class="inp" id="q-note" value="${esc(q ? q.note : '')}" placeholder="이 문장이 와닿은 이유"></div>
      <button class="btn pink block" type="submit">문장 저장하기</button>
    </form>`);
  if (!q) setTimeout(() => $('#q-text')?.focus(), 250);
}
async function submitQuote(qid) {
  const text = $('#q-text').value.trim();
  if (!text) { toast('문장을 적어 주세요'); return; }
  const q = qid ? { ...S.quotes.find((x) => x.id === qid) } : { id: uid(), createdAt: Date.now() };
  Object.assign(q, { bookId: $('#q-book').value, text, page: $('#q-page').value.trim(), note: $('#q-note').value.trim() });
  await saveQuote(q);
  closeSheet();
  toast(qid ? '고쳤어요' : '문장을 저장했어요 🌼');
  render();
}

/* =========================================================
   서평·문장 카드 (캔버스)
   ========================================================= */
const CARD_THEMES = {
  letter: { name: '편지', dot: '#B08A4A', letter: true },
  postcard: { name: '항공엽서', dot: '#2C3A55', letter: true, post: 'air' },
  'post-kr': { name: '우체국 엽서', dot: '#B23A2E', letter: true, post: 'kr' },
  'post-kraft': { name: '크라프트 엽서', dot: '#C9A57A', letter: true, post: 'kraft' },
  'post-picture': { name: '그림엽서', dot: '#1F4D3A', letter: true, post: 'picture' },
  store: { name: '서점', dot: '#1F4D3A', bg: '#FFFFFF', plain: true, accent: '#1F4D3A', gold: '#B08A4A' },
};
function openCard({ bookId, quoteId }) {
  S.card = { bookId, quoteId, theme: CARD_THEMES[S.card?.theme] ? S.card.theme : 'letter', to: S.card?.to || '', note: '', from: S.settings.cardFrom || '' };
  openSheet(`${sheetHead(quoteId ? '문장 카드' : '서평 카드')}
    <div class="chips" style="padding-top:0" id="themeChips">${Object.entries(CARD_THEMES).map(([k, t]) => `<button class="chip${S.card.theme === k ? ' on' : ''}" data-act="cardTheme" data-t="${k}"><span class="dot" style="background:${t.dot}"></span>${t.name}</button>`).join('')}</div>
    <div id="letterFields" style="margin-top:8px"${CARD_THEMES[S.card.theme]?.letter ? '' : ' hidden'}>
      <div class="two">
        <div class="field" style="margin-bottom:10px"><label for="lt-to">받는 사람</label><input class="inp" id="lt-to" data-letter="to" maxlength="14" placeholder="예) 민수" value="${esc(S.card.to)}"></div>
        <div class="field" style="margin-bottom:10px"><label for="lt-from">보내는 사람</label><input class="inp" id="lt-from" data-letter="from" maxlength="14" placeholder="예) 종호" value="${esc(S.card.from)}"></div>
      </div>
      <div class="field" style="margin-bottom:6px"><label for="lt-note">전하고 싶은 한마디 (선택)</label><input class="inp read" id="lt-note" data-letter="note" maxlength="60" placeholder="예) 요즘 네 생각이 나서 이 책을 골랐어."></div>
    </div>
    <div class="card-preview" id="cardPreview"><div class="loading">카드를 그리고 있어요…</div></div>
    <button class="btn block" data-act="kakaoCard" id="kakaoCardBtn" style="margin-bottom:10px">카톡으로 보내기</button>
    <div class="btn-row"><button class="btn ghost" data-act="shareCard">${ICON.share}다른 곳에 공유·저장</button></div>
    <p class="small muted center">미리보기 그림을 길게 누르면 사진 앱에 바로 저장할 수도 있어요.</p>`, () => { if (S.cardUrl) URL.revokeObjectURL(S.cardUrl); S.cardUrl = null; S.cardBlob = null; });
  drawCurrentCard();
}
const redrawCardSoon = debounce(() => drawCurrentCard(), 450);
const saveSettingsSoon = debounce(() => saveSettings(), 800);
async function drawCurrentCard() {
  const { bookId, quoteId, theme } = S.card;
  const quote = quoteId ? S.quotes.find((q) => q.id === quoteId) : null;
  const book = getBook(quote ? quote.bookId : bookId);
  if (!book) return;
  try {
    const lt = { book, quote, to: S.card.to, note: S.card.note, from: S.card.from };
    const canvas = theme === 'letter' ? await drawLetter(lt) : CARD_THEMES[theme]?.post ? await drawPostcard(lt, CARD_THEMES[theme].post) : await drawCard({ book, quote, theme });
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
    if (S.cardUrl) URL.revokeObjectURL(S.cardUrl);
    S.cardBlob = blob; S.cardUrl = URL.createObjectURL(blob);
    const p = $('#cardPreview');
    if (p) p.innerHTML = `<img src="${S.cardUrl}" alt="책봄 카드 미리보기">`;
  } catch (e) {
    console.error(e);
    const p = $('#cardPreview');
    if (p) p.innerHTML = `<div class="loading">카드를 그리지 못했어요.</div>`;
  }
}
/* ---------- 카톡으로 카드 보내기: 카드 그림 + [이 책 담기] 버튼 ---------- */
const b64u = {
  enc: (o) => btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: (s) => JSON.parse(decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))))),
};
function giftLink(book, from) {
  const remote = (u) => (u && /^https?:/.test(u) ? u : '');
  const d = {
    t: book.title, a: (book.authors || []).slice(0, 3), p: book.publisher || '', i: book.isbn || '',
    c: remote(book.coverUrl) || remote(book.cover), n: +book.pages || 0, g: book.genre || '',
    r: +book.rating || 0, o: (book.oneLine || '').slice(0, 80), f: (from || '').slice(0, 14),
  };
  return appUrl() + '?gift=' + b64u.enc(d);
}
let kakaoUpload = { key: '', url: '', w: 0, h: 0 };
async function kakaoCard() {
  const btn = $('#kakaoCardBtn');
  if (!S.cardBlob || !btn) return;
  if (!kakaoReady) { prepKakao(); toast('카카오톡을 준비하고 있어요. 잠시 뒤 다시 눌러 주세요'); return; }
  const quote = S.card.quoteId ? S.quotes.find((q) => q.id === S.card.quoteId) : null;
  const book = getBook(quote ? quote.bookId : S.card.bookId);
  if (!book) return;
  const key = S.cardUrl;
  try {
    if (kakaoUpload.key !== key) { btn.disabled = true; btn.textContent = '카톡 카드를 준비하고 있어요…'; }
    await uploadForKakao(key);
    const from = S.card.from || '';
    if (!/^https?:/.test(book.coverUrl || '') && !/^https?:/.test(book.cover || '')) {
      const u = await findCoverUrl(book);
      if (u) { book.coverUrl = u; saveBook(book); }
    }
    const link = giftLink(book, from);
    const lk = { mobileWebUrl: link, webUrl: link };
    const home = { mobileWebUrl: appUrl(), webUrl: appUrl() };
    const desc = quote ? quote.text.replace(/\s+/g, ' ').slice(0, 70) : (book.oneLine ? `“${book.oneLine}”` : (S.card.note || '책봄에서 보낸 서평이에요'));
    Kakao.Share.sendDefault({
      objectType: 'feed',
      content: {
        title: `${from ? from + '님이' : '친구가'} 보낸 ${quote ? '문장' : '서평'} · ${book.title}`,
        description: desc,
        imageUrl: kakaoUpload.url, imageWidth: kakaoUpload.w, imageHeight: kakaoUpload.h,
        link: lk,
      },
      buttons: [{ title: '이 책 담기', link: lk }, { title: '책봄 둘러보기', link: home }],
    });
  } catch (e) {
    console.warn(e);
    toast('카톡으로 보내지 못했어요. 다시 해 주세요');
  } finally {
    btn.disabled = false; btn.textContent = '카톡으로 보내기';
  }
}

// 책 표지 주소 찾기: ISBN → 제목(+저자) 순서로 카카오 검색
async function findCoverUrl({ isbn, title, authors }) {
  if (!canSearch()) return '';
  try {
    if (isbn) { const r = await kakaoSearch(isbn, 'isbn'); if (r[0]?.cover) return r[0].cover; }
    if (title) {
      const r = await kakaoSearch(title, 'title');
      const a0 = (authors || [])[0] || '';
      const hit = r.find((x) => x.cover && x.title === title && (!a0 || x.authors.includes(a0))) || r.find((x) => x.cover && x.title === title) || r.find((x) => x.cover);
      if (hit) return hit.cover;
    }
  } catch { /* 못 찾으면 표지 없이 */ }
  return '';
}

/* ---------- 받은 사람: 선물 받은 책 담기 ---------- */
function readGift() {
  const p = new URLSearchParams(location.search).get('gift');
  if (!p) return null;
  try { const d = b64u.dec(p); return d && d.t ? d : null; } catch { return null; }
}
function clearGiftParam() {
  try { history.replaceState(null, '', location.pathname + location.hash); } catch { /* 무시 */ }
}
function openGift(g) {
  const have = S.books.find((b) => (g.i && b.isbn === g.i) || (b.title === g.t && (b.authors || []).join() === (g.a || []).join()));
  const who = g.f ? `${esc(g.f)}님이` : '친구가';
  const bk = { id: 'gift', title: g.t, authors: g.a || [], cover: g.c || '' };
  openSheet(`${sheetHead(`${who} 보낸 책이에요`)}
    <div class="gift-hero">${coverHTML(bk)}
      <div style="min-width:0"><div class="gift-t">${esc(g.t)}</div><div class="muted small">${esc((g.a || []).join(', '))}</div>
      ${g.r ? `<div style="margin-top:6px">${starsHTML(g.r, false, 16)}</div>` : ''}</div></div>
    ${g.o ? `<div class="gift-quote">“${esc(g.o)}”${g.f ? `<span>— ${esc(g.f)}</span>` : ''}</div>` : ''}
    ${have ? `<p class="center muted small">이미 내 책장에 있는 책이에요.</p><a class="btn block" href="#/book/${have.id}" data-act="closeSheet">책 보기</a>`
      : `<button class="btn block" data-act="acceptGift">읽고 싶은 책에 담기</button>`}
    <button class="btn ghost block" style="margin-top:10px" data-act="closeSheet">책봄 둘러보기</button>
    ${!isStandalone() ? `<p class="small muted center" style="margin:14px 0 0">책봄은 설치 없이 쓰는 독서 기록 앱이에요.${isIOS() ? '<br>Safari 아래 <b>공유 → 홈 화면에 추가</b>를 누르면 앱처럼 쓸 수 있어요.' : ''}</p>` : ''}`);
  S.gift = g;
  if (!g.c) {
    findCoverUrl({ isbn: g.i, title: g.t, authors: g.a }).then((u) => {
      if (!u || S.gift !== g) return;
      g.c = u;
      const box = $('.gift-hero');
      if (box) box.querySelector('.cover').outerHTML = coverHTML({ ...bk, cover: u });
    });
  }
}
async function acceptGift() {
  const g = S.gift;
  if (!g) return;
  const b = {
    id: uid(), createdAt: Date.now(), status: 'want', startDate: '', endDate: '', currentPage: 0, rating: 0, oneLine: '', review: '',
    title: g.t, authors: g.a || [], publisher: g.p || '', isbn: g.i || '', pages: +g.n || 0, genre: g.g || '',
    tags: ['추천받은책'], cover: g.c || '', gift: { from: g.f || '', rating: +g.r || 0, oneLine: g.o || '', at: Date.now() },
  };
  await saveBook(b);
  closeSheet();
  toast('읽고 싶은 책에 담았어요 🌱');
  location.hash = '#/book/' + b.id;
  if (!b.cover) {
    const u = await findCoverUrl(b);
    if (u) { b.cover = u; await saveBook(b); if (route().id === b.id) render(); }
  }
  if (b.cover) cacheCover(b.id, b.cover);
}


/* ---------- 받은 추천 모아보기 ---------- */
function giftListHTML() {
  const gifts = S.books.filter((b) => b.gift);
  if (!gifts.length) return '<p class="center muted">아직 받은 추천이 없어요.</p>';
  const groups = {};
  gifts.forEach((b) => { const k = b.gift.from || '친구'; (groups[k] = groups[k] || []).push(b); });
  return Object.entries(groups).sort((a, b) => b[1].length - a[1].length).map(([name, list]) => `
    <div class="gift-group"><div class="gift-who"><span class="hand-name">${esc(name)}</span>님이 추천한 책 ${list.length}권</div>
    ${list.sort((a, b) => (b.gift.at || 0) - (a.gift.at || 0)).map((b) => `<a class="list-item" href="#/book/${b.id}">${coverHTML(b)}<div class="info">
      <div class="t">${esc(b.title)} ${pill(b.status)}</div><div class="a">${esc((b.authors || []).join(', '))}</div>
      ${b.gift.thanked ? '<div class="small" style="color:var(--leaf);font-weight:700">✓ 고마워요 보냄</div>'
        : b.status === 'done' ? '<div class="small" style="color:#8A3A30">고마워요를 보내 보세요</div>'
        : `<div class="small muted">${fmtDate(isoDate(b.gift.at || b.createdAt))}에 받음</div>`}</div></a>`).join('')}</div>`).join('');
}

/* ---------- 고마워요 카드 ---------- */
function readParam(name) {
  const p = new URLSearchParams(location.search).get(name);
  if (!p) return null;
  try { const d = b64u.dec(p); return d && d.t ? d : null; } catch { return null; }
}
function askThanks(b) {
  openSheet(`${sheetHead('완독을 축하해요! 🌸')}
    <p style="margin:0 0 16px">${b.gift.from ? `<span class="hand-name">${esc(b.gift.from)}</span>님이 ` : ''}추천해 준 <b>${esc(b.title)}</b>을(를) 다 읽었어요.<br>추천해 줘서 고맙다는 카드를 보내 볼까요?</p>
    <button class="btn block" data-act="openThanks" data-id="${b.id}">고마워요 카드 만들기</button>
    <button class="btn ghost block" style="margin-top:10px" data-act="closeSheet">나중에</button>`);
}
function openThanks(id) {
  const b = getBook(id);
  if (!b) return;
  S.thx = { id, to: b.gift?.from || '', from: S.settings.cardFrom || '', msg: '추천해 준 책, 다 읽었어. 고마워!', blob: null, url: null };
  openSheet(`${sheetHead('고마워요 카드')}
    <div class="two">
      <div class="field" style="margin-bottom:10px"><label for="tx-to">받는 사람</label><input class="inp" id="tx-to" data-thx="to" maxlength="14" value="${esc(S.thx.to)}" placeholder="예) 종호"></div>
      <div class="field" style="margin-bottom:10px"><label for="tx-from">보내는 사람</label><input class="inp" id="tx-from" data-thx="from" maxlength="14" value="${esc(S.thx.from)}" placeholder="예) 민수"></div>
    </div>
    <div class="field" style="margin-bottom:6px"><label for="tx-msg">전하는 말</label><input class="inp read" id="tx-msg" data-thx="msg" maxlength="40" value="${esc(S.thx.msg)}"></div>
    ${!b.rating && !b.oneLine ? '<p class="small muted" style="margin:0 0 8px">책 화면에서 내 별점과 한 줄 평을 남기면 카드에 함께 들어가요.</p>' : ''}
    <div class="card-preview" id="thxPreview"><div class="loading">카드를 그리고 있어요…</div></div>
    <button class="btn block" data-act="thanksKakao" id="thxKakaoBtn" style="margin-bottom:10px">카톡으로 보내기</button>
    <div class="btn-row"><button class="btn ghost" data-act="thanksShare">${ICON.share}다른 곳에 공유·저장</button></div>`,
    () => { if (S.thx?.url) URL.revokeObjectURL(S.thx.url); });
  prepKakao();
  drawThanksPreview();
}
const redrawThanksSoon = debounce(() => drawThanksPreview(), 450);
async function drawThanksPreview() {
  const st = S.thx; if (!st) return;
  const b = getBook(st.id); if (!b) return;
  try {
    const cv = await drawThanks(b, st);
    const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
    if (st.url) URL.revokeObjectURL(st.url);
    st.blob = blob; st.url = URL.createObjectURL(blob);
    const p = $('#thxPreview'); if (p) p.innerHTML = `<img src="${st.url}" alt="고마워요 카드 미리보기">`;
  } catch (e) { console.error(e); }
}
async function drawThanks(book, { to, from, msg }) {
  const W = 1080, H = 1350, M = 104;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  try { await Promise.all([document.fonts.load('700 50px "Gowun Batang"'), document.fonts.load('400 50px "Gowun Batang"'), document.fonts.load('30px "Gowun Dodum"'), document.fonts.load(HAND(60))]); } catch { /* 기본 글꼴 */ }
  const INK = '#2A2E2B', SOFT = '#6B6F68', GOLD = '#B08A4A', PEN = '#26355A';
  x.fillStyle = '#FBF8F1'; x.fillRect(0, 0, W, H);
  let seed = hash(book.id + 'thx');
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 3200; i++) { x.fillStyle = `rgba(120,100,70,${(rnd() * 0.035).toFixed(3)})`; x.fillRect(rnd() * W, rnd() * H, 2, 2); }
  x.strokeStyle = 'rgba(176,138,74,.55)'; x.lineWidth = 2; x.strokeRect(44, 44, W - 88, H - 88);
  x.textBaseline = 'alphabetic'; x.textAlign = 'left';
  const d = new Date();
  if (to) { x.font = '400 30px "Gowun Batang"'; x.fillStyle = GOLD; x.fillText('To.', M, 168); x.font = HAND(66); x.fillStyle = PEN; x.fillText(`${to}에게`, M + 62, 172); }
  x.font = '26px "Gowun Dodum"'; x.fillStyle = SOFT; x.textAlign = 'right'; x.fillText(`${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`, W - M, 168);
  // 큰 인사
  x.textAlign = 'center'; x.fillStyle = INK; x.font = '700 56px "Gowun Batang"';
  let y = 300; wrapText(x, msg || '고마워!', W - M * 2 - 40, 3).forEach((l) => { x.fillText(l, W / 2, y); y += 78; });
  // 작은 꽃 장식
  canvasFlower(x, W / 2, y - 10, 14, '#F4A3B6', '#FFD455', 0.2);
  y += 50;
  // 표지
  const img = await loadImg(book.cover);
  const cw = 230, ch = 334, cx0 = W / 2 - cw / 2, cy0 = y;
  x.save(); x.shadowColor = 'rgba(42,46,43,.22)'; x.shadowBlur = 30; x.shadowOffsetY = 14; rrect(x, cx0, cy0, cw, ch, 8); x.fillStyle = '#fff'; x.fill(); x.restore();
  x.save(); rrect(x, cx0, cy0, cw, ch, 8); x.clip();
  if (img) { const s = Math.max(cw / img.naturalWidth, ch / img.naturalHeight); x.drawImage(img, cx0 + (cw - img.naturalWidth * s) / 2, cy0 + (ch - img.naturalHeight * s) / 2, img.naturalWidth * s, img.naturalHeight * s); }
  else genCoverCanvas(x, book, cx0, cy0, cw, ch);
  x.restore();
  y = cy0 + ch + 76;
  x.fillStyle = INK; x.font = '700 44px "Gowun Batang"'; x.fillText(wrapText(x, book.title, W - M * 2, 1)[0], W / 2, y); y += 50;
  x.font = '28px "Gowun Dodum"'; x.fillStyle = SOFT; x.fillText(wrapText(x, (book.authors || []).join(', '), W - M * 2, 1)[0] || '', W / 2, y); y += 64;
  if (book.rating) {
    for (let i = 0; i < 5; i++) { const sx = W / 2 - 2 * 58 + i * 58, v = book.rating - i; canvasStar(x, sx, y - 10, 21, '#EFE9DC'); if (v >= 1) canvasStar(x, sx, y - 10, 21, GOLD); else if (v >= 0.5) { x.save(); x.beginPath(); x.rect(sx - 25, y - 35, 25, 50); x.clip(); canvasStar(x, sx, y - 10, 21, GOLD); x.restore(); } }
    y += 62;
  }
  if (book.oneLine) { x.font = '700 38px "Gowun Batang"'; x.fillStyle = INK; wrapText(x, `“${book.oneLine}”`, W - M * 2 - 40, 2).forEach((l) => { x.fillText(l, W / 2, y); y += 54; }); }
  // From + 아이콘
  const fy = H - 190;
  if (from) {
    x.textAlign = 'right'; x.font = HAND(64); x.fillStyle = PEN; x.fillText(from, W - M, fy + 4);
    const nw = x.measureText(from).width;
    x.font = '400 30px "Gowun Batang"'; x.fillStyle = GOLD; x.fillText('From.', W - M - nw - 16, fy);
    const fw = x.measureText('From.').width;
    const icon = await loadOne('icons/icon-512.png', false);
    if (icon) { const s = 76, ix = W - M - nw - 16 - fw - 56 - s / 2, iy = fy - 14 - s / 2; x.save(); x.shadowColor = 'rgba(42,46,43,.22)'; x.shadowBlur = 10; x.shadowOffsetY = 3; rrect(x, ix, iy, s, s, 18); x.fillStyle = '#fff'; x.fill(); x.restore(); x.save(); rrect(x, ix, iy, s, s, 18); x.clip(); x.drawImage(icon, ix, iy, s, s); x.restore(); }
  }
  x.textAlign = 'center'; x.font = '700 24px "Gowun Batang"'; x.fillStyle = 'rgba(176,138,74,.9)'; x.fillText('책봄에서 보내는 고마움', W / 2, H - 76);
  return c;
}
async function uploadForKakao(objUrl) {
  if (kakaoUpload.key === objUrl) return kakaoUpload;
  const img = await loadOne(objUrl, false);
  const cv = document.createElement('canvas'); cv.width = img.naturalWidth; cv.height = img.naturalHeight;
  cv.getContext('2d').drawImage(img, 0, 0);
  const jpg = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.88));
  const dt = new DataTransfer(); dt.items.add(new File([jpg], 'chaekbom-card.jpg', { type: 'image/jpeg' }));
  const res = await Kakao.Share.uploadImage({ file: dt.files });
  const o = res.infos.original;
  kakaoUpload = { key: objUrl, url: o.url, w: o.width, h: o.height };
  return kakaoUpload;
}
async function markThanked(b) { if (b.gift) { b.gift.thanked = Date.now(); await saveBook(b); } }
async function thanksKakao() {
  const st = S.thx, btn = $('#thxKakaoBtn');
  if (!st?.url || !btn) return;
  if (!kakaoReady) { prepKakao(); toast('카카오톡을 준비하고 있어요. 잠시 뒤 다시 눌러 주세요'); return; }
  const b = getBook(st.id); if (!b) return;
  try {
    btn.disabled = true; btn.textContent = '카톡 카드를 준비하고 있어요…';
    const up = await uploadForKakao(st.url);
    const d = { t: b.title, a: (b.authors || []).slice(0, 3), i: b.isbn || '', f: (st.from || '').slice(0, 14), r: +b.rating || 0, o: (b.oneLine || '').slice(0, 80), m: (st.msg || '').slice(0, 40) };
    const link = appUrl() + '?thanks=' + b64u.enc(d);
    const lk = { mobileWebUrl: link, webUrl: link }, home = { mobileWebUrl: appUrl(), webUrl: appUrl() };
    Kakao.Share.sendDefault({
      objectType: 'feed',
      content: { title: `${st.from ? st.from + '님이' : '친구가'} 고마워요를 보냈어요`, description: `${b.title}${b.rating ? ` · ★${b.rating}` : ''}`, imageUrl: up.url, imageWidth: up.w, imageHeight: up.h, link: lk },
      buttons: [{ title: '답장 보기', link: lk }, { title: '책봄 열기', link: home }],
    });
    await markThanked(b);
  } catch (e) { console.warn(e); toast('카톡으로 보내지 못했어요. 다시 해 주세요'); }
  finally { btn.disabled = false; btn.textContent = '카톡으로 보내기'; }
}
async function thanksShare() {
  const st = S.thx; if (!st?.blob) return;
  const b = getBook(st.id);
  const file = new File([st.blob], `책봄-고마워요-${(b?.title || '').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 20)}.png`, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); if (b) await markThanked(b); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  downloadBlob(st.blob, file.name); if (b) await markThanked(b);
}
// 추천한 사람이 고마워요를 받았을 때
async function receiveThanks(d) {
  const b = S.books.find((x) => (d.i && x.isbn === d.i) || (x.title === d.t && (x.authors || []).join() === (d.a || []).join())) || S.books.find((x) => x.title === d.t);
  const name = d.f || '친구';
  if (b) {
    b.readers = (b.readers || []).filter((r) => !(r.name === name && Math.abs((r.at || 0) - Date.now()) < 60000));
    if (!b.readers.some((r) => r.name === name && r.oneLine === (d.o || '') && r.rating === (+d.r || 0))) {
      b.readers.push({ name, rating: +d.r || 0, oneLine: d.o || '', msg: d.m || '', at: Date.now() });
      await saveBook(b);
    }
  }
  openSheet(`${sheetHead(`${esc(name)}님의 고마워요`)}
    <div class="gift-quote" style="border-left-color:var(--sun)">${esc(d.m || '추천해 준 책, 다 읽었어. 고마워!')}<span>— <span class="hand-name">${esc(name)}</span></span></div>
    <p style="margin:0 0 6px"><b>${esc(d.t)}</b>을(를) 다 읽었어요.</p>
    ${d.r ? starsHTML(d.r, false, 16) : ''}${d.o ? `<div class="gift-q" style="margin-top:6px">“${esc(d.o)}”</div>` : ''}
    ${b ? `<a class="btn block" style="margin-top:16px" href="#/book/${b.id}" data-act="closeSheet">책 보기</a>` : '<p class="small muted" style="margin-top:12px">내 책장에는 이 책이 없어요.</p>'}
    <button class="btn ghost block" style="margin-top:10px" data-act="closeSheet">닫기</button>`);
}

async function shareCard() {
  if (!S.cardBlob) return;
  const book = getBook(S.card.quoteId ? S.quotes.find((q) => q.id === S.card.quoteId)?.bookId : S.card.bookId);
  const name = `책봄-${(book?.title || 'card').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 30)}.png`;
  const file = new File([S.cardBlob], name, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  downloadBlob(S.cardBlob, name);
}
function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function loadOne(src, cors) {
  return new Promise((res) => {
    const img = new Image();
    if (cors) img.crossOrigin = 'anonymous';
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = src;
  });
}
// 카드에 넣을 표지: 기기에 저장된 그림 → 중간 서버를 거친 그림 → 원래 주소 순서로 시도
async function loadImg(src) {
  if (!src) return null;
  if (src.startsWith('data:')) return loadOne(src, false);
  return (await loadOne(viaProxy(src), true)) || (await loadOne(src, true));
}
function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
function rrect(x, X, Y, w, h, r) {
  x.beginPath();
  x.moveTo(X + r, Y); x.arcTo(X + w, Y, X + w, Y + h, r); x.arcTo(X + w, Y + h, X, Y + h, r);
  x.arcTo(X, Y + h, X, Y, r); x.arcTo(X, Y, X + w, Y, r); x.closePath();
}
function wrapText(x, text, maxW, maxLines = 99) {
  const lines = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const tok of para.split(/(\s+)/)) {
      if (!tok) continue;
      const test = line + tok;
      if (x.measureText(test).width <= maxW) { line = test; continue; }
      if (line.trim()) lines.push(line.trim());
      line = '';
      let piece = '';
      for (const ch of tok.trimStart()) {
        if (x.measureText(piece + ch).width > maxW) { lines.push(piece); piece = ch; } else piece += ch;
      }
      line = piece;
    }
    lines.push(line.trim());
  }
  while (lines.length > 1 && !lines[lines.length - 1]) lines.pop();
  if (lines.length > maxLines) {
    const cut = lines.slice(0, maxLines);
    let last = cut[maxLines - 1];
    while (last && x.measureText(last + '…').width > maxW) last = last.slice(0, -1);
    cut[maxLines - 1] = last + '…';
    return cut;
  }
  return lines;
}
function canvasFlower(x, cx, cy, r, petal, center = '#FFD455', rot = 0) {
  x.save(); x.translate(cx, cy); x.rotate(rot);
  x.strokeStyle = hexA('#4A3F35', 0.7); x.lineWidth = 3;
  for (let i = 0; i < 5; i++) {
    x.save(); x.rotate((Math.PI * 2 * i) / 5); x.beginPath();
    x.ellipse(0, -r, r * 0.62, r * 0.85, 0, 0, Math.PI * 2);
    x.fillStyle = petal; x.fill(); x.stroke(); x.restore();
  }
  x.beginPath(); x.arc(0, 0, r * 0.5, 0, Math.PI * 2); x.fillStyle = center; x.fill(); x.stroke();
  x.restore();
}
function canvasLeaf(x, cx, cy, s, rot) {
  x.save(); x.translate(cx, cy); x.rotate(rot); x.scale(s, s);
  x.beginPath(); x.moveTo(0, 0); x.quadraticCurveTo(12, -13, 30, -4); x.quadraticCurveTo(15, 9, 0, 0);
  x.fillStyle = '#9ED27F'; x.fill(); x.strokeStyle = hexA('#4A3F35', 0.7); x.lineWidth = 3 / s; x.stroke();
  x.restore();
}
function canvasStar(x, cx, cy, r, fill) {
  x.beginPath();
  for (let i = 0; i < 10; i++) {
    const rr = i % 2 ? r * 0.48 : r;
    const a = (Math.PI * i) / 5 - Math.PI / 2;
    x[i ? 'lineTo' : 'moveTo'](cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
  }
  x.closePath();
  x.fillStyle = fill; x.fill();
  x.strokeStyle = '#E0A91F'; x.lineWidth = 3; x.lineJoin = 'round'; x.stroke();
}
function genCoverCanvas(x, b, X, Y, w, h) {
  if (isStore()) {
    rrect(x, X, Y, w, h, 6); x.fillStyle = storeCover(b.title || ''); x.fill();
    x.strokeStyle = 'rgba(251,248,241,.45)'; x.lineWidth = 2; x.strokeRect(X + 18, Y + 18, w - 36, h - 36);
    x.fillStyle = '#FBF8F1'; x.textAlign = 'center'; x.font = '700 40px "Gowun Batang"';
    wrapText(x, b.title || '', w - 70, 4).forEach((l, i) => x.fillText(l, X + w / 2, Y + 100 + i * 50));
    x.font = '500 24px "Pretendard Variable", "Gowun Dodum"'; x.fillStyle = 'rgba(251,248,241,.85)';
    x.fillText(wrapText(x, (b.authors || []).join(', '), w - 60, 1)[0] || '', X + w / 2, Y + h - 50);
    return;
  }
  const [bg, ac] = palette(b.title || '');
  rrect(x, X, Y, w, h, 14); x.fillStyle = bg; x.fill();
  x.fillStyle = '#4A3F35'; x.textAlign = 'center'; x.font = '42px Jua';
  wrapText(x, b.title || '', w - 50, 4).forEach((l, i) => x.fillText(l, X + w / 2, Y + 90 + i * 54));
  canvasFlower(x, X + w / 2, Y + h - 110, 20, ac);
  x.font = '26px "Gowun Dodum"'; x.fillStyle = hexA('#4A3F35', 0.75);
  x.fillText(wrapText(x, (b.authors || []).join(', '), w - 40, 1)[0] || '', X + w / 2, Y + h - 40);
}
async function drawCard({ book, quote, theme }) {
  const W = 1080, T = CARD_THEMES[theme]?.plain ? CARD_THEMES[theme] : CARD_THEMES.store;
  const c = document.createElement('canvas'); c.width = W; c.height = 1350;
  const x = c.getContext('2d');
  try { await Promise.all([document.fonts.load('60px Jua'), document.fonts.load('700 50px "Gowun Batang"'), document.fonts.load('400 50px "Gowun Batang"'), document.fonts.load('36px "Gowun Dodum"')]); } catch { /* 기본 글꼴 사용 */ }

  const P = !!T.plain;
  const F = P ? { title: '700 56px "Gowun Batang"', quote: '"Gowun Batang"', brand: '700 40px "Gowun Batang"' } : { title: '58px Jua', quote: '"Gowun Batang"', brand: '44px Jua' };

  // 서평이 있으면: 표지를 조금 작게, 한 줄 평 아래에 서평 본문까지. 길면 카드를 세로로 늘려요(최대 1080×1920).
  const review = quote ? '' : (book.review || '').trim();
  const RV = { font: '400 31px "Gowun Batang"', lh: 50, width: 760 };
  let lay = null, extra = 0;
  if (review) {
    const cw = 220, ch = 319, cy0 = 196;
    x.font = F.title; const titleN = Math.min(2, wrapText(x, book.title, 780).length);
    x.font = '700 38px "Gowun Batang"'; const oneN = book.oneLine ? Math.min(3, wrapText(x, `“${book.oneLine}”`, 760).length) : 0;
    const y0 = cy0 + ch + 86 + titleN * 60 + 56 + (book.rating ? 92 : 20) + (oneN ? oneN * 56 + 14 : 0) + 40;
    x.font = RV.font;
    const all = review.split(/\n+/).flatMap((p) => wrapText(x, p, RV.width));
    extra = Math.max(0, Math.min(570, Math.ceil(y0 + all.length * RV.lh - 1150)));
    const fit = Math.max(1, Math.floor((1150 + extra - y0) / RV.lh));
    const lines = all.slice(0, fit);
    if (all.length > fit) { let l = lines[fit - 1]; while (l && x.measureText(l + '…').width > RV.width) l = l.slice(0, -1); lines[fit - 1] = l + '…'; }
    lay = { cw, ch, cy0, lines };
  }
  const H = 1350 + extra;
  c.height = H;
  let seed = hash(book.id + theme);
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  x.fillStyle = T.bg; x.fillRect(0, 0, W, H);
  if (P) {
    for (let i = 0; i < 2200; i++) { x.fillStyle = `rgba(90,80,60,${(rnd() * 0.02).toFixed(3)})`; x.fillRect(rnd() * W, rnd() * H, 2, 2); }
    x.strokeStyle = T.accent; x.lineWidth = 4; x.strokeRect(64, 64, W - 128, H - 128);
    x.lineWidth = 1.5; x.strokeRect(82, 82, W - 164, H - 164);
  } else {
  [[110, 120, 420, T.wash[0], 0.34], [1000, 300, 360, T.wash[2], 0.30], [150, 1250 + extra, 460, T.wash[1], 0.7], [980, 1200 + extra, 380, T.wash[0], 0.24]].forEach(([bx, by, r, col, a]) => {
    for (let k = 0; k < 4; k++) {
      const cx = bx + k * 18, cy = by - k * 12, rr = r * (1 - k * 0.13);
      const g = x.createRadialGradient(cx, cy, 0, cx, cy, rr);
      g.addColorStop(0, hexA(col, a)); g.addColorStop(0.7, hexA(col, a * 0.5)); g.addColorStop(1, hexA(col, 0));
      x.fillStyle = g; x.beginPath(); x.arc(cx, cy, rr, 0, Math.PI * 2); x.fill();
    }
  });
  for (let i = 0; i < 2600; i++) { x.fillStyle = `rgba(120,95,60,${(rnd() * 0.06).toFixed(3)})`; x.fillRect(rnd() * W, rnd() * H, 2, 2); }

  // 꽃 장식
  canvasLeaf(x, 120, 230, 2.4, -0.5); canvasLeaf(x, 175, 120, 2, 0.7);
  canvasFlower(x, 130, 140, 42, T.petals[0], '#FFD455', 0.3);
  canvasFlower(x, 235, 85, 24, T.petals[1], '#F2A779', 1);
  canvasLeaf(x, 930, 1215 + extra, 2.4, 2.6); canvasLeaf(x, 1000, 1150 + extra, 2, -2.2);
  canvasFlower(x, 960, 1225 + extra, 44, T.petals[2], '#FFD455', 0.8);
  canvasFlower(x, 850, 1275 + extra, 22, T.petals[1], '#F2A779', 0.1);

  // 종이 패널
  x.save(); x.shadowColor = 'rgba(120,95,60,.16)'; x.shadowBlur = 40; x.shadowOffsetY = 12;
  rrect(x, 90, 170, 900, 1010 + extra, 48); x.fillStyle = 'rgba(255,255,255,.82)'; x.fill(); x.restore();
  }

  x.textAlign = 'center'; x.textBaseline = 'alphabetic';
  if (quote) {
    // 문장 카드
    x.fillStyle = P ? T.gold : hexA(T.accent, 0.55); x.font = '700 200px Georgia, serif'; x.fillText('“', W / 2, 400);
    let size = 56;
    for (; size > 34; size -= 3) { x.font = `700 ${size}px "Gowun Batang"`; if (wrapText(x, quote.text, 760).length * size * 1.6 <= 560) break; }
    x.font = `700 ${size}px "Gowun Batang"`;
    const lines = wrapText(x, quote.text, 760, Math.max(1, Math.floor(560 / (size * 1.6))));
    const lh = size * 1.6, startY = 690 - (lines.length * lh) / 2 + size * 0.75;
    x.fillStyle = '#4A3F35'; lines.forEach((l, i) => x.fillText(l, W / 2, startY + i * lh));
    x.strokeStyle = P ? T.accent : hexA(T.accent, 0.6); x.lineWidth = P ? 2 : 4; x.lineCap = 'round';
    x.beginPath(); x.moveTo(W / 2 - 60, 1010); x.quadraticCurveTo(W / 2, 1000, W / 2 + 60, 1010); x.stroke();
    x.font = '38px "Gowun Dodum"'; x.fillStyle = '#4A3F35';
    x.fillText(wrapText(x, book.title, 760, 1)[0], W / 2, 1075);
    x.font = '30px "Gowun Dodum"'; x.fillStyle = '#8A7B6C';
    const sub = [(book.authors || []).join(', '), quote.page ? `${quote.page}쪽` : ''].filter(Boolean).join(' · ');
    x.fillText(wrapText(x, sub, 760, 1)[0] || '', W / 2, 1125);
  } else {
    // 서평 카드
    const cw = lay ? lay.cw : 300, ch = lay ? lay.ch : 435, cx0 = W / 2 - cw / 2, cy0 = lay ? lay.cy0 : 230;
    const img = await loadImg(book.cover);
    x.save(); x.shadowColor = 'rgba(74,63,53,.28)'; x.shadowBlur = 30; x.shadowOffsetY = 14;
    rrect(x, cx0, cy0, cw, ch, 14); x.fillStyle = '#fff'; x.fill(); x.restore();
    x.save(); rrect(x, cx0, cy0, cw, ch, 14); x.clip();
    if (img) {
      const s = Math.max(cw / img.naturalWidth, ch / img.naturalHeight);
      const iw = img.naturalWidth * s, ih = img.naturalHeight * s;
      x.drawImage(img, cx0 + (cw - iw) / 2, cy0 + (ch - ih) / 2, iw, ih);
    } else genCoverCanvas(x, book, cx0, cy0, cw, ch);
    x.restore();
    let y = lay ? cy0 + ch + 86 : 755;
    x.fillStyle = P ? '#1E2320' : '#4A3F35'; x.font = F.title;
    wrapText(x, book.title, 780, 2).forEach((l) => { x.fillText(l, W / 2, y); y += lay ? 60 : 64; });
    x.font = '32px "Gowun Dodum"'; x.fillStyle = '#8A7B6C';
    x.fillText(wrapText(x, (book.authors || []).join(', '), 780, 1)[0] || '', W / 2, y); y += lay ? 56 : 62;
    if (book.rating) {
      const sy = y + 6;
      for (let i = 0; i < 5; i++) {
        const sx = W / 2 - 2 * 66 + i * 66, v = book.rating - i;
        const on = P ? '#B08A4A' : '#FFD455', off = P ? '#EFE9DC' : '#FFF7DA';
        canvasStar(x, sx, sy, 26, off);
        if (v >= 1) canvasStar(x, sx, sy, 26, on);
        else if (v >= 0.5) { x.save(); x.beginPath(); x.rect(sx - 30, sy - 30, 30, 60); x.clip(); canvasStar(x, sx, sy, 26, on); x.restore(); }
      }
      y += lay ? 92 : 100;
    } else y += lay ? 20 : 30;
    if (lay) {
      if (book.oneLine) {
        x.font = '700 38px "Gowun Batang"'; x.fillStyle = P ? '#1E2320' : '#4A3F35';
        wrapText(x, `“${book.oneLine}”`, 760, 3).forEach((l) => { x.fillText(l, W / 2, y); y += 56; });
        y += 14;
      }
      x.strokeStyle = P ? T.gold : hexA(T.accent, 0.5); x.lineWidth = 2;
      x.beginPath(); x.moveTo(W / 2 - 40, y - 22); x.lineTo(W / 2 + 40, y - 22); x.stroke();
      y += 40;
      x.font = RV.font; x.fillStyle = P ? '#3A403C' : '#5A4E42'; x.textAlign = 'left';
      lay.lines.forEach((l) => { x.fillText(l, W / 2 - RV.width / 2, y); y += RV.lh; });
      x.textAlign = 'center';
    }
    const words = lay ? '' : book.oneLine || (book.review || '').replace(/\s+/g, ' ').slice(0, 110);
    if (words) {
      x.font = '400 42px "Gowun Batang"'; x.fillStyle = '#4A3F35';
      const ls = wrapText(x, `“${words}${book.oneLine ? '' : (book.review || '').length > 110 ? '…' : ''}”`, 760, Math.max(1, Math.floor((1150 - y) / 62)));
      ls.forEach((l) => { x.fillText(l, W / 2, y); y += 64; });
    }
  }
  // 하단 로고
  if (P) { x.font = F.brand; x.fillStyle = T.accent; x.fillText('책봄', W / 2, H - 128); }
  else { canvasLeaf(x, W / 2 - 86, H - 88, 1.3, -0.9); x.font = F.brand; x.fillStyle = T.accent; x.fillText('책봄', W / 2, H - 80); }
  return c;
}



// 받는 사람·보내는 사람 이름용 손글씨체
const HAND = (px) => `${px}px "Nanum Pen Script", "Gowun Batang", serif`;
/* ---------- 엽서 카드: 가로형 우편엽서 ---------- */
function canvasStamp(x, X, Y, w, h) {
  // 톱니 가장자리 우표
  x.save();
  x.fillStyle = '#FFFFFF';
  x.shadowColor = 'rgba(42,46,43,.18)'; x.shadowBlur = 10; x.shadowOffsetY = 3;
  x.fillRect(X, Y, w, h);
  x.restore();
  x.fillStyle = '#F6F1E6';
  const rr = 6, step = 18;
  for (let i = X + step / 2; i < X + w; i += step) { x.beginPath(); x.arc(i, Y, rr, 0, Math.PI * 2); x.arc(i, Y + h, rr, 0, Math.PI * 2); x.fill(); }
  for (let j = Y + step / 2; j < Y + h; j += step) { x.beginPath(); x.arc(X, j, rr, 0, Math.PI * 2); x.arc(X + w, j, rr, 0, Math.PI * 2); x.fill(); }
  const ix = X + 14, iy = Y + 14, iw = w - 28, ih = h - 28;
  x.fillStyle = '#1F4D3A'; x.fillRect(ix, iy, iw, ih);
  // 우표 그림: 책에서 피어난 꽃
  const cx = ix + iw / 2, base = iy + ih - 44;
  x.strokeStyle = '#FBF8F1'; x.lineWidth = 4; x.lineCap = 'round';
  x.beginPath(); x.moveTo(cx, base); x.quadraticCurveTo(cx - 3, base - 30, cx, base - 58); x.stroke();
  x.fillStyle = '#9ED27F';
  [[-1, base - 26], [1, base - 36]].forEach(([s, ly]) => { x.save(); x.translate(cx, ly); x.scale(s, 1); x.beginPath(); x.moveTo(0, 0); x.quadraticCurveTo(12, -14, 28, -6); x.quadraticCurveTo(14, 8, 0, 0); x.fill(); x.restore(); });
  for (let i = 0; i < 5; i++) { const a = (Math.PI * 2 * i) / 5 - Math.PI / 2; x.beginPath(); x.arc(cx + Math.cos(a) * 11, base - 70 + Math.sin(a) * 11, 9, 0, Math.PI * 2); x.fillStyle = '#F4A3B6'; x.fill(); }
  x.beginPath(); x.arc(cx, base - 70, 6, 0, Math.PI * 2); x.fillStyle = '#FFD455'; x.fill();
  x.beginPath(); x.moveTo(cx - 36, base); x.quadraticCurveTo(cx - 18, base - 8, cx, base); x.quadraticCurveTo(cx + 18, base - 8, cx + 36, base); x.strokeStyle = '#FBF8F1'; x.lineWidth = 3; x.stroke();
  x.fillStyle = '#FBF8F1'; x.textAlign = 'center'; x.font = '700 22px "Gowun Batang"';
  x.fillText('책봄', cx, iy + ih - 12);
  x.textAlign = 'left';
}
function canvasPostmark(x, cx, cy, dateTxt) {
  x.save();
  x.strokeStyle = 'rgba(122,46,46,.62)'; x.fillStyle = 'rgba(122,46,46,.72)';
  x.lineWidth = 3; x.beginPath(); x.arc(cx, cy, 64, 0, Math.PI * 2); x.stroke();
  x.lineWidth = 2; x.beginPath(); x.arc(cx, cy, 52, 0, Math.PI * 2); x.stroke();
  x.textAlign = 'center'; x.font = '700 17px "Gowun Batang"'; x.fillText('책봄 우체국', cx, cy - 14);
  x.font = '18px "Gowun Dodum"'; x.fillText(dateTxt, cx, cy + 14);
  x.lineWidth = 3;
  for (let k = 0; k < 4; k++) {
    const yy = cy - 24 + k * 16;
    x.beginPath(); x.moveTo(cx + 76, yy);
    for (let i = 0; i <= 6; i++) x.quadraticCurveTo(cx + 84 + i * 22, yy + (i % 2 ? 7 : -7), cx + 94 + i * 22, yy);
    x.stroke();
  }
  x.restore();
}
// 엽서 스타일: air 항공엽서 · kr 우체국 엽서 · kraft 크라프트 엽서 · picture 그림엽서
const POST_STYLES = {
  air: { bg: '#F6F1E6', ink: '#2A2E2B', soft: '#6B6F68', gold: '#B08A4A', rule: '#E3D9C6', mark: 'rgba(122,46,46,.66)', grain: 'rgba(120,100,70,' },
  kr: { bg: '#F4EEDF', ink: '#2A2E2B', soft: '#6B6F68', gold: '#B23A2E', rule: 'rgba(178,58,46,.45)', mark: 'rgba(178,58,46,.7)', grain: 'rgba(120,100,70,' },
  kraft: { bg: '#C9A57A', ink: '#33230F', soft: '#5A4228', gold: '#7E2F22', rule: 'rgba(51,35,15,.28)', mark: 'rgba(60,35,20,.62)', grain: 'rgba(60,40,20,' },
  picture: { bg: '#FBF8F1', ink: '#2A2E2B', soft: '#6B6F68', gold: '#B08A4A', rule: '#E3D9C6', mark: 'rgba(31,77,58,.62)', grain: 'rgba(120,100,70,' },
};
function canvasTape(x, cx, cy, w, h, rot, color) {
  x.save(); x.translate(cx, cy); x.rotate(rot);
  x.fillStyle = color; x.globalAlpha = 0.78;
  x.beginPath(); x.moveTo(-w / 2, -h / 2);
  for (let i = 0; i <= 6; i++) x.lineTo(-w / 2 + (w * i) / 6, -h / 2 + (i % 2 ? 3 : 0));
  for (let i = 6; i >= 0; i--) x.lineTo(-w / 2 + (w * i) / 6, h / 2 - (i % 2 ? 3 : 0));
  x.closePath(); x.fill();
  x.globalAlpha = 0.25; x.strokeStyle = '#fff'; x.lineWidth = 2;
  for (let i = -w / 2 + 10; i < w / 2; i += 14) { x.beginPath(); x.moveTo(i, -h / 2 + 4); x.lineTo(i + 6, h / 2 - 4); x.stroke(); }
  x.restore();
}
function rubberText(x, text, px, py, font, color, rot, rnd) {
  x.save(); x.translate(px, py); x.rotate(rot);
  x.font = font; x.fillStyle = color; x.textAlign = 'center';
  const w = x.measureText(text).width;
  x.lineWidth = 4; x.strokeStyle = color;
  x.strokeRect(-w / 2 - 22, -46, w + 44, 64);
  x.fillText(text, 0, 0);
  // 잉크가 덜 묻은 자국
  x.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 70; i++) { x.fillStyle = `rgba(0,0,0,${(0.25 + rnd() * 0.4).toFixed(2)})`; x.fillRect(-w / 2 - 26 + rnd() * (w + 52), -50 + rnd() * 72, 1.5 + rnd() * 3, 1.5 + rnd() * 2); }
  x.restore();
}
async function drawPostcard({ book, quote, to, note, from }, style = 'air') {
  const W = 1500, H = 1000;
  const ST = POST_STYLES[style] || POST_STYLES.air;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  try { await Promise.all([document.fonts.load('700 50px "Gowun Batang"'), document.fonts.load('400 50px "Gowun Batang"'), document.fonts.load('30px "Gowun Dodum"'), document.fonts.load(HAND(60))]); } catch { /* 기본 글꼴 */ }
  const INK = ST.ink, SOFT = ST.soft, GOLD = ST.gold, RULE = ST.rule, RED = '#7A2E2E', PEN = style === 'kraft' ? '#1E2A44' : '#26355A';
  const d = new Date(), dateTxt = `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
  let seed = hash(book.id + 'post' + style);
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  // 종이
  x.fillStyle = ST.bg; x.fillRect(0, 0, W, H);
  for (let i = 0; i < 4200; i++) { x.fillStyle = `${ST.grain}${(rnd() * (style === 'kraft' ? 0.12 : 0.04)).toFixed(3)})`; x.fillRect(rnd() * W, rnd() * H, 2, 2); }
  if (style === 'kraft') { // 종이 섬유
    x.lineWidth = 1.2;
    for (let i = 0; i < 520; i++) { const px = rnd() * W, py = rnd() * H, a = rnd() * Math.PI, l = 6 + rnd() * 18; x.strokeStyle = `rgba(${rnd() > 0.5 ? '255,240,210' : '70,45,20'},${(0.08 + rnd() * 0.12).toFixed(2)})`; x.beginPath(); x.moveTo(px, py); x.lineTo(px + Math.cos(a) * l, py + Math.sin(a) * l); x.stroke(); }
  }
  // 테두리
  if (style === 'air') {
    const band = 14;
    for (let i = -56, k = 0; i < W + 56; i += 56, k++) {
      x.fillStyle = k % 2 ? '#2C3A55' : RED;
      [[0, 0, W, band], [0, H - band, W, band]].forEach(([bx, by, bw, bh]) => { x.save(); x.beginPath(); x.rect(bx, by, bw, bh); x.clip(); x.beginPath(); x.moveTo(i, by + bh); x.lineTo(i + 28, by + bh); x.lineTo(i + 28 + bh, by); x.lineTo(i + bh, by); x.fill(); x.restore(); });
    }
  } else if (style === 'kr') {
    x.strokeStyle = GOLD; x.lineWidth = 3; x.strokeRect(36, 36, W - 72, H - 72);
  } else if (style === 'picture') {
    x.strokeStyle = 'rgba(176,138,74,.5)'; x.lineWidth = 2; x.strokeRect(30, 30, W - 60, H - 60);
  }
  x.textBaseline = 'alphabetic';
  const LX = 70, LW = 680;

  // 머리글
  if (style === 'air') {
    x.fillStyle = GOLD; x.font = '700 26px "Gowun Batang"'; x.textAlign = 'left';
    x.fillText('P O S T  C A R D', LX, 86);
    x.font = '24px "Gowun Dodum"'; x.fillStyle = SOFT; x.fillText(quote ? '마음에 남은 문장을 보내요' : '읽은 책을 건네요', LX, 122);
  } else if (style === 'kr') {
    x.fillStyle = GOLD; x.font = '700 40px "Gowun Batang"'; x.textAlign = 'left';
    x.fillText('우  편  엽  서', LX, 104);
    x.font = '700 18px "Gowun Batang"'; x.fillText('POST CARD', LX + 4, 134);
  } else if (style === 'kraft') {
    rubberText(x, quote ? '마음에 남은 문장' : 'BOOK POST', LX + 150, 112, '700 36px "Gowun Batang"', 'rgba(126,47,34,.85)', -0.06, rnd);
  }
  // 가운데 세로선
  x.strokeStyle = RULE; x.lineWidth = style === 'kr' ? 3 : 2;
  if (style === 'kraft') x.setLineDash([10, 10]);
  x.beginPath(); x.moveTo(800, style === 'picture' ? 70 : 160); x.lineTo(800, H - 90); x.stroke();
  x.setLineDash([]);

  // ---- 왼쪽 ----
  if (style === 'picture') {
    // 그림엽서 앞면: 햇살 무늬 위에 큰 표지, 아래 리본에 제목
    const PX = 56, PY = 56, PW = 720, PH = H - 112;
    x.save(); x.beginPath(); x.rect(PX, PY, PW, PH); x.clip();
    x.fillStyle = '#1F4D3A'; x.fillRect(PX, PY, PW, PH);
    const ocx = PX + PW / 2, ocy = PY + PH * 0.44;
    for (let i = 0; i < 36; i++) {
      const a0 = (Math.PI * 2 * i) / 36, a1 = a0 + Math.PI / 36;
      x.beginPath(); x.moveTo(ocx, ocy); x.arc(ocx, ocy, 900, a0, a1); x.closePath();
      x.fillStyle = 'rgba(251,248,241,.07)'; x.fill();
    }
    x.beginPath(); x.arc(ocx, ocy, 230, 0, Math.PI * 2); x.fillStyle = 'rgba(255,212,85,.16)'; x.fill();
    x.restore();
    x.fillStyle = 'rgba(251,248,241,.85)'; x.font = '700 24px "Gowun Batang"'; x.textAlign = 'center';
    x.fillText(quote ? '마음에 남은 한 문장' : '이 책을 당신에게', ocx, PY + 62);
    if (quote) {
      x.fillStyle = '#FFD455'; x.font = '700 120px Georgia, serif'; x.fillText('“', ocx, PY + 200);
      let size = 42;
      for (; size > 28; size -= 2) { x.font = `700 ${size}px "Gowun Batang"`; if (wrapText(x, quote.text, PW - 120).length * size * 1.6 <= 430) break; }
      x.font = `700 ${size}px "Gowun Batang"`; x.fillStyle = '#FBF8F1';
      let y = PY + 270; wrapText(x, quote.text, PW - 120, Math.floor(430 / (size * 1.6))).forEach((l) => { x.fillText(l, ocx, y); y += size * 1.6; });
    } else {
      const img = await loadImg(book.cover);
      const cw = 270, ch = 392, cx0 = ocx - cw / 2, cy0 = ocy - ch / 2 - 10;
      x.save(); x.shadowColor = 'rgba(0,0,0,.4)'; x.shadowBlur = 36; x.shadowOffsetY = 16;
      rrect(x, cx0, cy0, cw, ch, 6); x.fillStyle = '#fff'; x.fill(); x.restore();
      x.save(); rrect(x, cx0, cy0, cw, ch, 6); x.clip();
      if (img) { const s = Math.max(cw / img.naturalWidth, ch / img.naturalHeight); x.drawImage(img, cx0 + (cw - img.naturalWidth * s) / 2, cy0 + (ch - img.naturalHeight * s) / 2, img.naturalWidth * s, img.naturalHeight * s); }
      else genCoverCanvas(x, book, cx0, cy0, cw, ch);
      x.restore();
    }
    // 리본 띠
    const ry = PY + PH - 150, rw = PW - 90, rx = PX + 45;
    x.fillStyle = '#7A2E2E';
    x.beginPath(); x.moveTo(rx - 30, ry + 14); x.lineTo(rx + 20, ry + 14); x.lineTo(rx + 20, ry + 84); x.lineTo(rx - 30, ry + 84); x.lineTo(rx - 10, ry + 49); x.closePath(); x.fill();
    x.beginPath(); x.moveTo(rx + rw + 30, ry + 14); x.lineTo(rx + rw - 20, ry + 14); x.lineTo(rx + rw - 20, ry + 84); x.lineTo(rx + rw + 30, ry + 84); x.lineTo(rx + rw + 10, ry + 49); x.closePath(); x.fill();
    x.fillStyle = '#A33B36'; x.fillRect(rx, ry, rw, 72);
    x.fillStyle = '#FBF8F1'; x.font = '700 36px "Gowun Batang"';
    x.fillText(wrapText(x, book.title, rw - 40, 1)[0] || '', ocx, ry + 49);
    x.font = '22px "Gowun Dodum"'; x.fillStyle = 'rgba(251,248,241,.8)';
    x.fillText(quote ? [quote.page ? `${quote.page}쪽` : '', (book.authors || []).join(', ')].filter(Boolean).join(' · ') : (book.authors || []).join(', '), ocx, ry + 118);
    x.textAlign = 'left';
  } else if (quote) {
    const qy = style === 'air' ? 300 : 320;
    x.fillStyle = GOLD; x.font = '700 150px Georgia, serif'; x.fillText('“', LX - 6, qy);
    let size = 44;
    for (; size > 28; size -= 2) { x.font = `700 ${size}px "Gowun Batang"`; if (wrapText(x, quote.text, LW).length * size * 1.65 <= 460) break; }
    x.font = `700 ${size}px "Gowun Batang"`; x.fillStyle = INK;
    const lines = wrapText(x, quote.text, LW, Math.floor(460 / (size * 1.65)));
    let y = qy + 30; lines.forEach((l) => { x.fillText(l, LX, y); y += size * 1.65; });
    x.font = '28px "Gowun Dodum"'; x.fillStyle = SOFT;
    x.fillText('— ' + (wrapText(x, [book.title, quote.page ? `${quote.page}쪽` : ''].filter(Boolean).join(' · '), LW - 40, 1)[0] || ''), LX, y + 20);
  } else {
    const img = await loadImg(book.cover);
    const cw = 210, ch = 304, cy0 = 172, rot = style === 'kraft' ? 0.03 : -0.035;
    x.save(); x.shadowColor = 'rgba(42,46,43,.25)'; x.shadowBlur = 24; x.shadowOffsetY = 10;
    x.translate(LX + cw / 2, cy0 + ch / 2); x.rotate(rot);
    rrect(x, -cw / 2, -ch / 2, cw, ch, 6); x.fillStyle = '#fff'; x.fill(); x.restore();
    x.save(); x.translate(LX + cw / 2, cy0 + ch / 2); x.rotate(rot); rrect(x, -cw / 2, -ch / 2, cw, ch, 6); x.clip();
    if (img) { const s = Math.max(cw / img.naturalWidth, ch / img.naturalHeight); x.drawImage(img, -img.naturalWidth * s / 2, -img.naturalHeight * s / 2, img.naturalWidth * s, img.naturalHeight * s); }
    else genCoverCanvas(x, book, -cw / 2, -ch / 2, cw, ch);
    x.restore();
    if (style === 'kraft') { canvasTape(x, LX + 20, cy0 + 6, 120, 34, -0.6, '#BFE2D6'); canvasTape(x, LX + cw - 14, cy0 + ch - 8, 120, 34, -0.6, '#F4C2CF'); }
    const TX = LX + cw + 40, TW = LW - cw - 40;
    let y = 224;
    x.textAlign = 'left'; x.fillStyle = INK; x.font = '700 40px "Gowun Batang"';
    wrapText(x, book.title, TW, 3).forEach((l) => { x.fillText(l, TX, y); y += 50; });
    x.font = '26px "Gowun Dodum"'; x.fillStyle = SOFT; x.fillText(wrapText(x, (book.authors || []).join(', '), TW, 1)[0] || '', TX, y); y += 44;
    if (book.rating) {
      const off = style === 'kraft' ? 'rgba(255,240,210,.5)' : '#EFE9DC', on = style === 'kraft' ? '#7E2F22' : style === 'kr' ? '#B23A2E' : GOLD;
      for (let i = 0; i < 5; i++) { const sx = TX + 18 + i * 44, v = book.rating - i; canvasStar(x, sx, y, 17, off); if (v >= 1) canvasStar(x, sx, y, 17, on); else if (v >= 0.5) { x.save(); x.beginPath(); x.rect(sx - 20, y - 20, 20, 40); x.clip(); canvasStar(x, sx, y, 17, on); x.restore(); } }
      y += 54;
    }
    if (book.oneLine) { x.font = '700 30px "Gowun Batang"'; x.fillStyle = INK; wrapText(x, `“${book.oneLine}”`, TW, 3).forEach((l) => { x.fillText(l, TX, y); y += 44; }); }
    const review = (book.review || '').trim();
    if (review) {
      let ry = 550;
      x.font = '400 27px "Gowun Batang"';
      const all = review.split(/\n+/).flatMap((p) => wrapText(x, p, LW));
      const fit = Math.floor((H - 110 - ry) / 46) + 1;
      const lines = all.slice(0, fit);
      if (all.length > fit) { let l = lines[fit - 1]; while (l && x.measureText(l + '…').width > LW) l = l.slice(0, -1); lines[fit - 1] = l + '…'; }
      x.fillStyle = style === 'kraft' ? '#33230F' : '#3A3E3B';
      lines.forEach((l) => { x.fillText(l, LX, ry); ry += 46; });
    }
  }

  // ---- 오른쪽: 받는 사람 ----
  const RX = 850, RW = W - 70 - RX;
  if (style === 'kr') { x.setLineDash([8, 6]); x.strokeStyle = GOLD; x.lineWidth = 2; x.strokeRect(W - 70 - 174, 58, 174, 208); x.setLineDash([]); }
  canvasStamp(x, W - 70 - 162, 70, 150, 184);
  if (style === 'kraft') { // 우표 고정 테이프
    canvasTape(x, W - 70 - 87, 70, 90, 28, 0.08, '#F5E6B8');
  }
  canvasPostmarkStyled(x, W - 70 - 162 - 64, 206, dateTxt, ST.mark);
  // 그림엽서: 앞면이 그림이라 별점·한 줄 평을 오른쪽에
  let ny = 340, noteMax = 3;
  if (style === 'picture' && !quote && (book.rating || book.oneLine)) {
    ny = 318;
    if (book.rating) {
      for (let i = 0; i < 5; i++) { const sx = RX + 16 + i * 40, v = book.rating - i; canvasStar(x, sx, ny - 10, 15, '#EFE9DC'); if (v >= 1) canvasStar(x, sx, ny - 10, 15, GOLD); else if (v >= 0.5) { x.save(); x.beginPath(); x.rect(sx - 18, ny - 28, 18, 36); x.clip(); canvasStar(x, sx, ny - 10, 15, GOLD); x.restore(); } }
      ny += 46;
    }
    if (book.oneLine) { x.font = '700 30px "Gowun Batang"'; x.fillStyle = INK; x.textAlign = 'left'; wrapText(x, `“${book.oneLine}”`, RW, 2).forEach((l) => { x.fillText(l, RX, ny); ny += 44; }); }
    ny += 16; noteMax = 1;
  }
  // 한마디
  if (note) {
    x.font = '400 30px "Gowun Batang"'; x.fillStyle = style === 'kraft' ? '#33230F' : '#3A3E3B'; x.textAlign = 'left';
    wrapText(x, note, RW, noteMax).forEach((l) => { x.fillText(l, RX, ny); ny += 48; });
  }
  const lineY = style === 'picture' && !quote && (book.rating || book.oneLine) ? [580, 650, 720, 790] : [530, 610, 690, 770];
  x.strokeStyle = RULE; x.lineWidth = 2;
  lineY.forEach((ly) => { x.beginPath(); x.moveTo(RX, ly + 14); x.lineTo(W - 70, ly + 14); x.stroke(); });
  x.textAlign = 'left';
  if (to) {
    x.font = '400 26px "Gowun Batang"'; x.fillStyle = GOLD; x.fillText('To.', RX, lineY[0]);
    x.font = HAND(62); x.fillStyle = PEN; x.fillText(`${to}에게`, RX + 56, lineY[0] + 4);
  }
  if (from) {
    x.textAlign = 'right';
    x.font = HAND(60); x.fillStyle = PEN; x.fillText(from, W - 70, lineY[3] + 4);
    const nw = x.measureText(from).width;
    x.font = '400 26px "Gowun Batang"'; x.fillStyle = GOLD; x.fillText('From.', W - 70 - nw - 14, lineY[3]);
    x.textAlign = 'left';
  }
  if (style === 'kr') { // 우편번호 칸
    x.strokeStyle = GOLD; x.lineWidth = 2;
    for (let i = 0; i < 5; i++) x.strokeRect(W - 70 - 5 * 46 + i * 46 + 6, 832, 40, 48);
    x.font = '20px "Gowun Dodum"'; x.fillStyle = GOLD; x.textAlign = 'right'; x.fillText('우편번호', W - 70 - 5 * 46 - 4, 864);
  }
  x.font = '22px "Gowun Dodum"'; x.fillStyle = style === 'kraft' ? 'rgba(51,35,15,.7)' : 'rgba(107,111,104,.8)'; x.textAlign = style === 'kr' ? 'left' : 'right';
  x.fillText('책봄에서 보내는 엽서', style === 'kr' ? RX : W - 70, H - 46 - (style === 'kr' ? 14 : 0));
  x.textAlign = 'left';
  return c;
}
function canvasPostmarkStyled(x, cx, cy, dateTxt, color) {
  x.save();
  x.strokeStyle = color; x.fillStyle = color;
  x.lineWidth = 3; x.beginPath(); x.arc(cx, cy, 64, 0, Math.PI * 2); x.stroke();
  x.lineWidth = 2; x.beginPath(); x.arc(cx, cy, 52, 0, Math.PI * 2); x.stroke();
  x.textAlign = 'center'; x.font = '700 17px "Gowun Batang"'; x.fillText('책봄 우체국', cx, cy - 14);
  x.font = '18px "Gowun Dodum"'; x.fillText(dateTxt, cx, cy + 14);
  x.lineWidth = 3;
  for (let k = 0; k < 4; k++) {
    const yy = cy - 24 + k * 16;
    x.beginPath(); x.moveTo(cx + 76, yy);
    for (let i = 0; i <= 6; i++) x.quadraticCurveTo(cx + 84 + i * 22, yy + (i % 2 ? 7 : -7), cx + 94 + i * 22, yy);
    x.stroke();
  }
  x.restore();
}

/* ---------- 편지 카드: 책과 함께 건네는 마음 ---------- */
function canvasSeal(x, cx, cy, r) {
  x.save();
  x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.fillStyle = '#1F4D3A'; x.fill();
  x.beginPath(); x.arc(cx, cy, r - 7, 0, Math.PI * 2); x.strokeStyle = 'rgba(251,248,241,.55)'; x.lineWidth = 2; x.stroke();
  x.translate(cx, cy);
  for (let i = 0; i < 5; i++) {
    x.save(); x.rotate((Math.PI * 2 * i) / 5); x.beginPath();
    x.ellipse(0, -r * 0.28, r * 0.16, r * 0.22, 0, 0, Math.PI * 2); x.fillStyle = '#FBF8F1'; x.fill(); x.restore();
  }
  x.beginPath(); x.arc(0, 0, r * 0.11, 0, Math.PI * 2); x.fillStyle = '#D9B46A'; x.fill();
  x.restore();
}
async function drawLetter({ book, quote, to, note, from }) {
  const W = 1080, M = 104, IN = W - M * 2;
  const c = document.createElement('canvas'); c.width = W; c.height = 1350;
  const x = c.getContext('2d');
  try { await Promise.all([document.fonts.load('700 50px "Gowun Batang"'), document.fonts.load('400 50px "Gowun Batang"'), document.fonts.load('30px "Gowun Dodum"'), document.fonts.load(HAND(60))]); } catch { /* 기본 글꼴 */ }
  const INK = '#2A2E2B', SOFT = '#6B6F68', GOLD = '#B08A4A', RULE = '#E9E1D1', PAPER = '#FBF8F1', PEN = '#26355A';
  const img = quote ? null : await loadImg(book.cover);
  const appIcon = await loadOne('icons/icon-512.png', false);
  const d = new Date();
  const dateTxt = `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
  const review = quote ? '' : (book.review || '').trim();
  const MAXH = 1920;

  // From 앞의 책봄 아이콘 (둥근 네모, 살짝 그림자)
  const drawAppIcon = (cx, cy) => {
    const s = 76, r = 18;
    if (!appIcon) { canvasSeal(x, cx, cy, 38); return; }
    x.save(); x.shadowColor = 'rgba(42,46,43,.22)'; x.shadowBlur = 10; x.shadowOffsetY = 3;
    rrect(x, cx - s / 2, cy - s / 2, s, s, r); x.fillStyle = '#fff'; x.fill(); x.restore();
    x.save(); rrect(x, cx - s / 2, cy - s / 2, s, s, r); x.clip(); x.drawImage(appIcon, cx - s / 2, cy - s / 2, s, s); x.restore();
  };
  // 한 번은 높이만 재고(draw=false), 한 번은 실제로 그려요
  const run = (draw, H) => {
    const T = (s, px, py, font, color, align = 'left') => { if (!draw) return; x.font = font; x.fillStyle = color; x.textAlign = align; x.fillText(s, px, py); };
    let y = 168;
    // 머리: To. 받는 사람 + 날짜
    x.font = '700 46px "Gowun Batang"';
    if (to) { T('To.', M, y, '400 30px "Gowun Batang"', GOLD); T(`${to}에게`, M + 62, y + 4, HAND(66), PEN); }
    else T('책 한 권을 건네며', M, y, '700 42px "Gowun Batang"', INK);
    T(dateTxt, W - M, y, '26px "Gowun Dodum"', SOFT, 'right');
    if (note) {
      x.font = '400 34px "Gowun Batang"';
      const ls = wrapText(x, note, IN, 3);
      y += 30;
      ls.forEach((l) => { y += 52; T(l, M, y, '400 34px "Gowun Batang"', '#4A4F4A'); });
    }
    y += 44;
    if (draw) { x.strokeStyle = RULE; x.lineWidth = 2; x.beginPath(); x.moveTo(M, y); x.lineTo(W - M, y); x.stroke(); }
    y += 64;

    if (quote) {
      // 문장 카드
      T('“', W / 2, y + 96, '700 170px Georgia, serif', GOLD, 'center');
      y += 150;
      let size = 50;
      for (; size > 32; size -= 2) { x.font = `700 ${size}px "Gowun Batang"`; if (wrapText(x, quote.text, IN - 40).length <= 9) break; }
      x.font = `700 ${size}px "Gowun Batang"`;
      const lines = wrapText(x, quote.text, IN - 40, 10);
      lines.forEach((l) => { T(l, W / 2, y, `700 ${size}px "Gowun Batang"`, INK, 'center'); y += size * 1.65; });
      y += 24;
      const src = [book.title, quote.page ? `${quote.page}쪽` : ''].filter(Boolean).join(' · ');
      x.font = '30px "Gowun Dodum"';
      T('— ' + (wrapText(x, src, IN, 1)[0] || ''), W / 2, y, '30px "Gowun Dodum"', SOFT, 'center');
      y += 40;
    } else {
      // 표지 + 책갈피 리본
      const cw = 232, ch = 336, cx0 = W / 2 - cw / 2, cy0 = y;
      if (draw) {
        x.save(); x.shadowColor = 'rgba(42,46,43,.22)'; x.shadowBlur = 34; x.shadowOffsetY = 16;
        rrect(x, cx0, cy0, cw, ch, 8); x.fillStyle = '#fff'; x.fill(); x.restore();
        x.save(); rrect(x, cx0, cy0, cw, ch, 8); x.clip();
        if (img) { const s = Math.max(cw / img.naturalWidth, ch / img.naturalHeight); x.drawImage(img, cx0 + (cw - img.naturalWidth * s) / 2, cy0 + (ch - img.naturalHeight * s) / 2, img.naturalWidth * s, img.naturalHeight * s); }
        else genCoverCanvas(x, book, cx0, cy0, cw, ch);
        x.restore();
        const rx = cx0 + cw - 40, rw = 22, rb = cy0 + ch + 30;
        x.beginPath(); x.moveTo(rx, cy0 - 6); x.lineTo(rx + rw, cy0 - 6); x.lineTo(rx + rw, rb); x.lineTo(rx + rw / 2, rb - 14); x.lineTo(rx, rb); x.closePath();
        x.fillStyle = '#1F4D3A'; x.fill();
      }
      y = cy0 + ch + 100;
      x.font = '700 52px "Gowun Batang"';
      wrapText(x, book.title, IN, 2).forEach((l) => { T(l, W / 2, y, '700 52px "Gowun Batang"', INK, 'center'); y += 62; });
      x.font = '30px "Gowun Dodum"';
      T(wrapText(x, (book.authors || []).join(', '), IN, 1)[0] || '', W / 2, y - 6, '30px "Gowun Dodum"', SOFT, 'center');
      y += 50;
      if (book.rating) {
        if (draw) for (let i = 0; i < 5; i++) {
          const sx = W / 2 - 2 * 60 + i * 60, v = book.rating - i;
          canvasStar(x, sx, y, 22, '#EFE9DC');
          if (v >= 1) canvasStar(x, sx, y, 22, GOLD);
          else if (v >= 0.5) { x.save(); x.beginPath(); x.rect(sx - 26, y - 26, 26, 52); x.clip(); canvasStar(x, sx, y, 22, GOLD); x.restore(); }
        }
        y += 82;
      } else y += 24;
      if (book.oneLine) {
        x.font = '700 40px "Gowun Batang"';
        wrapText(x, `“${book.oneLine}”`, IN - 40, 3).forEach((l) => { T(l, W / 2, y, '700 40px "Gowun Batang"', INK, 'center'); y += 58; });
        y += 10;
      }
      if (review) {
        y += 18;
        x.font = '400 31px "Gowun Batang"';
        const all = review.split(/\n+/).flatMap((p) => wrapText(x, p, IN));
        const LH = 58;
        const room = Math.floor((MAXH - 300 - y) / LH);
        let lines = all.slice(0, Math.max(1, room));
        if (all.length > lines.length) { let l = lines[lines.length - 1]; while (l && x.measureText(l + '…').width > IN) l = l.slice(0, -1); lines[lines.length - 1] = l + '…'; }
        lines.forEach((l) => {
          if (draw) { x.strokeStyle = RULE; x.lineWidth = 1.5; x.beginPath(); x.moveTo(M, y + 16); x.lineTo(W - M, y + 16); x.stroke(); }
          T(l, M, y, '400 31px "Gowun Batang"', '#3A3E3B');
          y += LH;
        });
      }
    }
    // 끝: From. 보내는 사람 + 봉인 도장
    y += 56;
    const fy = Math.max(y + 40, (H || 0) - 190);
    if (from) {
      x.font = HAND(64);
      const nameW = x.measureText(from).width;
      T(from, W - M, fy + 4, HAND(64), PEN, 'right');
      T('From.', W - M - nameW - 16, fy, '400 30px "Gowun Batang"', GOLD, 'right');
      x.font = '400 30px "Gowun Batang"';
      const fromW = x.measureText('From.').width;
      if (draw) drawAppIcon(W - M - nameW - 16 - fromW - 56, fy - 14);
    } else if (draw) drawAppIcon(W - M - 38, fy - 14);
    return fy + 150;
  };

  const need = run(false, 0);
  const H = Math.min(MAXH, Math.max(1350, Math.ceil(need)));
  c.height = H;
  // 종이 바탕
  x.fillStyle = PAPER; x.fillRect(0, 0, W, H);
  let seed = hash(book.id + 'letter');
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 3200; i++) { x.fillStyle = `rgba(120,100,70,${(rnd() * 0.035).toFixed(3)})`; x.fillRect(rnd() * W, rnd() * H, 2, 2); }
  x.strokeStyle = 'rgba(176,138,74,.55)'; x.lineWidth = 2; x.strokeRect(44, 44, W - 88, H - 88);
  x.textBaseline = 'alphabetic';
  run(true, H);
  // 아래 작은 서명
  x.font = '700 24px "Gowun Batang"'; x.fillStyle = 'rgba(176,138,74,.9)'; x.textAlign = 'center';
  x.fillText(quote ? '책봄에서 보내는 문장' : '책봄에서 보내는 서평', W / 2, H - 76);
  return c;
}

/* =========================================================
   백업
   ========================================================= */
async function exportBackup() {
  const data = { app: 'chaekbom', version: 1, exportedAt: new Date().toISOString(), books: S.books, quotes: S.quotes, settings: S.settings };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const name = `책봄-백업-${today()}.json`;
  const file = new File([blob], name, { type: 'application/json' });
  let ok = false;
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: '책봄 백업' }); ok = true; } catch (e) { if (e.name === 'AbortError') return; }
  }
  if (!ok) downloadBlob(blob, name);
  S.settings.lastBackupAt = Date.now();
  S.settings.booksAtBackup = S.books.length;
  await saveSettings();
  toast('백업 파일을 만들었어요 💾 iCloud Drive에 보관해 두세요');
  render();
}
async function importBackup(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { toast('백업 파일을 읽지 못했어요'); return; }
  if (!data || data.app !== 'chaekbom' || !Array.isArray(data.books)) { toast('책봄 백업 파일이 아니에요'); return; }
  const qn = (data.quotes || []).length;
  if (!confirm(`책 ${data.books.length}권, 문장 ${qn}개가 담긴 백업이에요.\n불러오면 지금 기록은 백업 내용으로 바뀌어요. 계속할까요?`)) return;
  try {
    await DB.clear('books'); await DB.clear('quotes');
    for (const b of data.books) await DB.put('books', b);
    for (const q of data.quotes || []) await DB.put('quotes', q);
    S.settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}), lastBackupAt: Date.now(), booksAtBackup: data.books.length };
    await saveSettings();
    await loadAll();
    applyTheme();
    toast('백업을 불러왔어요 🌸');
    location.hash = '#/home'; render();
  } catch (e) { dbErr(e); }
}

/* =========================================================
   이벤트
   ========================================================= */
const ACTS = {
  closeSheet,
  openAdd,
  openScan,
  manualIsbn,
  manualAdd: () => openBookForm({ title: $('#addQ')?.value.trim() || '' }),
  pickResult: (el) => {
    const r = S.lastResults?.[+el.dataset.i];
    if (!r) return;
    const have = S.books.find((b) => r.isbn && b.isbn === r.isbn);
    if (have) { closeSheet(); toast('이미 책장에 있는 책이에요 📚'); location.hash = '#/book/' + have.id; return; }
    openBookForm(r);
  },
  pickCover: () => $('#fileCover').click(),
  clearCover: () => { S.form.cover = ''; $('#formCover').innerHTML = coverHTML({ title: $('#bf-title').value }); },
  formStatus: (el) => { S.form.status = el.dataset.st; $$('#formStatus button').forEach((b) => b.classList.toggle('on', b === el)); },
  editBook: (el) => openBookForm({}, el.dataset.id),
  deleteBook: async (el) => {
    const b = getBook(el.dataset.id);
    if (!b || !confirm(`"${b.title}"을(를) 책장에서 뺄까요?\n서평과 문장도 함께 지워져요.`)) return;
    const qs = S.quotes.filter((q) => q.bookId === b.id);
    S.books = S.books.filter((x) => x.id !== b.id);
    S.quotes = S.quotes.filter((q) => q.bookId !== b.id);
    try { await DB.del('books', b.id); for (const q of qs) await DB.del('quotes', q.id); } catch (e) { dbErr(e); }
    toast('책장에서 뺐어요');
    location.hash = '#/shelf';
  },
  setStatus: async (el) => {
    const b = getBook(route().id);
    if (!b || b.status === el.dataset.st) return;
    const finished = applyStatus(b, el.dataset.st);
    await saveBook(b);
    const ask = finished && b.gift && !b.gift.thanked;
    if (finished && !ask) toast('완독을 축하해요! 🌸 별점과 한 줄 평을 남겨 볼까요?', 3200);
    render();
    if (ask) setTimeout(() => askThanks(b), 500);
  },
  rate: async (el) => {
    const b = getBook(route().id);
    if (!b) return;
    const v = +el.dataset.v;
    b.rating = b.rating === v ? 0 : v;
    await saveBook(b);
    $('#rateBox').innerHTML = `${starsHTML(b.rating, true)}<div class="small muted" style="margin-top:2px">${b.rating ? `${b.rating}점` : '별을 눌러 평가해 주세요 (반 별도 돼요)'}</div>`;
    flashSaved();
  },
  openProgress: (el) => openProgress(el.dataset.id),
  addPages: (el) => { const i = $('#pg-cur'); i.value = (+i.value || 0) + +el.dataset.n; },
  finishBook: async (el) => {
    const b = getBook(el.dataset.id);
    if (!b) return;
    const total = +$('#pg-total')?.value || +b.pages || 0;
    b.pages = total;
    applyStatus(b, 'done');
    await saveBook(b);
    closeSheet();
    toast('완독을 축하해요! 🌸', 3000);
    location.hash = '#/book/' + b.id; render();
  },
  openQuote: (el) => openQuote({ bookId: el?.dataset.book || (route().view === 'book' ? route().id : null), quoteId: el?.dataset.quote }),
  deleteQuote: async (el) => {
    const id = el.dataset.quote;
    if (!confirm('이 문장을 지울까요?')) return;
    S.quotes = S.quotes.filter((q) => q.id !== id);
    try { await DB.del('quotes', id); } catch (e) { dbErr(e); }
    render();
  },
  nextQuote: () => { S.quoteShift++; render(); },
  openCard: (el) => openCard({ bookId: el.dataset.book, quoteId: el.dataset.quote }),
  cardTheme: (el) => {
    S.card.theme = el.dataset.t;
    $$('#themeChips .chip').forEach((c) => c.classList.toggle('on', c === el));
    const lf = $('#letterFields'); if (lf) lf.hidden = !CARD_THEMES[el.dataset.t]?.letter;
    $('#cardPreview').innerHTML = '<div class="loading">카드를 그리고 있어요…</div>';
    drawCurrentCard();
  },
  shareCard,
  openQBook,
  makeQBook,
  shareQBook,
  qbYear: (el) => { S.qb.year = +el.dataset.y; $$('[data-act="qbYear"]').forEach((c) => c.classList.toggle('on', c === el)); $('#qbCount').innerHTML = qbCountText(S.qb.year); $('#qbDone').hidden = true; },
  kakaoCard,
  acceptGift,
  openThanks: (el) => openThanks(el.dataset.id),
  thanksKakao,
  thanksShare,
  shelfGiftOpen: (el) => { location.hash = '#/book/' + el.dataset.id; },
  shelfStatus: (el) => { S.shelf.status = el.dataset.st; render(); },
  shelfFilter: (el) => { S.shelf = { ...S.shelf, status: el.dataset.st, q: '', genre: '', tag: '' }; },
  shelfView: async (el) => { S.settings.shelfView = el.dataset.v; await saveSettings(); render(); },
  goBack: () => { if (history.length > 1) history.back(); else location.hash = '#/shelf'; },
  year: (el) => { S.statsYear = Math.min(new Date().getFullYear(), S.statsYear + +el.dataset.d); render(); },
  openGoal: () => {
    const y = route().view === 'stats' ? S.statsYear : new Date().getFullYear();
    openSheet(`${sheetHead(`${y}년 독서 목표`)}
      <form data-form="goal" data-y="${y}"><div class="center">${sproutSVG(3).replace('class="sprout"', 'class="sprout" style="width:150px"')}</div>
      <div class="field"><label for="goalIn">올해 몇 권을 읽어 볼까요?</label><input class="inp" id="goalIn" type="number" inputmode="numeric" min="0" max="999" value="${S.settings.goals[y] || ''}" placeholder="예) 24" style="font-size:24px;text-align:center"></div>
      <div class="btn-row" style="margin-bottom:12px">${[12, 24, 36, 52].map((n) => `<button type="button" class="btn sm ghost" data-act="goalPreset" data-n="${n}">${n}권</button>`).join('')}</div>
      <button class="btn block" type="submit">목표 심기</button></form>`);
  },
  goalPreset: (el) => { $('#goalIn').value = el.dataset.n; },
  setTheme: async (el) => { S.settings.theme = el.dataset.t; await saveSettings(); applyTheme(); render(); toast(el.dataset.t === 'store' ? '깔끔한 서점으로 바꿨어요' : '봄 들판으로 바꿨어요 🌱'); },
  shareApp: async () => {
    const url = appUrl();
    if (kakaoReady) {
      try {
        const link = { mobileWebUrl: url, webUrl: url };
        Kakao.Share.sendDefault({
          objectType: 'feed',
          content: {
            title: '책봄 — 나만의 책장',
            description: '책을 읽고, 서평을 남기고, 읽은 책을 가꾸는 나만의 책장',
            imageUrl: new URL('og-image-v2.png', url).href, imageWidth: 1200, imageHeight: 630,
            link,
          },
          buttons: [{ title: '책봄 열기', link }],
        });
        return;
      } catch (e) { console.warn(e); }
    }
    const data = { title: '책봄', text: '책을 읽고 서평을 남기는 나만의 책장, 책봄이에요.', url };
    if (navigator.share) {
      try { await navigator.share(data); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    await copyText(url) ? toast('링크를 복사했어요. 카톡 대화창에 붙여 넣어 주세요.', 3000) : toast(url, 4000);
  },
  copyLink: async () => { const url = appUrl(); (await copyText(url)) ? toast('링크를 복사했어요') : toast(url, 4000); },
  dismissInstall: async () => { S.settings.installDismissed = true; await saveSettings(); render(); },
  snoozeBackup: async () => { S.settings.backupSnoozeUntil = Date.now() + 3 * 864e5; await saveSettings(); render(); },
  exportBackup,
  importBackup: () => $('#fileBackup').click(),
  delGenre: async (el) => { S.settings.genres.splice(+el.dataset.i, 1); await saveSettings(); render(); },
  resetAll: async () => {
    if (!confirm('모든 책과 서평, 문장을 지울까요?\n되돌릴 수 없어요. 먼저 백업하는 것을 권해요.')) return;
    if (!confirm('정말 모두 지울까요?')) return;
    await DB.clear('books'); await DB.clear('quotes');
    S.books = []; S.quotes = [];
    toast('모두 지웠어요');
    location.hash = '#/home'; render();
  },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const fn = ACTS[el.dataset.act];
  if (!fn) return;
  if (el.tagName !== 'A') e.preventDefault();
  fn(el, e);
});

document.addEventListener('submit', async (e) => {
  const f = e.target.closest('[data-form]');
  if (!f) return;
  e.preventDefault();
  const kind = f.dataset.form;
  if (kind === 'search') { $('#addQ').blur(); doSearch($('#addQ').value); }
  if (kind === 'isbn') { const v = $('#isbnIn').value.replace(/[^0-9Xx]/g, ''); if (v.length >= 10) onIsbn(v); else toast('13자리 번호를 확인해 주세요'); }
  if (kind === 'book') submitBookForm();
  if (kind === 'progress') submitProgress(f.dataset.id);
  if (kind === 'quote') submitQuote(f.dataset.quote);
  if (kind === 'goal') {
    S.settings.goals[f.dataset.y] = clamp(+$('#goalIn').value || 0, 0, 999);
    await saveSettings(); closeSheet(); toast('목표를 심었어요 🌱'); render();
  }
  if (kind === 'addGenre') {
    const v = $('#newGenre').value.trim();
    if (v && !S.settings.genres.includes(v)) { S.settings.genres.push(v); await saveSettings(); render(); }
  }
});

const saveBookField = debounce(async (id, field, value) => {
  const b = getBook(id);
  if (!b) return;
  b[field] = field === 'tags' ? parseTags(value) : value;
  await saveBook(b);
  flashSaved();
}, 450);

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.dataset.thx && S.thx) {
    S.thx[t.dataset.thx] = t.value.trim();
    if (t.dataset.thx === 'from') { S.settings.cardFrom = t.value.trim(); saveSettingsSoon(); }
    redrawThanksSoon();
    return;
  }
  if (t.dataset.letter && S.card) {
    S.card[t.dataset.letter] = t.value.trim();
    if (t.dataset.letter === 'from') { S.settings.cardFrom = t.value.trim(); saveSettingsSoon(); }
    redrawCardSoon();
    return;
  }
  if (t.id === 'shelfQ') { S.shelf.q = t.value; renderShelfList(); }
  else if (t.id === 'quoteQ') { S.quoteQ = t.value; renderQuoteList(); }
  else if (t.dataset.bf && (t.tagName === 'TEXTAREA' || t.type === 'text' || !t.type)) {
    if (t.dataset.bf !== 'tags') saveBookField(route().id, t.dataset.bf, t.value);
  }
});
document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.dataset.bf) {
    const b = getBook(route().id);
    if (!b) return;
    b[t.dataset.bf] = t.dataset.bf === 'tags' ? parseTags(t.value) : t.value;
    await saveBook(b);
    flashSaved();
    if (['tags', 'genre'].includes(t.dataset.bf)) {
      const box = $('.detail-hero .tags');
      if (box) box.innerHTML = `${b.genre ? `<span class="tag genre">${esc(b.genre)}</span>` : ''}${(b.tags || []).map((x) => `<span class="tag">#${esc(x)}</span>`).join('')}`;
    }
    return;
  }
  if (t.dataset.shelf) { S.shelf[t.dataset.shelf] = t.value; renderShelfList(); return; }
  if (t.dataset.set) { S.settings[t.dataset.set] = t.value.trim(); await saveSettings(); toast('저장했어요'); return; }
  if (t.dataset.goal) { S.settings.goals[t.dataset.goal] = clamp(+t.value || 0, 0, 999); await saveSettings(); toast('목표를 저장했어요 🌱'); return; }
  if (t.id === 'fileCover' && t.files[0]) {
    try {
      S.form.cover = await resizeImage(t.files[0], 420);
      $('#formCover').innerHTML = coverHTML({ title: $('#bf-title')?.value, cover: S.form.cover });
    } catch { toast('사진을 불러오지 못했어요'); }
    t.value = '';
  }
  if (t.id === 'fileBackup' && t.files[0]) { await importBackup(t.files[0]); t.value = ''; }
  if (t.id === 'fileBarcode' && t.files[0]) { const f = t.files[0]; t.value = ''; handleBarcodePhoto(f); }

});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#sheetWrap').hidden) closeSheet(); });
window.addEventListener('hashchange', () => { if (!$('#sheetWrap').hidden) closeSheet(); render(); });

const appUrl = () => new URL('./', location.href).href.replace(/#.*$/, '');
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch {
    try {
      const a = document.createElement('textarea'); a.value = t; a.setAttribute('readonly', ''); a.style.position = 'fixed'; a.style.opacity = '0';
      document.body.appendChild(a); a.select(); const ok = document.execCommand('copy'); a.remove(); return ok;
    } catch { return false; }
  }
}
function applyTheme() {
  const t = S.settings.theme === 'spring' ? 'spring' : 'store';
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('cb-theme', t); } catch { /* 무시 */ }
  const m = document.querySelector('meta[name=theme-color]');
  if (m) m.content = t === 'store' ? '#FFFFFF' : '#FFF8EC';
}

/* =========================================================
   시작
   ========================================================= */
// 카톡 안의 브라우저로 열렸으면 Safari(기본 브라우저)로 다시 열어요: 책장이 거기에 남고 홈 화면에 추가할 수 있어요
if (/KAKAOTALK/i.test(navigator.userAgent) && !sessionStorage.getItem('cb-ext')) {
  try { sessionStorage.setItem('cb-ext', '1'); } catch { /* 무시 */ }
  location.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(location.href);
}
(async function init() {
  $$('.tabbar [data-icon]').forEach((s) => { s.innerHTML = ICON[s.dataset.icon]; });
  try {
    await DB.open();
    await loadAll();
    applyTheme();
    if ('kakaoKey' in S.settings) { delete S.settings.kakaoKey; saveSettings(); } // 예전 개인 키 정리
    setTimeout(saveRemoteCovers, 3000);
  } catch (e) {
    console.error(e);
    $('#main').innerHTML = `<div class="card empty">${springSVG()}<p>저장 공간을 열 수 없어요.<br>개인정보 보호 브라우징을 끄고 다시 열어 주세요.</p></div>`;
    return;
  }
  render();
  const gift = readGift();
  if (gift) { clearGiftParam(); openGift(gift); }
  const thx = readParam('thanks');
  if (thx) { clearGiftParam(); receiveThanks(thx); }
  try { navigator.storage?.persist?.(); } catch { /* 무시 */ }
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
