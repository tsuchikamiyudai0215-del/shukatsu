/*
 * 同期サーバー（worker/src/index.js）のテスト。D1 は node:sqlite で本物の SQL を動かす。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { handle, cleanup, ipBlock, timingSafeEqual, sha256Hex, originAllowed, checkRecord } from '../src/index.js';
import { makeD1, invocation } from './d1.js';

const ORIGIN = 'https://tsuchikamiyudai0215-del.github.io';
const b64u = (buf) => Buffer.from(buf).toString('base64url');
const token = () => b64u(randomBytes(32));
const T0 = 1_800_000_000_000;

/* 多くのテストは誰でも使える設定で回す。閉じた既定は別のテストで確かめる */
function env(extra) { return Object.assign({ DB: makeD1(), OPEN_REGISTRATION: '1' }, extra || {}); }

/* 暗号文のふり。サーバーは中身を読まないので、形だけ合っていればよい */
function rec(id, updatedAt, opts = {}) {
  const del = opts.deleted ? updatedAt : null;
  return { id, updated_at: updatedAt, deleted_at: del, iv: b64u(randomBytes(12)), ct: b64u(randomBytes(del ? 16 : (opts.size || 64))) };
}

async function call(E, tok, body, o = {}) {
  const headers = { 'Content-Type': 'application/json', Origin: o.origin === undefined ? ORIGIN : o.origin };
  if (tok) headers.Authorization = 'Bearer ' + tok;
  if (o.ip) headers['CF-Connecting-IP'] = o.ip;
  if (!headers.Origin) delete headers.Origin;
  const req = new Request('https://sync.example.workers.dev' + (o.path || '/v1/sync'), {
    method: o.method || 'POST', headers, body: body == null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
  });
  const res = await handle(req, invocation(E), o.now || T0);
  const text = await res.text();
  return { status: res.status, headers: res.headers, j: text ? JSON.parse(text) : null };
}

test('Worker：トークンが無い・形が違うときは 401', async () => {
  const E = env();
  assert.equal((await call(E, null, { since: 0 })).status, 401);
  assert.equal((await call(E, 'short', { since: 0 })).status, 401);
  assert.equal((await call(E, 'a'.repeat(42) + '!', { since: 0 })).status, 401);
});

test('Worker：CORS は許したオリジンだけ。localhost と 127.0.0.1 はポートを問わない', async () => {
  const E = env();
  const t = token();
  const ok = await call(E, t, { since: 0 });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal((await call(E, t, { since: 0 }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(E, t, { since: 0 }, { origin: 'https://tsuchikamiyudai0215-del.github.io.evil.example' })).status, 403);
  /* 本番の既定には localhost を入れない。手元で試すときは設定で足す */
  assert.ok(!originAllowed('http://localhost:8788', {}));
  const DEV = { ALLOWED_ORIGINS: ORIGIN + ',http://localhost:*,http://127.0.0.1:*' };
  assert.ok(originAllowed('http://localhost:8788', DEV));
  assert.ok(originAllowed('http://127.0.0.1:3000', DEV));
  assert.ok(!originAllowed('http://localhost.evil.example:80', DEV));
  assert.ok(!originAllowed('http://localhost:80abc', DEV));
  /* 設定で変えられる */
  assert.ok(originAllowed('https://other.example', { ALLOWED_ORIGINS: 'https://other.example' }));
  assert.ok(!originAllowed(ORIGIN, { ALLOWED_ORIGINS: 'https://other.example' }));
  const pre = await handle(new Request('https://x.workers.dev/v1/sync', { method: 'OPTIONS', headers: { Origin: ORIGIN } }), invocation(E), T0);
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get('Access-Control-Allow-Headers'), /Authorization/);
});

test('Worker：user_id はトークンの SHA-256。トークンそのものはどこにも保存しない', async () => {
  const E = env();
  const t = token();
  const id = randomUUID();
  const r = await call(E, t, { since: 0, push: [rec(id, T0 - 1000)] });
  assert.equal(r.j.accepted.length, 1);
  const rows = E.DB.raw.prepare('SELECT * FROM records').all();
  assert.equal(rows[0].user_id, await sha256Hex(t));
  const dump = JSON.stringify(E.DB.raw.prepare('SELECT * FROM users').all()) + JSON.stringify(rows);
  assert.ok(!dump.includes(t));
});

test('Worker：送った1件は別の端末（同じトークン）から差分で取れる。自分が送った分は返さない', async () => {
  const E = env();
  const t = token();
  const id = randomUUID();
  const r1 = await call(E, t, { since: 0, push: [rec(id, T0 - 5000)] });
  assert.deepEqual(r1.j.records, []);
  assert.ok(r1.j.cursor >= r1.j.accepted[0].server_updated_at);
  const r2 = await call(E, t, { since: 0 });
  assert.equal(r2.j.records.length, 1);
  assert.equal(r2.j.records[0].id, id);
  /* ほかの人には見えない */
  const r3 = await call(E, token(), { since: 0 });
  assert.equal(r3.j.records.length, 0);
});

