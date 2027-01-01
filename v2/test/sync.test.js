/*
 * 端末内保存（js/local）・LWW のつき合わせ（js/sync/merge.js）・同期（js/sync/engine.js）のテスト。
 * 同期は本物の Worker（worker/src/index.js）を同じプロセスで動かし、D1 は node:sqlite で本物の SQL を回す。
 * 端末は保存領域（localStorage）を差し替えて、2〜3台に見立てる。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
global.Domain = require('../shared/domain.js');

const imp = (p) => import(pathToFileURL(path.join(__dirname, p)).href);
let db, backend, newId, merge, records, sync, transfer, e2ee, W, D1;
/* 実際に決めてある同期先。テストの間は空にして、作り物の同期先を使う */
let REAL_ENDPOINTS;

class LS {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}

const devices = new Map();
/* 端末を切り替える。モジュールの中の控え（読み込んだレコード・作った鍵）も捨てて、その端末の保存領域から読み直す */
function use(name) {
  if (!devices.has(name)) devices.set(name, new LS());
  /* 画面も手元（localhost）で開いている見立て。手元の http の同期先は、そのときだけ使える */
  global.window = { localStorage: devices.get(name), location: { hostname: 'localhost' } };
  db.reset();
  sync.resetSync();
}

const EP = 'http://localhost:8787';
const net = { down: false, now: null, count: 0, failAt: 0 };
let ENV;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const api = (a, args) => backend.route(a, args || {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const names = () => api('getData').companies.map((c) => c.name).sort();
const serverRows = () => ENV.DB.raw.prepare('SELECT * FROM records').all();

test.before(async () => {
  db = await imp('../js/local/db.js');
  backend = await imp('../js/local/backend.js');
  newId = (await imp('../js/local/records.js')).newId;
  merge = await imp('../js/sync/merge.js');
  records = await imp('../js/sync/records.js');
  sync = await imp('../js/sync/engine.js');
  REAL_ENDPOINTS = sync.SYNC_ENDPOINTS.splice(0);
  transfer = await imp('../js/local/transfer.js');
  e2ee = await imp('../js/e2ee.js');
  W = await imp('../../worker/src/index.js');
  D1 = await imp('../../worker/test/d1.js');
  sync.setFetch(async (url, o) => {
    net.count++;
    if (net.before) await net.before(net.count);
    if (net.down || (net.failAt && net.count === net.failAt)) throw new TypeError('offline');
    const req = new Request(url, { method: o.method, headers: Object.assign({ Origin: 'http://localhost:8788' }, o.headers), body: o.body });
    return W.handle(req, D1.invocation(ENV), net.now ? net.now() : Date.now());
  });
});

test.beforeEach(() => {
  devices.clear();
  ENV = { DB: D1.makeD1(), OPEN_REGISTRATION: '1', ALLOWED_ORIGINS: 'http://localhost:*' };
  net.down = false;
  net.now = null;
  net.count = 0;
  net.failAt = 0;
  net.before = null;
});

// ============================================================
// LWW のつき合わせ（純粋な関数）
// ============================================================

test('LWW：新しい updated_at が勝つ。同じ時刻で手元が未送信なら、サーバーの方を正とする', () => {
  const L = { id: 'x', kind: 'c', data: { n: 'L' }, updated_at: 200, deleted_at: null, sut: 5, dirty: true };
  const R = { id: 'x', kind: 'c', data: { n: 'R' }, updated_at: 100, deleted_at: null, sut: 9 };
  assert.equal(merge.mergeOne(L, R).rec, L);
  assert.equal(merge.mergeOne(L, R).changed, false);
  const R2 = Object.assign({}, R, { updated_at: 300 });
  assert.deepEqual(merge.mergeOne(L, R2).rec.data, { n: 'R' });
  assert.equal(merge.mergeOne(L, R2).rec.dirty, false);
  const tie = Object.assign({}, R, { updated_at: 200 });
  assert.deepEqual(merge.mergeOne(L, tie).rec.data, { n: 'R' });
  const clean = Object.assign({}, L, { dirty: false });
  const same = merge.mergeOne(clean, tie);
  assert.equal(same.changed, false);
  assert.equal(same.rec.sut, 9);
  assert.equal(merge.mergeOne(null, R).changed, true);
});

test('LWW：送った返事は、送ったあとに書き換えていなければ未送信の印を外す。全件を取り直したら、送っていない分だけ残す', () => {
  const m = new Map([['a', { id: 'a', updated_at: 10, dirty: true }], ['b', { id: 'b', updated_at: 20, dirty: true }]]);
  const acc = merge.markAccepted(m, [{ id: 'a', updated_at: 10, server_updated_at: 77 }, { id: 'b', updated_at: 19, server_updated_at: 78 }]);
  assert.equal(acc.get('a').dirty, false);
  assert.equal(acc.get('a').sut, 77);
  assert.equal(acc.get('b').dirty, true, '送ったあとに書き換えた分は、まだ送る');
  const r = merge.dropMissing(acc, new Set());
  assert.deepEqual([...r.map.keys()], ['b']);
  assert.deepEqual(r.dropped, ['a']);
  assert.equal(merge.nextStamp({ updated_at: 500 }, 100), 501);
  assert.equal(merge.nextStamp(null, 100.7), 100);
  const old = Date.now() - merge.TOMBSTONE_KEEP_MS - 1000;
  const tm = new Map([['t', { id: 't', deleted_at: old, dirty: false }], ['u', { id: 'u', deleted_at: old, dirty: true }]]);
  assert.deepEqual([...merge.pruneTombstones(tm, Date.now()).keys()], ['u']);
  assert.deepEqual(merge.outbox(new Map([['p', { id: 'p', updated_at: 3, dirty: true }], ['q', { id: 'q', updated_at: 1, dirty: true }], ['r', { id: 'r', updated_at: 2 }]])).map((x) => x.id), ['q', 'p']);
});

// ============================================================
// 端末内の「サーバー」
// ============================================================

test('端末内：どの操作もその場で終わる。id はランダムな UUID、パスワードは一覧に載らず別のレコード', () => {
  use('A');
  const r = api('addCompany', { name: '株式会社エー', stage: 'ES', pw: 'secret-pw', url: 'https://a.example' });
  assert.equal(r.ok, true);
  assert.match(r.company.id, UUID);
  const all = api('getData');
  assert.equal(all.companies.length, 1);
  assert.ok(!JSON.stringify(all).includes('secret-pw'));
  assert.equal(api('getPassword', { id: r.company.id }).pw, 'secret-pw');
  const recs = JSON.parse(window.localStorage.getItem('sk2_db')).recs;
  assert.deepEqual(recs.map((x) => x.kind).sort(), ['c', 'p']);
  assert.ok(recs.every((x) => UUID.test(x.id) && x.dirty));
  assert.ok(!JSON.stringify(recs.find((x) => x.kind === 'c')).includes('secret-pw'));
  /* 引き継ぎと別の選考でもパスワードを写す */
  const s = api('splitCompany', { id: r.company.id, name: '株式会社エー（技術職）' });
  assert.equal(api('getPassword', { id: s.company.id }).pw, 'secret-pw');
  assert.equal(api('setPassword', { id: s.company.id, pw: '' }).ok, true);
  assert.equal(api('getPassword', { id: s.company.id }).pw, '');
});

test('端末内：状態の変わり方は Domain のまま。古い updatedAt の操作は食い違いとして最新を返す', () => {
  use('A');
  const c = api('addCompany', { name: 'B社', stage: 'ES' }).company;
  const r1 = api('mutate', { id: c.id, op: 'done', args: {}, updatedAt: c.updatedAt });
  assert.equal(r1.company.status, 'waiting');
  assert.ok(r1.company.updatedAt > c.updatedAt);
  const stale = api('mutate', { id: c.id, op: 'pass', args: {}, updatedAt: c.updatedAt });
  assert.equal(stale.ok, false);
  assert.equal(stale.conflict, true);
  assert.equal(stale.company.status, 'waiting');
  /* できない操作は、Domain の文言で断る。何も書かない */
  const before = window.localStorage.getItem('sk2_db');
  const bad = api('mutate', { id: c.id, op: 'done', args: {}, updatedAt: r1.company.updatedAt });
  assert.equal(bad.ok, false);
  assert.equal(window.localStorage.getItem('sk2_db'), before);
  assert.equal(api('addCompany', { name: 'B社', stage: 'ES' }).error, 'その名前はすでに登録されています。');
  assert.equal(api('nope').ok, false);
});

test('端末内：面接の締切を入れると予定がつながる。会社を消すと予定とパスワードも論理削除になり、中身は残らない', () => {
  use('A');
  const c = api('addCompany', { name: 'C社', stage: '面接', pw: 'pw-c' }).company;
  const r = api('mutate', { id: c.id, op: 'setDue', args: { dueAt: '2027-01-10T10:00', hasTime: true }, updatedAt: c.updatedAt });
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].link, 'due');
  const ev = api('addEvent', { companyId: c.id, kind: '説明会', startAt: '2027-01-05T13:00' });
  assert.equal(ev.events.length, 2);
  assert.equal(api('deleteCompany', { id: c.id }).ok, true);
  const recs = JSON.parse(window.localStorage.getItem('sk2_db')).recs;
  assert.equal(recs.length, 4);
  assert.ok(recs.every((x) => x.deleted_at && x.data === null && x.dirty));
  assert.ok(!window.localStorage.getItem('sk2_db').includes('C社'));
  assert.ok(!window.localStorage.getItem('sk2_db').includes('pw-c'));
  assert.equal(api('getData').companies.length, 0);
});

