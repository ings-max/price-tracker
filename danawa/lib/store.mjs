// danawa-price/lib/store.mjs
// node:sqlite 기반 이력 저장소
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_DIR = path.resolve(__dirname, '../data');
const DB_PATH = path.join(DB_DIR, 'danawa.db');

export function openDb() {
  fs.mkdirSync(DB_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS products (
      pcode TEXT PRIMARY KEY,
      title TEXT,
      model TEXT,
      os TEXT,
      ssd TEXT,
      ram TEXT,
      modified INTEGER DEFAULT 0,
      first_seen TEXT,
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pcode TEXT NOT NULL,
      ts TEXT NOT NULL,
      lowest INTEGER,
      cash INTEGER,
      mall_count INTEGER,
      UNIQUE(pcode, ts)
    );
    CREATE TABLE IF NOT EXISTS mall_prices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      snapshot_id INTEGER NOT NULL,
      mall TEXT,
      price INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_snap_pcode_ts ON snapshots(pcode, ts);
    CREATE TABLE IF NOT EXISTS watches (
      pcode TEXT PRIMARY KEY,
      target_price INTEGER,
      label TEXT,
      last_notified TEXT
    );
  `);
  return db;
}

export function saveProduct(db, p) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO products (pcode,title,model,os,ssd,ram,modified,first_seen,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(pcode) DO UPDATE SET
      title=excluded.title, model=excluded.model, os=excluded.os,
      ssd=excluded.ssd, ram=excluded.ram, modified=excluded.modified, updated_at=excluded.updated_at
  `).run(p.pcode, p.title, p.meta?.model ?? null, p.meta?.os ?? null,
         p.meta?.ssd ?? null, p.meta?.ram ?? null, p.modified ? 1 : 0, now, now);
}

export function saveSnapshot(db, p) {
  const ts = new Date().toISOString().slice(0, 19);
  const r = db.prepare(
    `INSERT OR IGNORE INTO snapshots (pcode,ts,lowest,cash,mall_count) VALUES (?,?,?,?,?)`
  ).run(p.pcode, ts, p.lowest ?? null, p.cash ?? null, p.malls?.length ?? 0);
  if (r.changes === 0) return null; // 중복
  const sid = db.prepare(`SELECT id FROM snapshots WHERE pcode=? AND ts=?`).get(p.pcode, ts).id;
  const ins = db.prepare(`INSERT INTO mall_prices (snapshot_id,mall,price) VALUES (?,?,?)`);
  for (const m of p.malls || []) ins.run(sid, m.mall, m.price);
  return sid;
}

export function history(db, pcode, limit = 30) {
  return db.prepare(
    `SELECT ts, lowest, cash, mall_count FROM snapshots WHERE pcode=? ORDER BY ts DESC LIMIT ?`
  ).all(pcode, limit);
}

export function stats(db, pcode) {
  return db.prepare(`
    SELECT COUNT(*) n,
           MIN(CASE WHEN lowest>0 THEN lowest END) min_lowest,
           MAX(lowest) max_lowest,
           MIN(CASE WHEN cash>0 THEN cash END) min_cash,
           MAX(ts) last_ts
    FROM snapshots WHERE pcode=?
  `).get(pcode);
}

export function addWatch(db, pcode, target, label = '') {
  db.prepare(`INSERT INTO watches (pcode,target_price,label) VALUES (?,?,?)
    ON CONFLICT(pcode) DO UPDATE SET target_price=excluded.target_price, label=excluded.label`)
    .run(pcode, target, label);
}
export function listWatches(db) {
  return db.prepare(`SELECT * FROM watches`).all();
}
export function markNotified(db, pcode) {
  db.prepare(`UPDATE watches SET last_notified=? WHERE pcode=?`).run(new Date().toISOString(), pcode);
}