test('Worker：LWW。古い updated_at と同じ updated_at は受けずに今の行を返し、新しいものだけ書く', async () => {
  const E = env();
  const t = token();
  const id = randomUUID();
  await call(E, t, { since: 0, push: [rec(id, T0 - 2000)] });
  const older = await call(E, t, { since: 0, push: [rec(id, T0 - 3000)] });
  assert.equal(older.j.accepted.length, 0);
  assert.equal(older.j.rejected[0].updated_at, T0 - 2000);
  const tie = await call(E, t, { since: 0, push: [rec(id, T0 - 2000)] });
  assert.equal(tie.j.accepted.length, 0);
  assert.equal(tie.j.rejected.length, 1);
  const newer = await call(E, t, { since: 0, push: [rec(id, T0 - 1000)] });
  assert.equal(newer.j.accepted.length, 1);
  assert.equal(E.DB.raw.prepare('SELECT updated_at FROM records').get().updated_at, T0 - 1000);
});

test('Worker：遅れて届いたオフラインの変更（古い updated_at）にも新しい server_updated_at を付け、ほかの端末が取りこぼさない', async () => {
  const E = env();
  const t = token();
  const a = randomUUID(), b = randomUUID();
  /* 端末 A が先に新しい変更を送る */
  await call(E, t, { since: 0, push: [rec(a, T0 - 1000)] }, { now: T0 });
  /* 端末 B が取って、目印を進める */
  const pullB = await call(E, t, { since: 0 }, { now: T0 + 10 });
  const cursorB = pullB.j.cursor;
  /* 端末 C がオフラインで1時間前に書いた変更を、今になって送る */
  const late = await call(E, t, { since: 0, push: [rec(b, T0 - 3600000)] }, { now: T0 + 20 });
  assert.ok(late.j.accepted[0].server_updated_at > cursorB, '受付の値は、もう配った目印より必ず大きい');
  const again = await call(E, t, { since: cursorB }, { now: T0 + 30 });
  assert.deepEqual(again.j.records.map((r) => r.id), [b]);
  /* 受付の値は、時計が戻っても前より大きい */
  const back = await call(E, t, { since: 0, push: [rec(randomUUID(), T0 - 500)] }, { now: T0 - 100000 });
  assert.ok(back.j.accepted[0].server_updated_at > late.j.accepted[0].server_updated_at);
});

test('Worker：差分はページに分けて返す（more と cursor）', async () => {
  const E = env({ PULL_LIMIT: '3' });
  const t = token();
  const push = Array.from({ length: 7 }, (_, i) => rec(randomUUID(), T0 - 10000 + i));
  await call(E, t, { since: 0, push });
  const seen = [];
  let since = 0, more = true, n = 0;
  while (more && n++ < 10) {
    const r = await call(E, t, { since });
    seen.push(...r.j.records.map((x) => x.id));
    since = r.j.cursor;
    more = r.j.more;
  }
  assert.equal(seen.length, 7);
  assert.equal(new Set(seen).size, 7);
});

test('Worker：形の確かめ（id は UUID、IV は 96bit、未来の時刻は受けない、消したレコードは中身を持たない）', async () => {
  const E = env();
  const t = token();
  const good = rec(randomUUID(), T0 - 1);
  const bad = [
    Object.assign({}, good, { id: 'c_123456' }),
    Object.assign({}, rec(randomUUID(), T0 - 1), { iv: b64u(randomBytes(16)) }),
    rec(randomUUID(), T0 + 3600000),
    Object.assign(rec(randomUUID(), T0 - 1, { deleted: true }), { ct: b64u(randomBytes(64)) }),
    Object.assign({}, rec(randomUUID(), T0 - 1), { ct: '<script>' }),
    Object.assign({}, rec(randomUUID(), T0 - 1), { updated_at: '1' }),
    Object.assign({}, rec(randomUUID(), T0 - 10), { deleted_at: T0 - 1 })
  ];
  const r = await call(E, t, { since: 0, push: [good].concat(bad) });
  assert.equal(r.j.accepted.length, 1);
  assert.deepEqual(r.j.invalid.map((x) => x.error), ['id', 'iv', 'clock', 'tombstone_not_empty', 'ct', 'updated_at', 'deleted_at']);
  assert.equal(checkRecord(rec(randomUUID(), T0 - 1, { size: 70000 }), T0, {}), 'ct_too_large');
  /* 本文の形 */
  assert.equal((await call(E, t, '{bad json')).status, 400);
  assert.equal((await call(E, t, { since: -1 })).status, 400);
  assert.equal((await call(E, t, { since: 0, push: {} })).status, 400);
  const dup = rec(randomUUID(), T0 - 1);
  assert.equal((await call(E, t, { since: 0, push: [dup, dup] })).status, 400);
});

