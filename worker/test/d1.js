/*
 * テスト用の D1 のふり。Node の node:sqlite（本物の SQLite）の上に、D1 と同じ呼び方（prepare・bind・first・all・run・batch）をかぶせる。
 * SQL は本物の SQLite で動くので、UPSERT や RETURNING の書き方の間違いもテストで見つかる。
 *
 * 本物の Free プランと同じく、1回の呼び出し（invocation）で打てる SQL を 50 回までにする。batch は何文入れても1回と数える。
 * これを真似しないと、手元では通るのに、置いた先で件数の多い同期だけが落ちる。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SCHEMA = fs.readFileSync(path.join(here, '..', 'schema.sql'), 'utf8');
export const MAX_QUERIES = 50;
/* 1つの文に渡せる値の数の上限（D1 の決まり） */
const MAX_BINDS = 100;

/* 1回の呼び出しぶんの DB。数えは呼び出しごとに 0 から */
function binding(db) {
  let used = 0;
  const count = () => { if (++used > MAX_QUERIES) throw new Error('Too many API requests by single Worker invocation.'); };
  const plain = (r) => (r == null ? null : Object.assign({}, r));
  /* 本物の D1 と同じく、行（results）と meta.changes の両方を返す */
  const exec = (sql, args) => {
    const results = db.prepare(sql).all(...args).map(plain);
    const writes = /^\s*(INSERT|UPDATE|DELETE)/i.test(sql);
    return { results, meta: { changes: writes ? Number(db.prepare('SELECT changes() AS n').get().n) : 0 } };
  };
  const stmt = (sql, args) => ({
    bind: (...a) => {
      if (a.length > MAX_BINDS) throw new Error('too many SQL variables');
      return stmt(sql, a);
    },
    first: async (col) => {
      count();
      const r = exec(sql, args).results[0] || null;
      return r == null ? null : col ? r[col] : r;
    },
    all: async () => { count(); return exec(sql, args); },
    run: async () => { count(); return exec(sql, args); },
    exec: () => exec(sql, args)
  });
  return {
    prepare: (sql) => stmt(sql, []),
    /* D1 の batch は1つのトランザクションで流れる */
    batch: async (list) => {
      count();
      db.exec('BEGIN');
      try {
        const out = list.map((s) => s.exec());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    queries: () => used,
    raw: db
  };
}

export function makeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  return Object.assign(binding(db), { invocation: () => binding(db) });
}

/* handle や cleanup に渡す env。呼ぶたびに作り直して、SQL の数えを呼び出しごとに分ける */
export function invocation(env) { return env.DB.invocation ? Object.assign({}, env, { DB: env.DB.invocation() }) : env; }
