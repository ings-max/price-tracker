// 쿠팡 가격 수집기 — CDP(실 브라우저) 경유. Akamai 403 우회.
// 사용법: node scripts/coupang-price.mjs "무선청소기" [--pages 1] [--json] [--save] [--cdp http://127.0.0.1:18799]
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const keyword = args.find((a) => !a.startsWith('--')) || '';
const opt = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : def;
};
const CDP = opt('cdp', 'http://127.0.0.1:18799');
const PAGES = Math.max(1, Math.min(5, +opt('pages', '1')));
const asJson = args.includes('--json');
const doSave = args.includes('--save');
if (!keyword) {
  console.error('사용법: node scripts/coupang-price.mjs "검색어" [--pages 1] [--json] [--save]');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (s) => Number(String(s || '').replace(/[^\d]/g, '')) || 0;

(async () => {
  let browser;
  try {
    browser = await puppeteer.connect({ browserURL: CDP, defaultViewport: null });
  } catch (e) {
    console.error(
      `[CDP 연결 실패] ${CDP}\n` +
        `쿠팡은 Akamai가 일반 fetch를 403으로 막습니다. 실 브라우저가 필요합니다:\n` +
        `  & "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --remote-debugging-port=18799 --user-data-dir=<프로필경로>\n`
    );
    process.exit(2);
  }

  const page = await browser.newPage();
  await page.setUserAgent(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  );
  await page.setExtraHTTPHeaders({ 'Accept-Language': 'ko-KR,ko;q=0.9' });

  const items = [];
  const seen = new Set();

  for (let pg = 1; pg <= PAGES; pg++) {
    const url = `https://www.coupang.com/np/search?q=${encodeURIComponent(keyword)}&channel=user&page=${pg}`;
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 }).catch(() => {});
    await sleep(3500);
    for (let s = 0; s < 3; s++) {
      await page.evaluate(() => window.scrollBy(0, 1800)).catch(() => {});
      await sleep(1200);
    }

    const rows = await page.evaluate(() => {
      const num = (s) => Number(String(s || '').replace(/[^\d]/g, '')) || 0;
      const out = [];
      const cards = document.querySelectorAll('li.ProductUnit_productUnit__Qd6sv, li[class*="ProductUnit_productUnit"]');
      for (const c of cards) {
        const a = c.querySelector('a[href*="/vp/products/"]');
        if (!a) continue;
        const href = a.getAttribute('href') || '';
        const pidM = href.match(/\/vp\/products\/(\d+)/);
        const itM = href.match(/itemId=(\d+)/);
        const viM = href.match(/vendorItemId=(\d+)/);
        const nameEl = c.querySelector('[class*="ProductUnit_productName"], .name');
        const imgEl = c.querySelector('figure img, img[src*="thumbnail"]');
        // 가격: del = 정가, 빨간 굵은 = 판매가
        const delEl = c.querySelector('del');
        const priceCands = [...c.querySelectorAll('[class*="PriceArea"] span, [class*="PriceArea"] div')]
          .map((e) => e.textContent.trim())
          .filter((t) => /^[\d,]+\s*원$/.test(t));
        const unit = [...c.querySelectorAll('div')]
          .map((e) => e.textContent.trim())
          .find((t) => /^\([\d,]+\s*원\/\d+/.test(t)) || '';
        const allText = c.innerText || '';
        const discM = allText.match(/(\d{1,2})%/);
        const ratingM = allText.match(/\(([\d,]{1,7})\)\s*$/m) || allText.match(/\(([\d,]+)\)/);
        const arrvM = allText.match(/(내일|모레|오늘)[^\n]{0,20}도착/);
        out.push({
          productId: pidM ? pidM[1] : '',
          itemId: itM ? itM[1] : '',
          vendorItemId: viM ? viM[1] : '',
          name: (nameEl?.textContent || imgEl?.alt || '').trim().replace(/\s+/g, ' '),
          price: 0,
          originalPrice: num(delEl?.textContent),
          prices: priceCands.slice(0, 4),
          discountRate: discM ? +discM[1] : 0,
          unitPrice: unit,
          rating: ratingM ? +ratingM[1].replace(/,/g, '') : 0,
          arrival: arrvM ? arrvM[0] : '',
          isAd: /광고/.test(allText),
          isRocket: /로켓배송|판매자로켓/.test(allText),
          image: (imgEl?.getAttribute('src') || '').replace(/\?.*$/, ''),
          url: 'https://www.coupang.com' + href.split('&q=')[0],
        });
      }
      return out;
    });

    for (const r of rows) {
      const key = r.productId + '|' + r.vendorItemId;
      if (!r.name || seen.has(key)) continue;
      seen.add(key);
      // 판매가: 정가(del)보다 작은 값 중 마지막(=굵은 표시) 우선
      const cand = r.prices.map(num).filter((n) => n > 0);
      r.price = cand.filter((n) => !r.originalPrice || n < r.originalPrice).pop() || cand[0] || 0;
      delete r.prices;
      items.push(r);
    }
    await sleep(1500);
  }

  await page.close();
  await browser.disconnect();

  const priced = items.filter((i) => i.price > 0);
  const result = {
    keyword,
    source: 'coupang',
    collectedAt: new Date().toISOString(),
    pages: PAGES,
    count: items.length,
    minPrice: priced.length ? Math.min(...priced.map((i) => i.price)) : 0,
    items,
  };

  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`\n🔥 쿠팡 "${keyword}" — ${items.length}개 상품\n`);
    for (const it of items.slice(0, 20)) {
      const tags = [it.isAd && '광고', it.isRocket && '로켓', it.arrival].filter(Boolean).join(' · ');
      console.log(`${it.price.toLocaleString().padStart(9)}원  ${String(it.discountRate).padStart(2)}%↓  ${it.name.slice(0, 46)}`);
      if (tags || it.unitPrice) console.log(`             ${tags}${it.unitPrice ? ' | ' + it.unitPrice : ''}`);
    }
    if (result.minPrice) console.log(`\n최저가: ${result.minPrice.toLocaleString()}원`);
  }

  if (doSave) {
    const dir = '04_에이전트_생성문서';
    fs.mkdirSync(dir, { recursive: true });
    const fp = path.join(dir, `쿠팡가격_${keyword.replace(/[\\/:*?"<>|]/g, '_')}_${new Date().toISOString().slice(0, 10)}.json`);
    fs.writeFileSync(fp, '\uFEFF' + JSON.stringify(result, null, 2), 'utf8');
    console.error('저장:', fp);
  }
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