// ============================================================
// 書き出しと読み込み
// ============================================================

test('読み込み：id をランダムな UUID に振り直して予定をつなぎ直す。知らない項目は入れない', () => {
  use('A');
  const file = {
    companies: [
      { id: 'c_111', name: '夏の会社', term: '夏インターン', status: 'todo', stage: 'ES', cal: { due: { id: 'x@google.com' } }, pw: 'leak', evil: '<script>', route: ['ES', 'テスト', '面接', 'インターン'] },
      { id: 'c_222', name: '本選考の会社', term: '本選考', status: 'failed', stage: '面接', lostStage: '面接' },
      { id: 'c_333', name: '' }
    ],
    events: [
      { id: 'e_1', companyId: 'c_111', kind: '説明会', startAt: '2027-02-01T10:00' },
      { id: 'e_2', companyId: 'c_999', kind: '面接', startAt: '2027-02-02T10:00' },
      { id: 'e_3', companyId: 'c_222', kind: '面接', startAt: 'きのう' }
    ]
  };
  const p = transfer.parseImport(file);
  assert.equal(p.companies.length, 2);
  assert.equal(p.events.length, 1);
  assert.equal(p.skipped, 3);
  assert.ok(p.companies.every((c) => UUID.test(c.id)));
  assert.equal(p.events[0].companyId, p.companies[0].id);
  assert.match(p.events[0].id, UUID);
  assert.equal(p.companies[0].term, 'インターン');
  for (const k of ['cal', 'pw', 'evil']) assert.ok(!(k in p.companies[0]), k);
  const res = transfer.importInto(p, 'merge');
  assert.equal(res.added, 2);
  assert.deepEqual(names(), ['夏の会社', '本選考の会社']);
  /* もう一度「統合」で読むと、同じ区分の同じ名前は足さない */
  assert.equal(transfer.importInto(transfer.parseImport(file), 'merge').dup, 2);
  /* 置き換えなら、今の分を消してから */
  transfer.importInto(transfer.parseImport({ companies: [{ name: 'だけ' }] }), 'replace');
  assert.deepEqual(names(), ['だけ']);
  assert.throws(() => transfer.parseImport({ format: 'other', companies: [] }), /このアプリ/);
  assert.throws(() => transfer.parseImport([]), /読み込めない/);
  assert.throws(() => transfer.parseImport({ companies: 'x' }), /会社の一覧/);
});

test('書き出し：パスワードは選んだときだけ入れる。書き出したものを読み込むと元どおり', () => {
  use('A');
  const c = api('addCompany', { name: 'D社', stage: 'ES', pw: 'pw-d' }).company;
  api('addEvent', { companyId: c.id, kind: '説明会', startAt: '2027-03-01T10:00' });
  const plain = transfer.exportData(false);
  assert.equal(plain.format, transfer.FORMAT);
  assert.ok(!JSON.stringify(plain).includes('pw-d'));
  const full = transfer.exportData(true);
  assert.deepEqual(full.passwords, [{ companyId: c.id, pw: 'pw-d' }]);
  use('B');
  transfer.importInto(transfer.parseImport(JSON.parse(JSON.stringify(full))), 'replace');
  const got = api('getData');
  assert.equal(got.companies[0].name, 'D社');
  assert.notEqual(got.companies[0].id, c.id);
  assert.equal(got.events[0].companyId, got.companies[0].id);
  assert.equal(api('getPassword', { id: got.companies[0].id }).pw, 'pw-d');
});

// ============================================================
// 同期（本物の Worker と D1）
// ============================================================

async function linked(name, key) {
  use(name);
  sync.setSync(EP, key);
}

test('同期：オフラインでも追加・編集・削除はすぐ端末に入り、未送信キューに積まれる。つながったら送り、別の端末で読める', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  net.down = true;
  const c = api('addCompany', { name: 'オフライン商事', stage: 'ES', pw: 'off-pw' }).company;
  const w = api('mutate', { id: c.id, op: 'done', args: {}, updatedAt: c.updatedAt }).company;
  const gone = api('addCompany', { name: '消す会社', stage: 'ES' }).company;
  api('deleteCompany', { id: gone.id });
  assert.equal(names().length, 1);
  assert.equal(db.outbox().length, 3, '会社2件（1件は削除の印）とパスワード');
  assert.equal(await sync.syncNow('test'), false);
  assert.match(sync.status().error, /つながりません/);
  assert.equal(db.outbox().length, 3, '送れなかった分は残る');
  net.down = false;
  await sync.syncNow('test');
  assert.equal(db.outbox().length, 0);
  assert.equal(sync.status().error, '');
  await linked('B', KEY);
  assert.equal(await sync.syncNow('test'), true);
  const got = api('getData');
  assert.deepEqual(got.companies.map((x) => [x.name, x.status]), [['オフライン商事', 'waiting']]);
  assert.equal(got.companies[0].updatedAt, w.updatedAt);
  assert.equal(api('getPassword', { id: c.id }).pw, 'off-pw');
});

test('同期：サーバーには暗号文しか残らない（会社名・パスワード・種類が読めない）。論理削除は空データで上書き', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  const c = api('addCompany', { name: 'ゼロ知識株式会社', stage: '面接', pw: 'zk-pw', industry: '金融' }).company;
  api('mutate', { id: c.id, op: 'setDue', args: { dueAt: '2027-05-01T10:00', hasTime: true }, updatedAt: c.updatedAt });
  await sync.syncNow('test');
  const dump = JSON.stringify(serverRows());
  for (const s of ['ゼロ知識', 'zk-pw', '金融', '面接', '"k":"c"', 'companyId', KEY]) assert.ok(!dump.includes(s), s);
  assert.ok(serverRows().every((r) => UUID.test(r.id)));
  const before = serverRows().find((r) => r.id === c.id).ct.length;
  api('deleteCompany', { id: c.id });
  await sync.syncNow('test');
  const rows = serverRows();
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.deleted_at && r.ct.length === 22));
  assert.ok(before > 22);
});

