// danawa-price/lib/search.mjs
// 다나와 검색 기능 강화: 키워드 → 후보 목록 (가격·SKU·구성·몰수 포함)
import { sleep, slowScroll } from './browser.mjs';

// 검색 결과 한 페이지 파싱 (구조화)
export async function searchProducts(page, keyword, { sort = 'price', limit = 30 } = {}) {
  const url = `https://search.danawa.com/dsearch.php?query=${encodeURIComponent(keyword)}&sort=saveDESC`;
  let resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  // 503/403 은 직전 요청 간격 문제 → 재시도 (백오프)
  const delays = [6000, 12000, 25000];
  for (const d of delays) {
    if (resp.status() === 200) break;
    await sleep(d);
    resp = await page.goto(`https://www.danawa.com/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(1500);
    resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000, referer: 'https://www.danawa.com/' });
  }
  if (resp.status() !== 200) return { ok: false, status: resp.status(), results: [] };
  await sleep(2500);
  await slowScroll(page, 3, 1000, 500);

  const raw = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('a[href*="pcode="]').forEach((a) => {
      const pcode = ((a.getAttribute('href') || '').match(/pcode=(\d+)/) || [])[1];
      if (!pcode) return;
      const li = a.closest('li');
      if (!li) return;
      const txt = (li.innerText || '').replace(/\s+/g, ' ').trim();
      if (!txt || txt.length < 10) return;
      out.push({ pcode, block: txt.slice(0, 400) });
    });
    return out;
  });

  const map = new Map();
  for (const r of raw) if (!map.has(r.pcode)) map.set(r.pcode, r);

  const results = [];
  for (const r of [...map.values()]) {
    const b = r.block;
    const prices = [...b.matchAll(/((?:\d{1,3},){2}\d{3})\s*원/g)].map((m) => Number(m[1].replace(/,/g, '')));
    const validPrices = prices.filter((p) => p >= 200000 && p <= 5000000);
    const title = b.split(/(?:\d{1,3},){2}\d{3}\s*원/)[0].trim().slice(0, 160);
    const model = (b.match(/\b(\d{2}Z[A-Z0-9]{2,4}-[A-Z0-9]{5})\b/) || [])[1] || null;
    const mallCount = (b.match(/(\d+)\s*몰/) || [])[1];
    results.push({
      pcode: r.pcode,
      title,
      model,
      os: /WIN11|윈도우11/i.test(b) ? 'WIN11' : /프리도스|Free\s*DOS|미포함/i.test(b) ? 'FREEDOS' : null,
      ssd: (b.match(/(\d+)\s*(?:GB|TB)/) || [])[1] || null,
      price: validPrices.length ? Math.min(...validPrices) : null,
      mallCount: mallCount ? Number(mallCount) : null,
      modified: /교체_|자체제작|업그레이드/i.test(b),
    });
  }

  // 정렬: 가격 null 뒤로, 오름차순
  results.sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
  return { ok: true, status: resp.status(), keyword, count: results.length, results: results.slice(0, limit) };
}

// 후보를 조건으로 필터
export function filterResults(results, { maxPrice, os, excludeModified = true, model } = {}) {
  return results.filter((r) => {
    if (excludeModified && r.modified) return false;
    if (maxPrice && (r.price == null || r.price > maxPrice)) return false;
    if (os && r.os !== os) return false;
    if (model && r.model !== model) return false;
    return true;
  });
}
