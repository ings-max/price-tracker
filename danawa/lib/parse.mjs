// danawa-price/lib/parse.mjs
// 다나와 DOM 텍스트 파서: 상품 상세 페이지 / 검색 페이지
import { sleep, slowScroll } from './browser.mjs';

const PRICE_RE = /(\d{1,3}(?:,\d{3})+)원/g;
const num = (s) => Number(String(s).replace(/[^\d]/g, ''));

// 상품명 → SKU / 구성 정규화
export function normalizeTitle(title) {
  const t = (title || '').replace(/\s+/g, ' ').trim();
  const win = /WIN11|윈도우11|Windows 11/i.test(t);
  const freedos = /프리도스|Free\s*DOS|OS미포함|미포함/i.test(t);
  const ssd = (t.match(/(\d+)\s*(?:GB|TB)\s*(?:SSD|NVMe)/i) || [])[1];
  const ram = (t.match(/(\d+)\s*GB\s*(?:램|RAM|메모리)/i) || [])[1];
  const model = (t.match(/\b(\d{2}Z[A-Z0-9]{2,4}-[A-Z0-9]{5})\b/) || [])[1] || null;
  return {
    raw: t.slice(0, 200),
    model,
    os: win ? 'WIN11' : freedos ? 'FREEDOS' : 'UNKNOWN',
    ssd: ssd || null,
    ram: ram || null,
  };
}

// 구성변경상품 판별 (구매 시 회피 대상)
export function isModifiedProduct(title) {
  return /교체_|교체\b|자체제작|업그레이드|커스텀|개조/i.test(title || '');
}

// 상품 상세 페이지 파싱
export async function parseProductPage(page, pcode) {
  const url = `https://prod.danawa.com/info/?pcode=${pcode}`;
  const resp = await page.goto(url, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
    referer: 'https://search.danawa.com/',
  });
  const status = resp.status();
  if (status !== 200) return { ok: false, pcode, status, error: `HTTP ${status}` };

  await sleep(3500);
  await slowScroll(page, 6, 1200, 600);

  const dom = await page.evaluate(() => {
    const text = document.body.innerText.replace(/\r/g, '');
    const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
    return { title: document.title, text: text.slice(0, 12000), lines };
  });

  const title = dom.title.replace(/\s*:\s*다나와.*$/, '').trim();
  const meta = normalizeTitle(title);

  // 최저가 라인
  const lowestMatch = dom.text.match(/최저가\s*([\d,]+)\s*원/);
  const lowest = lowestMatch ? num(lowestMatch[1]) : null;

  // 현금 최저가
  const cashMatches = [...dom.text.matchAll(/현금\s*([\d,]+)\s*원/g)].map((m) => num(m[1]));
  const cash = cashMatches.length ? Math.min(...cashMatches) : null;

  // 쇼핑몰별 판매처: "업체명 N,NNN,NNN원" 패턴 수집
  const malls = [];
  const mallRe = /([가-힣A-Za-z0-9()㈜\s]{2,20}?)\s*((?:\d{1,3},){2}\d{3})\s*원/g;
  let m;
  while ((m = mallRe.exec(dom.text)) !== null) {
    const name = m[1].trim();
    const price = num(m[2]);
    if (price < 100000) continue; // 노트북 가격대 필터
    if (/최저가|현금|무료|개월|추이/.test(name)) continue;
    malls.push({ mall: name, price });
  }
  // 중복 정리
  const seen = new Set();
  const uniqMalls = malls.filter((x) => {
    const k = `${x.mall}|${x.price}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).sort((a, b) => a.price - b.price);

  return {
    ok: true,
    pcode,
    status,
    title,
    meta,
    modified: isModifiedProduct(title),
    lowest,
    cash,
    malls: uniqMalls.slice(0, 25),
    collectedAt: new Date().toISOString(),
  };
}

// 검색 페이지 → pcode 목록
export async function parseSearchPage(page, keyword) {
  const url = `https://search.danawa.com/dsearch.php?query=${encodeURIComponent(keyword)}`;
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  if (resp.status() !== 200) return { ok: false, status: resp.status(), results: [] };
  await sleep(2500);

  const results = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('a[href*="pcode="]').forEach((a) => {
      const href = a.getAttribute('href') || '';
      const pcode = (href.match(/pcode=(\d+)/) || [])[1];
      const name = (a.innerText || '').replace(/\s+/g, ' ').trim();
      if (!pcode || name.length < 5) return;
      const li = a.closest('li') || a.parentElement;
      const ctx = li ? li.innerText.replace(/\s+/g, ' ').slice(0, 300) : '';
      const priceM = ctx.match(/((?:\d{1,3},){2}\d{3})\s*원/);
      out.push({ pcode, name: name.slice(0, 150), price: priceM ? Number(priceM[1].replace(/,/g, '')) : null });
    });
    // dedupe by pcode
    const map = new Map();
    for (const r of out) if (!map.has(r.pcode)) map.set(r.pcode, r);
    return [...map.values()];
  });

  return { ok: true, status: resp.status(), keyword, results: results.slice(0, 40) };
}

export { num };