test('同期：同じ会社を2台でオフライン編集したら、後で書いた方が両方に残る（LWW）。別のレコードの変更はどちらも消えない', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  const c = api('addCompany', { name: 'ぶつかり商事', stage: 'ES' }).company;
  await sync.syncNow('test');
  await linked('B', KEY);
  await sync.syncNow('test');
  net.down = true;
  /* A が先に業種を直し、B があとで締切を直す（どちらもオフライン） */
  use('A');
  const a1 = api('getData').companies[0];
  api('mutate', { id: c.id, op: 'setIndustry', args: { industry: '商社' }, updatedAt: a1.updatedAt });
  await new Promise((r) => setTimeout(r, 5));
  use('B');
  const b1 = api('getData').companies[0];
  api('mutate', { id: c.id, op: 'setDue', args: { dueAt: '2027-06-01' }, updatedAt: b1.updatedAt });
  /* 予定は会社とは別のレコードなので、A で足した予定は残る */
  use('A');
  api('addEvent', { companyId: c.id, kind: '説明会', startAt: '2027-06-10T10:00' });
  net.down = false;
  use('A'); await sync.syncNow('test');
  use('B'); await sync.syncNow('test');
  use('A'); await sync.syncNow('test');
  for (const d of ['A', 'B']) {
    use(d);
    const x = api('getData');
    assert.equal(x.companies[0].dueAt, '2027-06-01T23:59', d + '：後で書いた B の締切');
    assert.equal(x.companies[0].industry, '', d + '：先に書いた A の業種は、会社ごと後の方に負ける');
    assert.equal(x.events.length, 1, d + '：予定は消えない');
  }
});

test('同期：遅れて届いたオフラインの変更（古い updated_at）も、先に目印を進めた端末が取りこぼさない', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  const x = api('addCompany', { name: '先の会社', stage: 'ES' }).company;
  await sync.syncNow('test');
  await linked('C', KEY);
  await sync.syncNow('test');
  /* B は昨日からオフライン。昨日の時刻で書いた変更がある */
  await linked('B', KEY);
  await sync.syncNow('test');
  net.down = true;
  db.setOffset(-86400000);
  api('addCompany', { name: '昨日の会社', stage: 'ES' });
  db.setOffset(0);
  net.down = false;
  /* その間に A が書いて送り、C が取って目印を進める */
  use('A');
  const a = api('getData').companies.find((c) => c.id === x.id);
  api('mutate', { id: x.id, op: 'setIndustry', args: { industry: 'IT' }, updatedAt: a.updatedAt });
  await sync.syncNow('test');
  use('C');
  await sync.syncNow('test');
  const cursorC = sync.meta().cursor;
  /* B がやっとつながる。昨日の updated_at でも、サーバーは今の受付の値を付ける */
  use('B');
  await sync.syncNow('test');
  use('C');
  await sync.syncNow('test');
  assert.ok(sync.meta().cursor > cursorC);
  assert.deepEqual(names(), ['先の会社', '昨日の会社']);
});

test('同期：サーバーで暗号文や時刻を書き換えられたレコードは取り込まず、知らせる。ほかのレコードは取り込む', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  const a = api('addCompany', { name: '本物', stage: 'ES' }).company;
  const b = api('addCompany', { name: 'いじられる', stage: 'ES' }).company;
  await sync.syncNow('test');
  ENV.DB.raw.prepare('UPDATE records SET updated_at = updated_at - 5 WHERE id = ?').run(b.id);
  await linked('B', KEY);
  await sync.syncNow('test');
  assert.deepEqual(names(), ['本物']);
  assert.match(sync.status().error, /読めないデータが 1 件/);
  const log = JSON.parse(window.localStorage.getItem('sk2_netlog'));
  assert.equal(log[log.length - 1].ng, 1);
  /* 暗号文の差し替え（別のレコードの暗号文を持ってくる）も見分ける */
  const ctA = ENV.DB.raw.prepare('SELECT iv, ct FROM records WHERE id = ?').get(a.id);
  ENV.DB.raw.prepare('UPDATE records SET iv = ?, ct = ? WHERE id = ?').run(ctA.iv, ctA.ct, b.id);
  await linked('C', KEY);
  await sync.syncNow('test');
  assert.deepEqual(names(), ['本物']);
  /* 違う同期キーの端末は、何も読めない（別の人として扱われ、データも見えない） */
  await linked('D', e2ee.newSyncKey());
  await sync.syncNow('test');
  assert.deepEqual(names(), []);
});

test('同期：見回りは、何も変わらなければ記録も知らせもしない。届いたとき・つながらなくなったとき・直ったときだけ、1回ずつ残す', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  api('addCompany', { name: 'A社', stage: 'ES' });
  await sync.syncNow('test');
  await linked('B', KEY);
  await sync.syncNow('test');
  let told = 0;
  const watch = () => { told = 0; sync.onStatus(() => { told++; }); };
  const log = () => JSON.parse(window.localStorage.getItem('sk2_netlog') || '[]').length;
  watch();
  let n = log();
  const sent = net.count, last = sync.meta().last;
  await sleep(5);
  for (let i = 0; i < 3; i++) await sync.patrol();
  assert.equal(net.count, sent + 3, '通信はしている');
  assert.ok(sync.meta().last > last);
  assert.deepEqual([log() - n, told], [0, 0]);

  /* ほかの端末で足した分は、見回りで届く */
  use('A');
  api('addCompany', { name: 'B社', stage: 'ES' });
  await sync.syncNow('test');
  use('B');
  watch();
  n = log();
  assert.equal(await sync.patrol(), true);
  assert.deepEqual(names(), ['A社', 'B社']);
  assert.deepEqual([log() - n, told], [1, 1]);

  /* つながらない間は、最初の1回だけ。つながったら1回 */
  net.down = true;
  for (let i = 0; i < 3; i++) await sync.patrol();
  assert.deepEqual([log() - n, told], [2, 2]);
  assert.ok(sync.status().error);
  net.down = false;
  for (let i = 0; i < 3; i++) await sync.patrol();
  assert.deepEqual([log() - n, told], [3, 3]);
  assert.equal(sync.status().error, '');

  /* 見回りの最中にふつうの同期を頼まれたら、そちらに合わせて残す */
  const p = sync.patrol();
  sync.syncNow('test');
  await p;
  assert.equal(told, 4);
  /* 手元の変更も、見回りで送る */
  api('addCompany', { name: 'C社', stage: 'ES' });
  await sync.patrol();
  assert.equal(sync.status().pending, 0);
  assert.equal(told, 5);
});

test('同期：ほかの端末で消した会社は、こちらでも消える。古い削除の印を片付けたあとは全件を取り直して合わせる', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  const keep = api('addCompany', { name: '残る', stage: 'ES' }).company;
  const gone = api('addCompany', { name: '消える', stage: 'ES' }).company;
  await sync.syncNow('test');
  await linked('B', KEY);
  await sync.syncNow('test');
  await linked('C', KEY);
  await sync.syncNow('test');
  use('A');
  api('deleteCompany', { id: gone.id });
  await sync.syncNow('test');
  use('B');
  await sync.syncNow('test');
  assert.deepEqual(names(), ['残る']);
  /* C は長く開いていなかった。その間にサーバーが削除の印を片付けた */
  await W.cleanup(D1.invocation(ENV), Date.now() + 40 * 86400000);
  assert.equal(serverRows().length, 1);
  use('C');
  assert.deepEqual(names(), ['残る', '消える']);
  await sync.syncNow('test');
  assert.deepEqual(names(), ['残る']);
  assert.equal(api('getData').companies[0].id, keep.id);
});

