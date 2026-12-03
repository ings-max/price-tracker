// 다나와 + 에누리 이중 수집 통합기
// 사용법: node scripts/price-compare.mjs "무선청소기" [--pages 2] [--json] [--save]
import fs from 'node:fs';
import path from 'node:path';

// Windows 콘솔 한글 출력 보정
try { process.stdout.write(''); } catch {}
if (process.platform === 'win32') {
  try {
    const { execSync } = await import('node:child_process');
    execSync('chcp 65001', { stdio: 'ignore' });
  } catch {}
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const HEADERS = { 'User-Agent': UA, 'Accept-Language': 'ko-KR,ko;q=0.9' };

// 통신사 요금제 상품 = 서로 다른 상품인데 이름이 비슷해 오탐 유발 → 매칭 제외
const TELECOM_RE = /(SKT|KT|LG ?U\+|유플러스|통신사|기기변경|번호이동|요금제|공시지원|선택약정|약정)/i;
const isTelecomPlan = (n) => TELECOM_RE.test(n);

// ---------- 공통: RSC 스트림 복원 ----------
function buildStream(html) {
  const segs = [];
  let from = 0;
  const TOKEN = 'self.__next_f.push([1,';
  while (true) {
    const i = html.indexOf(TOKEN, from);
    if (i < 0) break;
    let p = i + TOKEN.length;
    if (html[p] !== '"') { from = p; continue; }
    p++;
    let s = '';
    while (p < html.length) {
      const c = html[p];
      if (c === '\\') { s += c + html[p + 1]; p += 2; continue; }
      if (c === '"') break;
      s += c; p++;
    }
    try { segs.push(JSON.parse('"' + s + '"')); } catch { segs.push(s); }
    from = p;
  }
  return segs.join('');
}

// marker 뒤 첫 번째 { 로 시작하는 완전한 객체 추출
function extractObject(s, marker) {
  const mi = s.indexOf(marker);
  if (mi < 0) return null;
  const start = s.indexOf('{', mi);
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let p = start; p < s.length; p++) {
    const c = s[p];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') { depth--; if (depth === 0) return s.slice(start, p + 1); }
  }
  return null;
}

const strip = (x) => (x || '').replace(/<[^>]*>/g, '').replace(/&lt;[^&]*?&gt;/g, '').replace(/\s+/g, ' ').trim();

// ---------- 다나와 ----------
async function fetchDanawa(keyword, pages = 1) {
  const all = [];
  for (let pg = 1; pg <= pages; pg++) {
    const url = `https://search.danawa.com/dsearch.php?query=${encodeURIComponent(keyword)}&limit=40&sort=saveDESC&page=${pg}`;
    const res = await fetch(url, { headers: HEADERS });
    if (!res.ok) { console.error(`[다나와] HTTP ${res.status} p${pg}`); continue; }
    const s = buildStream(await res.text());
    const mi = s.indexOf('"products":[');
    if (mi < 0) continue;
    let p = mi + '"products":['.length;
    while (s[p] === '{') {
      let depth = 0, inStr = false, esc = false;
      const start = p;
      for (; p < s.length; p++) {
        const c = s[p];
        if (inStr) {
          if (esc) esc = false;
          else if (c === '\\') esc = true;
          else if (c === '"') inStr = false;
          continue;
        }
        if (c === '"') inStr = true;
        else if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) { p++; break; } }
      }
      try {
        const o = JSON.parse(s.slice(start, p));
        all.push({
          src: 'danawa',
          code: String(o.productSeq),
          name: strip(o.productName),
          price: o.minPrice ?? o.totalPrice ?? 0,
          postIncluded: o.totalPrice ?? 0,
          malls: o.shopCount ?? 0,
          maker: o.makerName || '',
          cond: o.isAdultProduct ? '성인' : '일반구매',
          category: (o.categoryNameList || []).join(' > '),
          image: o.imageUrl || '',
          url: `https://prod.danawa.com/info/?pcode=${o.productSeq}`,
        });
      } catch { break; }
      while (s[p] === ',' || s[p] === ' ') p++;
    }
    if (s.indexOf('"products":[') < 0) break;
  }
  return all;
}