test('Worker：論理削除は空データだけを残し、ほかの端末に伝わる', async () => {
  const E = env();
  const t = token();
  const id = randomUUID();
  await call(E, t, { since: 0, push: [rec(id, T0 - 2000, { size: 500 })] });
  const before = E.DB.raw.prepare('SELECT ct FROM records').get().ct.length;
  await call(E, t, { since: 0, push: [rec(id, T0 - 1000, { deleted: true })] });
  const row = E.DB.raw.prepare('SELECT * FROM records').get();
  assert.ok(row.ct.length < before);
  assert.equal(row.ct.length, 22);
  assert.equal(row.deleted_at, T0 - 1000);
  const pull = await call(E, t, { since: 0 });
  assert.equal(pull.j.records[0].deleted_at, T0 - 1000);
});

test('Worker：1人あたりの上限。生きているレコードは上限まで、消すのはいつでも受ける', async () => {
  const E = env({ MAX_RECORDS: '3' });
  const t = token();
  const ids = Array.from({ length: 4 }, () => randomUUID());
  const r = await call(E, t, { since: 0, push: ids.map((id, i) => rec(id, T0 - 100 + i)) });
  assert.equal(r.j.accepted.length, 3);
  assert.deepEqual(r.j.invalid, [{ id: ids[3], error: 'limit' }]);
  const del = await call(E, t, { since: 0, push: [rec(ids[0], T0 - 10, { deleted: true })] });
  assert.equal(del.j.accepted.length, 1);
  /* 1つ消したので、もう1件入る */
  const more = await call(E, t, { since: 0, push: [rec(ids[3], T0 - 5)] });
  assert.equal(more.j.accepted.length, 1);
});

test('Worker：本文は 1MB まで、1回に送る件数にも上限', async () => {
  const E = env();
  const t = token();
  const big = JSON.stringify({ since: 0, push: [], pad: 'x'.repeat(1024 * 1024) });
  assert.equal((await call(E, t, big)).status, 413);
  const E2 = env({ MAX_PUSH: '2' });
  assert.equal((await call(E2, t, { since: 0, push: [1, 2, 3].map(() => rec(randomUUID(), T0 - 1)) })).status, 413);
});

test('Worker：レート制限（1人あたりと、IP ごと）。窓が変われば戻る', async () => {
  const E = env({ RATE_PER_MIN: '3' });
  const t = token();
  for (let i = 0; i < 3; i++) assert.equal((await call(E, t, { since: 0 })).status, 200);
  const r = await call(E, t, { since: 0 });
  assert.equal(r.status, 429);
  assert.equal(r.j.error, 'rate_limited');
  assert.equal((await call(E, t, { since: 0 }, { now: T0 + 61000 })).status, 200);
  const E2 = env({ IP_RATE_PER_MIN: '2' });
  for (let i = 0; i < 2; i++) assert.equal((await call(E2, token(), { since: 0 }, { ip: '203.0.113.9' })).status, 200);
  assert.equal((await call(E2, token(), { since: 0 }, { ip: '203.0.113.9' })).status, 429);
  /* IP はそのまま保存しない */
  assert.ok(!JSON.stringify(E2.DB.raw.prepare('SELECT * FROM hits').all()).includes('203.0.113.9'));
});

test('Worker：D1 との往復は、空の同期が2回・送る同期が3回・ログインの問い合わせが1回・ログインが2回', async () => {
  const E = env();
  const t = token(), name = token(), auth = token();
  await call(E, t, { since: 0 });
  await call(E, t, loginBody(name, auth), { ...L, method: 'PUT' });
  const count = async (tok, body, o) => {
    const one = invocation(E);
    const r = await call({ ...one, DB: { ...one.DB, invocation: null } }, tok, body, { ip: '203.0.113.9', ...o });
    assert.equal(r.status, 200);
    return one.DB.queries();
  };
  assert.equal(await count(t, { since: 0 }), 2);
  assert.equal(await count(t, { since: 0, push: [rec(randomUUID(), T0 - 5)] }), 3);
  assert.equal(await count(t, null, { ...L, method: 'GET' }), 1);
  assert.equal(await count(null, { name, auth }, L), 2);
});

test('Worker：Origin の無いログインは、数えも書かずに断る', async () => {
  const E = env();
  const r = await call(E, null, { name: token(), auth: token() }, { ...L, origin: '', ip: '203.0.113.9' });
  assert.equal(r.status, 403);
  assert.equal(E.DB.raw.prepare('SELECT COUNT(*) AS n FROM hits').get().n, 0);
});

test('Worker：使えない鍵を試し続けても、IP ごとの回数で止まる', async () => {
  const E = { DB: makeD1(), IP_RATE_PER_MIN: '2' };
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push((await call(E, token(), { since: 0 }, { ip: '203.0.113.9' })).status);
  assert.deepEqual(codes, [403, 403, 429]);
});

test('Worker：IPv6 は /64 でまとめて数える。後ろを変えながら送っても、回数の制限をすり抜けられない', async () => {
  assert.equal(ipBlock('203.0.113.9'), '203.0.113.9');
  assert.equal(ipBlock('2001:DB8:0:1::5'), ipBlock('2001:db8::1:ffff:0:0:9'));
  assert.notEqual(ipBlock('2001:db8:0:1::5'), ipBlock('2001:db8:0:2::5'));
  const E = env({ IP_RATE_PER_MIN: '2' });
  for (let i = 0; i < 2; i++) assert.equal((await call(E, token(), { since: 0 }, { ip: '2001:db8::' + (i + 1) })).status, 200);
  assert.equal((await call(E, token(), { since: 0 }, { ip: '2001:db8::abcd' })).status, 429);
});

