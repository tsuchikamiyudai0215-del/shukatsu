/*
 * GAS のテスト。模擬環境（gas_mock.js）で、鍵の扱いとカレンダーの登録を確かめる。本物の Google にはつながない。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mk, DEV_SHEET, PROD_SHEET, DEV_CAL, PRIMARY_CAL } = require('./gas_mock.js');
const Domain = require('../shared/domain.js');

/* 日本時間の壁時計の値から、その瞬間の Date を作る */
const jst = (s) => new Date(Date.parse(s + ':00+09:00'));
/* 端末が送る形（js/calendar.js の payload と同じ） */
const co = (id, f) => Object.assign({ id, name: id + '社', term: '本選考', status: 'todo', stage: 'ES', dueAt: '2030-01-10T12:00', dueHasTime: true, url: '', loginId: '' }, f);
const body = (rev, cs, evs = []) => ({ rev, companies: cs.map((c) => ({
  id: c.id, name: c.name, term: c.term, closed: Domain.isClosed(c), items: Domain.desiredCalendar(c, evs, new Date()) })) });
const push = (T, rev, cs, evs) => T.api('syncCalendar', body(rev, cs, evs));
const titles = (T) => T.live().map((e) => e.title).sort();
/* 中身は何でもよいとき（鍵や設定の確かめ） */
const ping = (T, key) => T.api('syncCalendar', body(1, [co('a')]), key);

// ============================================================
// 置き方
// ============================================================

test('gas/domain.js は shared/domain.js と同じ（npm run sync の写し忘れ）', () => {
  const a = fs.readFileSync(path.join(__dirname, '../shared/domain.js'), 'utf8');
  const b = fs.readFileSync(path.join(__dirname, '../gas/domain.js'), 'utf8');
  assert.equal(b, a, 'npm run sync を実行してください');
});

test('コードに秘密や本番の ID を書いていない。既定のカレンダーも使っていない', () => {
  const dir = path.join(__dirname, '../gas');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js') && x !== 'domain.js')) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(src, /getDefaultCalendar\s*\(/, f);
    assert.doesNotMatch(src, /getUserProperties|getActiveSpreadsheet/, f);
    assert.doesNotMatch(src, /1v-nnIz3VQE2|1uP4LgaMzm|578c448e9fbc|1joW2cm8Z/, f);
  }
});

test('gas/ の中の *.local.js は git に入らない', () => {
  const ig = fs.readFileSync(path.join(__dirname, '../../.gitignore'), 'utf8');
  assert.match(ig, /^v2\/gas\/\*\.local\.js$/m);
});

// ============================================================
// 設定と安全装置
// ============================================================

test('プロパティが無ければ、どれが足りないかを返す', () => {
  const r = ping(mk({ SHEET_ID: '' }));
  assert.equal(r.ok, false);
  assert.match(r.error, /SHEET_ID/);
});

test('本番のシートを指していたら開かない', () => {
  const T = mk({ SHEET_ID: PROD_SHEET });
  const r = ping(T);
  assert.equal(r.ok, false);
  assert.match(r.error, /本番/);
  assert.deepEqual(T.opened, []);
});

test('既定のカレンダーを指していたら使わない', () => {
  const T = mk({ CALENDAR_ID: PRIMARY_CAL });
  const r = ping(T);
  assert.equal(r.ok, false);
  assert.match(r.error, /既定のカレンダー/);
  assert.equal(T.live().length, 0);
});

test('ALLOW_PRODUCTION=yes のときだけ本番を開ける', () => {
  const T = mk({ SHEET_ID: PROD_SHEET, CALENDAR_ID: PRIMARY_CAL, ALLOW_PRODUCTION: 'yes' });
  assert.equal(ping(T).ok, true);
  assert.equal(T.liveIn(PRIMARY_CAL).length, 1);
});

test('checkSetup で設定を確かめられる', () => {
  const T = mk();
  assert.equal(T.run('checkSetup'), 'ok');
  assert.ok(T.log.some((l) => l.includes('開発中')));
});

// ============================================================
// 認証とルーター
// ============================================================