/* syncfuzz.test.js が見つけたもの。直すには、休んでいた端末が送る前に取り直すよう同期の順番を変える必要がある */
/* 今の端末を、最後の同期から40日たったことにする */
function away() {
  const m = JSON.parse(window.localStorage.getItem('sk2_sync_meta'));
  window.localStorage.setItem('sk2_sync_meta', JSON.stringify(Object.assign(m, { last: Date.now() - 40 * 86400000 })));
}

test('30日より長くつながらなかった端末に送っていない変更があっても、ほかの端末で消した会社は戻らない', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  const c = api('addCompany', { name: '消した会社', stage: 'ES' }).company;
  await sync.syncNow('test');
  await linked('B', KEY);
  await sync.syncNow('test');
  api('mutate', { id: c.id, op: 'setIndustry', args: { industry: 'IT' }, updatedAt: c.updatedAt });
  await new Promise((r) => setTimeout(r, 5));
  use('A');
  api('deleteCompany', { id: c.id });
  await sync.syncNow('test');
  await W.cleanup(D1.invocation(ENV), Date.now() + 40 * 86400000);
  use('B');
  away();
  /* 休んでいる間に作った会社は、消えずに届く */
  api('addCompany', { name: '新しい会社', stage: 'ES' });
  for (const d of ['B', 'A', 'B']) { use(d); await sync.syncNow('test'); }
  assert.deepEqual(names(), ['新しい会社']);
  use('A');
  assert.deepEqual(names(), ['新しい会社']);
  assert.equal(serverRows().length, 1);
});

test('30日より長くつながらなかった端末でパスワードを直していても、消した会社のパスワードは残らない', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  const c = api('addCompany', { name: '消した会社', stage: 'ES', pw: 'pw-old' }).company;
  await sync.syncNow('test');
  await linked('B', KEY);
  await sync.syncNow('test');
  api('setPassword', { id: c.id, pw: 'pw-late' });
  await new Promise((r) => setTimeout(r, 5));
  use('A');
  api('deleteCompany', { id: c.id });
  await sync.syncNow('test');
  await W.cleanup(D1.invocation(ENV), Date.now() + 40 * 86400000);
  use('B');
  away();
  await sync.syncNow('test');
  assert.deepEqual(names(), []);
  assert.ok(!window.localStorage.getItem('sk2_db').includes('pw-late'), '画面に出ない会社のパスワードが残っている');
});

test('届いたのに返事だけ来なかった会社が、ほかの端末で消されて30日たっても、どの端末でも同じ中身になる', async () => {
  const KEY = e2ee.newSyncKey();
  const old = Date.now() - 40 * 86400000;
  await linked('A', KEY);
  db.setOffset(-40 * 86400000);
  const c = api('addCompany', { name: '返事の無い会社', stage: 'ES' }).company;
  net.now = () => old;
  await sync.syncNow('test');
  /* 受け付けの返事を受け取らなかったことにする */
  const j = JSON.parse(window.localStorage.getItem('sk2_db'));
  Object.assign(j.recs[0], { dirty: true, sut: 0 });
  window.localStorage.setItem('sk2_db', JSON.stringify(j));
  const m = JSON.parse(window.localStorage.getItem('sk2_sync_meta'));
  window.localStorage.setItem('sk2_sync_meta', JSON.stringify(Object.assign(m, { cursor: 0 })));
  await linked('B', KEY);
  await sync.syncNow('test');
  db.setOffset(-40 * 86400000 + 1000);
  api('deleteCompany', { id: c.id });
  await sync.syncNow('test');
  net.now = null;
  await W.cleanup(D1.invocation(ENV), Date.now());
  for (const d of ['A', 'B', 'A']) { use(d); await sync.syncNow('test'); }
  assert.deepEqual(names(), ['返事の無い会社']);
  use('B');
  assert.deepEqual(names(), ['返事の無い会社']);
});

test('同期：端末の時計が進みすぎていても、サーバーの時刻に合わせて書き直して送る', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  db.setOffset(2 * 3600000);
  api('addCompany', { name: '未来の会社', stage: 'ES' });
  assert.ok(db.outbox()[0].updated_at > Date.now() + 3600000);
  await sync.syncNow('test');
  assert.equal(db.outbox().length, 0);
  assert.ok(Math.abs(db.now() - Date.now()) < 60000, 'ずれを直した');
  assert.ok(serverRows()[0].updated_at <= Date.now() + 60000);
});

test('同期：クラウドの上限に達したら、送れなかった分は未送信のまま残して知らせる', async () => {
  ENV.MAX_RECORDS = '2';
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  ['一', '二', '三'].forEach((n) => api('addCompany', { name: n, stage: 'ES' }));
  await sync.syncNow('test');
  assert.equal(db.outbox().length, 1);
  assert.match(sync.status().error, /上限/);
  assert.equal(names().length, 3, '端末の中には全部ある');
});

test('同期：クラウドのデータを物理削除できる。この端末のデータは残る', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  api('addCompany', { name: '消すまで', stage: 'ES' });
  await sync.syncNow('test');
  assert.equal(serverRows().length, 1);
  await sync.deleteCloud();
  assert.equal(serverRows().length, 0);
  assert.deepEqual(names(), ['消すまで']);
});

test('同期：同期先は workers.dev の https か localhost だけ。連携リンクはフラグメントから読み、形の違うものは断る', () => {
  use('A');
  assert.ok(sync.validSyncEndpoint('https://shukatsu-sync.someone.workers.dev'));
  assert.ok(sync.validSyncEndpoint('http://localhost:8787'));
  /* 公開しているページからは、平文の http の同期先は使わせない */
  window.location.hostname = 'example.github.io';
  assert.ok(!sync.validSyncEndpoint('http://localhost:8787'));
  assert.ok(!sync.validSyncEndpoint('http://127.0.0.1:8787'));
  window.location.hostname = 'localhost';
  for (const bad of ['http://x.workers.dev', 'https://evil.example', 'https://x.workers.dev/path', 'https://x.workers.dev.evil.example', 'javascript:alert(1)']) {
    assert.ok(!sync.validSyncEndpoint(bad), bad);
  }
  assert.throws(() => sync.setSync('https://evil.example', e2ee.newSyncKey()), /workers\.dev/);
  assert.throws(() => sync.setSync(EP, 'my-password'), /同期キー/);
  const key = e2ee.newSyncKey();
  sync.setSync(EP, key);
  const link = sync.linkFor('https://example.github.io/shukatsu/v2/?x=1#old');
  assert.ok(link.startsWith('https://example.github.io/shukatsu/v2/?x=1#sync='));
  assert.ok(!link.split('#')[0].includes(key), '鍵は ? の後ろ（サーバーに届く所）に置かない');
  assert.deepEqual(sync.parseLink(link.slice(link.indexOf('#'))), { key, ep: EP });
  assert.equal(sync.parseLink('#nothing'), null);
  assert.match(sync.parseLink('#sync=short&ep=' + encodeURIComponent(EP)).error, /同期キー/);
  assert.match(sync.parseLink('#sync=' + key + '&ep=https%3A%2F%2Fevil.example').error, /URL/);
});

// ============================================================
// 監査で見つかったもの（指摘の再現手順をそのままテストにした）
// ============================================================

const DAY = 86400000;
const recsOf = () => JSON.parse(window.localStorage.getItem('sk2_db')).recs;