test('Worker：自分のデータの物理削除。ほかの人の分は残る。消した同期キーではもう送れない（ほかの端末から作り直されない）', async () => {
  const E = env();
  const t = token(), other = token();
  await call(E, t, { since: 0, push: [rec(randomUUID(), T0 - 1), rec(randomUUID(), T0 - 2)] });
  await call(E, other, { since: 0, push: [rec(randomUUID(), T0 - 1)] });
  const r = await call(E, t, null, { method: 'DELETE', path: '/v1/data' });
  assert.equal(r.status, 200);
  assert.equal(r.j.deleted, 2);
  assert.equal(E.DB.raw.prepare('SELECT COUNT(*) AS n FROM records').get().n, 1);
  assert.equal(E.DB.raw.prepare('SELECT COUNT(*) AS n FROM users WHERE user_id = ?').get(await sha256Hex(t)).n, 0);
  const again = await call(E, t, { since: 0, push: [rec(randomUUID(), T0)] });
  assert.equal(again.status, 410);
  assert.equal(again.j.error, 'revoked');
  assert.equal((await call(E, t, null, { method: 'GET', path: '/v1/login' })).status, 410, 'ログインを聞いた端末にも、消されたことが分かる');
  assert.equal(E.DB.raw.prepare('SELECT COUNT(*) AS n FROM records').get().n, 1);
  assert.equal(E.DB.raw.prepare('SELECT COUNT(*) AS n FROM users WHERE user_id = ?').get(await sha256Hex(t)).n, 0);
  /* 残るのはトークンの SHA-256 だけ */
  assert.deepEqual(Object.keys(E.DB.raw.prepare('SELECT * FROM revoked').get()).sort(), ['at', 'user_id']);
  /* もう一度消しても困らない */
  assert.equal((await call(E, t, null, { method: 'DELETE', path: '/v1/data' })).status, 200);
});

test('Worker：30日たった削除の印は片付け、それより前の目印の端末には全件を取り直させる（reset）', async () => {
  const E = env();
  const t = token();
  const DAY = 86400000;
  const keep = randomUUID(), gone = randomUUID();
  await call(E, t, { since: 0, push: [rec(keep, T0 - 40 * DAY)] }, { now: T0 - 40 * DAY + 10 });
  const r0 = await call(E, t, { since: 0 }, { now: T0 - 40 * DAY + 20 });
  const oldCursor = r0.j.cursor;
  await call(E, t, { since: 0, push: [rec(gone, T0 - 35 * DAY, { deleted: true })] }, { now: T0 - 35 * DAY + 10 });
  const n = await cleanup(invocation(E), T0);
  assert.equal(n, 1);
  assert.equal(E.DB.raw.prepare('SELECT COUNT(*) AS n FROM records').get().n, 1);
  /* 古い目印の端末は、削除を知らないまま。全件を取り直させる */
  const stale = await call(E, t, { since: oldCursor }, { now: T0 });
  assert.equal(stale.j.reset, true);
  assert.deepEqual(stale.j.records.map((x) => x.id), [keep]);
});

test('Worker：行が上限に近づいたら、古い削除の印から片付けて場所を空ける', async () => {
  const E = env({ MAX_ROWS: '8', MAX_RECORDS: '100' });
  const t = token();
  const ids = Array.from({ length: 8 }, () => randomUUID());
  await call(E, t, { since: 0, push: ids.map((id, i) => rec(id, T0 - 1000 + i)) });
  await call(E, t, { since: 0, push: ids.slice(0, 6).map((id, i) => rec(id, T0 - 500 + i, { deleted: true })) });
  await call(E, t, { since: 0, push: [rec(randomUUID(), T0 - 10)] });
  assert.ok(E.DB.raw.prepare('SELECT COUNT(*) AS n FROM records').get().n < 9);
});

test('Worker：ALLOWED_USER_IDS で使える人を絞れる（定数時間で比べる）', async () => {
  const t = token(), other = token();
  const E = env({ ALLOWED_USER_IDS: await sha256Hex(t) });
  assert.equal((await call(E, t, { since: 0 })).status, 200);
  assert.equal((await call(E, other, { since: 0 })).status, 403);
  assert.ok(timingSafeEqual('abc', 'abc'));
  assert.ok(!timingSafeEqual('abc', 'abd'));
  assert.ok(!timingSafeEqual('abc', 'abcd'));
  assert.ok(!timingSafeEqual('', 'a'));
});

