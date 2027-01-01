/*
 * GAS のテスト。模擬環境（gas_mock.js）でシート・カレンダー・キャッシュ・鍵の扱いを確かめる。本物の Google にはつながない。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mk, DEV_SHEET, PROD_SHEET, DEV_CAL, PRIMARY_CAL, Sheet } = require('./gas_mock.js');

/* 日本時間の壁時計の値から、その瞬間の Date を作る */
const jst = (s) => new Date(Date.parse(s + ':00+09:00'));
const LEGACY_ROUTE = require('../shared/domain.js').LEGACY_ROUTE;

function addCo(T, fields) {
  /* 前の初期のルート（エントリー → … → 内定）の会社として試す */
  const r = T.api('addCompany', Object.assign({ name: 'A社', term: '本選考', route: LEGACY_ROUTE }, fields));
  assert.equal(r.ok, true, r.error);
  return r.company;
}

function mutate(T, company, op, args) {
  return T.api('mutate', { id: company.id, op, args: args || {}, updatedAt: company.updatedAt });
}

function calOf(T, id) {
  return JSON.parse(T.rows('companies').find((r) => r.id === id).cal);
}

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

// ============================================================
// 設定と安全装置
// ============================================================

test('プロパティが無ければ、どれが足りないかを返す', () => {
  const T = mk({ SHEET_ID: '' });
  const r = T.api('getData', {});
  assert.equal(r.ok, false);
  assert.match(r.error, /SHEET_ID/);
});

test('本番のシートを指していたら開かない', () => {
  const T = mk({ SHEET_ID: PROD_SHEET });
  const r = T.api('getData', {});
  assert.equal(r.ok, false);
  assert.match(r.error, /本番/);
  assert.deepEqual(T.opened, []);
});

test('既定のカレンダーを指していたら使わない', () => {
  const T = mk({ CALENDAR_ID: PRIMARY_CAL });
  const r = T.api('addCompany', { name: 'A社', dueAt: '2030-01-10T12:00' });
  assert.equal(r.ok, false);
  assert.match(r.error, /既定のカレンダー/);
  assert.equal(T.live().length, 0);
});

test('ALLOW_PRODUCTION=yes のときだけ本番を開ける', () => {
  const T = mk({ SHEET_ID: PROD_SHEET, CALENDAR_ID: PRIMARY_CAL, ALLOW_PRODUCTION: 'yes' });
  assert.equal(T.api('addCompany', { name: 'A社', dueAt: '2030-01-10T12:00' }).ok, true);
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
  assert.equal(T.api('getData', {}, 'wrong').error, 'unauthorized');
  assert.equal(T.api('getData', {}, undefined).ok, true);
  assert.equal(T.api('getData', {}, null).error, 'unauthorized');
  T = mk({ API_KEY: '' });
  assert.equal(T.api('getData', {}, '').error, 'unauthorized');
});

test('鍵の間違いが20回続いたら、正しい鍵でも15分断る。unlockApi で戻る', () => {
  const T = mk();
  for (let i = 0; i < 19; i++) assert.equal(T.api('getData', {}, 'wrong').error, 'unauthorized');
  /* 19回までは、正しい鍵なら通る */
  assert.equal(T.api('getData', {}).ok, true);
  assert.equal(T.api('getData', {}, 'wrong').error, 'unauthorized');
  const r = T.api('getData', {});
  assert.equal(r.ok, false);
  assert.equal(r.locked, true);
  assert.match(r.error, /15分止めています/);
  /* 止めている間はパスワードも出さない */
  assert.equal(T.api('getPassword', { id: 'x' }).locked, true);
  T.ctx.unlockApi();
  assert.equal(T.api('getData', {}).ok, true);
});

test('鍵の間違いの数は、正しい鍵で通っても減らない（間に正しい呼び出しを挟んで数え直させない）', () => {
  const T = mk();
  for (let i = 0; i < 10; i++) T.api('getData', {}, 'wrong');
  T.api('getData', {});
  for (let i = 0; i < 10; i++) T.api('getData', {}, 'wrong');
  assert.equal(T.api('getData', {}).locked, true);
});

test('知らない操作と継承したプロパティは呼ばない', () => {
  const T = mk();
  assert.match(T.api('toString', {}).error, /知らない操作/);
  assert.match(T.api('constructor', {}).error, /知らない操作/);
  assert.match(T.api('migrate', {}).error, /知らない操作/);
});

test('doPost と doGet', () => {
  const T = mk();
  const out = T.ctx.doPost({ postData: { contents: JSON.stringify({ key: 'secret-key', action: 'getData' }) } });
  assert.equal(JSON.parse(out.s).ok, true);
  assert.equal(JSON.parse(T.ctx.doPost({ postData: { contents: '{' } }).s).error, 'bad payload');
  assert.equal(JSON.parse(T.ctx.doGet({ parameter: { key: 'secret-key', action: 'getData' } }).s).companies, undefined);
});

test('返事に GAS の中でかかった時間（gasMs）を付ける。中身はそのまま読める', () => {
  const T = mk();
  addCo(T);
  const r = JSON.parse(T.ctx.doPost({ postData: { contents: JSON.stringify({ key: 'secret-key', action: 'getData' }) } }).s);
  assert.equal(typeof r.gasMs, 'number');
  assert.equal(r.ok, true);
  assert.equal(r.companies.length, 1);
  assert.equal(JSON.parse(T.ctx.withTime_('{}', Date.now())).gasMs >= 0, true);
});

test('スクリプトのプロパティは、1回の実行の中で一度だけまとめて読む', () => {
  const T = mk();
  let n = 0;
  const orig = T.ctx.PropertiesService.getScriptProperties;
  T.ctx.PropertiesService.getScriptProperties = () => { n++; return orig(); };
  addCo(T);
  n = 0;
  T.api('getData', {});
  assert.equal(n, 1);
});

test('結果の履歴はシートの history 列に残り、読み直しても消えない', () => {
  const T = mk();
  const c = addCo(T);
  assert.ok(T.sheet('companies').d[0].includes('history'));
  const r = mutate(T, c, 'pass');
  assert.equal(r.ok, true);
  const again = T.api('getData', {}).companies.find((x) => x.id === c.id);
  assert.equal(again.history.length, 1);
  assert.equal(again.history[0].outcome, 'pass');
});

test('エラーでもロックを外す', () => {
  const T = mk();
  const r = T.api('mutate', { id: 'nope', op: 'pass', updatedAt: '' });
  assert.equal(r.ok, false);
  assert.equal(T.heldLock(), false);
  assert.equal(T.api('getData', {}).ok, true);
});

// ============================================================
// 読み取り
// ============================================================

test('getData はパスワードとカレンダーの対応表を載せない。25秒キャッシュに入れる', () => {
  const T = mk();
  addCo(T, { pw: 'secret-pw', dueAt: '2030-01-10T12:00' });
  const r = T.api('getData', {});
  assert.equal(r.companies.length, 1);
  assert.equal('pw' in r.companies[0], false);
  assert.equal('cal' in r.companies[0], false);
  assert.doesNotMatch(T.cache.data, /secret-pw/);
  // キャッシュがあればシートを読まない
  T.sheet('companies').d[1][2] = '書き換え';
  assert.equal(T.api('getData', {}).companies[0].name, 'A社');
  assert.equal(T.heldLock(), false);
});

test('getData はロックを取らない（保存の後ろに並ばせない）', () => {
  const T = mk();
  addCo(T);
  const n = T.lockCount();
  T.api('getData', {});
  T.cache.data = undefined;
  T.api('getData', {});
  assert.equal(T.lockCount(), n);
  /* 書き込みはロックを取る */
  mutate(T, T.api('getData', {}).companies[0], 'setIndustry', { industry: '金融' });
  assert.equal(T.lockCount(), n + 1);
});

test('保存の途中に読んだ一覧は、キャッシュに入れない', () => {
  const T = mk();
  addCo(T);
  T.cache.data = undefined;
  const orig = T.ctx.ACTIONS.getData.fn;
  /* 読んでいる最中に、ほかの実行が書き込んだ */
  T.ctx.ACTIONS.getData.fn = (a) => { const r = orig(a); T.ctx.markWrite_(); return r; };
  assert.equal(T.api('getData', {}).ok, true);
  assert.equal(T.cache.data, undefined);
  T.ctx.ACTIONS.getData.fn = orig;
  T.api('getData', {});
  assert.ok(T.cache.data);                                    // 何も書かれていなければ入れる
});

test('書き込むとキャッシュを捨てる', () => {
  const T = mk();
  const c = addCo(T);
  T.api('getData', {});
  assert.ok(T.cache.data);
  mutate(T, c, 'setIndustry', { industry: '金融' });
  assert.equal(T.cache.data, undefined);
  assert.equal(T.api('getData', {}).companies[0].industry, '金融');
});

// ============================================================
// 会社の追加
// ============================================================

test('追加：フォルダを作り、締切の予定（30分枠・4日前と2日前）を開発用カレンダーに作る', () => {
  const T = mk();
  const c = addCo(T, { url: 'https://a', loginId: 'ida', pw: 'pwa', dueAt: '2030-01-10T12:00' });
  assert.match(c.folderUrl, /drive\.google\.com/);
  assert.equal(c.status, 'todo');
  assert.ok(c.updatedAt);
  const evs = T.liveIn(DEV_CAL);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].start.toISOString(), jst('2030-01-10T12:00').toISOString());
  assert.equal(evs[0].end - evs[0].start, 30 * 60000);
  assert.deepEqual(evs[0].reminders, [5760, 2880]);
  assert.doesNotMatch(evs[0].desc, /pwa|パスワード/);
  assert.equal(T.rows('companies')[0].pw, 'pwa');
  assert.equal(calOf(T, c.id).due.id, evs[0].id);
});

test('追加：面接の段階で締切を入れて足したら、予定を作ってつなぎ、カレンダーには予定のほうだけ入れる', () => {
  const T = mk();
  const r = T.api('addCompany', { name: 'A社', term: '本選考', stage: '面接', dueAt: '2030-01-15T10:00', hasTime: true });
  assert.equal(r.ok, true);
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].link, 'due');
  assert.equal(r.events[0].startAt, '2030-01-15T10:00');
  assert.deepEqual(Object.keys(calOf(T, r.company.id)), [`ev:${r.events[0].id}`]);
  assert.equal(T.liveIn(DEV_CAL).length, 1);
  /* ES の締切は予定にしない */
  const es = T.api('addCompany', { name: 'B社', term: '本選考', stage: 'ES', dueAt: '2030-01-15T10:00', hasTime: true });
  assert.equal(es.events.length, 0);
});

test('追加：時刻なしの締切は終日の予定', () => {
  const T = mk();
  addCo(T, { dueAt: '2030-01-10' });
  const [e] = T.liveIn(DEV_CAL);
  assert.equal(e.allDay, true);
  assert.equal(e.end - e.start, 86400000);
});

test('追加：同じ区分の重複は弾き、違う区分なら通す', () => {
  const T = mk();
  addCo(T, { name: 'A社', term: '本選考' });
  assert.match(T.api('addCompany', { name: ' A社 ', term: '本選考' }).error, /すでに/);
  assert.equal(T.api('addCompany', { name: 'A社', term: 'インターン' }).ok, true);
  assert.equal(T.rows('companies').length, 2);
});