test('監査 H1：削除の印を片付けたあと、200件を超える全件の取り直しが最後まで進み、手元の分を消さない', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  /* 40日前に205社を入れ、1社を消す */
  db.setOffset(-40 * DAY);
  for (let i = 0; i < 205; i++) api('addCompany', { name: '会社' + i, stage: 'ES' });
  net.now = () => Date.now() - 40 * DAY;
  await sync.syncNow('test');
  api('deleteCompany', { id: api('getData').companies.find((c) => c.name === '会社0').id });
  await sync.syncNow('test');
  db.setOffset(0);
  net.now = null;
  /* B は前からつないでいる端末。片付けの前の目印のまま */
  await linked('B', KEY);
  net.now = () => Date.now() - 40 * DAY;
  await sync.syncNow('test');
  net.now = null;
  assert.equal(names().length, 204);
  await W.cleanup(D1.invocation(ENV), Date.now());
  /* C は新しい端末 */
  await linked('C', KEY);
  net.count = 0;
  await sync.syncNow('test');
  assert.equal(names().length, 204);
  assert.ok(net.count <= 3, '同じページを取り続けていない（' + net.count + '回）');
  use('B');
  net.count = 0;
  await sync.syncNow('test');
  assert.equal(names().length, 204, '201件目より後を消していない');
  assert.ok(net.count <= 3);
  /* 終わったら、次はふつうの差分（取り直さない） */
  net.count = 0;
  await sync.syncNow('test');
  assert.equal(net.count, 1);
  assert.ok(sync.meta().cursor > 0);
});

test('監査 H1：全件の取り直しが途中で切れたら、手元を消さずに、次に始めから取り直す', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  for (let i = 0; i < 230; i++) api('addCompany', { name: '会社' + i, stage: 'ES' });
  await sync.syncNow('test');
  await linked('B', KEY);
  api('addCompany', { name: 'B だけの会社', stage: 'ES' });
  /* 2ページ目で切れる */
  net.count = 0;
  net.failAt = 2;
  await sync.syncNow('test');
  net.failAt = 0;
  assert.ok(names().includes('B だけの会社'));
  assert.equal(sync.meta().cursor, 0, '途中の目印は残さない');
  await sync.syncNow('test');
  assert.equal(names().length, 231);
  assert.ok(sync.meta().cursor > 0);
});

test('監査 M2：時計が進んでいた端末の会社も、時刻を直したあとの変更が画面に出る', async () => {
  const store = await imp('../js/store.js');
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  db.setOffset(2 * 3600000);
  const c = api('addCompany', { name: '未来商事', stage: 'ES' }).company;
  await sync.syncNow('test');
  const rec = recsOf().find((r) => r.id === c.id);
  assert.equal(rec.data.updatedAt, new Date(rec.updated_at).toISOString(), '会社の updatedAt も一緒に直す');
  store.resetStore();
  await store.refresh();
  /* 別の端末で業種を直す */
  await linked('B', KEY);
  await sync.syncNow('test');
  const b = api('getData').companies[0];
  assert.equal(api('mutate', { id: c.id, op: 'setIndustry', args: { industry: 'IT' }, updatedAt: b.updatedAt }).ok, true);
  await sync.syncNow('test');
  use('A');
  await sync.syncNow('test');
  await store.refresh();
  assert.equal(store.company(c.id).industry, 'IT');
});

test('監査 M2：ロゴの保存は会社とは別のレコード。ほかの端末の選考の変更を消さない', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  const c = api('addCompany', { name: 'ロゴ商事', stage: 'ES' }).company;
  await sync.syncNow('test');
  await linked('B', KEY);
  await sync.syncNow('test');
  net.down = true;
  use('A');
  api('mutate', { id: c.id, op: 'done', args: {}, updatedAt: api('getData').companies[0].updatedAt });
  await new Promise((r) => setTimeout(r, 5));
  use('B');
  const before = api('getData').companies[0].updatedAt;
  const r = api('saveLogo', { id: c.id, logo: 'https://logo.example/a.png', manual: true });
  assert.equal(r.company.logo, 'https://logo.example/a.png');
  assert.equal(r.company.updatedAt, before, 'ロゴでは updatedAt を進めない');
  net.down = false;
  use('B'); await sync.syncNow('test');
  use('A'); await sync.syncNow('test');
  use('B'); await sync.syncNow('test');
  for (const d of ['A', 'B']) {
    use(d);
    const x = api('getData').companies[0];
    assert.equal(x.status, 'waiting', d + '：選考の変更が残る');
    assert.equal(x.logo, 'https://logo.example/a.png', d + '：ロゴも残る');
  }
  /* 会社を消すとロゴのレコードも消える */
  api('deleteCompany', { id: c.id });
  assert.ok(recsOf().every((x) => x.deleted_at));
});

test('監査 M3：別のタブが書いた分を、同期で消さない', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  api('addCompany', { name: 'タブ1の会社', stage: 'ES' });
  await sync.syncNow('test');
  /* タブ2が同じ保存領域に書く（このタブの読み込み済みの中身は古いまま） */
  db.outbox();
  const j = JSON.parse(window.localStorage.getItem('sk2_db'));
  const id = newId();
  j.recs.push({ id, kind: 'c', data: Domain.create(id, { name: 'タブ2の会社', stage: 'ES' }), updated_at: Date.now(), deleted_at: null, sut: 0, dirty: true });
  window.localStorage.setItem('sk2_db', JSON.stringify(j));
  await sync.syncNow('test');
  assert.deepEqual(names(), ['タブ1の会社', 'タブ2の会社']);
  assert.equal(db.outbox().length, 0, 'タブ2の分も送った');
});

test('監査 M4：同期中に「置き換え」で読み込んでも、ほかの端末に古い会社が残らない', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  api('addCompany', { name: '古い会社', stage: 'ES' });
  await sync.syncNow('test');
  await linked('B', KEY);
  await sync.syncNow('test');
  use('A');
  transfer.importInto(transfer.parseImport({ companies: [{ name: '新しい会社' }] }), 'replace');
  await sync.syncNow('test');
  use('B');
  await sync.syncNow('test');
  assert.deepEqual(names(), ['新しい会社']);
});

test('監査 M4：同じ同期先・同じ鍵に「置き換え」でつなぎ直すと、クラウドの分を全部取り直す', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  api('addCompany', { name: 'クラウドの会社', stage: 'ES' });
  await sync.syncNow('test');
  /* joinSync の「置き換え」と同じ手順 */
  db.wipe();
  sync.setSync(EP, KEY);
  sync.restartCursor();
  await sync.syncNow('test');
  assert.deepEqual(names(), ['クラウドの会社']);
});

test('監査 M5：クラウドを消したら、同期をやめていないほかの端末が送っても作り直さず、その端末も止まる', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  api('addCompany', { name: '消す前', stage: 'ES' });
  await sync.syncNow('test');
  await linked('B', KEY);
  await sync.syncNow('test');
  use('A');
  await sync.deleteCloud();
  sync.clearSync();
  use('B');
  api('addCompany', { name: '消したあとに足した', stage: 'ES' });
  await sync.syncNow('test');
  assert.equal(serverRows().length, 0);
  assert.equal(ENV.DB.raw.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);
  assert.equal(sync.enabled(), false);
  assert.match(sync.status().error, /同期を止めました/);
  assert.equal(names().length, 2, 'この端末のデータは残る');
});

test('監査 M6：消した会社のパスワードや予定を、別の端末がオフラインで直しても残らない', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  const c = api('addCompany', { name: '消える会社', stage: 'ES', pw: 'old-pw' }).company;
  await sync.syncNow('test');
  await linked('B', KEY);
  await sync.syncNow('test');
  use('A');
  api('deleteCompany', { id: c.id });
  await sync.syncNow('test');
  /* B はそれを知らずに、あとからパスワードを直し、予定を足していた */
  use('B');
  db.setOffset(60000);
  api('setPassword', { id: c.id, pw: 'new-pw' });
  api('addEvent', { companyId: c.id, kind: '説明会', startAt: '2027-02-01T10:00' });
  db.setOffset(0);
  await sync.syncNow('test');
  await sync.syncNow('test');
  use('A');
  await sync.syncNow('test');
  for (const d of ['A', 'B']) {
    use(d);
    assert.ok(recsOf().every((r) => r.deleted_at), d + '：生きているレコードが残っていない');
    assert.ok(!window.localStorage.getItem('sk2_db').includes('new-pw'));
  }
  assert.ok(serverRows().every((r) => r.deleted_at && r.ct.length === 22));
});