test('Worker：ログにヘッダー・トークン・本文を出さない（失敗したときも）', async () => {
  const logs = [];
  const keep = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) { keep[k] = console[k]; console[k] = (...a) => logs.push(a.map(String).join(' ')); }
  try {
    const t = token();
    const id = randomUUID();
    const body = { since: 0, push: [rec(id, T0 - 1)] };
    const E = env();
    await call(E, t, body);
    await call(E, t, '{bad');
    /* D1 が壊れて例外になったとき */
    const broken = { OPEN_REGISTRATION: '1', DB: { prepare: () => { throw new Error('SQL value ' + t + ' ' + id); } } };
    const r = await call(broken, t, body);
    assert.equal(r.status, 500);
    assert.doesNotMatch(JSON.stringify(r.j), new RegExp(t));
    const all = logs.join('\n');
    assert.ok(!all.includes(t), 'トークンを出さない');
    assert.ok(!all.includes(id), '本文を出さない');
    assert.ok(!/Bearer|Authorization/.test(all), 'ヘッダーを出さない');
  } finally {
    Object.assign(console, keep);
  }
});

test('Worker：知らない道は 404、生きているかは /v1/health', async () => {
  const E = env();
  assert.equal((await call(E, token(), null, { method: 'GET', path: '/v1/health' })).status, 200);
  assert.equal((await call(E, token(), null, { method: 'GET', path: '/v1/sync' })).status, 404);
  assert.equal((await call(E, token(), null, { method: 'POST', path: '/admin' })).status, 404);
});

// ============================================================
// 監査で見つかったもの
// ============================================================

test('Worker（監査 H3）：既定では誰も使えない。誰でも使えるようにしたときも、1日に増やせる人数を絞る', async () => {
  const closed = { DB: makeD1() };
  assert.equal((await call(closed, token(), { since: 0 })).status, 403);
  const E = env({ NEW_USERS_PER_DAY: '2' });
  const a = token(), b = token();
  assert.equal((await call(E, a, { since: 0 })).status, 200);
  assert.equal((await call(E, b, { since: 0 })).status, 200);
  const c = await call(E, token(), { since: 0 });
  assert.equal(c.status, 429);
  assert.equal(c.j.error, 'busy');
  assert.equal(E.DB.raw.prepare('SELECT COUNT(*) AS n FROM users').get().n, 2);
  /* 前からいる人は使える。次の日はまた増やせる */
  assert.equal((await call(E, a, { since: 0 })).status, 200);
  assert.equal((await call(E, token(), { since: 0 }, { now: T0 + 86400000 })).status, 200);
});

test('Worker（監査 H3）：同じ人が同時に送っても、生きているレコードの上限をすり抜けない', async () => {
  const E = env({ MAX_RECORDS: '5' });
  const t = token();
  await call(E, t, { since: 0 });
  const batch = () => ({ since: 0, push: Array.from({ length: 5 }, (_, i) => rec(randomUUID(), T0 - 100 + i)) });
  const rs = await Promise.all([1, 2, 3, 4].map(() => call(E, t, batch())));
  const live = E.DB.raw.prepare('SELECT COUNT(*) AS n FROM records WHERE deleted_at IS NULL').get().n;
  assert.equal(live, 5);
  assert.equal(rs.reduce((n, r) => n + r.j.accepted.length, 0), 5);
  assert.equal(rs.reduce((n, r) => n + r.j.invalid.filter((x) => x.error === 'limit').length, 0), 15);
  /* 上限でも、書き換えと削除は受ける */
  const one = E.DB.raw.prepare('SELECT id FROM records LIMIT 1').get().id;
  assert.equal((await call(E, t, { since: 0, push: [rec(one, T0 + 1)] })).j.accepted.length, 1);
  assert.equal((await call(E, t, { since: 0, push: [rec(one, T0 + 2, { deleted: true })] })).j.accepted.length, 1);
});

test('Worker（監査 H1）：片付けたあと、200件を超える全件の取り直しが最後まで進む（同じページを繰り返さない）', async () => {
  const E = env();
  const t = token();
  const DAY = 86400000;
  const old = T0 - 40 * DAY;
  const ids = Array.from({ length: 205 }, () => randomUUID());
  for (let i = 0; i < ids.length; i += 100) {
    await call(E, t, { since: 0, push: ids.slice(i, i + 100).map((id, j) => rec(id, old + i + j)) }, { now: old + 1000 });
  }
  await call(E, t, { since: 0, push: [rec(ids[0], old + 500, { deleted: true })] }, { now: old + 2000 });
  await cleanup(invocation(E), T0);
  /* 新しい端末：0 から全件を取り直す */
  let since = 0, full = 0, rounds = 0;
  const got = new Set();
  for (;;) {
    const r = await call(E, t, { since, full });
    rounds++;
    if (r.j.reset) full = r.j.floor;
    r.j.records.forEach((x) => got.add(x.id));
    since = r.j.cursor;
    if (!r.j.more) break;
    assert.ok(rounds < 5, '同じページを繰り返している');
  }
  assert.equal(got.size, 204);
  /* 終わった目印は片付けた所より後。次からはふつうの差分で、もう取り直さない */
  assert.ok(since >= full);
  const next = await call(E, t, { since });
  assert.equal(next.j.reset, false);
  assert.equal(next.j.records.length, 0);
});