test('鍵が違えば弾く。鍵が空のプロパティでも通さない', () => {
  let T = mk();
  assert.equal(ping(T, 'wrong').error, 'unauthorized');
  assert.equal(ping(T).ok, true);
  assert.equal(ping(T, null).error, 'unauthorized');
  T = mk({ API_KEY: '' });
  assert.equal(ping(T, '').error, 'unauthorized');
});

test('鍵の間違いが20回続いたら、正しい鍵でも15分断る。unlockApi で戻る', () => {
  const T = mk();
  for (let i = 0; i < 19; i++) assert.equal(ping(T, 'wrong').error, 'unauthorized');
  /* 19回までは、正しい鍵なら通る */
  assert.equal(ping(T).ok, true);
  assert.equal(ping(T, 'wrong').error, 'unauthorized');
  const r = ping(T);
  assert.equal(r.ok, false);
  assert.equal(r.locked, true);
  assert.match(r.error, /15分止めています/);
  T.ctx.unlockApi();
  assert.equal(ping(T).ok, true);
});

test('鍵の間違いの数は、正しい鍵で通っても減らない（間に正しい呼び出しを挟んで数え直させない）', () => {
  const T = mk();
  for (let i = 0; i < 10; i++) ping(T, 'wrong');
  ping(T);
  for (let i = 0; i < 10; i++) ping(T, 'wrong');
  assert.equal(ping(T).locked, true);
});

