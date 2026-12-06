/* 책봄 문장집 PDF 만들기 — 글자가 그대로 들어가는 진짜 PDF (Letter 1/2, 5.5×8.5in)
   pdf-lib(vendor/pdf-lib.min.js) + 직접 만든 TrueType 서브셋 */
(function () {
  'use strict';
  const L = () => window.PDFLib;

  /* ---------- TrueType 읽기 ---------- */
  function parseTTF(buf, psName) {
    const dv = new DataView(buf);
    const u16 = (o) => dv.getUint16(o), i16 = (o) => dv.getInt16(o), u32 = (o) => dv.getUint32(o);
    const T = {};
    const n = u16(4);
    for (let i = 0; i < n; i++) {
      const p = 12 + i * 16;
      const tag = String.fromCharCode(dv.getUint8(p), dv.getUint8(p + 1), dv.getUint8(p + 2), dv.getUint8(p + 3));
      T[tag] = { off: u32(p + 8), len: u32(p + 12) };
    }
    const h = T.head.off;
    const upm = u16(h + 18);
    const bbox = [i16(h + 36), i16(h + 38), i16(h + 40), i16(h + 42)];
    const locFmt = i16(h + 50);
    const hh = T.hhea.off;
    const ascent = i16(hh + 4), descent = i16(hh + 6), numHM = u16(hh + 34);
    const numGlyphs = u16(T.maxp.off + 4);
    let capHeight = Math.round(ascent * 0.7);
    if (T['OS/2'] && u16(T['OS/2'].off) >= 2) capHeight = i16(T['OS/2'].off + 88) || capHeight;
    const hm = T.hmtx.off;
    const adv = (g) => u16(hm + 4 * Math.min(g, numHM - 1));
    const lo = T.loca.off;
    const loca = (g) => (locFmt ? u32(lo + 4 * g) : u16(lo + 2 * g) * 2);

    // cmap: (3,10) 형식 12 우선, 없으면 (3,1) 형식 4
    let lookup = () => 0;
    const cm = T.cmap.off;
    const nSub = u16(cm + 2);
    let f4 = null, f12 = null;
    for (let i = 0; i < nSub; i++) {
      const pid = u16(cm + 4 + i * 8), eid = u16(cm + 6 + i * 8), off = cm + u32(cm + 8 + i * 8);
      const fmt = u16(off);
      if (fmt === 12 && pid === 3 && eid === 10) f12 = off;
      if (fmt === 4 && ((pid === 3 && eid === 1) || pid === 0)) f4 = f4 || off;
    }
    if (f12 != null) {
      const ng = u32(f12 + 12);
      lookup = (cp) => {
        let a = 0, b = ng - 1;
        while (a <= b) {
          const m = (a + b) >> 1, p = f12 + 16 + m * 12;
          const s = u32(p), e = u32(p + 4);
          if (cp < s) b = m - 1; else if (cp > e) a = m + 1; else return u32(p + 8) + (cp - s);
        }
        return 0;
      };
    } else if (f4 != null) {
      const segX2 = u16(f4 + 6), ends = f4 + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
      const seg = segX2 / 2;
      lookup = (cp) => {
        if (cp > 0xFFFF) return 0;
        let a = 0, b = seg - 1;
        while (a <= b) {
          const m = (a + b) >> 1;
          const e = u16(ends + m * 2), s = u16(starts + m * 2);
          if (cp > e) a = m + 1; else if (cp < s) b = m - 1;
          else {
            const ro = u16(ranges + m * 2), d = i16(deltas + m * 2);
            if (!ro) return (cp + d) & 0xFFFF;
            const gi = u16(ranges + m * 2 + ro + (cp - s) * 2);
            return gi ? (gi + d) & 0xFFFF : 0;
          }
        }
        return 0;
      };
    }
    const cache = new Map();
    const gid = (cp) => { let g = cache.get(cp); if (g === undefined) { g = lookup(cp); cache.set(cp, g); } return g; };
    return { buf, dv, T, upm, bbox, ascent, descent, capHeight, numGlyphs, adv, loca, gid, psName, used: new Map([[0, 0]]) };
  }

  /* ---------- 서브셋: 쓰지 않는 글리프는 비우고 번호는 그대로 ---------- */
  function subsetTTF(F) {
    const { dv, T } = F;
    const keep = new Set(F.used.keys());
    const glyf = T.glyf.off;
    const stack = [...keep];
    while (stack.length) {
      const g = stack.pop();
      const s = F.loca(g), e = F.loca(g + 1);
      if (e - s < 10 || dv.getInt16(glyf + s) >= 0) continue;
      let p = glyf + s + 10, flags;
      do {
        flags = dv.getUint16(p); const c = dv.getUint16(p + 2);
        if (!keep.has(c)) { keep.add(c); stack.push(c); }
        p += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
      } while (flags & 0x20);
    }
    const src = new Uint8Array(F.buf);
    const parts = []; const loca = new Uint32Array(F.numGlyphs + 1); let off = 0;
    for (let g = 0; g < F.numGlyphs; g++) {
      loca[g] = off;
      if (keep.has(g)) {
        const s = F.loca(g), e = F.loca(g + 1);
        if (e > s) { const len = (e - s + 3) & ~3; const b = new Uint8Array(len); b.set(src.subarray(glyf + s, glyf + e)); parts.push(b); off += len; }
      }
    }
    loca[F.numGlyphs] = off;
    const glyfBuf = new Uint8Array(off); let q = 0; for (const b of parts) { glyfBuf.set(b, q); q += b.length; }
    const locaBuf = new Uint8Array((F.numGlyphs + 1) * 4); const ldv = new DataView(locaBuf.buffer);
    for (let i = 0; i <= F.numGlyphs; i++) ldv.setUint32(i * 4, loca[i]);
    const copy = (tag) => src.slice(T[tag].off, T[tag].off + T[tag].len);
    const head = copy('head'); const hdv = new DataView(head.buffer);
    hdv.setUint32(8, 0); hdv.setInt16(50, 1);
    const tables = { head, hhea: copy('hhea'), maxp: copy('maxp'), hmtx: copy('hmtx'), loca: locaBuf, glyf: glyfBuf };
    for (const t of ['cvt ', 'fpgm', 'prep']) if (T[t]) tables[t] = copy(t);
    const tags = Object.keys(tables).sort();
    const nT = tags.length;
    let total = 12 + 16 * nT; for (const t of tags) total += (tables[t].length + 3) & ~3;
    const out = new Uint8Array(total); const o = new DataView(out.buffer);
    o.setUint32(0, 0x00010000); o.setUint16(4, nT);
    let es = 0; while ((1 << (es + 1)) <= nT) es++;
    o.setUint16(6, 16 << es); o.setUint16(8, es); o.setUint16(10, nT * 16 - (16 << es));
    let pos = 12 + 16 * nT;
    tags.forEach((t, i) => {
      const d = tables[t]; const p = 12 + i * 16;
      for (let k = 0; k < 4; k++) o.setUint8(p + k, t.charCodeAt(k));
      out.set(d, pos);
      let sum = 0; const padded = (d.length + 3) & ~3;
      for (let k = 0; k < padded; k += 4) sum = (sum + o.getUint32(pos + k)) >>> 0;
      o.setUint32(p + 4, sum); o.setUint32(p + 8, pos); o.setUint32(p + 12, d.length);
      pos += padded;
    });
    return out;
  }

  /* ---------- 글자 → 글리프 ---------- */
  const SKIP = (cp) => cp === 0xFE0F || cp === 0xFE0E || cp === 0x200D || (cp >= 0x1F000 && cp <= 0x1FAFF) || (cp >= 0x2600 && cp <= 0x27BF);
  function glyphs(F, str) {
    const out = [];
    for (const ch of str) {
      const cp = ch.codePointAt(0);
      if (cp < 32 && cp !== 9) continue;
      let g = F.gid(cp === 9 ? 32 : cp);
      if (!g && SKIP(cp)) continue;
      out.push(g);
      if (!F.used.has(g)) F.used.set(g, cp);
    }
    return out;
  }
  const widthOf = (F, str, size, cs = 0) => {
    let w = 0, n = 0;
    for (const ch of str) { const cp = ch.codePointAt(0); const g = F.gid(cp); if (!g && SKIP(cp)) continue; w += F.adv(g); n++; }
    return (w * size) / F.upm + cs * n;
  };

  /* ---------- 줄 나누기 (단어 단위, 너무 길면 글자 단위) ---------- */
  function wrap(F, text, size, maxW) {
    const lines = [];
    for (const para of String(text).replace(/\r/g, '').split('\n')) {
      const words = para.split(/ +/).filter(Boolean);
      if (!words.length) { lines.push(''); continue; }
      let cur = '';
      for (let w of words) {
        const tryS = cur ? cur + ' ' + w : w;
        if (widthOf(F, tryS, size) <= maxW) { cur = tryS; continue; }
        if (cur) { lines.push(cur); cur = ''; }
        while (widthOf(F, w, size) > maxW) {
          let k = 1; const chars = [...w];
          while (k < chars.length && widthOf(F, chars.slice(0, k + 1).join(''), size) <= maxW) k++;
          lines.push(chars.slice(0, k).join('')); w = chars.slice(k).join('');
        }
        cur = w;
      }
      lines.push(cur);
    }
    return lines;
  }

  const hex = (c) => { const n = parseInt(c.slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };
  const C = { ink: '#2B2B28', soft: '#7A776E', green: '#1F4D3A', gold: '#B08A4A', line: '#E6E1D6', note: '#5B5850', date: '#A9A497', dots: '#B9B3A6', leaf1: '#6F9A6A', leaf2: '#8DB386', petal: '#E9A8B8' };

  async function fetchFont(url, onProgress, label) {
    const res = await fetch(url);
    if (!res.ok) throw new Error('글꼴을 내려받지 못했어요 (' + res.status + ')');
    return res.arrayBuffer();
  }

  /* ---------- 문장집 만들기 ---------- */
  async function makeQuoteBook(opt, onProgress = () => {}) {
    const { PDFDocument, PDFName, PDFHexString, PDFString, rgb, degrees,
      pushGraphicsState, popGraphicsState, beginText, endText, setFontAndSize, showText, moveText, setCharacterSpacing, setFillingRgbColor } = L();
    const base = opt.fontBase || 'fonts/';
    onProgress('글꼴을 준비하고 있어요…');
    const [rb, bb, hb] = await Promise.all([
      fetchFont(base + 'GowunBatang-Regular.ttf'), fetchFont(base + 'GowunBatang-Bold.ttf'), fetchFont(base + 'NanumPenScript-Regular.ttf'),
    ]);
    const FR = parseTTF(rb, 'GowunBatang-Regular'), FB = parseTTF(bb, 'GowunBatang-Bold'), FH = parseTTF(hb, 'NanumPenScript-Regular');
    const FONTS = [['FR', FR], ['FB', FB], ['FH', FH]];
    onProgress('쪽을 짜고 있어요…');

    const doc = await PDFDocument.create();
    doc.setTitle(opt.title); doc.setAuthor(opt.name || ''); doc.setCreator('책봄'); doc.setProducer('책봄');
    const fontRefs = new Map(FONTS.map(([k]) => [k, doc.context.nextRef()]));
    const fname = (F) => FONTS.find((x) => x[1] === F)[0];

    const W = 396, H = 612, IN = 56.16, OUT = 43.2, TOP = 61.2, BOT = 61.2;
    const TW = W - IN - OUT;
    const pages = [];
    const newPage = () => {
      const p = doc.addPage([W, H]);
      for (const [k] of FONTS) p.node.setFontDictionary(PDFName.of(k), fontRefs.get(k));
      pages.push(p); return p;
    };
    const no = (p) => pages.indexOf(p) + 1;
    const odd = (p) => no(p) % 2 === 1;
    const left = (p) => (odd(p) ? IN : OUT);

    // y는 위에서부터 잰 '글자 바닥선' 위치
    function text(p, str, x, yTop, F, size, color = C.ink, cs = 0) {
      const g = glyphs(F, str);
      if (!g.length) return;
      const [r, gg, b] = hex(color);
      p.pushOperators(pushGraphicsState(), setFillingRgbColor(r, gg, b), beginText(), setFontAndSize(fname(F), size),
        setCharacterSpacing(cs), moveText(x, H - yTop), showText(PDFHexString.of(g.map((n) => n.toString(16).padStart(4, '0')).join(''))), endText(), popGraphicsState());
    }
    const centerText = (p, str, yTop, F, size, color, cs = 0) => { const w = widthOf(F, str, size, cs) - cs; text(p, str, (W - w) / 2, yTop, F, size, color, cs); };
    const runsWidth = (runs) => runs.reduce((s, r) => s + widthOf(r[1], r[0], r[2]), 0);
    function centerRuns(p, runs, yTop) { let x = (W - runsWidth(runs)) / 2; for (const [s, F, size, color] of runs) { text(p, s, x, yTop, F, size, color); x += widthOf(F, s, size); } }
    const line = (p, x1, y1, x2, y2, color, t = 0.5, dash) => p.drawLine({ start: { x: x1, y: H - y1 }, end: { x: x2, y: H - y2 }, thickness: t, color: rgb(...hex(color)), dashArray: dash, lineCap: dash ? 1 : 0 });

    function mark(p, cx, yTop, s = 1) {
      const x = cx - 27 * s;
      const o = { x, y: H - yTop, scale: s };
      p.drawSvgPath('M27 40 C27 30 27 22 27 14', { ...o, borderColor: rgb(...hex(C.green)), borderWidth: 1.6 });
      p.drawSvgPath('M27 30 C19 30 15 25 14 20 C21 20 26 24 27 30Z', { ...o, color: rgb(...hex(C.leaf1)) });
      p.drawSvgPath('M27 25 C34 25 38 20 39 15 C32 15 28 19 27 25Z', { ...o, color: rgb(...hex(C.leaf2)) });
      for (const r of [0, 72, 144, 216, 288]) {
        const a = (r * Math.PI) / 180;
        p.drawEllipse({ x: x + (27 + 5 * Math.sin(a)) * s, y: H - yTop - (11 - 5 * Math.cos(a)) * s, xScale: 3.2 * s, yScale: 5 * s, rotate: degrees(-r), color: rgb(...hex(C.petal)) });
      }
      p.drawCircle({ x: x + 27 * s, y: H - yTop - 11 * s, size: 2.4 * s, color: rgb(...hex(C.gold)) });
      p.drawSvgPath('M6 44 C15 40 22 41 27 46 C32 41 39 40 48 44 L48 58 C39 54 32 55 27 60 C22 55 15 54 6 58Z', { ...o, borderColor: rgb(...hex(C.green)), borderWidth: 1.4 });
      p.drawSvgPath('M27 46 V60', { ...o, borderColor: rgb(...hex(C.green)), borderWidth: 1.2 });
    }

    const fmt = (t) => { const d = new Date(t); return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`; };
    const quotes = [...opt.quotes].sort((a, b) => a.createdAt - b.createdAt);
    const year = opt.year;

    /* 1. 표지 */
    const cover = newPage();
    cover.drawRectangle({ x: 28.8, y: 28.8, width: W - 57.6, height: H - 57.6, borderColor: rgb(...hex(C.gold)), borderWidth: 0.6 });
    cover.drawRectangle({ x: 32.8, y: 32.8, width: W - 65.6, height: H - 65.6, borderColor: rgb(...hex(C.gold)), borderWidth: 0.3 });
    centerText(cover, String(year), 120, FR, 10, C.gold, 5);
    let ts = 30; while (ts > 16 && widthOf(FB, opt.title, ts, ts * 0.06) > W - 110) ts -= 1;
    centerText(cover, opt.title, 155 + ts * 0.9, FB, ts, C.green, ts * 0.06);
    line(cover, W / 2 - 18, 216, W / 2 + 18, 216, C.gold, 0.6);
    centerText(cover, opt.sub || '한 해 동안 마음에 머문 문장들', 244, FR, 9.5, C.soft);
    mark(cover, W / 2, 330, 1.05);
    if (opt.name) centerText(cover, opt.name, 492, FH, 28, C.ink);
    centerText(cover, '책봄', 544, FR, 7, C.soft, 2.1);

    /* 2. 차례 (쪽 번호는 나중에) */
    const toc = newPage();

    /* 3. 문장 쪽 */
    const AV_TOP = TOP, AV_BOT = H - BOT;
    let page = null, y = 0;
    const startPage = () => {
      page = newPage(); y = AV_TOP;
      const rx = odd(page) ? W - OUT - widthOf(FR, opt.title, 7.5, 0.6) + 0.6 : OUT;
      text(page, opt.title, rx, 38, FR, 7.5, C.soft, 0.6);
      const n = String(no(page)); const nw = widthOf(FR, n, 8);
      text(page, n, odd(page) ? W - OUT - nw : OUT, H - 32, FR, 8, C.soft);
    };
    const monthPages = {}; let lastMonth = null;
    const QS = 11.5, QL = QS * 1.85, SS = 8.5, SL = 13.6, NS = 16, NL = 21, DS = 7;
    for (const q of quotes) {
      const d = new Date(q.createdAt); const m = d.getMonth() + 1;
      const rows = [];
      const newMonth = m !== lastMonth;
      if (newMonth) rows.push({ h: 31, month: m, draw: (p, x, yy) => {
        const s = `${year} · ${m}월`; text(p, s, x, yy + 8, FR, 9, C.gold, 3.15);
        const w = widthOf(FR, s, 9, 3.15); line(p, x + w + 5, yy + 5, x + TW, yy + 5, C.line, 0.4);
      } });
      rows.push({ h: 12, draw: (p, x, yy) => text(p, '“', x, yy + 15, FR, 22, C.gold) });
      for (const ln of wrap(FR, q.text, QS, TW)) rows.push({ h: QL, draw: (p, x, yy) => text(p, ln, x, yy + (QL - QS) / 2 + QS * 0.86, FR, QS, C.ink) });
      // 출처
      const b = q.book || {};
      const tail = ` · ${(b.authors || []).join(', ')}${q.page ? `, ${q.page}쪽` : ''}`.replace(/ · $/, '');
      const srcRuns = [['— ', FR, SS, C.soft], [b.title || '', FB, SS, C.green], [tail, FR, SS, C.soft]];
      if (runsWidth(srcRuns) <= TW) rows.push({ h: SL + 6, draw: (p, x, yy) => { let xx = x; for (const [s, F, sz, c] of srcRuns) { text(p, s, xx, yy + 6 + SL * 0.8, F, sz, c); xx += widthOf(F, s, sz); } } });
      else for (const [i, ln] of wrap(FR, '— ' + (b.title || '') + tail, SS, TW).entries()) rows.push({ h: SL + (i ? 0 : 6), draw: (p, x, yy) => text(p, ln, x, yy + (i ? 0 : 6) + SL * 0.8, FR, SS, C.soft) });
      // 나의 생각
      if (q.note && q.note.trim()) {
        const nl = wrap(FH, q.note.trim(), NS, TW - 10);
        nl.forEach((ln, i) => rows.push({ h: NL + (i ? 0 : 7), draw: (p, x, yy) => {
          const top = yy + (i ? 0 : 7);
          line(p, x + 0.6, top + 2, x + 0.6, top + NL - 2, C.line, 1.2);
          text(p, ln, x + 10, top + NL * 0.74, FH, NS, C.note);
        } }));
      }
      rows.push({ h: 14, draw: (p, x, yy) => text(p, `${fmt(q.createdAt)} 모음`, x, yy + 11, FR, DS, C.date, 0.35) });
      const total = rows.reduce((s, r) => s + r.h, 0);
      const gap = 30;
      if (!page) startPage();
      else if (y + gap + total > AV_BOT) { if (total <= AV_BOT - AV_TOP || y > AV_TOP + 120) startPage(); else y += gap; }
      else y += gap;
      for (const r of rows) {
        if (y + r.h > AV_BOT) startPage();
        if (r.month && monthPages[r.month] == null) monthPages[r.month] = { page: no(page), n: 0 };
        r.draw(page, left(page), y); y += r.h;
      }
      lastMonth = m; monthPages[m].n++;
      onProgress(`쪽을 짜고 있어요… ${quotes.indexOf(q) + 1}/${quotes.length}`);
    }

    /* 차례 채우기 */
    {
      const x = left(toc); let yy = AV_TOP;
      text(toc, '차례', x, yy + 14, FB, 15, C.green, 4.5); yy += 14 + 32;
      for (const m of Object.keys(monthPages).map(Number).sort((a, b) => a - b)) {
        const mp = monthPages[m];
        const lab = `${m}월`, cnt = `${mp.n}개`, pg = String(mp.page);
        text(toc, lab, x, yy, FR, 10.5, C.ink);
        const lw = widthOf(FR, lab, 10.5); text(toc, cnt, x + lw + 6, yy, FR, 8.5, C.soft);
        const cw = widthOf(FR, cnt, 8.5); const pw = widthOf(FR, pg, 9.5);
        line(toc, x + lw + 6 + cw + 6, yy - 2, x + TW - pw - 6, yy - 2, C.dots, 0.7, [0.1, 2.2]);
        text(toc, pg, x + TW - pw, yy, FR, 9.5, C.soft);
        yy += 26;
      }
    }

    /* 마지막 쪽 */
    {
      const p = newPage();
      const nBooks = new Set(quotes.map((q) => q.bookId)).size;
      const H_ALL = 15 + 22 + 26 * 3 + 26 + 34 + 30 + 20 + 30 + 66 + 38 + 7;
      let yy = (H - H_ALL) / 2;
      centerText(p, '마치며', yy + 14, FB, 15, C.green, 4.5); yy += 15 + 22;
      centerText(p, `${year}년,`, yy + 18, FR, 13, C.ink); yy += 26;
      centerRuns(p, [[`${nBooks}권`, FB, 13, C.green], ['의 책에서', FR, 13, C.ink]], yy + 18); yy += 26;
      centerRuns(p, [[`${quotes.length}개`, FB, 13, C.green], ['의 문장을 모았어요.', FR, 13, C.ink]], yy + 18); yy += 26 + 26;
      centerText(p, `첫 문장 ${fmt(quotes[0].createdAt)}`, yy + 8, FR, 8.5, C.soft); yy += 17;
      centerText(p, `마지막 문장 ${fmt(quotes[quotes.length - 1].createdAt)}`, yy + 8, FR, 8.5, C.soft); yy += 17 + 30;
      centerText(p, opt.closing || '내년에도 좋은 문장과 만나기를', yy + 17, FH, 22, C.ink); yy += 20 + 30;
      mark(p, W / 2, yy, 1); yy += 66 + 38;
      centerText(p, '책봄으로 엮음', yy, FR, 7, C.soft, 2.1);
    }

    /* 글꼴 넣기 */
    onProgress('글꼴을 넣고 있어요…');
    const ctx = doc.context;
    for (const [k, F] of FONTS) {
      const ttf = subsetTTF(F);
      const ff = ctx.flateStream(ttf, { Length1: ttf.length });
      const ffRef = ctx.register(ff);
      const sc = 1000 / F.upm;
      const tag = 'CB' + k.padEnd(4, 'X').slice(0, 4).toUpperCase();
      const name = `${tag.slice(0, 6)}+${F.psName}`;
      const desc = ctx.register(ctx.obj({
        Type: 'FontDescriptor', FontName: name, Flags: 4,
        FontBBox: F.bbox.map((v) => Math.round(v * sc)), ItalicAngle: 0,
        Ascent: Math.round(F.ascent * sc), Descent: Math.round(F.descent * sc), CapHeight: Math.round(F.capHeight * sc), StemV: 80, FontFile2: ffRef,
      }));
      const gids = [...F.used.keys()].sort((a, b) => a - b);
      const Wa = [];
      for (const g of gids) Wa.push(g, [Math.round(F.adv(g) * sc)]);
      const cid = ctx.register(ctx.obj({
        Type: 'Font', Subtype: 'CIDFontType2', BaseFont: name,
        CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
        FontDescriptor: desc, W: Wa, CIDToGIDMap: 'Identity',
      }));
      const u16hex = (cp) => { const s = String.fromCodePoint(cp); let h = ''; for (let i = 0; i < s.length; i++) h += s.charCodeAt(i).toString(16).padStart(4, '0'); return h.toUpperCase(); };
      const pairs = gids.filter((g) => F.used.get(g)).map((g) => `<${g.toString(16).padStart(4, '0').toUpperCase()}> <${u16hex(F.used.get(g))}>`);
      let cmap = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n';
      for (let i = 0; i < pairs.length; i += 100) { const ch = pairs.slice(i, i + 100); cmap += `${ch.length} beginbfchar\n${ch.join('\n')}\nendbfchar\n`; }
      cmap += 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend';
      const tu = ctx.register(ctx.flateStream(cmap));
      ctx.assign(fontRefs.get(k), ctx.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: name, Encoding: 'Identity-H', DescendantFonts: [cid], ToUnicode: tu }));
    }
    onProgress('PDF로 묶고 있어요…');
    const bytes = await doc.save({ useObjectStreams: true });
    return { bytes, pages: pages.length };
  }

  window.makeQuoteBook = makeQuoteBook;
})();