// ---------- 에누리 ----------
async function fetchEnuri(keyword, pages = 1) {
  const all = [];
  for (let pg = 1; pg <= pages; pg++) {
    const url = `https://www.enuri.com/search.jsp?keyword=${encodeURIComponent(keyword)}&page=${pg}`;
    const res = await fetch(url, { headers: HEADERS });
    if (!res.ok) { console.error(`[에누리] HTTP ${res.status} p${pg}`); continue; }
    const s = buildStream(await res.text());
    const raw = extractObject(s, '"initProductList":');
    if (!raw) continue;
    let data;
    try { data = JSON.parse(raw); } catch { continue; }
    for (const it of data.items || []) {
      if ((it.type || 'model') !== 'model') continue; // 카탈로그/모델만
      all.push({
        src: 'enuri',
        code: String(it.logIds?.modelNo || it.id),
        name: strip(it.name),
        price: it.priceInfo?.price ?? 0,
        malls: it.mallCount ?? it.mallCnt ?? 0,
        maker: '',
        cond: it.condiName || '',
        category: '',
        image: it.thumbnail?.imageUrl || '',
        url: `https://www.enuri.com${it.link}`,
      });
    }
  }
  return all;
}

// ---------- 정규화 / 매칭 ----------
// 브랜드 동의어 통일 + 노이즈 제거
const BRAND_MAP = [
  [/^LG전자|^엘지|^LG\b/g, 'LG'],
  [/^삼성전자|^삼성/g, '삼성'],
  [/^다이슨/g, '다이슨'],
  [/^샤오미|^미지아|^미홀/g, '샤오미'],
  [/^차이슨/g, '차이슨'],
  [/^신일전자|^신일/g, '신일'],
  [/^한경희생활과학|^한경희/g, '한경희'],
];

// ---------- 쿠팡 (CDP 실브라우저 경유, Akamai 403 우회) ----------
const CDP_URL = (() => {
  const i = process.argv.indexOf('--cdp');
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')
    ? process.argv[i + 1]
    : 'http://127.0.0.1:18799';
})();