test('Worker（監査 H1）：取り直しの途中で新しく片付けたら、始めからやり直させる', async () => {
  const E = env({ PULL_LIMIT: '2' });
  const t = token();
  const DAY = 86400000;
  const ids = Array.from({ length: 5 }, () => randomUUID());
  await call(E, t, { since: 0, push: ids.map((id, i) => rec(id, T0 - 40 * DAY + i)) }, { now: T0 - 40 * DAY + 100 });
  const p1 = await call(E, t, { since: 0, full: 0 });
  assert.equal(p1.j.more, true);
  await call(E, t, { since: 0, push: [rec(ids[4], T0 - 39 * DAY, { deleted: true })] }, { now: T0 - 39 * DAY + 10 });
  await cleanup(invocation(E), T0);
  const p2 = await call(E, t, { since: p1.j.cursor, full: p1.j.floor });
  assert.equal(p2.j.reset, true);
  assert.ok(p2.j.floor > p1.j.floor);
});

test('Worker（監査 M1）：送った分で片付けが走ったら、同じ返事で取り直しを知らせる', async () => {
  const E = env({ MAX_ROWS: '6', MAX_RECORDS: '100' });
  const t = token();
  const ids = Array.from({ length: 6 }, () => randomUUID());
  await call(E, t, { since: 0, push: ids.map((id, i) => rec(id, T0 - 1000 + i)) });
  const before = (await call(E, t, { since: 0 })).j.cursor;
  await call(E, t, { since: before, push: ids.slice(0, 4).map((id, i) => rec(id, T0 - 500 + i, { deleted: true })) });
  /* 古い目印のまま送る端末。送った分で行があふれ、削除の印が片付けられる */
  const r = await call(E, t, { since: before, push: [rec(randomUUID(), T0 - 10)] });
  assert.ok(Number(E.DB.raw.prepare('SELECT pruned_sut AS p FROM users').get().p) > before);
  assert.equal(r.j.reset, true);
});

test('Worker（監査 M1）：最後の行を片付けても、受付の値は後ろに戻らない（配った目印と同じ値を2度付けない）', async () => {
  const E = env();
  const t = token();
  const DAY = 86400000;
  const a = randomUUID(), b = randomUUID();
  await call(E, t, { since: 0, push: [rec(a, T0 - 40 * DAY)] }, { now: T0 - 40 * DAY + 10 });
  /* 遅れて届いた古い削除。受付の値はいちばん大きい */
  await call(E, t, { since: 0, push: [rec(b, T0 - 39 * DAY, { deleted: true })] }, { now: T0 - 30 });
  const cur = (await call(E, t, { since: 0 }, { now: T0 - 20 })).j.cursor;
  await cleanup(invocation(E), T0);
  const w = await call(E, t, { since: 0, push: [rec(randomUUID(), T0 - 5)] }, { now: T0 - 20 });
  assert.ok(w.j.accepted[0].server_updated_at > cur);
  const pulled = await call(E, t, { since: cur }, { now: T0 });
  assert.equal(pulled.j.records.length, 1);
});

// ============================================================
// 再監査で見つかったもの
// ============================================================

test('Worker（再監査）：始めてすぐ消すのを繰り返しても、1日の人数の上限をすり抜けない。知らないトークンで消しても控えは増えない', async () => {
  const E = env({ NEW_USERS_PER_DAY: '2' });
  for (let i = 0; i < 2; i++) {
    const t = token();
    assert.equal((await call(E, t, { since: 0 })).status, 200);
    assert.equal((await call(E, t, null, { method: 'DELETE', path: '/v1/data' })).status, 200);
  }
  assert.equal((await call(E, token(), { since: 0 })).status, 429);
  for (let i = 0; i < 5; i++) await call(E, token(), null, { method: 'DELETE', path: '/v1/data' });
  assert.equal(E.DB.raw.prepare('SELECT COUNT(*) AS n FROM revoked').get().n, 2);
});

test('Worker（再監査）：上限ちょうどで、同じ id の書き換え・削除・別の新規が重なっても上限を超えない', async () => {
  const E = env({ MAX_RECORDS: '2' });
  const t = token();
  const a = randomUUID(), b = randomUUID();
  await call(E, t, { since: 0, push: [rec(a, T0 - 100), rec(b, T0 - 99)] });
  /* a を消す・消した a を古い版のつもりで書き換える・別の新規、を同時に */
  await Promise.all([
    call(E, t, { since: 0, push: [rec(a, T0 - 50, { deleted: true })] }),
    call(E, t, { since: 0, push: [rec(a, T0 - 40)] }),
    call(E, t, { since: 0, push: [rec(randomUUID(), T0 - 30)] })
  ]);
  assert.ok(E.DB.raw.prepare('SELECT COUNT(*) AS n FROM records WHERE deleted_at IS NULL').get().n <= 2);
});

// ============================================================
// 総点検で見つけた所
// ============================================================

