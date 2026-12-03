#!/usr/bin/env node
/**
 * modetour-price.mjs — 모두투어 다목적지 × 날짜범위 요금 조회
 *
 * 방식: CDP로 실제 브라우저에 붙어 검색결과 페이지의 ld+json(ItemList)을 파싱.
 *       (게이트웨이 타임아웃 우회, 봇 차단 없음)
 *
 * 사용:
 *   node scripts/modetour-price.mjs --dest all --from 2027-02-01 --to 2027-02-28
 *   node scripts/modetour-price.mjs --dest danang --from 2027-02-05 --to 2027-02-05
 *   node scripts/modetour-price.mjs --dest all --month 2027-02 --save
 *
 * 옵션:
 *   --dest   danang|nhatrang|bangkok|phuquoc|hanoi|all   (기본 all)
 *   --from   YYYY-MM-DD  (출발일 범위 시작)
 *   --to     YYYY-MM-DD  (출발일 범위 끝)
 *   --month  YYYY-MM      (해당 월 전체; --from/--to 생략 시 사용)
 *   --json   JSON만 출력
 *   --save   04_에이전트_생성문서 에 MD 저장(UTF-8 BOM)
 *   --delay  목적지 간 대기 ms (기본 4000)
 *
 * 요구: openclaw browser 실행 중 + puppeteer-core 설치
 */

import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, '04_에이전트_생성문서');
const CDP = process.env.CDP_URL || 'http://127.0.0.1:18799';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const DESTS = {
  danang:   { ko: '다낭',   akn: '129' },
  nhatrang: { ko: '나트랑', akn: '129' },
  bangkok:  { ko: '방콕',   akn: '129' },
  phuquoc:  { ko: '푸꾸옥', akn: '129' },
  hanoi:    { ko: '하노이', akn: '129' },
};

function parseArgs(argv) {
  const o = { dest: 'all', delay: 4000, json: false, save: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--save') o.save = true;
    else if (a.startsWith('--')) {
      const k = a.slice(2), v = argv[++i];
      if (v === undefined) throw new Error(`옵션 값 누락: ${a}`);
      o[k] = k === 'delay' ? Number(v) : v;
    }
  }
  if (o.month) {
    const [y, m] = o.month.split('-').map(Number);
    const last = new Date(y, m, 0).getDate();
    o.from = o.from || `${o.month}-01`;
    o.to = o.to || `${o.month}-${String(last).padStart(2, '0')}`;
  }
  if (!o.from || !o.to) throw new Error('--from/--to 또는 --month 를 지정하세요.');
  return o;
}

function urlFor(dest, from, to) {
  const d = DESTS[dest];
  return 'https://www.modetour.com/package/search-result'
    + `?ty=o&dm=p&akn=${d.akn}&tn=0&sf=${from}&st=${to}`
    + `&rg=${encodeURIComponent(d.ko)}`
    + '&git=GLTSearchResultPage&f.sp=SEL&f.tn=%ED%8C%A8%ED%82%A4%EC%A7%80';
}

async function scrape(page, dest, from, to) {
  const url = urlFor(dest, from, to);
  await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 }).catch(() => {});
  await sleep(5000);

  const data = await page.evaluate(() => {
    const parse = s => { try { return JSON.parse(s.textContent); } catch { return null; } };
    const lds = [...document.querySelectorAll('script[type="application/ld+json"]')].map(parse).filter(Boolean);
    const il = lds.find(x => x['@type'] === 'ItemList');
    return {
      pageTitle: document.title,
      finalUrl: location.href,
      itemCount: il?.numberOfItems ?? 0,
      items: (il?.itemListElement || []).map(x => ({
        name: x.item?.name,
        price: Number(x.item?.offers?.lowPrice) || null,
        rating: x.item?.aggregateRating?.ratingValue ?? null,
        reviews: x.item?.aggregateRating?.reviewCount ?? null,
        desc: x.item?.description || null,
      })),
    };
  });

  return { dest, destKo: DESTS[dest].ko, from, to, url, ...data };
}

function toMarkdown(results, opt) {
  const L = [];
  L.push('# 모두투어 목적지별 요금 조회');
  L.push('');
  L.push(`- 조회 시점: ${new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}`);
  L.push(`- 출발일 범위: ${opt.from} ~ ${opt.to}`);
  L.push('');
  L.push('> ⚠️ 표시 금액은 **해당 기간 내 최저가**입니다. 특정 1일 출발가와 다를 수 있으며, 성수기·단체 요금은 별도 상담이 필요합니다.');
  L.push('');

  // 요약 표
  L.push('## 요약');
  L.push('');
  L.push('| 목적지 | 상품수 | 최저가 | 최고가 | 중앙값 |');
  L.push('|---|---|---|---|---|');
  for (const r of results) {
    if (!r.items.length) { L.push(`| ${r.destKo} | 0 | - | - | - |`); continue; }
    const ps = r.items.map(i => i.price).filter(Boolean).sort((a, b) => a - b);
    const med = ps.length ? ps[Math.floor(ps.length / 2)] : null;
    L.push(`| ${r.destKo} | ${r.items.length} | ${ps[0]?.toLocaleString() ?? '-'}원 | ${ps[ps.length - 1]?.toLocaleString() ?? '-'}원 | ${med ? med.toLocaleString() + '원' : '-'} |`);
  }
  L.push('');

  for (const r of results) {
    L.push(`## ${r.destKo} (${r.items.length}건)`);
    L.push('');
    if (!r.items.length) { L.push('상품 없음. 기간/목적지 조건 확인 필요.', ''); continue; }
    L.push('| 가격 | 평점 | 상품명 |');
    L.push('|---|---|---|');
    [...r.items].sort((a, b) => (a.price || 0) - (b.price || 0)).forEach(i => {
      L.push(`| ${i.price?.toLocaleString() ?? '-'}원 | ${i.rating ?? '-'} | ${(i.name || '').replace(/\|/g, '/')} |`);
    });
    L.push('');
  }
  return L.join('\n');
}

function writeBom(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '\uFEFF' + content, 'utf8');
}

(async () => {
  const opt = parseArgs(process.argv.slice(2));
  const dests = opt.dest === 'all' ? Object.keys(DESTS) : [opt.dest];
  for (const d of dests) if (!DESTS[d]) throw new Error(`알 수 없는 목적지: ${d}`);

  const browser = await puppeteer.connect({ browserURL: CDP, defaultViewport: null });
  const page = await browser.newPage();
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');

  const results = [];
  for (const d of dests) {
    process.stderr.write(`[조회] ${DESTS[d].ko} ${opt.from}~${opt.to} ... `);
    try {
      const r = await scrape(page, d, opt.from, opt.to);
      process.stderr.write(`${r.items.length}건\n`);
      results.push(r);
    } catch (e) {
      process.stderr.write(`실패: ${e.message}\n`);
      results.push({ dest: d, destKo: DESTS[d].ko, from: opt.from, to: opt.to, items: [], error: e.message });
    }
    await sleep(opt.delay);
  }

  await page.close();
  await browser.disconnect();

  if (opt.json) {
    console.log(JSON.stringify({ queriedAt: new Date().toISOString(), range: [opt.from, opt.to], results }, null, 2));
    return;
  }

  const md = toMarkdown(results, opt);
  console.log(md);

  if (opt.save) {
    const f = path.join(OUT_DIR, `모두투어-요금-${opt.from}_${opt.to}.md`);
    writeBom(f, md);
    console.error(`\n[저장] ${f}`);
  }
})().catch(e => { console.error('[오류]', e.message); process.exit(1); });