test('監査 M7：読めない返事が返っても、同じ送信を何十回も繰り返さない', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  const c = api('addCompany', { name: '改ざんされる', stage: 'ES' }).company;
  await sync.syncNow('test');
  /* サーバーの行を、新しい時刻で書き換えられる（中身は読めない） */
  ENV.DB.raw.prepare('UPDATE records SET updated_at = ? WHERE id = ?').run(Date.now() + 1000, c.id);
  api('mutate', { id: c.id, op: 'setIndustry', args: { industry: 'x' }, updatedAt: api('getData').companies[0].updatedAt });
  net.count = 0;
  await sync.syncNow('test');
  assert.ok(net.count <= 2, net.count + '回');
  assert.match(sync.status().error, /読めないデータ/);
});

test('監査 M7：上限で断られる新しい分が多くても、消した分は先に届いて場所が空く', async () => {
  ENV.MAX_RECORDS = '3';
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  const first = ['一', '二', '三'].map((n) => api('addCompany', { name: n, stage: 'ES' }).company);
  await sync.syncNow('test');
  for (let i = 0; i < 120; i++) api('addCompany', { name: '多い' + i, stage: 'ES' });
  api('deleteCompany', { id: first[0].id });
  assert.ok(db.outbox()[0].deleted_at, '削除の印が先頭');
  await sync.syncNow('test');
  assert.ok(serverRows().some((r) => r.id === first[0].id && r.deleted_at));
  assert.equal(serverRows().filter((r) => !r.deleted_at).length, 3, '空いた1件に新しい分が入る');
});

test('監査（低）：暗号文は 512 バイト単位にそろえる。パスワード・予定・短い会社は長さで見分けられない', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  const c = api('addCompany', { name: 'A', stage: 'ES', pw: 'x' }).company;
  api('addEvent', { companyId: c.id, kind: '説明会', startAt: '2027-02-01T10:00' });
  api('saveLogo', { id: c.id, logo: 'https://l.example/a.png' });
  await sync.syncNow('test');
  const lens = new Set(serverRows().map((r) => r.ct.length));
  assert.equal(serverRows().length, 4);
  assert.equal(lens.size, 1);
});

test('監査（低）：読み込む URL は http(s) だけ。javascript: や intent: は捨てる', () => {
  use('A');
  const p = transfer.parseImport({ companies: [
    { name: 'a', url: 'javascript:alert(1)', folderUrl: 'intent://x#Intent;end', logo: 'javascript:1' },
    { name: 'b', url: 'https://ok.example', folderUrl: 'http://drive.example', logo: 'none' }
  ] });
  assert.deepEqual([p.companies[0].url, p.companies[0].folderUrl, p.companies[0].logo], ['', '', '']);
  assert.deepEqual([p.companies[1].url, p.companies[1].folderUrl, p.companies[1].logo], ['https://ok.example', 'http://drive.example', 'none']);
});