test('Worker（総点検）：200件を送っても、Free プランの上限（1回の呼び出しで SQL 50回）に収まる。前からある分・上限で断る分が混ざっても同じ', async () => {
  const E = env({ MAX_RECORDS: '150' });
  const t = token();
  const ids = Array.from({ length: 200 }, () => randomUUID());
  const first = await call(E, t, { since: 0, push: ids.slice(0, 100).map((id) => rec(id, T0 - 1000)) });
  assert.equal(first.status, 200);
  assert.equal(first.j.accepted.length, 100);
  /* 受付の番号は1件ずつ増える（同じ番号があると、ほかの端末がページの切れ目で取りこぼす） */
  assert.equal(new Set(first.j.accepted.map((a) => a.server_updated_at)).size, 100);
  const push = ids.map((id, i) => rec(id, i < 50 ? T0 - 2000 : T0 - 500));
  const r = await call(E, t, { since: 0, push }, { now: T0 + 1 });
  assert.equal(r.status, 200);
  assert.equal(r.j.rejected.length, 50, 'サーバーの方が新しい分');
  assert.equal(r.j.accepted.length, 100, '書き換え 50 ＋ 上限まで足した 50');
  assert.equal(r.j.invalid.length, 50);
  assert.ok(r.j.invalid.every((x) => x.error === 'limit'));
  assert.equal(E.DB.raw.prepare('SELECT COUNT(*) AS n FROM records').get().n, 150);
});

test('Worker（総点検）：毎日の片付けは、100人分あっても1回の呼び出しで終わる。片付けた所は人ごとに控える', async () => {
  const E = env({ NEW_USERS_PER_DAY: '1000' });
  const old = T0 - 40 * 86400000;
  const toks = Array.from({ length: 100 }, token);
  const suts = [];
  for (const t of toks) {
    const id = randomUUID();
    const r = await call(E, t, { since: 0, push: [rec(id, old, { deleted: true }), rec(randomUUID(), old)] }, { now: old + 5 });
    suts.push(r.j.accepted[0].server_updated_at);
  }
  assert.equal(await cleanup(invocation(E), T0), 100);
  assert.equal(E.DB.raw.prepare('SELECT COUNT(*) AS n FROM records').get().n, 100, '生きている分は残る');
  assert.equal(E.DB.raw.prepare('SELECT pruned_sut AS s FROM users WHERE user_id = ?').get(await sha256Hex(toks[7])).s, suts[7]);
  assert.equal(await cleanup(invocation(E), T0), 0);
});

// ============================================================
// ログイン（ID とパスワードで、包んだ同期キーを受け取る）
// ============================================================

const wrapped = () => ({ iv: b64u(randomBytes(12)), ct: b64u(randomBytes(48)) });
const loginBody = (name, auth) => Object.assign({ name, auth }, wrapped());
const L = { path: '/v1/login' };

test('ログイン：決めた ID と印が合うときだけ、包んだ同期キーを返す。違うときは理由を分けずに断る', async () => {
  const E = env();
  const t = token(), name = token(), auth = token();
  assert.equal((await call(E, t, loginBody(name, auth), { ...L, method: 'PUT' })).j.error, 'sync_first', '同期していない人は決められない');
  await call(E, t, { since: 0 });
  const b = loginBody(name, auth);
  assert.equal((await call(E, t, b, { ...L, method: 'PUT' })).status, 200);
  const ok = await call(E, null, { name, auth }, L);
  assert.deepEqual(ok.j, { ok: true, iv: b.iv, ct: b.ct });
  const wrong = await call(E, null, { name, auth: token() }, L);
  const none = await call(E, null, { name: token(), auth }, L);
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.j, none.j, 'ID があるかどうかは分からない');
  /* 印もトークンも、そのままの形ではどこにも残らない */
  const dump = JSON.stringify(E.DB.raw.prepare('SELECT * FROM logins').all()) + JSON.stringify(E.DB.raw.prepare('SELECT * FROM hits').all());
  assert.ok(!dump.includes(auth) && !dump.includes(t));
});

