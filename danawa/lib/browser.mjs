// danawa-price/lib/browser.mjs
// 다나와 세션 워밍업 + 페이지 렌더링 공통 모듈
import puppeteer from 'puppeteer-core';

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export async function openBrowser({ headless = true } = {}) {
  const browser = await puppeteer.launch({
    headless,
    executablePath: CHROME,
    args: ['--no-sandbox', '--lang=ko-KR', '--disable-blink-features=AutomationControlled'],
    defaultViewport: { width: 1400, height: 1600 },
  });
  const page = await browser.newPage();
  await page.setUserAgent(UA);
  await page.setExtraHTTPHeaders({ 'Accept-Language': 'ko-KR,ko;q=0.9' });
  return { browser, page };
}

// 세션 쿠키 확보: 다나와는 쿠키 없이 진입하면 403
export async function warmUp(browser, page, log = () => {}) {
  const r = await page.goto('https://www.danawa.com/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  log(`warmup ${r.status()}`);
  await sleep(2500 + Math.random() * 1500);
  const cookies = await browser.cookies();
  log(`cookies ${cookies.length}`);
  return cookies.length > 0;
}

export async function slowScroll(page, steps = 6, px = 1200, ms = 700) {
  for (let i = 0; i < steps; i++) {
    await page.evaluate((d) => window.scrollBy(0, d), px);
    await sleep(ms);
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