test('書類フォルダ：親フォルダの中に1つだけ作る。同じ名前があればそれを使い、ゴミ箱の中のものは使わない', () => {
  const T = mk();
  const a = T.api('makeFolder', { name: ' KDDI ' });
  assert.match(a.url, /^https:\/\/drive\.google\.com\/drive\/folders\//);
  assert.deepEqual(T.made().map((f) => f.name), ['KDDI']);
  assert.equal(T.api('makeFolder', { name: 'KDDI' }).url, a.url);
  assert.equal(T.made().length, 1);
  T.made()[0].trashed = true;
  assert.notEqual(T.api('makeFolder', { name: 'KDDI' }).url, a.url);
  assert.equal(T.made().length, 2);
  for (const name of ['', '  ', 'あ'.repeat(201), 5, null]) assert.match(T.api('makeFolder', { name }).error, /名前/);
  assert.equal(T.api('makeFolder', { name: 'X' }, 'chigau').error, 'unauthorized');
  assert.equal(T.made().length, 2);
  assert.match(mk({ DRIVE_PARENT_ID: '' }).api('makeFolder', { name: 'X' }).error, /DRIVE_PARENT_ID/);
  assert.equal(T.heldLock(), false);
});

test('受けるのはカレンダーの登録と書類フォルダ作りだけ。知らない操作と継承したプロパティは呼ばない', () => {
  const T = mk();
  for (const a of ['toString', 'constructor', 'getData', 'getPassword', 'mutate', 'checkSetup']) assert.match(T.api(a, {}).error, /知らない操作/, a);
  assert.deepEqual(T.opened, []);
});

test('doPost と doGet。返事には GAS の中でかかった時間（gasMs）を付ける', () => {
  const T = mk();
  const post = (o) => JSON.parse(T.ctx.doPost({ postData: { contents: typeof o === 'string' ? o : JSON.stringify(o) } }).s);
  const r = post({ key: 'secret-key', action: 'syncCalendar', args: body(1, [co('a')]) });
  assert.equal(r.ok, true);
  assert.equal(typeof r.gasMs, 'number');
  assert.equal(post('{').error, 'bad payload');
  /* 鍵が URL に残らないよう、GET では何も動かさない */
  assert.deepEqual(JSON.parse(T.ctx.doGet({ parameter: { key: 'secret-key', action: 'syncCalendar' } }).s), { ok: true, service: '就活ボード API' });
});

test('スクリプトのプロパティは、1回の実行の中で一度だけまとめて読む', () => {
  const T = mk();
  let n = 0;
  const orig = T.ctx.PropertiesService.getScriptProperties;
  T.ctx.PropertiesService.getScriptProperties = () => { n++; return orig(); };
  ping(T);
  assert.equal(n, 1);
});

test('エラーでもロックを外す。ロックは1回だけ取る', () => {
  const T = mk();
  T.ctx.SpreadsheetApp.openById = () => { throw new Error('混み合い'); };
  assert.match(ping(T).error, /混み合い/);
  assert.equal(T.heldLock(), false);
  assert.equal(T.lockCount(), 1);
});

// ============================================================
// カレンダーの登録
// ============================================================

test('作る・直す・消すを差分だけで行い、会社と予定のシートは作りも書きもしない', () => {
  const T = mk();
  const ev = { id: 'e1', companyId: 'b', kind: '面接', startAt: '2030-02-01T10:00', endAt: '', place: '本社' };
  assert.deepEqual(push(T, 10, [co('a'), co('b', { status: 'waiting' })], [ev]), { ok: true, failed: 0 });
  assert.deepEqual(titles(T), ['【就活】a社 (ES) 締め切り', '【面接】b社']);
  assert.deepEqual(T.live().find((e) => /締め切り/.test(e.title)).reminders, [5760, 2880]);
  /* 同じ内容なら、カレンダーに何も問い合わせない */
  T.resetCalls();
  push(T, 11, [co('a'), co('b', { status: 'waiting' })], [ev]);
  assert.deepEqual(T.calCalls, { create: 0, update: 0, remove: 0, get: 0 });
  /* 締切を動かすと、作り直さずに動く */
  const id = T.live().find((e) => /a社/.test(e.title)).id;
  push(T, 12, [co('a', { dueAt: '2030-01-13T12:00' }), co('b', { status: 'waiting' })], [ev]);
  assert.equal(T.allEvents[id].start.getTime(), jst('2030-01-13T12:00').getTime());
  /* 完了にすると締切が、見送りにすると先の予定が消える */
  push(T, 13, [co('a', { status: 'waiting' }), co('b', { status: 'skipped' })], [ev]);
  assert.deepEqual(titles(T), []);
  assert.deepEqual(Object.keys(T.dev.sheets), ['calendar']);
});

test('変わったところだけ書き換える（会社名を変えたら件名だけ）', () => {
  const T = mk();
  push(T, 10, [co('a', { name: '前の名前' })]);
  T.resetCalls();
  push(T, 11, [co('a', { name: '新しい名前' })]);
  assert.match(T.live()[0].title, /新しい名前/);
  /* 説明・時刻・リマインダーは同じなので書かない */
  assert.equal(T.calCalls.update, 1);
});

test('終日と時刻ありを行き来したら作り直す。連日の予定は日ごとに作る', () => {
  const T = mk();
  push(T, 10, [co('a')]);
  const before = T.live()[0].id;
  push(T, 11, [co('a', { dueAt: '2030-01-10', dueHasTime: false })]);
  assert.equal(T.live().length, 1);
  assert.notEqual(T.live()[0].id, before);
  assert.equal(T.live()[0].allDay, true);
  assert.equal(T.live()[0].end.getTime(), jst('2030-01-11T00:00').getTime());
  const ev = { id: 'e1', companyId: 'a', kind: 'インターン', startAt: '2030-02-01T10:00', endAt: '2030-02-03T17:00', daily: true };
  push(T, 12, [co('a', { status: 'waiting' })], [ev]);
  assert.equal(T.live().length, 3);
  push(T, 13, [co('a', { status: 'waiting' })]);
  assert.equal(T.live().length, 0);
});

test('手で消されたカレンダーの予定は、次に中身が変わったときに作り直す', () => {
  const T = mk();
  push(T, 10, [co('a')]);
  T.live()[0].alive = false;
  push(T, 11, [co('a', { dueAt: '2030-01-13T12:00' })]);
  assert.equal(T.live().length, 1);
  assert.equal(T.live()[0].start.getTime(), jst('2030-01-13T12:00').getTime());
});

test('対応表がほかのカレンダーの予定を指していても、その予定には触らない', () => {
  const T = mk();
  const mine = T.calendars[PRIMARY_CAL].createEvent('本番の予定', jst('2030-01-10T12:00'), jst('2030-01-10T13:00'));
  push(T, 10, [co('a')]);
  const sh = T.sheet('calendar'), row = sh.d.findIndex((r) => r[0] === 'a');
  sh.d[row][3] = JSON.stringify({ due: { id: mine.id, sig: 'x' } });
  push(T, 11, [co('a', { dueAt: '2030-01-13T12:00' })]);
  push(T, 12, [co('b')]);
  assert.equal(mine.title, '本番の予定');
  assert.equal(mine.alive, true);
});

test('アプリで消した会社の予定を消す。手で入れた予定には触らない', () => {
  const T = mk();
  T.calendars[DEV_CAL].createEvent('自分で入れた予定', jst('2030-01-10T12:00'), jst('2030-01-10T13:00'));
  push(T, 10, [co('a'), co('b')]);
  push(T, 11, [co('b')]);
  assert.deepEqual(titles(T), ['【就活】b社 (ES) 締め切り', '自分で入れた予定'].sort());
  assert.deepEqual(T.rows('calendar').map((r) => r.id).sort(), ['_meta', 'b']);
});

test('前より古い内容は断る。空の一覧や、形の違うものも受けない', () => {
  const T = mk();
  push(T, 20, [co('a', { dueAt: '2030-01-13T12:00' })]);
  assert.deepEqual(push(T, 19, [co('a')]), { ok: true, stale: true });
  assert.equal(T.live()[0].start.getTime(), jst('2030-01-13T12:00').getTime());
  assert.equal(push(T, 21, []).ok, false);
  assert.equal(T.api('syncCalendar', { rev: 'x', companies: [{ id: 'a' }] }).ok, false);
  assert.equal(T.api('syncCalendar', { rev: 30, companies: [{ id: 'a', items: [{ key: '__proto__' }] }] }).ok, false);
  assert.equal(T.api('syncCalendar', { rev: 30, companies: [{ id: '_meta' }] }).ok, false);
  assert.equal(T.live().length, 1);
});

test('前の版が書いた控え（引き継ぎ済みの印・直し残しの印）があっても、そのまま続けられる', () => {
  const T = mk();
  push(T, 10, [co('a')]);
  const sh = T.sheet('calendar');
  sh.d.forEach((r) => {
    if (r[0] === '_meta') r[3] = JSON.stringify({ rev: 10, done: true });
    if (r[0] === 'a') r[3] = JSON.stringify(Object.assign(JSON.parse(r[3]), { _retry: { retry: true } }));
  });
  T.resetCalls();
  assert.deepEqual(push(T, 11, [co('a')]), { ok: true, failed: 0 });
  assert.deepEqual(T.calCalls, { create: 0, update: 0, remove: 0, get: 0 });
  assert.equal(push(T, 9, [co('a')]).stale, true);
});

test('時間切れなら続きを頼み、もう一度呼ぶと残りが済む。落選の会社の終わった予定を、あとから作らない', () => {
  const T = mk();
  let t = Date.now();
  T.ctx.Date = class extends Date { constructor(...a) { super(...(a.length ? a : [t])); } static now() { return (t += 6000); } };
  const cs = ['a', 'b', 'c', 'd', 'e'].map((x) => co(x));
  let r, n = 0;
  do { r = push(T, 10, cs); n++; } while (r.more && n < 20);
  assert.ok(n > 1, '区切られている');
  assert.equal(r.failed, 0);
  assert.equal(T.live().length, 5);
  T.ctx.Date = Date;
  const past = { id: 'p1', companyId: 'f', kind: '面接', startAt: '2020-02-01T10:00', endAt: '' };
  push(T, 11, cs.concat(co('f', { status: 'failed', dueAt: '' })), [past]);
  assert.ok(!T.live().some((e) => /f社/.test(e.title)));
});

test('カレンダーの失敗は数を返し、同じ内容でもう一度呼べば直る（作る・直す・消す・開けない）', () => {
  const T = mk();
  const cal = T.calendars[DEV_CAL];
  push(T, 10, [co('a'), co('z')]);
  const keep = { createEvent: cal.createEvent, getEventById: cal.getEventById };
  cal.createEvent = () => { throw new Error('混み合い'); };
  assert.equal(push(T, 11, [co('a'), co('b'), co('z')]).failed, 1);
  Object.assign(cal, keep);
  assert.equal(push(T, 11, [co('a'), co('b'), co('z')]).failed, 0);
  /* 消せなかったら行を残し、次に呼んだときに消す */
  const z = T.live().find((e) => /z社/.test(e.title)), del = z.deleteEvent;
  z.deleteEvent = () => { throw new Error('混み合い'); };
  assert.equal(push(T, 12, [co('a'), co('b')]).failed, 1);
  assert.ok(T.rows('calendar').some((r) => r.id === 'z'));
  z.deleteEvent = del;
  assert.equal(push(T, 12, [co('a'), co('b')]).failed, 0);
  assert.ok(!T.rows('calendar').some((r) => r.id === 'z'));
  /* カレンダーそのものが開けないとき */
  const open = T.ctx.CalendarApp.getCalendarById;
  T.ctx.CalendarApp.getCalendarById = () => { throw new Error('混み合い'); };
  assert.equal(push(T, 13, [co('a', { dueAt: '2030-01-13T12:00' }), co('b')]).failed, 1);
  T.ctx.CalendarApp.getCalendarById = open;
  assert.equal(push(T, 13, [co('a', { dueAt: '2030-01-13T12:00' }), co('b')]).failed, 0);
  assert.equal(T.live().find((e) => /a社/.test(e.title)).start.getTime(), jst('2030-01-13T12:00').getTime());
  assert.equal(T.live().length, 2);
});

// ============================================================
// 対応表のシート
// ============================================================

test('見出しは id・name・term・cal だけ（パスワードの欄は持たない）。書く範囲は書式なしテキストにしてから書く', () => {
  const T = mk();
  push(T, 10, [co('a')]);
  const sh = T.sheet('calendar');
  assert.deepEqual(sh.d[0], ['id', 'name', 'term', 'cal']);
  assert.ok(sh.formats.length > 0 && sh.formats.every((f) => f.f === '@'));
});

test('見出しの名前で列を探す（列の順番が変わっていても読める）', () => {
  const T = mk();
  push(T, 10, [co('a')]);
  const sh = T.sheet('calendar');
  sh.d = sh.d.map((r) => [r[3], r[2], r[0], r[1]]);
  T.resetCalls();
  push(T, 11, [co('a')]);
  assert.deepEqual(T.calCalls, { create: 0, update: 0, remove: 0, get: 0 });
  assert.equal(T.live().length, 1);
});

test('= や \' で始まる会社名も、数式にならず書いたとおりに残る', () => {
  const T = mk();
  push(T, 10, [co('a', { name: '=SUM(1)' }), co('b', { name: "'引用" })]);
  assert.deepEqual(T.rows('calendar').filter((r) => r.id !== '_meta').map((r) => r.name), ['=SUM(1)', "'引用"]);
  assert.deepEqual(Object.keys(T.sheet('calendar').f), []);
});

test('行が足りなければ足す。会社をまとめて消しても、ほかの行は動かさない', () => {
  const T = mk();
  push(T, 10, [co('a')]);
  T.sheet('calendar').maxRows = 3;
  const ids = ['a', 'b', 'c', 'd', 'e'];
  push(T, 11, ids.map((x) => co(x)));
  push(T, 12, [co('b'), co('e', { dueAt: '2030-01-13T12:00' })]);
  assert.deepEqual(T.rows('calendar').map((r) => r.id).filter((x) => x !== '_meta'), ['b', 'e']);
  T.resetCalls();
  push(T, 13, [co('b'), co('e', { dueAt: '2030-01-13T12:00' })]);
  assert.deepEqual(T.calCalls, { create: 0, update: 0, remove: 0, get: 0 });
  assert.equal(T.opened.every((x) => x === DEV_SHEET), true);
});