test('監査 H2：使える同期先は自分で置いた1つだけで、index.html の CSP もその URL だけになっている', () => {
  const fs = require('node:fs');
  const page = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const connect = /<meta http-equiv="Content-Security-Policy" content="[^"]*connect-src([^;"]*)/.exec(page)[1].trim().split(/\s+/);
  assert.equal(REAL_ENDPOINTS.length, 1);
  assert.match(REAL_ENDPOINTS[0], /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/);
  assert.deepEqual(connect.filter((x) => /workers\.dev|^http:/.test(x)), REAL_ENDPOINTS, '同期先は1つだけ。平文の http も入れない');
  sync.SYNC_ENDPOINTS.push(...REAL_ENDPOINTS);
  try {
    use('A');
    /* 手元で開いているときは、本番の同期先を既定にしない（手元の試しで本番へ送らないため） */
    assert.equal(sync.defaultEndpoint(), '');
    window.location.hostname = 'example.github.io';
    assert.equal(sync.defaultEndpoint(), REAL_ENDPOINTS[0]);
    assert.ok(sync.validSyncEndpoint(REAL_ENDPOINTS[0]));
    assert.ok(!sync.validSyncEndpoint('https://evil.workers.dev'));
  } finally {
    sync.SYNC_ENDPOINTS.length = 0;
  }
});

// ============================================================
// 再監査で見つかったもの
// ============================================================

test('再監査 R-M1：取り直しの途中でもう一度取り直すことになったら、その間に消えた会社を残さない', async () => {
  ENV.PULL_LIMIT = '2';
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  db.setOffset(-40 * DAY);
  const cs = ['一', '二', '三', '四', '五'].map((n) => api('addCompany', { name: n, stage: 'ES' }).company);
  net.now = () => Date.now() - 40 * DAY;
  await sync.syncNow('test');
  net.now = null;
  db.setOffset(0);
  /* B は新しい端末。1ページ目を取ったあと、サーバーで「一」が消され、その削除の印も片付けられる */
  await linked('B', KEY);
  net.before = async (n) => {
    if (n !== 2) return;
    ENV.DB.raw.prepare('UPDATE records SET deleted_at = updated_at, ct = ? WHERE id = ?').run('A'.repeat(22), cs[0].id);
    await W.cleanup(D1.invocation(ENV), Date.now());
  };
  net.count = 0;
  await sync.syncNow('test');
  assert.ok(ENV.DB.raw.prepare('SELECT COUNT(*) AS n FROM records WHERE id = ?').get(cs[0].id).n === 0, '片付けまで進んだ');
  net.before = null;
  assert.deepEqual(names(), ['三', '二', '五', '四'].sort());
});

test('再監査 R-M2：2台がオフラインでそれぞれパスワードを入れても、どちらの端末でも同じ1件にそろう。消せば両方から消える', async () => {
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  const c = api('addCompany', { name: 'パス商事', stage: 'ES' }).company;
  await sync.syncNow('test');
  await linked('B', KEY);
  await sync.syncNow('test');
  net.down = true;
  use('A');
  api('setPassword', { id: c.id, pw: 'old-A' });
  api('saveLogo', { id: c.id, logo: 'https://l.example/a.png' });
  await new Promise((r) => setTimeout(r, 5));
  use('B');
  api('setPassword', { id: c.id, pw: 'new-B' });
  api('saveLogo', { id: c.id, logo: 'https://l.example/b.png' });
  net.down = false;
  use('A'); await sync.syncNow('test');
  use('B'); await sync.syncNow('test');
  use('A'); await sync.syncNow('test');
  for (const d of ['A', 'B']) {
    use(d);
    assert.equal(api('getPassword', { id: c.id }).pw, 'new-B', d);
    assert.equal(api('getData').companies[0].logo, 'https://l.example/b.png', d);
    assert.equal(recsOf().filter((r) => !r.deleted_at && (r.kind === 'p' || r.kind === 'l')).length, 2, d + '：重なりは片付けた');
  }
  use('A');
  api('setPassword', { id: c.id, pw: '' });
  assert.equal(api('getPassword', { id: c.id }).pw, '');
  await sync.syncNow('test');
  use('B');
  await sync.syncNow('test');
  assert.equal(api('getPassword', { id: c.id }).pw, '');
});

test('再監査 R-M2：重なったパスワードがあっても、パスワードを消す・会社を消すと全部消える', () => {
  use('A');
  const c = api('addCompany', { name: '重なり', stage: 'ES', pw: 'one' }).company;
  /* 同期で入ってきた2件目のつもり */
  const id = newId();
  db.put('p', id, { id, companyId: c.id, pw: 'two' });
  api('setPassword', { id: c.id, pw: '' });
  assert.equal(recsOf().filter((r) => r.kind === 'p' && !r.deleted_at).length, 0);
  const id2 = newId();
  db.put('p', id2, { id: id2, companyId: c.id, pw: 'three' });
  const id3 = newId();
  db.put('p', id3, { id: id3, companyId: c.id, pw: 'four' });
  api('deleteCompany', { id: c.id });
  assert.ok(recsOf().every((r) => r.deleted_at));
});

test('再監査 R-M3：上限で断られる新しい分が100件を超えても、前からある会社の書き換えは届く', async () => {
  ENV.MAX_RECORDS = '3';
  const KEY = e2ee.newSyncKey();
  await linked('A', KEY);
  const first = ['一', '二', '三'].map((n) => api('addCompany', { name: n, stage: 'ES' }).company);
  await sync.syncNow('test');
  for (let i = 0; i < 105; i++) api('addCompany', { name: '多い' + i, stage: 'ES' });
  await new Promise((r) => setTimeout(r, 5));
  const cur = api('getData').companies.find((x) => x.id === first[0].id);
  api('mutate', { id: first[0].id, op: 'setIndustry', args: { industry: 'IT' }, updatedAt: cur.updatedAt });
  await sync.syncNow('test');
  await linked('B', KEY);
  await sync.syncNow('test');
  assert.equal(api('getData').companies.find((x) => x.id === first[0].id).industry, 'IT');
});

// ============================================================
// 総点検で見つけた所
// ============================================================

test('総点検：Free プランの上限（1回の呼び出しで SQL 50回）でも、150件を最初の同期で送り切り、別の端末で全部そろう', async () => {
  use('A');
  for (let i = 0; i < 100; i++) api('addCompany', { name: '会社' + i, stage: 'ES', pw: i < 50 ? 'p' + i : '' });
  const key = e2ee.newSyncKey();
  sync.setSync(EP, key);
  await sync.syncNow();
  assert.equal(sync.status().error, '');
  assert.equal(sync.status().pending, 0);
  assert.equal(serverRows().length, 150);
  use('B');
  sync.setSync(EP, key);
  await sync.syncNow();
  assert.equal(names().length, 100);
});

test('総点検：前の同期の返事を待つ間に別の同期キーへつなぎ替えても、前の返事を混ぜず、手元の分を新しい先へ送り切る', async () => {
  use('A');
  api('addCompany', { name: '手元の会社', stage: 'ES' });
  sync.setSync(EP, e2ee.newSyncKey());
  const key2 = e2ee.newSyncKey();
  let hold;
  const held = new Promise((r) => { hold = r; });
  net.before = async (n) => { if (n === 1) await held; };
  const first = sync.syncNow();
  await new Promise((r) => setTimeout(r, 30));
  /* 返事が来る前に「統合」でつなぎ替える（joinSync と同じ順） */
  db.reset();
  records.markAllDirty();
  sync.setSync(EP, key2);
  const second = sync.syncNow();
  hold();
  await Promise.all([first, second]);
  assert.equal(sync.status().pending, 0);
  use('B');
  sync.setSync(EP, key2);
  await sync.syncNow();
  assert.deepEqual(names(), ['手元の会社'], '新しい同期先に、手元の会社が届いている');
});

test('総点検：前の同期の返事を待つ間に「置き換え」でつなぎ替えても、前のデータが戻らず、新しい先の分が全部入る', async () => {
  const oldKey = e2ee.newSyncKey(), newKey = e2ee.newSyncKey();
  use('old');
  for (let i = 0; i < 3; i++) api('addCompany', { name: '前' + i, stage: 'ES' });
  sync.setSync(EP, oldKey);
  use('new');
  api('addCompany', { name: '新しい先の会社', stage: 'ES' });
  sync.setSync(EP, newKey);
  await sync.syncNow();
  use('old');
  await sync.syncNow();
  use('A');
  sync.setSync(EP, oldKey);
  let hold;
  const held = new Promise((r) => { hold = r; });
  net.count = 0;
  net.before = async (n) => { if (n === 1) await held; };
  const first = sync.syncNow();
  await new Promise((r) => setTimeout(r, 30));
  db.reset();
  db.wipe();
  sync.setSync(EP, newKey);
  sync.restartCursor();
  const second = sync.syncNow();
  hold();
  await Promise.all([first, second]);
  assert.deepEqual(names(), ['新しい先の会社']);
});

test('総点検：端末の容量が足りず書けなかったときは、保存できたことにしない。同期も目印を進めない', async () => {
  use('A');
  const c = api('addCompany', { name: 'A社', stage: 'ES' }).company;
  const ls = window.localStorage;
  const real = ls.setItem.bind(ls);
  ls.setItem = (k, v) => { if (k === 'sk2_db') throw new Error('QuotaExceededError'); real(k, v); };
  const r = api('addCompany', { name: 'B社', stage: 'ES' });
  assert.equal(r.ok, false);
  assert.match(r.error, /容量/);
  assert.equal(api('mutate', { id: c.id, op: 'done', args: {}, updatedAt: c.updatedAt }).ok, false);
  assert.deepEqual(names(), ['A社']);
  /* 読み込みも、足した数を返さずに断る */
  assert.throws(() => transfer.importInto(transfer.parseImport({ companies: [{ name: 'C社', stage: 'ES' }] }), 'merge'), /容量/);
  assert.deepEqual(names(), ['A社']);
  /* 同期で取った分を書けなかったら、目印を進めない（進めると、その分を二度と取りに行かない） */
  const key = e2ee.newSyncKey();
  use('B');
  api('addCompany', { name: 'D社', stage: 'ES' });
  sync.setSync(EP, key);
  await sync.syncNow();
  use('A');
  sync.setSync(EP, key);
  await sync.syncNow();
  assert.match(sync.status().error, /容量/);
  assert.equal(sync.meta().cursor, 0);
  ls.setItem = real;
  await sync.syncNow();
  assert.deepEqual(names(), ['A社', 'D社']);
});

test('総点検：長すぎて入らないロゴは、途中で切らずに空にする（切ると壊れた画像になる）', () => {
  const p = transfer.parseImport({ companies: [
    { name: 'A社', stage: 'ES', logo: 'data:image/png;base64,' + 'A'.repeat(5000) },
    { name: 'B社', stage: 'ES', logo: 'https://b.example/logo.png' }
  ] });
  assert.equal(p.companies[0].logo, '');
  assert.equal(p.companies[1].logo, 'https://b.example/logo.png');
});

test('ログイン：決めた ID とパスワードで、別の端末が同じデータを受け取る。決め直すと前のパスワードは使えない', async () => {
  const PW = 'correct horse battery';
  const key = e2ee.newSyncKey();
  use('A');
  api('addCompany', { name: 'ログインの会社', stage: 'ES', pw: 'login-pw' });
  sync.setSync(EP, key);
  await assert.rejects(() => sync.setLogin('Taro', PW), /先に1回同期/);
  await sync.syncNow();
  await assert.rejects(() => sync.setLogin('taro', 'short'), /12文字以上/);
  assert.equal(sync.loginId(), '');
  await sync.setLogin('Taro', PW);
  assert.equal(sync.loginId(), 'taro');
  /* サーバーにも端末にも、ID・パスワード・同期キーをそのまま残さない */
  const dump = JSON.stringify(['logins', 'hits', 'users'].map((t) => ENV.DB.raw.prepare('SELECT * FROM ' + t).all()));
  for (const s of ['taro', PW, key]) assert.ok(!dump.includes(s), s);
  assert.ok(![...devices.get('A').m.values()].join().includes(PW));
  use('B');
  await assert.rejects(() => sync.login(EP, 'taro', PW + 'x'), /ID かパスワードが違います/);
  await assert.rejects(() => sync.login('https://evil.example', 'taro', PW), /workers\.dev/);
  const link = await sync.login(EP, 'TARO', PW);
  assert.deepEqual(link, { ep: EP, key, id: 'taro' });
  sync.setSync(link.ep, link.key);
  await sync.syncNow();
  assert.deepEqual(names(), ['ログインの会社']);
  assert.equal(api('getPassword', { id: api('getData').companies[0].id }).pw, 'login-pw');
  /* B で決め直す。つないである A の同期は止まらない */
  await sync.setLogin('taro', 'another long secret');
  use('A');
  await assert.rejects(() => sync.login(EP, 'taro', PW), /違います/);
  await sync.syncNow();
  assert.equal(sync.status().error, '');
  await sync.removeLogin();
  assert.equal(sync.loginId(), '');
  await assert.rejects(() => sync.login(EP, 'taro', 'another long secret'), /違います/);
});

// ============================================================
// 全部の端末で同じにする設定（カレンダーの登録先）
// ============================================================

const GAS = 'https://script.google.com/macros/s/AAA/exec';
const liveS = () => db.list('s');

test('設定：1台で入れた登録先がほかの端末にも渡り、やめるとどちらも止まる。サーバーには中身が出ず、一覧・書き出しにも載せない', async () => {
  const st = await imp('../js/local/settings.js');
  const key = e2ee.newSyncKey();
  use('A');
  api('addCompany', { name: 'A社', stage: 'ES' });
  sync.setSync(EP, key);
  st.setCalendarLink(GAS, 'himitsu-key');
  await sync.syncNow();
  for (const x of ['himitsu-key', 'script.google', 'calendar']) assert.ok(!JSON.stringify(serverRows()).includes(x), x);
  for (const x of [api('getData'), transfer.exportData(true)]) assert.ok(!JSON.stringify(x).includes('himitsu-key'));
  use('B');
  sync.setSync(EP, key);
  assert.equal(st.calendarOn(), false);
  await sync.syncNow();
  assert.deepEqual(st.calendarLink(), { ep: GAS, key: 'himitsu-key' });
  /* ファイルの読み込みで「置き換え」ても、登録先は残る */
  transfer.importInto(transfer.parseImport({ companies: [{ name: 'B社' }] }), 'replace');
  assert.equal(st.calendarOn(), true);
  st.clearCalendarLink();
  await sync.syncNow();
  use('A');
  await sync.syncNow();
  assert.equal(st.calendarOn(), false);
  assert.ok(!devices.get('A').getItem('sk2_db').includes('himitsu-key'));
  assert.deepEqual(names(), ['B社']);
});

test('設定：2台が別々に入れたら、あとから入れた方の1つにそろう', async () => {
  const st = await imp('../js/local/settings.js');
  const key = e2ee.newSyncKey();
  use('A');
  sync.setSync(EP, key);
  st.setCalendarLink(GAS, 'mae-no');
  await sleep(5);
  use('B');
  sync.setSync(EP, key);
  st.setCalendarLink(GAS, 'ato-no');
  await sync.syncNow();
  for (const d of ['A', 'B', 'A', 'B']) { use(d); await sync.syncNow(); }
  for (const d of ['A', 'B']) {
    use(d);
    assert.deepEqual(liveS().map((x) => x.key), ['ato-no'], d);
    assert.equal(db.outbox().length, 0);
  }
});

test('設定：同期をやめる・別のアカウントにつなぐと、手元から外す。ほかの端末の分は消さず、つなぎ直せば戻る', async () => {
  const st = await imp('../js/local/settings.js');
  const key = e2ee.newSyncKey();
  use('A');
  sync.setSync(EP, key);
  st.setCalendarLink(GAS, 'himitsu-key');
  await sync.syncNow();
  sync.clearSync();
  assert.equal(st.calendarOn(), false);
  assert.equal(liveS().length, 0);
  sync.setSync(EP, key);
  await sync.syncNow();
  assert.equal(st.calendarOn(), true);
  sync.markAllDirty();
  sync.setSync(EP, e2ee.newSyncKey());
  assert.equal(st.calendarOn(), false, '前のアカウントの登録先で、別のアカウントの会社を送らない');
  await sync.syncNow();
  use('B');
  sync.setSync(EP, key);
  await sync.syncNow();
  assert.equal(st.calendarOn(), true);
});

test('設定：端末に置いてあった登録先は、1回だけレコードに移す。ほかの端末が先に入れていたら、そちらを使う', async () => {
  const st = await imp('../js/local/settings.js');
  const key = e2ee.newSyncKey();
  const old = (d, k) => { const ls = devices.get(d); ls.setItem('sk2_cal', '1'); ls.setItem('sk2_ep', GAS); ls.setItem('sk2_key', k); };
  for (const [d, k] of [['A', 'a-key'], ['B', 'b-key']]) {
    use(d);
    sync.setSync(EP, key);
    old(d, k);
    await sync.syncNow();
    st.adoptOldCalendar();
    await sync.syncNow();
    assert.equal(st.calendarLink().key, 'a-key');
    for (const x of ['sk2_cal', 'sk2_ep', 'sk2_key']) assert.equal(devices.get(d).getItem(x), null, x);
  }
  st.clearCalendarLink();
  st.adoptOldCalendar();
  assert.equal(st.calendarOn(), false, 'やめたあとに戻らない');
});

test('設定：前の版で読めなかった種類のレコードは、読める版に変わったら取り直す。読めないままなら、何度も取り直さない', async () => {
  const st = await imp('../js/local/settings.js');
  const key = e2ee.newSyncKey();
  use('A');
  sync.setSync(EP, key);
  api('addCompany', { name: 'A社', stage: 'ES' });
  st.setCalendarLink(GAS, 'himitsu-key');
  await sync.syncNow();
  const id = liveS()[0].id;
  use('B');
  sync.setSync(EP, key);
  await sync.syncNow();
  /* 前の版が残す形にする：レコードは手元に無く、id だけ控えてある */
  const ls = devices.get('B');
  const disk = JSON.parse(ls.getItem('sk2_db'));
  ls.setItem('sk2_db', JSON.stringify({ v: 1, recs: disk.recs.filter((r) => r.id !== id) }));
  ls.setItem('sk2_sync_meta', JSON.stringify(Object.assign(sync.meta(), { unread: [id] })));
  db.reset();
  await sync.syncNow();
  assert.equal(st.calendarOn(), true);
  assert.equal(sync.meta().unread, undefined);
  /* 本当に壊れているものは、1回取り直したら、次からはふつうの差分にする */
  const ct = ENV.DB.raw.prepare('SELECT ct FROM records WHERE id = ?').get(id).ct;
  ENV.DB.raw.prepare('UPDATE records SET ct = ? WHERE id = ?').run((ct[0] === 'A' ? 'B' : 'A') + ct.slice(1), id);
  ls.setItem('sk2_sync_meta', JSON.stringify(Object.assign(sync.meta(), { unread: [id] })));
  await sync.syncNow();
  assert.deepEqual(sync.meta().unread, [id]);
  const cursor = sync.meta().cursor;
  assert.ok(cursor > 0);
  const asked = [];
  net.before = () => { asked.push(sync.meta().cursor); };
  await sync.syncNow();
  assert.equal(net.count > 0, true);
  assert.deepEqual(asked, [cursor]);
  assert.equal(sync.status().error, '', '差分だけなので、読めない分はもう届かない');
});