test('追加：同じ名前のフォルダがあれば、それを使う', () => {
  const T = mk();
  const a = addCo(T, { name: 'A社', term: 'インターン' });
  const b = addCo(T, { name: 'A社', term: '本選考' });
  assert.equal(a.folderUrl, b.folderUrl);
});

test('追加：同じ会社の別コースは、その会社のフォルダを使う。無ければカッコを外した名前で作る', () => {
  const T = mk();
  const a = addCo(T, { name: 'A銀行（GM）', term: 'インターン' });
  const b = addCo(T, { name: 'A銀行(CS)', term: 'インターン' });
  const c = addCo(T, { name: 'A銀行', term: '本選考' });
  assert.equal(b.folderUrl, a.folderUrl);
  assert.equal(c.folderUrl, a.folderUrl);
  /* 1つ目のフォルダの名前は、コース名の無い会社名 */
  const d = addCo(T, { name: 'B社', term: 'インターン' });
  assert.notEqual(d.folderUrl, a.folderUrl);
  const e = addCo(T, { name: 'B社（冬）', term: 'インターン' });
  assert.equal(e.folderUrl, d.folderUrl);
});

test('追加：入力がおかしければ保存しない', () => {
  const T = mk();
  assert.match(T.api('addCompany', { name: '' }).error, /空/);
  assert.match(T.api('addCompany', { name: 'B社', url: 'ftp://x' }).error, /https/);
  assert.equal(T.rows('companies').length, 0);
});

test('見出しの名前で列を探す（列の順番が変わっていても読める）', () => {
  const T = mk();
  addCo(T, { name: 'A社' });
  const sh = T.sheet('companies');
  // 1列目と2列目を入れ替える
  sh.d.forEach((r) => { [r[0], r[1]] = [r[1], r[0]]; });
  const r = T.api('getData', {});
  assert.equal(r.companies[0].name, 'A社');
  assert.match(r.companies[0].id, /^c_/);
});

// ============================================================
// 状態を変える
// ============================================================

test('通過：次の段階へ。締切の予定はカレンダーから消える', () => {
  const T = mk();
  const c = addCo(T, { stage: 'ES', dueAt: '2030-01-10T12:00' });
  const r = mutate(T, c, 'pass');
  assert.equal(r.ok, true, r.error);
  assert.equal(r.company.stage, '適性検査');
  assert.equal(r.company.dueAt, '');
  assert.notEqual(r.company.updatedAt, c.updatedAt);
  assert.equal(T.liveIn(DEV_CAL).length, 0);
  assert.deepEqual(calOf(T, c.id), {});
});

test('最後まで通ると、本選考は内定・インターンは参加決定', () => {
  const T = mk();
  const a = addCo(T, { name: 'A社', term: '本選考', stage: '最終面接' });
  const b = addCo(T, { name: 'B社', term: 'インターン', stage: '最終面接' });
  assert.equal(mutate(T, a, 'pass').company.status, 'offer');
  assert.equal(mutate(T, b, 'pass').company.status, 'joined');
  // 再読み込みしても段階が戻らない
  const d = T.api('getData', {});
  assert.deepEqual(d.companies.map((x) => x.stage), ['内定', '内定']);
});

test('古い updatedAt の操作は書かずに、最新の会社を返す', () => {
  const T = mk();
  const c = addCo(T, { stage: 'ES' });
  const first = mutate(T, c, 'done');
  assert.equal(first.ok, true);
  const stale = mutate(T, c, 'skip');
  assert.equal(stale.ok, false);
  assert.equal(stale.conflict, true);
  assert.equal(stale.company.status, 'waiting');
  assert.equal(T.rows('companies')[0].status, 'waiting');
  assert.match(T.api('mutate', { id: c.id, op: 'skip' }).error, /updatedAt/);
});

test('続けて2回書いても updatedAt は毎回変わる', () => {
  const T = mk();
  let c = addCo(T, { stage: 'ES' });
  const seen = new Set([c.updatedAt]);
  for (const ind of ['a', 'b', 'c', 'd']) {
    c = mutate(T, c, 'setIndustry', { industry: ind }).company;
    assert.equal(seen.has(c.updatedAt), false);
    seen.add(c.updatedAt);
  }
});

test('できない操作は、画面に出せる文言で返し、何も書かない', () => {
  const T = mk();
  const c = addCo(T, { stage: 'エントリー' });
  const writes = T.sheet('companies').writes;
  const r = mutate(T, c, 'prev');
  assert.equal(r.ok, false);
  assert.match(r.error, /これ以上前/);
  assert.equal(T.sheet('companies').writes, writes);
  assert.match(mutate(T, c, 'nope').error, /知らない操作/);
});

test('見送り：締切と、これから先の予定を消す。終わった予定は残す。対応中に戻すと作り直す', () => {
  const T = mk();
  const c = addCo(T, { dueAt: '2030-01-10T12:00' });
  assert.equal(T.api('addEvent', { companyId: c.id, kind: '説明会', startAt: '2020-01-01T10:00' }).ok, true);
  const r2 = T.api('addEvent', { companyId: c.id, kind: '面接', startAt: '2030-01-05T10:00' });
  assert.equal(T.liveIn(DEV_CAL).length, 3);

  const skipped = mutate(T, r2.company, 'skip');
  assert.equal(skipped.ok, true, skipped.error);
  assert.deepEqual(T.liveIn(DEV_CAL).map((e) => e.title), ['【説明会】A社']);

  const back = mutate(T, skipped.company, 'reopen');
  assert.equal(back.ok, true);
  assert.deepEqual(T.liveIn(DEV_CAL).map((e) => e.title).sort(), ['【説明会】A社', '【面接】A社']);
  // 見送りで締切は外れているので、締切の予定は戻らない
  assert.equal(back.company.dueAt, '');
});

test('落選：これから先の予定を消し、落ちた段階を記録する', () => {
  const T = mk();
  const c = addCo(T, { stage: '面接' });
  const r = T.api('addEvent', { companyId: c.id, kind: '面接', startAt: '2030-01-05T10:00' });
  const r2 = T.api('addEvent', { companyId: c.id, kind: '説明会', startAt: '2030-01-07T10:00' });
  assert.equal(r.events.find((e) => e.kind === '面接').link, 'due');
  const f = mutate(T, r2.company, 'fail');
  assert.equal(f.company.lostStage, '面接');
  assert.equal(T.liveIn(DEV_CAL).length, 0);
  /* 締切とつないだ、まだ始まっていない面接は消す。つないでいない予定の行は残す */
  assert.deepEqual(T.rows('events').map((e) => e.kind), ['説明会']);
});

test('改名：同じ区分の重複は弾く。カレンダーの見出しも直す', () => {
  const T = mk();
  const a = addCo(T, { name: 'A社', dueAt: '2030-01-10T12:00' });
  addCo(T, { name: 'B社' });
  assert.match(mutate(T, a, 'rename', { name: 'B社' }).error, /すでに/);
  const r = mutate(T, a, 'rename', { name: 'A社（新）' });
  assert.equal(r.ok, true);
  assert.match(T.liveIn(DEV_CAL)[0].title, /A社（新）/);
  assert.equal(T.liveIn(DEV_CAL).length, 1);
});

test('中身が同じなら、カレンダーに問い合わせない', () => {
  const T = mk();
  const c = addCo(T, { dueAt: '2030-01-10T12:00' });
  T.resetCalls();
  mutate(T, c, 'setIndustry', { industry: '金融' });
  assert.deepEqual(T.calCalls, { create: 0, update: 0, remove: 0, get: 0 });
});

test('手で消されたカレンダー予定は作り直す', () => {
  const T = mk();
  const c = addCo(T, { dueAt: '2030-01-10T12:00' });
  T.liveIn(DEV_CAL)[0].alive = false;
  const r = mutate(T, c, 'setDue', { dueAt: '2030-01-11T12:00' });
  assert.equal(r.ok, true);
  assert.equal(T.liveIn(DEV_CAL).length, 1);
  assert.equal(T.liveIn(DEV_CAL)[0].start.toISOString(), jst('2030-01-11T12:00').toISOString());
});

test('終日と時刻ありを行き来したら作り直す', () => {
  const T = mk();
  const c = addCo(T, { dueAt: '2030-01-10T12:00' });
  mutate(T, c, 'setDue', { dueAt: '2030-01-10' });
  const evs = T.liveIn(DEV_CAL);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].allDay, true);
});

test('対応表がほかのカレンダーの予定を指していても、その予定には触らない', () => {
  const T = mk();
  const prod = T.calendars[PRIMARY_CAL].createEvent('本番の予定', jst('2030-01-10T12:00'), jst('2030-01-10T12:30'), { description: 'パスワード: x' });
  const c = addCo(T, { dueAt: '2030-01-10T12:00' });
  // 対応表を本番の予定に向ける
  const sh = T.sheet('companies');
  const calCol = sh.d[0].indexOf('cal');
  sh.d[1][calCol] = JSON.stringify({ due: { id: prod.id, sig: '' }, 'ev:old': { id: prod.id, sig: 'x' } });
  T.liveIn(DEV_CAL).forEach((e) => { e.alive = false; });

  const r = mutate(T, c, 'setDue', { dueAt: '2030-01-12T12:00' });
  assert.equal(r.ok, true);
  assert.equal(prod.alive, true);
  assert.equal(prod.title, '本番の予定');
  assert.equal(prod.desc, 'パスワード: x');
  assert.equal(T.liveIn(DEV_CAL).length, 1);
  assert.notEqual(calOf(T, c.id).due.id, prod.id);
  assert.ok(T.log.some((l) => l.includes('別のカレンダー')));
});

test('カレンダーが開けなくても会社と予定のシートは書き切り、次に保存したときにカレンダーを直す', () => {
  const T = mk();
  const c = addCo(T, { stage: '面接', dueAt: '2030-01-10T12:00' });
  const before = calOf(T, c.id);
  const cal = T.calendars[DEV_CAL];
  delete T.calendars[DEV_CAL];
  const r = mutate(T, c, 'done');
  assert.equal(r.ok, true, r.error);
  assert.match(r.warning, /カレンダー/);
  /* 会社は結果待ちになり、まだ始まっていない面接の予定はシートから消える。カレンダーの対応は元のまま */
  assert.equal(T.rows('companies')[0].status, 'waiting');
  assert.equal(T.rows('events').length, 0);
  /* 元の対応に「直し切れなかった」印を足す。業種などの保存でも、この印があればカレンダーを直す */
  assert.deepEqual(calOf(T, c.id), Object.assign({}, before, { _retry: { retry: true } }));
  assert.equal(T.liveIn(DEV_CAL).length, 1);
  /* 戻ったら、次の保存で消し直す */
  T.calendars[DEV_CAL] = cal;
  const again = mutate(T, r.company, 'setIndustry', { industry: '金融' });
  assert.equal(again.ok, true, again.error);
  assert.equal(again.warning, undefined);
  assert.deepEqual(calOf(T, c.id), {});
  assert.equal(T.liveIn(DEV_CAL).length, 0);
});

test('カレンダーに直すものが無い保存では、カレンダーを開かない', () => {
  const T = mk();
  const c = addCo(T, { dueAt: '2030-01-10T12:00' });
  let opened = 0;
  const get = T.ctx.CalendarApp.getCalendarById;
  T.ctx.CalendarApp.getCalendarById = (id) => { opened++; return get(id); };
  assert.equal(mutate(T, c, 'setIndustry', { industry: '金融' }).ok, true);
  assert.equal(opened, 0);
});