async function fetchCoupang(keyword, pages = 1) {
  let puppeteer;
  try {
    puppeteer = (await import('puppeteer-core')).default;
  } catch {
    console.error('[쿠팡] puppeteer-core 미설치 → 건너뜀');
    return [];
  }
  let browser;
  try {
    browser = await puppeteer.connect({ browserURL: CDP_URL, defaultViewport: null });
  } catch {
    console.error(`[쿠팡] CDP 연결 실패(${CDP_URL}) → 건너뜀`);
    return [];
  }
  const all = [];
  const seen = new Set();
  const page = await browser.newPage();
  try {
    await page.setUserAgent(UA);
    await page.setExtraHTTPHeaders({ 'Accept-Language': 'ko-KR,ko;q=0.9' });
    for (let pg = 1; pg <= pages; pg++) {
      const url = `https://www.coupang.com/np/search?q=${encodeURIComponent(keyword)}&channel=user&page=${pg}`;
      await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 }).catch(() => {});
      await new Promise((r) => setTimeout(r, 3500));
      for (let s = 0; s < 2; s++) {
        await page.evaluate(() => window.scrollBy(0, 1800)).catch(() => {});
        await new Promise((r) => setTimeout(r, 1200));
      }
      const rows = await page.evaluate(() => {
        const num = (s) => Number(String(s || '').replace(/[^\d]/g, '')) || 0;
        const out = [];
        const cards = document.querySelectorAll(
          'li.ProductUnit_productUnit__Qd6sv, li[class*="ProductUnit_productUnit"]'
        );
        for (const c of cards) {
          const a = c.querySelector('a[href*="/vp/products/"]');
          if (!a) continue;
          const href = a.getAttribute('href') || '';
          const pidM = href.match(/\/vp\/products\/(\d+)/);
          const viM = href.match(/vendorItemId=(\d+)/);
          const nameEl = c.querySelector('[class*="ProductUnit_productName"], .name');
          const imgEl = c.querySelector('figure img, img[src*="thumbnail"]');
          const delEl = c.querySelector('del');
          const cands = [...c.querySelectorAll('[class*="PriceArea"] span, [class*="PriceArea"] div')]
            .map((e) => e.textContent.trim())
            .filter((t) => /^[\d,]+\s*원$/.test(t))
            .map(num)
            .filter((n) => n > 0);
          const original = num(delEl?.textContent);
          const price = cands.filter((n) => !original || n < original).pop() || cands[0] || 0;
          const txt = c.innerText || '';
          const discM = txt.match(/(\d{1,2})%/);
          const unit = [...c.querySelectorAll('div')]
            .map((e) => e.textContent.trim())
            .find((t) => /^\([\d,]+\s*원\/\d+/.test(t)) || '';
          const ratingM = txt.match(/\(([\d,]+)\)/);
          const arrivalM = txt.match(/(내일|모레|오늘)[^\n]{0,20}도착/);
          out.push({
            productId: pidM ? pidM[1] : '',
            vendorItemId: viM ? viM[1] : '',
            name: (nameEl?.textContent || imgEl?.alt || '').trim().replace(/\s+/g, ' '),
            price,
            originalPrice: original,
            discountRate: discM ? +discM[1] : 0,
            unitPrice: unit,
            rating: ratingM ? +ratingM[1].replace(/,/g, '') : 0,
            arrival: arrivalM ? arrivalM[0] : '',
            isAd: /광고/.test(txt),
            isRocket: /로켓배송|판매자로켓/.test(txt),
            image: (imgEl?.getAttribute('src') || '').replace(/\?.*$/, ''),
            url: 'https://www.coupang.com' + href.split('&q=')[0],
          });
        }
        return out;
      });
      for (const r of rows) {
        const key = r.productId + '|' + r.vendorItemId;
        if (!r.name || !r.price || seen.has(key)) continue;
        seen.add(key);
        all.push({
          src: 'coupang',
          code: r.productId,
          name: strip(r.name),
          price: r.price,
          originalPrice: r.originalPrice,
          discountRate: r.discountRate,
          unitPrice: r.unitPrice,
          rating: r.rating,
          arrival: r.arrival,
          isAd: r.isAd,
          isRocket: r.isRocket,
          malls: 1,
          maker: '',
          cond: r.isRocket ? '로켓배송' : '',
          category: '',
          image: r.image,
          url: r.url,
        });
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
  } finally {
    await page.close().catch(() => {});
    await browser.disconnect().catch(() => {});
  }
  return all;
}
function normName(n) {
  let s = (n || '')
    .replace(/\(주\)|㈜|주식회사/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[·・]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (const [re, rep] of BRAND_MAP) s = s.replace(re, rep);
  return s;
}
// 매칭 키: 영숫자만, 소문자. 모델코드가 핵심
function matchKey(n) {
  return normName(n)
    .toUpperCase()
    .replace(/[^0-9A-Zㄱ-ㅎ가-힣]/g, '')
    .replace(/^(LG|삼성|다이슨|샤오미)/, '');
}
// 모델코드 추출 (예: A720WA, VS28D950AIA, V8)
function modelCodes(n) {
  const s = (n || '').toUpperCase();
  const out = [];
  for (const m of s.matchAll(/[A-Z]{1,4}\d{2,5}[A-Z0-9]{0,6}/g)) {
    if (m[0].length >= 4) out.push(m[0]);
  }
  return out;
}

// 토큰 자카드 유사도 (보조)
function tokens(s) {
  return new Set((normName(s).toLowerCase().match(/[a-z0-9가-힣]{2,}/g) || []));
}
function jaccard(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

function matchPairs(danawa, enuri) {
  const pairs = [];
  const usedE = new Set();
  for (const d of danawa) {
    if (!d.price) continue;
    const dcodes = modelCodes(d.name);
    let best = null, bestScore = 0, bestHow = '';
    for (let i = 0; i < enuri.length; i++) {
      if (usedE.has(i)) continue;
      const e = enuri[i];
      if (!e.price) continue;
      const ecodes = modelCodes(e.name);
      // 1) 모델코드 일치
      const shared = dcodes.filter((c) => ecodes.includes(c));
      if (shared.length) {
        // 통신사 요금제 상품은 조건이 달라 신뢰 불가 → 유사도 높을 때만
        if (isTelecomPlan(d.name) !== isTelecomPlan(e.name)) continue;
        const score = 0.9 + Math.min(shared[0].length, 12) / 100;
        if (score > bestScore) { best = i; bestScore = score; bestHow = `코드:${shared[0]}`; }
        continue;
      }
      // 2) 정규화 이름 완전 일치
      if (matchKey(d.name) === matchKey(e.name) && matchKey(d.name).length > 5) {
        if (isTelecomPlan(d.name) !== isTelecomPlan(e.name)) continue;
        if (0.85 > bestScore) { best = i; bestScore = 0.85; bestHow = '이름일치'; }
        continue;
      }
      // 3) 토큰 유사도
      const j = jaccard(d.name, e.name);
      // 요금제 상품은 완전일치급(0.9+)이 아니면 매칭 금지
      const need = (isTelecomPlan(d.name) || isTelecomPlan(e.name)) ? 0.92 : 0.72;
      if (j >= need && j > bestScore) { best = i; bestScore = j; bestHow = `유사도:${(j * 100).toFixed(0)}%`; }
    }
    if (best !== null && bestScore >= 0.72) {
      usedE.add(best);
      const e = enuri[best];
      const diff = e.price - d.price;
      const pct = (diff / Math.max(d.price, 1)) * 100;
      pairs.push({
        name: d.name,
        danawa: d,
        enuri: e,
        diff,
        pct: +pct.toFixed(2),
        how: bestHow,
        score: +bestScore.toFixed(2),
      });
    }
  }
  return pairs;
}

// 다나와 상품 ↔ 다른 소스(에누리/쿠팡) 매칭 — 단일 상대 소스용
function matchSource(danawa, pool) {
  const pairs = [];
  const used = new Set();
  for (const d of danawa) {
    if (!d.price) continue;
    const dcodes = modelCodes(d.name);
    let best = null, bestScore = 0, bestHow = '';
    for (let i = 0; i < pool.length; i++) {
      if (used.has(i)) continue;
      const p = pool[i];
      if (!p.price) continue;
      if (isTelecomPlan(d.name) !== isTelecomPlan(p.name)) continue;
      const pcodes = modelCodes(p.name);
      const shared = dcodes.filter((c) => pcodes.includes(c));
      if (shared.length) {
        const score = 0.9 + Math.min(shared[0].length, 12) / 100;
        if (score > bestScore) { best = i; bestScore = score; bestHow = `코드:${shared[0]}`; }
        continue;
      }
      if (matchKey(d.name) === matchKey(p.name) && matchKey(d.name).length > 5) {
        if (0.85 > bestScore) { best = i; bestScore = 0.85; bestHow = '이름일치'; }
        continue;
      }
      const j = jaccard(d.name, p.name);
      const need = (isTelecomPlan(d.name) || isTelecomPlan(p.name)) ? 0.92 : 0.72;
      if (j >= need && j > bestScore) { best = i; bestScore = j; bestHow = `유사도:${(j * 100).toFixed(0)}%`; }
    }
    if (best !== null && bestScore >= 0.72) {
      used.add(best);
      pairs.push({ d, p: pool[best], how: bestHow, score: +bestScore.toFixed(2) });
    }
  }
  return pairs;
}

// ---------- 메인 ----------
const args = process.argv.slice(2);
const keyword = args.find((a) => !a.startsWith('--'));
if (!keyword) { console.error('사용법: node scripts/price-compare.mjs "검색어" [--pages 2] [--json] [--save]'); process.exit(1); }
const pagesArg = args.includes('--pages') ? +args[args.indexOf('--pages') + 1] : 1;
const asJson = args.includes('--json');
const doSave = args.includes('--save');

const noCoupang = args.includes('--no-coupang');
const t0 = Date.now();
const [danawa, enuri, coupang] = await Promise.all([
  fetchDanawa(keyword, pagesArg).catch((e) => { console.error('다나와 실패:', e.message); return []; }),
  fetchEnuri(keyword, pagesArg).catch((e) => { console.error('에누리 실패:', e.message); return []; }),
  noCoupang
    ? Promise.resolve([])
    : fetchCoupang(keyword, pagesArg).catch((e) => { console.error('쿠팡 실패:', e.message); return []; }),
]);

const dePairs = matchPairs(danawa, enuri);
const dcPairs = matchSource(danawa, coupang);
const dcMap = new Map(dcPairs.map((x) => [x.d.code, x]));

// 다나와 기준 통합 행 (에누리/쿠팡 중 최소 하나 매칭된 것)
const daCodes = new Set([...dePairs.map((p) => p.danawa.code), ...dcPairs.map((x) => x.d.code)]);
const rows = [];
for (const d of danawa) {
  if (!d.price || !daCodes.has(d.code)) continue;
  const de = dePairs.find((p) => p.danawa.code === d.code);
  const dc = dcMap.get(d.code);
  const offers = [{ src: '다나와', price: d.price, url: d.url }];
  if (de) offers.push({ src: '에누리', price: de.enuri.price, url: de.enuri.url });
  if (dc) offers.push({ src: '쿠팡', price: dc.p.price, url: dc.p.url });
  const prices = offers.map((o) => o.price);
  const min = Math.min(...prices), max = Math.max(...prices);
  rows.push({
    name: d.name,
    image: d.image,
    sources: offers,
    matched: offers.length,
    min, max,
    spread: max - min,
    spreadPct: +(((max - min) / Math.max(min, 1)) * 100).toFixed(2),
    cheapest: offers.find((o) => o.price === min).src,
    danawa: { price: d.price, url: d.url },
    enuri: de ? { price: de.enuri.price, url: de.enuri.url, how: de.how } : null,
    coupang: dc ? { price: dc.p.price, url: dc.p.url, how: dc.how, isRocket: dc.p.isRocket, isAd: dc.p.isAd } : null,
  });
}
rows.sort((a, b) => b.matched - a.matched || b.spreadPct - a.spreadPct);

const result = {
  keyword,
  collectedAt: new Date().toISOString(),
  counts: {
    danawa: danawa.length,
    enuri: enuri.length,
    coupang: coupang.length,
    matchedDanawaEnuri: dePairs.length,
    matchedDanawaCoupang: dcPairs.length,
    threeWay: rows.filter((r) => r.matched === 3).length,
    twoWay: rows.filter((r) => r.matched === 2).length,
  },
  rows,
};

if (asJson) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`\n🔍 "${keyword}" 3사 가격비교 — 다나와 · 에누리 · 쿠팡 (${Date.now() - t0}ms)`);
  console.log(
    `수집: 다나와 ${danawa.length} / 에누리 ${enuri.length} / 쿠팡 ${coupang.length}` +
      ` → 3사매칭 ${result.counts.threeWay} · 2사매칭 ${result.counts.twoWay}\n`
  );
  console.log('가격차 큰 순\n');
  for (const r of rows.slice(0, 20)) {
    const tag = r.matched === 3 ? '🔥3사' : '2사';
    console.log(`${tag} ${r.name.slice(0, 44)}`);
    for (const o of r.sources) {
      const mark = o.price === r.min ? '★' : ' ';
      console.log(`   ${mark}${o.src.padEnd(4)} ${o.price.toLocaleString().padStart(10)}원`);
    }
    console.log(`      → 최저 ${r.cheapest} (차이 ${r.spread.toLocaleString()}원 / ${r.spreadPct}%)\n`);
  }
  if (rows.length > 20) console.log(`... 외 ${rows.length - 20}건`);
}

if (doSave) {
  const dir = '04_에이전트_생성문서';
  fs.mkdirSync(dir, { recursive: true });
  const fp = path.join(dir, `가격비교_${keyword.replace(/[\\/:*?"<>|]/g, '_')}_${new Date().toISOString().slice(0, 10)}.json`);
  fs.writeFileSync(fp, JSON.stringify(result, null, 2), 'utf8');
  console.error('저장:', fp);
}
