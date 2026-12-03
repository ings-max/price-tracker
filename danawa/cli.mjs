#!/usr/bin/env node
// danawa-price/cli.mjs — 다나와 가격 수집/이력/알림 CLI
// 사용:
//   node danawa-price/cli.mjs watch  --pcode 32486177 --target 1000000 --label "그램14 프리도스"
//   node danawa-price/cli.mjs run                     # 등록된 watch 전부 수집
//   node danawa-price/cli.mjs price  --pcode 32486177 # 단건 조회 + 저장
//   node danawa-price/cli.mjs search --q 14ZD90S-GX56K
//   node danawa-price/cli.mjs history --pcode 32486177 --limit 20
//   node danawa-price/cli.mjs list
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser, warmUp, sleep } from './lib/browser.mjs';
import { parseProductPage, parseSearchPage } from './lib/parse.mjs';
import { searchProducts, filterResults } from './lib/search.mjs';
import { openDb, saveProduct, saveSnapshot, history, stats, addWatch, listWatches, markNotified } from './lib/store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ALERT_OUT = path.join(__dirname, 'data', 'alerts.jsonl');

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
      out[k] = v;
    } else out._.push(a);
  }
  return out;
}
const fmt = (n) => (n == null ? '-' : n.toLocaleString('ko-KR') + '원');
const log = (...a) => console.error('[danawa]', ...a);

async function withBrowser(fn) {
  const { browser, page } = await openBrowser({ headless: process.env.HEADFUL ? false : true });
  try {
    const ok = await warmUp(browser, page, log);
    if (!ok) log('WARN: 쿠키 미확보 — 차단 가능');
    await sleep(1000);
    return await fn(page);
  } finally {
    await browser.close();
  }
}

async function collectOne(page, pcode) {
  const p = await parseProductPage(page, pcode);
  if (!p.ok) { log(`FAIL ${pcode}: ${p.error}`); return null; }
  const db = openDb();
  saveProduct(db, p);
  const sid = saveSnapshot(db, p);
  const st = stats(db, pcode);
  console.log(JSON.stringify({
    pcode, title: p.title, model: p.meta.model, os: p.meta.os, modified: p.modified,
    lowest: p.lowest, cash: p.cash, malls: p.malls.length, newSnapshot: sid != null,
    minLowest: st.min_lowest, avgLowest: st.min_lowest ? Math.round((st.min_lowest + st.max_lowest) / 2) : null,
  }, null, 1));
  return { p, db, st };
}

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];
log('cmd', cmd, JSON.stringify(args));

if (cmd === 'watch') {
  const db = openDb();
  addWatch(db, String(args.pcode), Number(args.target), args.label || '');
  console.log('등록:', args.pcode, '목표', fmt(Number(args.target)));
} else if (cmd === 'list') {
  const db = openDb();
  for (const w of listWatches(db)) {
    const st = stats(db, w.pcode);
    console.log(`${w.pcode} | ${w.label} | 목표 ${fmt(w.target_price)} | 최저(이력) ${fmt(st.min_lowest)} | 최근 ${fmt(st.last_ts ? null : null)} | ${st.last_ts ?? '-'}`);
  }
} else if (cmd === 'price') {
  await withBrowser((page) => collectOne(page, String(args.pcode)));
} else if (cmd === 'history') {
  const db = openDb();
  const rows = history(db, String(args.pcode), Number(args.limit) || 20);
  if (!rows.length) console.log('이력 없음');
  for (const r of rows) console.log(`${r.ts}  최저 ${fmt(r.lowest)}  현금 ${fmt(r.cash)}  판매처 ${r.mall_count}`);
} else if (cmd === 'find') {
  // 강화된 검색: 가격·OS·구성 필터
  const maxPrice = args.max ? Number(args.max) : null;
  await withBrowser(async (page) => {
    const r = await searchProducts(page, String(args.q), { limit: Number(args.limit) || 30 });
    if (!r.ok) { console.log('검색 실패', r.status); return; }
    let rows = r.results;
    const allCount = rows.length;
    rows = filterResults(rows, {
      maxPrice,
      os: args.os === 'false' ? null : args.os || undefined,
      model: args.model || undefined,
    });
    console.log(`# "${args.q}" 전체 ${allCount}건 → 조건 통과 ${rows.length}건`);
    console.log('| pcode | 가격 | OS | SSD | 구성 | 모델 | 상품명 |');
    console.log('|---|---|---|---|---|---|---|');
    for (const x of rows) {
      console.log(`| ${x.pcode} | ${fmt(x.price)} | ${x.os ?? '-'} | ${x.ssd ?? '-'}GB | ${x.modified ? '변경' : '기본'} | ${x.model ?? '-'} | ${x.title.slice(0, 70)} |`);
    }
  });
} else if (cmd === 'search') {
  await withBrowser(async (page) => {
    const r = await parseSearchPage(page, String(args.q));
    console.log(JSON.stringify(r.results, null, 1));
  });
} else if (cmd === 'run') {
  const db0 = openDb();
  const watches = listWatches(db0);
  if (!watches.length) { console.log('등록된 watch 없음'); process.exit(0); }
  const alerts = [];
  await withBrowser(async (page) => {
    for (const w of watches) {
      const res = await collectOne(page, w.pcode);
      if (!res) continue;
      const cur = res.p.lowest ?? res.p.cash;
      if (w.target_price && cur && cur <= w.target_price) {
        alerts.push({ pcode: w.pcode, label: w.label, target: w.target_price, current: cur, title: res.p.title });
        markNotified(res.db, w.pcode);
      }
      await sleep(3000 + Math.random() * 2000); // 스로틀
    }
  });
  if (alerts.length) {
    fs.mkdirSync(path.dirname(ALERT_OUT), { recursive: true });
    for (const a of alerts) fs.appendFileSync(ALERT_OUT, JSON.stringify({ ts: new Date().toISOString(), ...a }) + '\n', 'utf8');
    console.log('ALERT ' + JSON.stringify(alerts));
  } else console.log('ALERT none');
} else {
  console.log(`사용법:
  node danawa-price/cli.mjs watch  --pcode <code> --target <won> [--label "설명"]
  node danawa-price/cli.mjs run
  node danawa-price/cli.mjs price  --pcode <code>
  node danawa-price/cli.mjs search --q <keyword>          # raw pcode 목록
  node danawa-price/cli.mjs find   --q <keyword> [--max 금액] [--os WIN11] [--model SKU] [--limit 30]
  node danawa-price/cli.mjs history --pcode <code> [--limit 20]
  node danawa-price/cli.mjs list`);
}