test('会社を消すとき、カレンダーの予定を消し切れなければ行は残し、もう一度消せる', () => {
  const T = mk();
  const c = addCo(T, { dueAt: '2030-01-10T12:00' });
  const e = T.liveIn(DEV_CAL)[0];
  const del = e.deleteEvent;
  e.deleteEvent = () => { throw new Error('quota'); };
  const r = T.api('deleteCompany', { id: c.id });
  assert.equal(r.ok, false);
  assert.match(r.error, /もう一度/);
  assert.equal(T.rows('companies').length, 1);
  e.deleteEvent = del;
  assert.equal(T.api('deleteCompany', { id: c.id }).ok, true);
  assert.equal(T.rows('companies').length, 0);
  assert.equal(T.liveIn(DEV_CAL).length, 0);
});

test('カレンダーの失敗は保存を止めず、次に試せるよう元の対応を残す', () => {
  const T = mk();
  const c = addCo(T, { dueAt: '2030-01-10T12:00' });
  const e = T.liveIn(DEV_CAL)[0];
  e.deleteEvent = () => { throw new Error('quota'); };
  const r = mutate(T, c, 'skip');
  assert.equal(r.ok, true);
  assert.match(r.warning, /カレンダー/);
  assert.equal(r.company.status, 'skipped');
  assert.equal(calOf(T, c.id).due.id, e.id);
});

// ============================================================
// 予定
// ============================================================

test('予定：単発は前日と1時間前に通知。場所とマイページを説明に入れる', () => {
  const T = mk();
  const c = addCo(T, { url: 'https://a' });
  const r = T.api('addEvent', { companyId: c.id, kind: '面接', startAt: '2030-03-01T10:00', place: 'オンライン' });
  assert.equal(r.ok, true);
  assert.equal(r.events.length, 1);
  const [e] = T.liveIn(DEV_CAL);
  assert.equal(e.title, '【面接】A社');
  assert.equal(e.desc, 'オンライン\nマイページ: https://a');
  assert.deepEqual(e.reminders, [1440, 60]);
  assert.equal(e.end - e.start, 3600000);
});

test('予定：連日は日ごとに作り、消すと全部消える', () => {
  const T = mk();
  const c = addCo(T);
  const r = T.api('addEvent', { companyId: c.id, kind: 'インターン', startAt: '2030-08-01T10:00', endAt: '2030-08-03T17:00', daily: true });
  assert.equal(T.liveIn(DEV_CAL).length, 3);
  const d = T.api('deleteEvent', { id: r.events[0].id });
  assert.equal(d.ok, true);
  assert.equal(T.liveIn(DEV_CAL).length, 0);
  assert.equal(T.rows('events').length, 0);
  assert.deepEqual(calOf(T, c.id), {});
});

test('予定：終日は終わりの翌日まで', () => {
  const T = mk();
  const c = addCo(T);
  T.api('addEvent', { companyId: c.id, kind: 'インターン', startAt: '2030-08-01', endAt: '2030-08-03', allDay: true });
  const [e] = T.liveIn(DEV_CAL);
  assert.equal(e.allDay, true);
  assert.equal(e.end - e.start, 3 * 86400000);
});

test('予定：入力がおかしい・会社が無いときは保存しない', () => {
  const T = mk();
  const c = addCo(T);
  assert.match(T.api('addEvent', { companyId: c.id, startAt: 'あした' }).error, /形式/);
  assert.match(T.api('addEvent', { companyId: 'nope', startAt: '2030-01-01T10:00' }).error, /会社/);
  assert.match(T.api('deleteEvent', { id: 'nope' }).error, /予定/);
  assert.equal(T.rows('events').length, 0);
});

// ============================================================
// 引き継ぎ・分割・削除
// ============================================================

test('本選考へ引き継ぐ：パスワードとフォルダも写す。応答にパスワードは載せない', () => {
  const T = mk();
  const c = addCo(T, { term: 'インターン', url: 'https://a', loginId: 'ida', pw: 'pwa' });
  const r = T.api('carryOver', { id: c.id });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.company.term, '本選考');
  assert.equal(r.company.stage, 'ES');                 // 本選考の初期のルートの最初から
  assert.equal(r.company.folderUrl, c.folderUrl);
  assert.equal('pw' in r.company, false);
  assert.equal(T.rows('companies').find((x) => x.id === r.company.id).pw, 'pwa');
  assert.match(T.api('carryOver', { id: c.id }).error, /すでに/);
});