test('ログイン：形の違うもの・トークンの無い設定・よそのオリジンは断る', async () => {
  const E = env();
  const t = token();
  await call(E, t, { since: 0 });
  assert.equal((await call(E, null, loginBody(token(), token()), { ...L, method: 'PUT' })).status, 401);
  assert.equal((await call(E, null, null, { ...L, method: 'DELETE' })).status, 401);
  for (const bad of [{}, [], { name: 'x', auth: token() }, { name: token() }]) assert.equal((await call(E, null, bad, L)).status, 400);
  for (const p of [{ iv: 'a' }, { ct: 'a'.repeat(63) }, { name: 1 }, { auth: null }]) {
    assert.equal((await call(E, t, Object.assign(loginBody(token(), token()), p), { ...L, method: 'PUT' })).status, 400);
  }
  assert.equal((await call(E, null, 'x'.repeat(3000), L)).status, 413);
  assert.equal((await call(E, null, { name: token(), auth: token() }, { ...L, origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(E, null, null, { ...L, method: 'GET' })).status, 401);
  assert.equal((await call(E, t, '{}', { ...L, method: 'PATCH' })).status, 404);
  assert.match(corsMethods(await handle(new Request('https://x.workers.dev/v1/login', { method: 'OPTIONS', headers: { Origin: ORIGIN } }), invocation(E), T0)), /PUT/);
});
const corsMethods = (res) => res.headers.get('Access-Control-Allow-Methods');

test('ログイン：決め直すと前のものは使えない。ほかの人の ID は奪えず、そのとき自分の前の分は残る', async () => {
  const E = env();
  const a = token(), b = token(), nameA = token(), nameB = token(), authA = token(), authB = token();
  for (const t of [a, b]) await call(E, t, { since: 0 });
  await call(E, a, loginBody(nameA, authA), { ...L, method: 'PUT' });
  await call(E, b, loginBody(nameB, authB), { ...L, method: 'PUT' });
  const steal = await call(E, b, loginBody(nameA, authB), { ...L, method: 'PUT' });
  assert.equal(steal.status, 409);
  assert.equal(steal.j.error, 'taken');
  assert.equal((await call(E, null, { name: nameA, auth: authA }, L)).status, 200);
  assert.equal((await call(E, null, { name: nameB, auth: authB }, L)).status, 200);
  /* 同じ ID でパスワードだけ変える */
  const auth2 = token();
  await call(E, a, loginBody(nameA, auth2), { ...L, method: 'PUT' });
  assert.equal((await call(E, null, { name: nameA, auth: authA }, L)).status, 401);
  assert.equal((await call(E, null, { name: nameA, auth: auth2 }, L)).status, 200);
  /* ID も変える */
  const name2 = token();
  await call(E, a, loginBody(name2, auth2), { ...L, method: 'PUT' });
  assert.equal((await call(E, null, { name: nameA, auth: auth2 }, L)).status, 401);
  assert.equal(E.DB.raw.prepare('SELECT COUNT(*) AS n FROM logins').get().n, 2, '1人に1つ');
  /* 決めてあるかは、自分の分だけ分かる */
  assert.deepEqual((await call(E, a, null, { ...L, method: 'GET' })).j, { ok: true, name: name2 });
  assert.deepEqual((await call(E, b, null, { ...L, method: 'GET' })).j, { ok: true, name: nameB });
  /* やめる */
  assert.equal((await call(E, a, null, { ...L, method: 'DELETE' })).status, 200);
  assert.equal((await call(E, null, { name: name2, auth: auth2 }, L)).status, 401);
  assert.deepEqual((await call(E, a, null, { ...L, method: 'GET' })).j, { ok: true, name: null });
  assert.equal((await call(E, null, { name: nameB, auth: authB }, L)).status, 200, 'ほかの人の分は消えない');
});

test('ログイン：試せる回数は ID ごとに1日30回、IP ごとに1分10回。IP を変えても、毎日の片付けをはさんでも数えは続く', async () => {
  const E = env();
  const t = token(), name = token(), auth = token();
  await call(E, t, { since: 0 });
  await call(E, t, loginBody(name, auth), { ...L, method: 'PUT' });
  const day = Math.floor(T0 / 86400000) * 86400000;
  for (let i = 0; i < 30; i++) assert.equal((await call(E, null, { name, auth: token() }, { ...L, ip: '10.0.0.' + i, now: day + i * 1000 })).status, 401);
  await cleanup(invocation(E), day + 20 * 3600000);
  const over = await call(E, null, { name, auth }, { ...L, ip: '10.0.1.1', now: day + 21 * 3600000 });
  assert.equal(over.status, 429, '合っていても断る');
  assert.equal((await call(E, t, { since: 0 }, { now: day + 21 * 3600000 })).status, 200, 'もうつないである端末の同期は止まらない');
  assert.equal((await call(E, null, { name, auth }, { ...L, now: day + 86400000 + 1000 })).status, 200, '次の日は試せる');
  const st = [];
  for (let i = 0; i < 11; i++) st.push((await call(E, null, { name: token(), auth }, { ...L, ip: '10.9.9.9' })).status);
  assert.deepEqual(st, Array(10).fill(401).concat(429));
});

test('ログイン：「完全に消す」でログインも消え、もう決められない。許していない人はログインでも使えない', async () => {
  const E = env();
  const t = token(), name = token(), auth = token();
  await call(E, t, { since: 0 });
  await call(E, t, loginBody(name, auth), { ...L, method: 'PUT' });
  const closed = Object.assign({}, E, { OPEN_REGISTRATION: '0', ALLOWED_USER_IDS: 'f'.repeat(64) });
  assert.equal((await call(closed, null, { name, auth }, L)).status, 403);
  await call(E, t, null, { path: '/v1/data', method: 'DELETE' });
  assert.equal(E.DB.raw.prepare('SELECT COUNT(*) AS n FROM logins').get().n, 0);
  assert.equal((await call(E, null, { name, auth }, L)).status, 401);
  assert.equal((await call(E, t, loginBody(name, auth), { ...L, method: 'PUT' })).status, 410);
});