test('別の選考を足す：同じ区分・同じマイページ・同じパスワード', () => {
  const T = mk();
  const c = addCo(T, { pw: 'pwa', url: 'https://a' });
  const r = T.api('splitCompany', { id: c.id, name: 'A社（別コース）' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.company.url, 'https://a');
  assert.equal(T.rows('companies').find((x) => x.id === r.company.id).pw, 'pwa');
  assert.match(T.api('splitCompany', { id: c.id, name: 'A社' }).error, /すでに/);
});

test('削除：行・予定・カレンダーをまとめて消す。フォルダは残す。ほかの行は動かさない', () => {
  const T = mk();
  const a = addCo(T, { name: 'A社', dueAt: '2030-01-10T12:00' });
  const b = addCo(T, { name: 'B社', dueAt: '2030-01-11T12:00' });
  const c = addCo(T, { name: 'C社' });
  T.api('addEvent', { companyId: b.id, kind: '面接', startAt: '2030-01-05T10:00' });
  T.api('addEvent', { companyId: a.id, kind: '面接', startAt: '2030-01-06T10:00' });
  const r = T.api('deleteCompany', { id: b.id });
  assert.equal(r.ok, true);
  assert.deepEqual(T.rows('companies').map((x) => x.id), [a.id, c.id]);
  assert.deepEqual(T.rows('events').map((x) => x.companyId), [a.id]);
  assert.deepEqual(T.liveIn(DEV_CAL).map((e) => e.title).sort(), ['【就活】A社 (エントリー) 締め切り', '【面接】A社']);
  assert.equal(T.folders.parent_folder.children.length, 3);
  // 残った会社の書き込みが、正しい行に入る
  const up = mutate(T, c, 'setIndustry', { industry: '金融' });
  assert.equal(up.ok, true);
  assert.equal(T.rows('companies')[1].industry, '金融');
  assert.equal(T.rows('companies')[0].industry, '');
});

test('行は id で探す。同じ名前が別の区分にあっても取り違えない', () => {
  const T = mk();
  const a = addCo(T, { name: 'A社', term: 'インターン' });
  const b = addCo(T, { name: 'A社', term: '本選考', stage: 'ES' });
  mutate(T, b, 'pass');
  const rows = T.rows('companies');
  assert.equal(rows.find((x) => x.id === a.id).stage, 'エントリー');
  assert.equal(rows.find((x) => x.id === b.id).stage, '適性検査');
});

test('ロゴだけを書く：updatedAt もカレンダーも変えない', () => {
  const T = mk();
  const c = addCo(T, { dueAt: '2030-01-10T12:00' });
  T.resetCalls();
  const r = T.api('saveLogo', { id: c.id, logo: 'https://logo/a', manual: true });
  assert.equal(r.ok, true);
  assert.equal(r.company.logo, 'https://logo/a');
  assert.equal(r.company.logoManual, true);
  assert.equal(r.company.updatedAt, c.updatedAt);
  assert.deepEqual(T.calCalls, { create: 0, update: 0, remove: 0, get: 0 });
  // 自動で探して見つからなかった印
  assert.equal(T.api('saveLogo', { id: c.id, logo: 'none', manual: false }).company.logoManual, false);
  // ロゴを保存したあとでも、手元の updatedAt のまま操作できる
  assert.equal(mutate(T, c, 'setIndustry', { industry: '金融' }).ok, true);
});

// ============================================================
// パスワード
// ============================================================

test('パスワード：押したときに1社分だけ返す。キャッシュせず、実行ログには時刻だけ残す', () => {
  const T = mk();
  const c = addCo(T, { pw: 'pwa' });
  T.api('getData', {});
  const r = T.api('getPassword', { id: c.id });
  assert.deepEqual(r, { ok: true, pw: 'pwa' });
  assert.doesNotMatch(JSON.stringify(T.cache), /pwa/);
  assert.ok(T.log.some((l) => /^getPassword：\d{4}-/.test(l)));
  assert.equal(T.log.some((l) => l.includes('pwa')), false);
  assert.equal(T.api('getPassword', { id: c.id }, 'wrong').error, 'unauthorized');
});

test('パスワード：変えられる。ほかの列と updatedAt は変えない', () => {
  const T = mk();
  const c = addCo(T, { pw: 'old' });
  assert.equal(T.api('setPassword', { id: c.id, pw: 'new' }).ok, true);
  assert.equal(T.api('getPassword', { id: c.id }).pw, 'new');
  const row = T.rows('companies')[0];
  assert.equal(row.updatedAt, c.updatedAt);
  assert.equal(row.name, 'A社');
});

test('パスワードは、カレンダー・ログ・応答のどこにも出ない', () => {
  const T = mk();
  const c = addCo(T, { pw: 'topsecret', url: 'https://a', dueAt: '2030-01-10T12:00' });
  const r1 = T.api('addEvent', { companyId: c.id, kind: '面接', startAt: '2030-01-05T10:00' });
  const r2 = mutate(T, r1.company, 'rename', { name: 'A社2' });
  const r3 = T.api('carryOver', { id: c.id });
  const all = JSON.stringify([r1, r2, r3, T.api('getData', {}), T.live().map((e) => [e.title, e.desc]), T.log, T.cache]);
  assert.equal(all.includes('topsecret'), false);
});

// ============================================================
// シートの書き方
// ============================================================

test('書く範囲は書式なしテキストにしてから書く（日付に化けないように）', () => {
  const T = mk();
  addCo(T, { dueAt: '2030-01-10T12:00' });
  const sh = T.sheet('companies');
  assert.ok(sh.formats.some((f) => f.r === 2 && f.f === '@'));
  assert.equal(sh.frozen, 1);
});

test('行が足りなければ足してから書く', () => {
  const T = mk();
  addCo(T, { name: 'A社' });
  T.sheet('companies').maxRows = 2;
  addCo(T, { name: 'B社' });
  assert.equal(T.rows('companies').length, 2);
});

test('並べ替えは一度もしない（模擬環境の sort は呼ぶとエラー）', () => {
  const T = mk();
  const c = addCo(T, { dueAt: '2030-01-10T12:00' });
  for (const op of ['done', 'reopen', 'skip', 'reopen']) {
    const r = mutate(T, T.api('getData', {}).companies[0], op);
    assert.equal(r.ok, true, op + ' ' + r.error);
  }
  assert.equal(T.rows('companies')[0].id, c.id);
});

// ============================================================
// 移行
// ============================================================

const H = ['会社名', 'URL', 'ID', 'PW', '日付', '時', '分', '段階', '状況', '登録', 'eventId', '結果日', '落ちた段階',
  '結果予定', '結果eventId', 'フォルダ', '区分', '状態', '提出日', 'ルート', 'ドメイン', '業種'];

/* 旧版のシートを作る。ids には旧版のカレンダー予定の ID を入れる */
function legacy(T, bookId, ids = {}) {
  const book = T.books[bookId];
  const d = jst('2030-01-10T00:00');
  const row = (o) => H.map((h) => (h in o ? o[h] : ''));
  const sh = new Sheet('Sheet1', [H.slice(),
    row({ 会社名: 'A社', URL: 'https://a', ID: 'ida', PW: 'pwa', 日付: d, 時: 23, 分: 59, 段階: '最終面接', 状況: '未',
      eventId: ids.due || '', 結果eventId: ids.result || '', 結果予定: jst('2030-02-01T00:00'), 区分: '夏インターン', 状態: '対応中', ドメイン: 'a.co.jp' }),
    // 旧版の名残：結果待ちに前の段階の結果日、参加決定と見送りに締切、対応中に結果日が残っている
    row({ 会社名: 'B社', 日付: '2030/02/01', 段階: 'ES', 状況: '済', 区分: '', 状態: '', 提出日: '2026/09/20', 結果日: '2026/06/30' }),
    row({ 会社名: 'C社', 段階: '面接', 状況: '選考落ち', 結果日: jst('2026-09-10T00:00'), 区分: '本選考', 状態: '落選', 業種: '金融' }),
    row({ 会社名: 'D社', 日付: d, 時: 10, 分: 0, 段階: '内定', 状況: '内定', 結果日: '2026/09/01', 区分: '夏インターン', 状態: '内定' }),
    row({ 会社名: 'E社', 段階: '内定', 区分: '本選考', 状態: '内定' }),
    row({ 会社名: 'F社', 日付: d, 段階: '面談', 区分: '本選考', 状態: '見送り', 状況: '日程削除', ルート: 'エントリー>面談>内定' }),
    row({ 会社名: 'テストセンター', 日付: d, 時: 10, 分: '', 段階: '受験', 区分: '夏インターン', 状態: '対応中' }),
    row({ 会社名: 'A社', 段階: 'エントリー', 区分: '本選考', 状態: '対応中', PW: 'pwa2', 結果日: '2026/07/23' }),
    row({})
  ]);
  sh.f['2,16'] = '=HYPERLINK("https://drive/a", "📁 フォルダを開く")';
  book.sheets.Sheet1 = sh;
  book.sheets['予定'] = new Sheet('予定', [
    ['会社名', '種別', '日時', '場所', 'eventId', 'uid', '区分', '終了', '終日', '毎日'],
    ['A社', '面接', jst('2030-01-05T10:00'), 'オンライン', ids.ev || '', 'u1', '夏インターン', '', '', ''],
    ['A社', 'インターン', jst('2030-08-01T10:00'), '', (ids.daily || []).join(','), 'u2', '夏インターン', jst('2030-08-03T17:00'), '', 'TRUE'],
    ['A社', '説明会', jst('2030-01-07T13:00'), '', '', 'u3', '本選考', '', '', ''],
    ['Z社', '面接', jst('2030-01-05T10:00'), '', '', 'u4', '夏インターン', '', '', ''],
    ['A社', '面接', '', '', '', 'u5', '夏インターン', '', '', '']
  ]);
  return { sheet: sh, before: JSON.stringify(book.sheets.Sheet1.d) + JSON.stringify(book.sheets['予定'].d) };
}

test('移行：状態・締切・フォルダ・パスワード・ルートを新しい形にする', () => {
  const T = mk();
  const { before } = legacy(T, DEV_SHEET);
  const res = T.run('migrate');
  assert.deepEqual(res, { companies: 8, events: 3, orphanEvents: 1, badEvents: 1, scrubbed: 0, carriedCalendar: false });

  const rows = T.rows('companies');
  const by = (name, term) => rows.find((r) => r.name === name && r.term === term);
  const a = by('A社', 'インターン');
  assert.match(a.id, /^c_/);
  assert.equal(a.status, 'todo');
  assert.equal(a.dueAt, '2030-01-10T23:59');
  assert.equal(a.dueHasTime, 'TRUE');
  assert.equal(a.folderUrl, 'https://drive/a');
  assert.equal(a.pw, 'pwa');
  assert.equal(a.domain, 'a.co.jp');
  assert.deepEqual(JSON.parse(a.route), ['エントリー', 'ES', '適性検査', 'GD', '面接', '最終面接', '内定']);
  assert.deepEqual(JSON.parse(a.cal), {});

  const b = by('B社', 'インターン');
  assert.equal(b.status, 'waiting');           // 状態が空なので I列の「済」から
  assert.equal(b.dueAt, '2030-02-01T23:59');   // 時が空ならその日いっぱい
  assert.equal(b.dueHasTime, 'FALSE');
  assert.equal(b.submittedAt, '2026-09-20');

  const c = by('C社', '本選考');
  assert.deepEqual([c.status, c.lostStage, c.resultAt, c.industry], ['failed', '面接', '2026-09-10', '金融']);
  assert.equal(by('D社', 'インターン').status, 'joined');   // 旧版の夏インターンの「内定」は参加決定
  assert.equal(by('D社', 'インターン').resultAt, '2026-09-01');
  assert.equal(by('E社', '本選考').status, 'offer');
  const f = by('F社', '本選考');
  assert.equal(f.status, 'skipped');
  assert.deepEqual(JSON.parse(f.route), ['エントリー', '面談', '内定']);
  const t = by('テストセンター', 'インターン');
  assert.equal(t.kind, 'mgmt');
  assert.equal(t.dueAt, '2030-01-10T10:00');
  assert.equal(by('A社', '本選考').pw, 'pwa2');

  // 状態に合わない旧版の名残は片付ける
  assert.equal(b.resultAt, '');                                  // 結果待ちに前の結果日
  assert.equal(by('A社', '本選考').resultAt, '');                // 対応中に結果日
  assert.equal(by('D社', 'インターン').dueAt, '');             // 参加決定に締切
  assert.equal(by('D社', 'インターン').dueHasTime, 'FALSE');
  assert.equal(f.dueAt, '');                                     // 見送りに締切
  // 結果発表の予定日（N列）は移さない
  assert.equal(Object.keys(a).some((k) => /result(Expected|EventId)/.test(k)), false);

  const evs = T.rows('events');
  assert.deepEqual(evs.map((e) => [e.kind, e.startAt, e.endAt, e.daily]), [
    ['面接', '2030-01-05T10:00', '', 'FALSE'],
    ['インターン', '2030-08-01T10:00', '2030-08-03T17:00', 'TRUE'],
    ['説明会', '2030-01-07T13:00', '', 'FALSE']
  ]);
  assert.equal(evs[0].companyId, a.id);
  assert.equal(evs[2].companyId, by('A社', '本選考').id);   // 会社名＋区分で引く

  // 旧版のシートは書き換えない
  assert.equal(JSON.stringify(T.dev.sheets.Sheet1.d) + JSON.stringify(T.dev.sheets['予定'].d), before);
  assert.equal(T.heldLock(), false);
});

/* シートのタイムゾーン（Los Angeles）での日時から、その瞬間の Date を作る。夏は -07:00、冬は -08:00 */
const la = (s, off) => new Date(s + ':00' + off);

test('移行：シートのタイムゾーンが日本以外でも、日時を日本時間で移す（夏時間と冬時間）', () => {
  const T = mk();
  assert.equal(T.dev.getSpreadsheetTimeZone(), 'America/Los_Angeles');
  const row = (o) => H.map((h) => (h in o ? o[h] : ''));
  T.dev.sheets.Sheet1 = new Sheet('Sheet1', [H.slice(),
    /* 夏：締切の日付は、シートのタイムゾーンの0時（日本では同じ日の16時）。提出日も同じ */
    row({ 会社名: '夏社', 日付: la('2026-09-30T00:00', '-07:00'), 時: 18, 分: 30, 段階: 'ES', 区分: '夏インターン', 状態: '対応中' }),
    row({ 会社名: '夏待ち社', 段階: 'ES', 区分: '夏インターン', 状態: '結果待ち', 提出日: la('2026-09-20T00:00', '-07:00') }),
    /* 冬：シートのタイムゾーンの0時（日本では同じ日の17時）。結果日は日本の朝（西海岸ではまだ前の日） */
    row({ 会社名: '冬社', 日付: la('2026-11-20T00:00', '-08:00'), 時: 9, 分: 0, 段階: 'ES', 区分: '本選考', 状態: '対応中' }),
    row({ 会社名: '冬落ち社', 段階: '面接', 区分: '本選考', 状態: '落選', 結果日: jst('2026-11-05T08:00') })
  ]);
  T.dev.sheets['予定'] = new Sheet('予定', [
    ['会社名', '種別', '日時', '場所', 'eventId', 'uid', '区分', '終了', '終日', '毎日'],
    /* 旧版の画面で「9月24日 18:30〜19:30」だった予定。西海岸では 02:30〜03:30 に見える */
    ['夏社', '面接', jst('2026-09-24T18:30'), '', '', 'u1', '夏インターン', jst('2026-09-24T19:30'), '', ''],
    /* 冬時間。西海岸では前の日の 01:30 に見える（17時間ずれる） */
    ['冬社', '面接', jst('2026-11-20T18:30'), '', '', 'u2', '本選考', jst('2026-11-20T19:30'), '', ''],
    /* 終日の予定。旧版は日本の0時で書いていた */
    ['冬社', 'インターン', jst('2026-12-01T00:00'), '', '', 'u3', '本選考', jst('2026-12-03T00:00'), 'TRUE', '']
  ]);
  T.run('migrate');
  const c = (n) => T.rows('companies').find((r) => r.name === n);
  assert.equal(c('夏社').dueAt, '2026-09-30T18:30');
  assert.equal(c('夏待ち社').submittedAt, '2026-09-20');
  assert.equal(c('冬社').dueAt, '2026-11-20T09:00');
  assert.equal(c('冬落ち社').resultAt, '2026-11-05');
  assert.deepEqual(T.rows('events').map((e) => [e.startAt, e.endAt, e.allDay]), [
    ['2026-09-24T18:30', '2026-09-24T19:30', 'FALSE'],
    ['2026-11-20T18:30', '2026-11-20T19:30', 'FALSE'],
    ['2026-12-01T00:00', '2026-12-03T00:00', 'TRUE']
  ]);

  /* カレンダーにも日本時間のとおりに入る */
  T.run('syncAllCalendars');
  const ev = T.liveIn(DEV_CAL).find((e) => e.title === '【面接】夏社');
  assert.equal(ev.start.toISOString(), jst('2026-09-24T18:30').toISOString());
});

test('新しいシートに Date が紛れ込んでいても、日本時間の文字列として読む', () => {
  const T = mk();
  const c = addCo(T, { name: 'A社', dueAt: '2026-09-30T18:30' });
  const sh = T.sheet('companies');
  const head = sh.d[0];
  sh.d[1][head.indexOf('dueAt')] = jst('2026-11-20T18:30');
  sh.d[1][head.indexOf('submittedAt')] = la('2026-11-19T00:00', '-08:00');
  const got = T.api('getData', {}).companies.find((x) => x.id === c.id);
  assert.equal(got.dueAt, '2026-11-20T18:30');
  assert.equal(got.submittedAt, '2026-11-19');
});

test('新しいシートへは、日時を文字のまま書く（書く範囲を書式なしテキストにしてから書く）', () => {
  const T = mk();
  const c = addCo(T, { name: 'A社', dueAt: '2026-09-30T18:30' });
  T.api('addEvent', { companyId: c.id, kind: '面接', startAt: '2026-11-20T18:30', endAt: '2026-11-20T19:30' });
  const due = T.sheet('companies').d[1][T.sheet('companies').d[0].indexOf('dueAt')];
  const start = T.sheet('events').d[1][T.sheet('events').d[0].indexOf('startAt')];
  assert.equal(typeof due, 'string');
  assert.equal(due, '2026-09-30T18:30');
  assert.equal(start, '2026-11-20T18:30');
  assert.ok(T.sheet('events').formats.some((f) => f.r === 2 && f.f === '@'));
});

test('移行：開発中は旧版のカレンダー予定（本番のカレンダー）に一切触らない', () => {
  const T = mk();
  const cal = T.calendars[PRIMARY_CAL];
  const due = cal.createEvent('【就活】A社 (最終面接) 締め切り', jst('2030-01-10T23:59'), jst('2030-01-11T00:29'), { description: 'パスワード: pwa' });
  legacy(T, DEV_SHEET, { due: due.id, result: due.id, ev: due.id });
  T.resetCalls();
  T.run('migrate');
  assert.deepEqual(T.calCalls, { create: 0, update: 0, remove: 0, get: 0 });

  // 移行のあとで全社を合わせても、作るのは開発用カレンダーだけ
  const res = T.run('syncAllCalendars');
  assert.equal(res.left, 0);
  assert.equal(T.liveIn(PRIMARY_CAL).length, 1);
  assert.equal(due.desc, 'パスワード: pwa');
  assert.ok(T.liveIn(DEV_CAL).length > 0);
  assert.equal(T.opened.includes(PROD_SHEET), false);
});

test('移行のあと、全社のカレンダーを合わせる。2回目は何もしない', () => {
  const T = mk();
  legacy(T, DEV_SHEET);
  T.run('migrate');
  const res = T.run('syncAllCalendars');
  assert.equal(res.failed, 0);
  const titles = T.liveIn(DEV_CAL).map((e) => e.title).sort();
  // 締切は対応中の A社（夏）とテストセンターだけ。見送りの F社・結果待ちの B社は作らない
  assert.deepEqual(titles, [
    '【インターン】A社（1/3日目）', '【インターン】A社（2/3日目）', '【インターン】A社（3/3日目）',
    '【就活】A社 (最終面接) 締め切り', '【就活】テストセンター (受験) 締め切り',
    '【説明会】A社', '【面接】A社'
  ].sort());
  T.resetCalls();
  const again = T.run('syncAllCalendars');
  assert.equal(again.changed, 0);
  assert.deepEqual(T.calCalls, { create: 0, update: 0, remove: 0, get: 0 });
});

test('移行：もう行があれば止める', () => {
  const T = mk();
  legacy(T, DEV_SHEET);
  T.run('migrate');
  assert.throws(() => T.ctx.migrate(), /もう行があります/);
  assert.equal(T.heldLock(), false);
});

test('移行：旧版のロゴの記録を LEGACY_LOGOS から列へ移す', () => {
  const T = mk({ LEGACY_LOGOS: JSON.stringify({ A社: 'https://logo/a' }) });
  legacy(T, DEV_SHEET);
  T.run('migrate');
  const rows = T.rows('companies').filter((r) => r.name === 'A社');
  assert.deepEqual(rows.map((r) => r.logo), ['https://logo/a', 'https://logo/a']);
  assert.equal(rows[0].logoManual, 'FALSE');
});

const LOGOS = JSON.stringify({
  'A社': 'https://logo/a.png',
  'B社': 'https://logo/b.png',
  'C社': 'https://logo/c.png',
  'テストセンター': 'SPI３',
  '伊藤忠テクノソリューションズ': 'https://thumb.wikimedia.org/building.jpg',
  '履修データセンター': 'https://upload.wikimedia.org/campus.jpg',
  '無い社': 'https://logo/none.png'
});

test('旧版のロゴの取り込み：空か自動のものだけ上書きし、手で入れたものは残す。同じ名前の行には全部入れる', () => {
  const T = mk({ LEGACY_LOGOS: LOGOS });
  const a1 = addCo(T, { name: 'A社', term: 'インターン' });
  const a2 = addCo(T, { name: 'A社', term: '本選考' });
  const b = addCo(T, { name: 'B社' });
  const c = addCo(T, { name: 'C社' });
  addCo(T, { name: 'テストセンター', kind: 'mgmt' });
  addCo(T, { name: '伊藤忠テクノソリューションズ' });
  T.api('saveLogo', { id: b.id, logo: 'https://auto/b.ico', manual: false });   // 画面が自動で見つけたもの
  T.api('saveLogo', { id: c.id, logo: 'https://mine/c.png', manual: true });    // 手で入れたもの

  const res = T.run('importLegacyLogos');
  assert.equal(res.updated, 3);
  assert.equal(res.kept, 1);
  const logo = (id) => T.rows('companies').find((r) => r.id === id);
  assert.equal(logo(a1.id).logo, 'https://logo/a.png');
  assert.equal(logo(a2.id).logo, 'https://logo/a.png');
  assert.equal(logo(b.id).logo, 'https://logo/b.png');
  assert.equal(logo(b.id).logoManual, 'FALSE');
  assert.equal(logo(c.id).logo, 'https://mine/c.png');
  assert.equal(T.rows('companies').find((r) => r.name === 'テストセンター').logo, '');
  assert.equal(T.rows('companies').find((r) => r.name === '伊藤忠テクノソリューションズ').logo, '');
  // 写真の会社は、行が無くても「対応しなかった」には入れない（最初から外している）
  assert.deepEqual(res.unmatched, ['無い社']);
  assert.ok(T.log.some((l) => l.includes('同じ名前の行が無かった会社：無い社')));
  assert.ok(T.log.some((l) => l.includes('テストセンター（https:// で始まらない）') && l.includes('伊藤忠テクノソリューションズ（写真なので外す）') && l.includes('履修データセンター（写真なので外す）')));
  assert.equal(T.heldLock(), false);

  // もう一度実行しても変わらない
  const again = T.run('importLegacyLogos');
  assert.deepEqual([again.updated, again.same], [0, 3]);
});

test('旧版のロゴの取り込み：updatedAt もカレンダーも変えない', () => {
  const T = mk({ LEGACY_LOGOS: LOGOS });
  const a = addCo(T, { name: 'A社', dueAt: '2030-01-10T12:00' });
  T.resetCalls();
  T.run('importLegacyLogos');
  assert.equal(T.api('getData', {}).companies[0].updatedAt, a.updatedAt);
  assert.deepEqual(T.calCalls, { create: 0, update: 0, remove: 0, get: 0 });
});

test('旧版のロゴの取り込み：JSON として読めなければ止める', () => {
  const T = mk({ LEGACY_LOGOS: '{"A社": ' });
  assert.throws(() => T.ctx.importLegacyLogos(), /JSON として読めません/);
  assert.equal(T.heldLock(), false);
});

test('選考ルートの印（routeLinks）はシートに保存され、提出して次へ進める', () => {
  const T = mk();
  const c = T.api('addCompany', { name: 'L社', term: '本選考', dueAt: '2030-01-10T12:00' }).company;
  assert.deepEqual([c.stage, c.route, c.routeLinks], ['ES', ['ES', 'テスト', '面接', '内定'], []]);
  const a = mutate(T, c, 'setLink', { stage: 'ES', on: true });
  assert.equal(a.ok, true, a.error);
  assert.deepEqual(a.company.routeLinks, ['ES']);
  assert.equal(JSON.parse(T.rows('companies')[0].routeLinks)[0], 'ES');
  assert.equal(T.liveIn(DEV_CAL).length, 1);
  const b = mutate(T, a.company, 'advance');
  assert.deepEqual([b.company.stage, b.company.status, b.company.dueAt], ['テスト', 'todo', '']);
  assert.equal(T.liveIn(DEV_CAL).length, 0);                // 締切の予定も消える
  const d = mutate(T, b.company, 'removeStage', { stage: 'テスト' });
  assert.deepEqual([d.company.stage, d.company.route], ['面接', ['ES', '面接', '内定']]);
});

test('ルートが空の会社に、前の初期のルートを書き込む（fillEmptyRoutes）', () => {
  const T = mk();
  const a = addCo(T, { name: 'A社' });
  const b = addCo(T, { name: 'B社' });
  const sh = T.sheet('companies');
  sh.d[1][sh.d[0].indexOf('route')] = '';                    // ルートを自分で編集していない会社
  const n = T.run('fillEmptyRoutes');
  assert.equal(n, 1);
  const got = T.api('getData', {}).companies;
  assert.deepEqual(got.find((x) => x.id === a.id).route, LEGACY_ROUTE);
  assert.deepEqual(got.find((x) => x.id === b.id).route, LEGACY_ROUTE);
  assert.equal(got.find((x) => x.id === a.id).updatedAt, a.updatedAt);
  assert.ok(T.log.includes('ルートが空だった 1 社に、前の初期のルートを書き込みました。'));
  assert.equal(T.ctx.fillEmptyRoutes(), 0);
});

test('探し直したいロゴ（見つからなかった・建物の写真）を空に戻す（retryMissingLogos）', () => {
  const T = mk();
  const none = addCo(T, { name: 'A社' });
  const photo = addCo(T, { name: 'B社' });
  const good = addCo(T, { name: 'C社' });
  const hand = addCo(T, { name: 'D社' });
  T.api('saveLogo', { id: none.id, logo: 'none', manual: false });
  T.api('saveLogo', { id: photo.id, logo: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/HQ.jpg/200px-HQ.jpg', manual: false });
  T.api('saveLogo', { id: good.id, logo: 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/1a/C_logo.svg/200px-C_logo.svg.png', manual: false });
  T.api('saveLogo', { id: hand.id, logo: 'none', manual: true });   // 手で入れたものは触らない
  const before = T.api('getData', {}).companies.find((x) => x.id === none.id).updatedAt;
  assert.equal(T.run('retryMissingLogos'), 2);
  const got = T.api('getData', {}).companies;
  const logo = (id) => got.find((x) => x.id === id).logo;
  assert.equal(logo(none.id), '');
  assert.equal(logo(photo.id), '');
  assert.match(logo(good.id), /C_logo/);
  assert.equal(logo(hand.id), 'none');
  assert.equal(got.find((x) => x.id === none.id).updatedAt, before);
  assert.ok(T.log.includes('ロゴを探し直すようにした行：見つからなかった 1 行、ロゴらしくない写真 1 行。'));
  assert.equal(T.ctx.retryMissingLogos(), 0);
});

test('区分が前の名前や空の行を「インターン」に直す（renameOldTerms）', () => {
  const T = mk();
  const a = addCo(T, { name: 'A社' });
  const b = addCo(T, { name: 'B社' });
  const c = addCo(T, { name: 'C社', term: '本選考' });
  const sh = T.sheet('companies');
  const col = sh.d[0].indexOf('term');
  sh.d[1][col] = '夏インターン';                            // 名前替えの前に移した行
  sh.d[2][col] = '';
  const n = T.run('renameOldTerms');
  assert.equal(n, 2);
  const got = T.api('getData', {}).companies;
  assert.equal(got.find((x) => x.id === a.id).term, 'インターン');
  assert.equal(got.find((x) => x.id === b.id).term, 'インターン');
  assert.equal(got.find((x) => x.id === c.id).term, '本選考');
  assert.equal(got.find((x) => x.id === a.id).updatedAt, a.updatedAt);
  assert.ok(T.log.includes('区分を今の名前に直した行：2 行。'));
  assert.equal(T.ctx.renameOldTerms(), 0);
});

test('移行：旧版でルートを編集していない会社は、前の初期のルートで固定する', () => {
  const T = mk();
  legacy(T, DEV_SHEET);
  T.run('migrate');
  const a = T.rows('companies').find((r) => r.name === 'A社' && r.term === 'インターン');
  assert.deepEqual(JSON.parse(a.route), LEGACY_ROUTE);
  assert.deepEqual(JSON.parse(a.routeLinks), []);
});

test('パスワードの一括入力：空の行にだけ入れる。入っている行と管理用の行は触らない。ログは件数だけ', () => {
  const T = mk();
  const a = addCo(T, { name: 'A社' });
  const b = addCo(T, { name: 'B社', pw: 'keep-me' });
  const m = addCo(T, { name: 'テストセンター', kind: 'mgmt' });
  const c = addCo(T, { name: 'C社', term: 'インターン', dueAt: '2030-01-10T12:00' });
  T.resetCalls();
  const n = T.ctx.fillEmptyPasswords_('dummy-fill');
  assert.equal(n, 2);
  const pw = (id) => T.api('getPassword', { id }).pw;
  assert.equal(pw(a.id), 'dummy-fill');
  assert.equal(pw(c.id), 'dummy-fill');
  assert.equal(pw(b.id), 'keep-me');
  assert.equal(pw(m.id), '');
  assert.ok(T.log.includes('パスワードが空だった 2 社に入れました。'));
  assert.equal(T.log.some((l) => l.includes('dummy-fill')), false);
  assert.equal(T.api('getData', {}).companies.find((x) => x.id === c.id).updatedAt, c.updatedAt);
  assert.deepEqual([T.calCalls.create, T.calCalls.update, T.calCalls.remove], [0, 0, 0]);
  assert.equal(T.heldLock(), false);
  // もう一度実行しても、入っている行は変えない
  assert.equal(T.ctx.fillEmptyPasswords_('other'), 0);
  assert.equal(pw(a.id), 'dummy-fill');
  assert.throws(() => T.ctx.fillEmptyPasswords_(''), /空/);
});

test('gas/ の中の *.local.js は git に入らない', () => {
  const ignore = fs.readFileSync(path.join(__dirname, '../../.gitignore'), 'utf8');
  assert.match(ignore, /^v2\/gas\/\*\.local\.js$/m);
});

test('移行でも同じ決まりでロゴを入れる（写真と https でない値は入れない）', () => {
  const T = mk({ LEGACY_LOGOS: JSON.stringify({ 'A社': 'https://logo/a.png', 'テストセンター': 'SPI３' }) });
  legacy(T, DEV_SHEET);
  T.run('migrate');
  assert.equal(T.rows('companies').find((r) => r.name === 'テストセンター').logo, '');
  assert.equal(T.rows('companies').find((r) => r.name === 'A社').logo, 'https://logo/a.png');
});

test('移行（本番へ切り替えるとき）：予定の ID を引き継ぎ、説明欄のパスワードを消す。作り直さない', () => {
  const T = mk({ SHEET_ID: PROD_SHEET, CALENDAR_ID: PRIMARY_CAL, ALLOW_PRODUCTION: 'yes' });
  const cal = T.calendars[PRIMARY_CAL];
  const mkEv = (title, s, e, allDay) => (allDay ? cal.createAllDayEvent : cal.createEvent)(title, jst(s), jst(e),
    { description: 'マイページURL: https://a\nID: ida\nパスワード: pwa\n現在の状況: 未' });
  const due = mkEv('【就活】A社 (最終面接) 締め切り', '2030-01-10T23:59', '2030-01-11T00:29');
  const result = mkEv('【結果待ち】A社', '2030-02-01T00:00', '2030-02-02T00:00', true);
  const ev = mkEv('【面接】A社', '2030-01-05T10:00', '2030-01-05T11:00');
  const daily = [1, 2, 3].map((n) => mkEv('【インターン】A社（' + n + '/3日目）', `2030-08-0${n}T10:00`, `2030-08-0${n}T17:00`));
  legacy(T, PROD_SHEET, { due: due.id, result: result.id, ev: ev.id, daily: daily.map((e) => e.id) });

  const res = T.run('migrate');
  assert.equal(res.carriedCalendar, true);
  assert.equal(res.scrubbed, 1);
  assert.equal(result.desc, 'マイページURL: https://a\nID: ida\n現在の状況: 未');
  assert.equal(result.alive, true);   // 結果発表の予定は消さずに残す（引き継がないだけ）

  const book = T.books[PROD_SHEET];
  const head = book.sheets.companies.d[0];
  const a = book.sheets.companies.d.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])))
    .find((r) => r.name === 'A社' && r.term === 'インターン');
  const map = JSON.parse(a.cal);
  assert.equal(map.due.id, due.id);
  assert.equal(Object.keys(map).length, 5);

  T.resetCalls();
  T.run('syncAllCalendars');
  // 作るのは、旧版で予定が無かったテストセンターの締切と、ID の無かった本選考の説明会だけ
  assert.equal(T.calCalls.create, 2);
  for (const e of [due, ev, ...daily]) {
    assert.equal(e.alive, true);
    assert.doesNotMatch(e.desc, /パスワード/);
  }
  assert.equal(due.desc, 'マイページURL: https://a\nID: ida');
});

test('inspectCalendar は何も書き換えず、パスワードも出さない', () => {
  const T = mk();
  addCo(T, { name: 'A社', pw: 'topsecret', dueAt: '2030-01-10T12:00' });
  const before = JSON.stringify(T.sheet('companies').d);
  T.resetCalls();
  T.run('inspectCalendar');
  assert.equal(JSON.stringify(T.sheet('companies').d), before);
  assert.deepEqual([T.calCalls.create, T.calCalls.update, T.calCalls.remove], [0, 0, 0]);
  assert.ok(T.log.some((l) => l.includes('A社') && l.includes('あるべき=due') && l.includes('対応表=due')));
  assert.ok(T.log.some((l) => l === '開発用カレンダーの予定：1 件'));
  assert.equal(T.log.some((l) => l.includes('topsecret')), false);
});

function prodSetup() {
  const T = mk({ SHEET_ID: PROD_SHEET, CALENDAR_ID: PRIMARY_CAL, ALLOW_PRODUCTION: 'yes' });
  const cal = T.calendars[PRIMARY_CAL];
  const mkEv = (title, s, e) => cal.createEvent(title, jst(s), jst(e), { description: 'パスワード: pwa' });
  const due = mkEv('【就活】A社 (最終面接) 締め切り', '2030-01-10T23:59', '2030-01-11T00:29');
  const result = mkEv('【結果待ち】A社', '2030-02-01T00:00', '2030-02-01T01:00');
  const ev = mkEv('【面接】A社', '2030-01-05T10:00', '2030-01-05T11:00');
  const daily = [1, 2, 3].map((n) => mkEv('【インターン】A社（' + n + '/3日目）', `2030-08-0${n}T10:00`, `2030-08-0${n}T17:00`));
  legacy(T, PROD_SHEET, { due: due.id, result: result.id, ev: ev.id, daily: daily.map((e) => e.id) });
  return { T, legacyEvents: [due, result, ev, ...daily] };
}

test('本番で移したあと、inspectCalendar で引き継いだ予定が見つかるかを数える', () => {
  const { T } = prodSetup();
  T.run('migrate');
  T.run('inspectCalendar');
  assert.ok(T.log.includes('対応表の予定のうち、このカレンダーで見つかった 5 件、見つからない 0 件'));
  assert.equal(T.log.some((l) => l.startsWith('開発用カレンダーの予定')), false);   // 本番では全部は並べない
});

test('本番で移したあと、別のカレンダーの予定を指していたら「見つからない」に数える', () => {
  const { T, legacyEvents } = prodSetup();
  legacyEvents.forEach((e) => { e.calId = 'someone-else@gmail.com'; });
  T.run('migrate');
  T.run('inspectCalendar');
  assert.ok(T.log.includes('対応表の予定のうち、このカレンダーで見つかった 0 件、見つからない 5 件'));
});

test('切り替えを戻す：新版が作った予定だけを消し、旧版の予定は残す', () => {
  const { T, legacyEvents } = prodSetup();
  T.run('migrate');
  T.run('syncAllCalendars');
  const created = T.liveIn(PRIMARY_CAL).filter((e) => !legacyEvents.includes(e));
  assert.equal(created.length, 2);        // テストセンターの締切と、本選考の説明会
  const res = T.run('undoMigration');
  assert.deepEqual(res, { removed: 2, kept: 5, failed: 0 });
  assert.equal(created.every((e) => !e.alive), true);
  assert.equal(legacyEvents.every((e) => e.alive), true);
  assert.ok(T.log.some((l) => l.includes('companies と events の2枚のシートを手で消してください')));
  assert.equal(T.heldLock(), false);
});

test('全社の合わせ込みは時間切れの前に止まり、もう一度実行すると続きから進む', () => {
  const T = mk();
  for (let i = 0; i < 3; i++) addCo(T, { name: 'X' + i });
  const realNow = Date.now;
  let calls = 0;
  // 2社目で時間切れにする
  T.ctx.Date.now = () => realNow() + (++calls > 2 ? 300000 : 0);
  let res;
  try { res = T.run('syncAllCalendars'); } finally { T.ctx.Date.now = realNow; }
  assert.ok(res.left > 0);
  assert.ok(T.log.some((l) => l.includes('もう一度実行')));
  assert.equal(T.run('syncAllCalendars').left, 0);
});

test('カレンダーに残った旧版のパスワードの行：探すだけでは変えず、ログに中身を出さない。消すときは行だけ消す', () => {
  const T = mk({ ALLOW_PRODUCTION: 'yes', CALENDAR_ID: PRIMARY_CAL });
  const cal = T.calendars[PRIMARY_CAL];
  const left = cal.createEvent('【締切】A社 (ES)', jst('2026-07-10T12:00'), jst('2026-07-10T12:30'),
    { description: 'マイページURL: https://a.example\nID: me\nパスワード: hunter2\n現在の状況: 対応中' });
  const clean = cal.createEvent('説明会', jst('2026-08-01T10:00'), jst('2026-08-01T11:00'), { description: 'オンライン' });

  assert.equal(T.ctx.findLegacyPasswords(), 1);
  assert.match(left.getDescription(), /hunter2/);
  assert.ok(T.log.some((l) => /A社/.test(l)));
  assert.ok(T.log.every((l) => !/hunter2/.test(l)), 'パスワードをログに出さない');

  assert.equal(T.ctx.removeLegacyPasswords(), 1);
  assert.equal(left.getDescription(), 'マイページURL: https://a.example\nID: me\n現在の状況: 対応中');
  assert.equal(clean.getDescription(), 'オンライン');
  assert.ok(left.alive, '予定そのものは消さない');
  assert.equal(T.ctx.findLegacyPasswords(), 0);
});

test('checkTextCells：一時的なシートに書いて読み戻し、終わったら消す。会社の行には触らない', () => {
  const T = mk();
  addCo(T);
  const before = T.rows('companies').length;
  assert.equal(T.ctx.checkTextCells(), 0);
  assert.ok(T.log.some((l) => /全部そのまま/.test(l)));
  assert.deepEqual(Object.keys(T.books[Object.keys(T.books).find((k) => T.books[k].sheets.companies)].sheets).filter((n) => n.startsWith('_textcheck_')), []);
  assert.equal(T.rows('companies').length, before);
});

test('= や \' で始まるパスワード・会社名も、数式にならず書いたとおりに読み戻せる', () => {
  const T = mk();
  for (const pw of ['=SUM(A1)', "'quote", "''two", '+81', '@x']) {
    const c = T.api('addCompany', { name: 'P社' + pw, stage: 'ES', pw }).company;
    assert.equal(T.api('getPassword', { id: c.id }).pw, pw);
    assert.equal(T.api('setPassword', { id: c.id, pw: pw + '2' }).ok, true);
    assert.equal(T.api('getPassword', { id: c.id }).pw, pw + '2');
  }
  const c = T.api('addCompany', { name: '=株式会社', stage: 'ES' }).company;
  resetCacheAndRead(T);
  assert.ok(T.api('getData', {}).companies.some((x) => x.id === c.id && x.name === '=株式会社'));
  assert.equal(T.ctx.findFormulaCells(), 0);
});

test('findFormulaCells：もう数式になっているセルを、中身を出さずに会社名と列で知らせる', () => {
  const T = mk();
  const c = addCo(T, { pw: 'x' });
  const sh = T.sheet('companies');
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const row = T.rows('companies').findIndex((r) => r.id === c.id) + 2;
  sh.getRange(row, head.indexOf('pw') + 1).setValues([['=SECRET()']]);
  assert.equal(T.ctx.findFormulaCells(), 1);
  assert.ok(T.log.some((l) => /A社 の pw 列/.test(l)));
  assert.ok(T.log.every((l) => !/SECRET/.test(l)));
});

function resetCacheAndRead(T) { for (const k of Object.keys(T.cache)) delete T.cache[k]; }

test('参加決定のインターン：インターンの予定を実施日としてつなぎ、概要から日時を直せる（moveEvent）', () => {
  const T = mk();
  let c = addCo(T, { term: 'インターン', stage: 'ES' });
  const j = mutate(T, c, 'join');
  assert.equal(j.ok, true, j.error);
  assert.equal(j.company.status, 'joined');
  const a = T.api('addEvent', { companyId: c.id, kind: 'インターン', startAt: '2030-01-05', endAt: '2030-01-07', allDay: true });
  assert.equal(a.events[0].link, 'due');
  assert.equal(a.company.dueAt, '');
  const m = T.api('moveEvent', { id: a.events[0].id, startAt: '2030-01-10T00:00', endAt: '2030-01-12T00:00', allDay: true });
  assert.equal(m.ok, true, m.error);
  assert.equal(m.events[0].startAt, '2030-01-10T00:00');
  assert.equal(m.events[0].link, 'due');
  assert.equal(T.liveIn(DEV_CAL).length, 1);
  assert.match(T.api('moveEvent', { id: 'nope', startAt: '2030-01-10' }).error, /予定が見つかりません/);
});

test('前からある締切と予定をつなぐ（findLinkableDue は見るだけ、linkExistingDue でつなぐ）', () => {
  const T = mk();
  const c = addCo(T, { stage: '面接' });
  T.api('addEvent', { companyId: c.id, kind: '面接', startAt: '2030-01-05T10:00', endAt: '2030-01-05T11:00' });
  /* つながりを入れる前のデータにする */
  const sh = T.sheet('events');
  sh.d[1][sh.d[0].indexOf('link')] = '';
  resetCacheAndRead(T);
  assert.equal(JSON.stringify(T.ctx.findLinkableDue()), '{"link":1}');
  assert.equal(T.rows('events')[0].link, '');
  assert.equal(JSON.stringify(T.ctx.linkExistingDue()), '{"link":1}');
  assert.equal(T.rows('events')[0].link, 'due');
  assert.deepEqual(T.liveIn(DEV_CAL).map((e) => e.title), ['【面接】A社']);
  assert.ok(T.log.some((l) => /A社（面接）：同じ日時の予定とつなぐ/.test(l)));
  assert.equal(JSON.stringify(T.ctx.linkExistingDue()), '{}');
});

test('面接の予定を足すと、今の段階の締切にも入る。カレンダーには1つだけ入る', () => {
  const T = mk();
  const c = addCo(T, { stage: '面接' });
  const r = T.api('addEvent', { companyId: c.id, kind: '面接', startAt: '2030-01-05T10:00', endAt: '2030-01-05T11:00', place: '本社' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.company.dueAt, '2030-01-05T10:00');
  assert.equal(r.company.dueHasTime, true);
  assert.equal(r.events[0].link, 'due');
  assert.deepEqual(T.liveIn(DEV_CAL).map((e) => e.title), ['【面接】A社']);
  assert.notEqual(r.company.updatedAt, c.updatedAt);   // ほかの端末の保存とぶつかったら分かるように
});

test('つながっていると：締切を動かせば予定も動き、予定を消せば締切も未定になる', () => {
  const T = mk();
  const c = addCo(T, { stage: '面接' });
  const added = T.api('addEvent', { companyId: c.id, kind: '面接', startAt: '2030-01-05T10:00', endAt: '2030-01-05T11:30' });
  const moved = mutate(T, added.company, 'setDue', { dueAt: '2030-01-08T13:00', hasTime: true });
  assert.equal(moved.ok, true, moved.error);
  assert.equal(moved.events.length, 1);
  assert.equal(moved.events[0].startAt, '2030-01-08T13:00');
  assert.equal(moved.events[0].endAt, '2030-01-08T14:30');
  assert.equal(T.liveIn(DEV_CAL).length, 1);

  const del = T.api('deleteEvent', { id: moved.events[0].id });
  assert.equal(del.ok, true, del.error);
  assert.equal(del.company.dueAt, '');
  assert.equal(T.liveIn(DEV_CAL).length, 0);
});

test('つながっていると：面接の締切を入れれば予定ができ、未定にすれば予定も消える。終わった面接を通過したら予定は残してつながりを外す', () => {
  const T = mk();
  const c = addCo(T, { stage: '面接' });
  const set = mutate(T, c, 'setDue', { dueAt: '2030-02-01T15:00', hasTime: true });
  assert.equal(set.events.length, 1);
  assert.equal(set.events[0].kind, '面接');
  assert.equal(set.events[0].link, 'due');
  const cleared = mutate(T, set.company, 'setDue', { dueAt: '' });
  assert.equal(cleared.events.length, 0);

  const again = mutate(T, cleared.company, 'setDue', { dueAt: '2020-02-03T15:00', hasTime: true });
  const passed = mutate(T, again.company, 'pass');
  assert.equal(passed.ok, true, passed.error);
  assert.equal(passed.events.length, 1);
  assert.equal(passed.events[0].link, '');
});

test('つながっていると：始まる前に出し終えたら予定を消し、対応中に戻せば締切から作り直す', () => {
  const T = mk();
  const c = addCo(T, { stage: 'AI面接', route: ['ES', 'AI面接', '内定'] });
  const set = mutate(T, c, 'setDue', { dueAt: '2030-02-01T23:59', hasTime: true });
  assert.equal(set.events.length, 1);
  assert.equal(T.liveIn(DEV_CAL).length, 1);
  const done = mutate(T, set.company, 'done');
  assert.equal(done.ok, true, done.error);
  assert.equal(done.company.status, 'waiting');
  assert.equal(done.events.length, 0);
  assert.equal(T.liveIn(DEV_CAL).length, 0);
  /* 締切は残っているので、戻せば同じ日時の予定がまたつながる */
  const back = mutate(T, done.company, 'reopen');
  assert.equal(back.ok, true, back.error);
  assert.equal(back.events.length, 1);
  assert.equal(back.events[0].startAt, '2030-02-01T23:59');
  assert.equal(back.events[0].link, 'due');
  assert.equal(T.liveIn(DEV_CAL).length, 1);
});

test('別の日時の締切があるときは、replaceDue が無ければ締切を変えず、予定もつながない', () => {
  const T = mk();
  const c = addCo(T, { stage: '面接', dueAt: '2030-03-01T10:00' });
  /* つなぐ仕組みより前に入れた締切（つないだ予定が無い）として試すので、追加でできた予定の行を外す */
  T.sheet('events').d.splice(1);
  const r = T.api('addEvent', { companyId: c.id, kind: '面接', startAt: '2030-03-05T10:00' });
  assert.equal(r.company.dueAt, '2030-03-01T10:00');
  assert.equal(r.events[0].link, '');
  const r2 = T.api('addEvent', { companyId: c.id, kind: '面接', startAt: '2030-03-06T10:00', replaceDue: true });
  assert.equal(r2.company.dueAt, '2030-03-06T10:00');
  assert.equal(r2.events.filter((e) => e.link === 'due').length, 1);
});

test('予定の操作で締切も変わるとき、画面が見ていた updatedAt が古ければ書かず、最新の会社と予定を返す', () => {
  const T = mk();
  const c = addCo(T, { stage: '面接', dueAt: '2030-03-01T10:00' });
  const ev = T.api('getData').events.find((e) => e.companyId === c.id);
  /* ほかの端末で締切が動いた */
  const moved = mutate(T, c, 'setDue', { dueAt: '2030-03-02T10:00', hasTime: true });
  const r = T.api('moveEvent', { id: ev.id, startAt: '2030-03-05T10:00', updatedAt: c.updatedAt });
  assert.equal(r.ok, false);
  assert.equal(r.conflict, true);
  assert.equal(r.company.dueAt, '2030-03-02T10:00');
  assert.equal(r.events[0].startAt, '2030-03-02T10:00');
  assert.equal(T.api('deleteEvent', { id: ev.id, updatedAt: c.updatedAt }).conflict, true);
  assert.equal(T.rows('events').length, 1);
  /* 見ていた値が今と同じなら通る。付けてこなければ今までどおり確かめない */
  assert.equal(T.api('moveEvent', { id: ev.id, startAt: '2030-03-05T10:00', updatedAt: moved.company.updatedAt }).ok, true);
  assert.equal(T.api('deleteEvent', { id: ev.id }).ok, true);
  /* 締切に触らない予定（説明会）は、updatedAt が古くても足せる */
  assert.equal(T.api('addEvent', { companyId: c.id, kind: '説明会', startAt: '2030-03-09T10:00', updatedAt: c.updatedAt }).ok, true);
});

test('ぶつかったときの応答に、その会社の予定も載せる', () => {
  const T = mk();
  const c = addCo(T, { stage: '面接', dueAt: '2030-03-01T10:00' });
  mutate(T, c, 'setIndustry', { industry: '金融' });
  const r = mutate(T, c, 'done');
  assert.equal(r.conflict, true);
  assert.equal(r.events.length, 1);
});

test('ES の締切と説明会はつながない（今までどおり）', () => {
  const T = mk();
  const c = addCo(T, { stage: 'ES' });
  const set = mutate(T, c, 'setDue', { dueAt: '2030-01-10T23:59', hasTime: true });
  assert.equal(set.events.length, 0);
  const r = T.api('addEvent', { companyId: c.id, kind: '説明会', startAt: '2030-01-05T10:00' });
  assert.equal(r.company.dueAt, '2030-01-10T23:59');
  assert.equal(r.events[0].link, '');
});

test('業種などカレンダーに出ない値の保存は、予定のシートを読まずに会社の行だけを書く', () => {
  const T = mk({ API_KEY: 'k' });
  const c = T.api('addCompany', { name: '速い商事', stage: '面接', dueAt: '2030-01-10T10:00', hasTime: true }).company;
  const before = JSON.stringify(T.sheet('events').d);
  T.ctx.resetRun_();
  const cal = T.ctx.companies_().find(c.id).cal;
  assert.ok(Object.keys(cal).length > 0);
  let reads = 0;
  const sh = T.sheet('events');
  const orig = sh.getDataRange.bind(sh);
  sh.getDataRange = () => { reads++; return orig(); };
  const r = T.api('mutate', { id: c.id, op: 'setIndustry', args: { industry: '商社' }, updatedAt: c.updatedAt });
  assert.equal(r.ok, true);
  assert.equal(r.company.industry, '商社');
  assert.equal(r.events, undefined);
  assert.equal(reads, 0);
  assert.equal(JSON.stringify(T.sheet('events').d), before);
  /* カレンダーの対応表（cal）は消さない */
  T.ctx.resetRun_();
  assert.deepEqual(T.ctx.companies_().find(c.id).cal, cal);
});

test('行を消したあとも読み直さずに正しい行へ書く。同じ id を2回渡しても、ほかの行は消さない', () => {
  const T = mk({ API_KEY: 'k' });
  const a = T.api('addCompany', { name: 'A社', stage: 'ES' }).company;
  const e1 = T.api('addEvent', { companyId: a.id, kind: '説明会', startAt: '2030-02-01T10:00' }).events[0];
  const e2 = T.api('addEvent', { companyId: a.id, kind: '説明会', startAt: '2030-02-02T10:00' }).events.find((e) => e.id !== e1.id);
  const e3 = T.api('addEvent', { companyId: a.id, kind: '説明会', startAt: '2030-02-03T10:00' }).events.find((e) => e.id !== e1.id && e.id !== e2.id);
  T.ctx.resetRun_();
  T.ctx.events_().removeMany([e1.id, e1.id]);
  T.ctx.events_().write(Object.assign({}, e3, { place: '本社' }));
  const rows = T.sheet('events').d.slice(1).map((r) => r[0]);
  assert.deepEqual(rows.sort(), [e2.id, e3.id].sort());
  T.ctx.resetRun_();
  assert.equal(T.ctx.events_().find(e3.id).place, '本社');
  assert.equal(T.ctx.events_().find(e2.id).place, '');
});

test('一覧が 100KB（UTF-8）を超えても、分けてキャッシュに入れて、2回目はシートを読まずに返す', () => {
  const T = mk({ API_KEY: 'k' });
  /* 日本語の長い場所の名前で、一覧を 100KB より大きくする */
  const a = T.api('addCompany', { name: '大きい商事', stage: 'ES' }).company;
  for (let i = 0; i < 60; i++) {
    T.api('addEvent', { companyId: a.id, kind: '説明会', startAt: '2030-03-01T10:00', place: 'とても長い会場の名前'.repeat(60) + i });
  }
  const first = T.ctx.route_({ key: 'k', action: 'getData', args: {} });
  assert.ok(Buffer.byteLength(first, 'utf8') > 100000);
  const sh = T.sheet('companies');
  let reads = 0;
  /* getDataRange も中で getRange を呼ぶので、シートを読むと必ず数える */
  const orig = sh.getRange.bind(sh);
  sh.getRange = (...x) => { reads++; return orig(...x); };
  const again = T.ctx.route_({ key: 'k', action: 'getData', args: {} });
  assert.equal(again, first);
  assert.equal(reads, 0);
  /* 書いたら捨てる */
  T.api('mutate', { id: a.id, op: 'setIndustry', args: { industry: '商社' }, updatedAt: JSON.parse(first).companies[0].updatedAt });
  assert.notEqual(T.ctx.route_({ key: 'k', action: 'getData', args: {} }), first);
});

test('カレンダーの予定は、変わったところだけ書き換える（会社名を変えたら件名だけ）', () => {
  const T = mk({ API_KEY: 'k' });
  const c = T.api('addCompany', { name: '前の名前', stage: 'ES', dueAt: '2030-04-01T12:00', hasTime: true }).company;
  assert.equal(T.liveIn(DEV_CAL).length, 1);
  const before = T.calCalls.update;
  T.api('mutate', { id: c.id, op: 'rename', args: { name: '新しい名前' }, updatedAt: c.updatedAt });
  assert.match(T.liveIn(DEV_CAL)[0].title, /新しい名前/);
  /* 件名だけ。説明・時刻・リマインダーは同じなので書かない */
  assert.equal(T.calCalls.update - before, 1);
});

// ============================================================
// 端末内保存の端末からの、カレンダーの登録（calendar_push.js）
// ============================================================

const DomainS = require('../shared/domain.js');
/* 端末が送る形（js/calendar.js の payload と同じ） */
const co = (id, f) => Object.assign({ id, name: id + '社', term: '本選考', status: 'todo', stage: 'ES', dueAt: '2030-01-10T12:00', dueHasTime: true, url: '', loginId: '' }, f);
const push = (T, rev, cs, evs = []) => T.api('syncCalendar', { rev, companies: cs.map((c) => ({
  id: c.id, name: c.name, term: c.term, closed: DomainS.isClosed(c), items: DomainS.desiredCalendar(c, evs, new Date()) })) });
const titles = (T) => T.live().map((e) => e.title).sort();

test('端末からの登録：作る・直す・消すを差分だけで行い、会社と予定のシートには書かない', () => {
  const T = mk();
  const ev = { id: 'e1', companyId: 'b', kind: '面接', startAt: '2030-02-01T10:00', endAt: '', place: '本社' };
  assert.deepEqual(push(T, 10, [co('a'), co('b', { status: 'waiting' })], [ev]), { ok: true, failed: 0, left: [] });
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
  assert.deepEqual(T.rows('companies'), []);
});

test('端末からの登録：アプリで消した会社の予定を消す。手で入れた予定には触らない', () => {
  const T = mk();
  T.calendars[DEV_CAL].createEvent('自分で入れた予定', jst('2030-01-10T12:00'), jst('2030-01-10T13:00'));
  push(T, 10, [co('a'), co('b')]);
  push(T, 11, [co('b')]);
  assert.deepEqual(titles(T), ['【就活】b社 (ES) 締め切り', '自分で入れた予定'].sort());
  assert.deepEqual(T.rows('calendar').map((r) => r.id).sort(), ['_meta', 'b']);
});

test('端末からの登録：前より古い内容は断る。空の一覧や、形の違うものも受けない', () => {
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

test('端末からの登録：シートで使っていたころの予定を引き継ぎ、二重にしない', () => {
  const T = mk();
  const a = addCo(T, { name: 'KDDI', stage: 'ES', dueAt: '2030-01-03T23:59' });
  const b = addCo(T, { name: 'B社', dueAt: '2030-01-05T12:00' });
  addCo(T, { name: '今は無い会社', dueAt: '2030-01-06T12:00' });
  const e1 = T.api('addEvent', { companyId: b.id, kind: '説明会', startAt: '2030-03-01T10:00' });
  assert.equal(e1.ok, true, e1.error);
  T.api('addEvent', { companyId: b.id, kind: '面談', startAt: '2030-03-05T10:00' });
  const before = Object.fromEntries(T.live().map((e) => [e.title, e.id]));
  const sheet = JSON.stringify(T.rows('companies'));
  T.resetCalls();
  /* KDDI は締切が動き、B社は説明会が動いて面談が消えた。予定の id は振り直してある */
  const r = push(T, 10, [co('k', { name: 'KDDI', stage: 'ES', dueAt: '2030-01-06T23:59' }), co('b', { name: 'B社', stage: b.stage, dueAt: '2030-01-05T12:00' })],
    [{ id: 'new-1', companyId: 'b', kind: '説明会', startAt: '2030-03-02T10:00', endAt: '' }]);
  assert.deepEqual(r, { ok: true, failed: 0, left: ['今は無い会社'] });
  assert.equal(T.calCalls.create, 0);
  const k = T.live().find((e) => /KDDI/.test(e.title));
  assert.equal(k.id, before['【就活】KDDI (ES) 締め切り']);
  assert.equal(k.start.getTime(), jst('2030-01-06T23:59').getTime());
  const s = T.live().find((e) => /説明会/.test(e.title));
  assert.equal(s.id, before['【説明会】B社']);
  assert.equal(s.start.getTime(), jst('2030-03-02T10:00').getTime());
  assert.ok(!T.live().some((e) => /面談/.test(e.title)));
  assert.ok(T.live().some((e) => /今は無い会社/.test(e.title)), '勝手に消さない');
  assert.equal(JSON.stringify(T.rows('companies')), sheet, '控えのシートは書き換えない');
  /* 引き継ぐのは最初だけ。あとで同じ名前の会社を足しても、前の予定とはつながない */
  assert.equal(push(T, 11, [co('k', { name: 'KDDI' }), co('z', { name: '今は無い会社' })]).left, undefined);
  assert.equal(T.live().filter((e) => /今は無い会社/.test(e.title)).length, 2);
  assert.equal(a.name, 'KDDI');
});

test('端末からの登録：時間切れなら続きを頼み、もう一度呼ぶと残りが済む。落選の会社の終わった予定を、あとから作らない', () => {
  const T = mk();
  const real = Date.now;
  let t = real();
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

test('端末からの登録：引き継ぎが何回かに分かれても、会社がある分は「会社が見つからない」に入れない', () => {
  const T = mk();
  for (const n of ['A社', 'B社', 'C社']) {
    const c = addCo(T, { name: n, dueAt: '2030-01-05T12:00' });
    T.api('addEvent', { companyId: c.id, kind: '面談', startAt: '2030-03-05T10:00' });
  }
  addCo(T, { name: '今は無い会社', dueAt: '2030-01-06T12:00' });
  const real = Date.now;
  let t = real();
  T.ctx.Date = class extends Date { constructor(...a) { super(...(a.length ? a : [t])); } static now() { return (t += 9000); } };
  let r, n = 0;
  do { r = push(T, 10, ['A社', 'B社', 'C社'].map((x, i) => co('x' + i, { name: x, dueAt: '2030-01-07T12:00' }))); n++; } while (r.more && n < 20);
  assert.ok(n > 1, '区切られている');
  assert.deepEqual(r.left, ['今は無い会社']);
  assert.equal(T.live().length, 4);
});

test('端末からの登録：カレンダーの失敗は数を返し、同じ内容でもう一度呼べば直る。パスワードの欄は持たない', () => {
  const T = mk();
  push(T, 10, [co('a')]);
  const cal = T.calendars[DEV_CAL], make = cal.createEvent;
  cal.createEvent = () => { throw new Error('混み合い'); };
  assert.equal(push(T, 11, [co('a'), co('b')]).failed, 1);
  cal.createEvent = make;
  assert.equal(push(T, 11, [co('a'), co('b')]).failed, 0);
  assert.equal(T.live().length, 2);
  assert.deepEqual(T.sheet('calendar').d[0], ['id', 'name', 'term', 'cal']);
});
