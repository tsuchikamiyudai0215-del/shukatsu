/*
 * 画面のテスト。jsdom の上で本物の画面のコードを起動し、裏は GAS の模擬環境（本物の GAS のコード）につなぐ。
 * RENEWAL_PLAN.md 2章のチェックリストのうち、画面で確かめられるものを1つずつ置く。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM, VirtualConsole } = require('jsdom');
const { mk } = require('./gas_mock.js');

const PAGE = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8')
  .replace(/<script[\s\S]*?<\/script>/g, '');   // スクリプトはこちらで読み込む
const EP = 'https://script.google.com/macros/s/test/exec';
const EP2 = 'https://script.google.com/macros/s/production/exec';
const Domain = require('../shared/domain.js');
let main;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 2000) {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('待っても変わらなかった');
    await sleep(10);
  }
}

const pad = (n) => ('0' + n).slice(-2);
/* 今から days 日後の日本時間の文字列 */
function at(days, hh = 12, mm = 0) {
  const d = new Date(Date.now() + 9 * 3600000 + days * 86400000);
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + 'T' + pad(hh) + ':' + pad(mm);
}
function atMs(ms) {
  const d = new Date(Date.now() + 9 * 3600000 + ms);
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + 'T' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
}

/* よく使う会社を GAS の模擬環境に入れる */
function standard(T) {
  const add = (f) => {
    const r = T.api('addCompany', Object.assign({ logo: 'none' }, f));
    T.api('saveLogo', { id: r.company.id, logo: 'none', manual: false });
    return r.company;
  };
  const op = (c, o, args) => {
    const cur = T.api('getData', {}).companies.find((x) => x.id === c.id);
    return T.api('mutate', { id: c.id, op: o, args: args || {}, updatedAt: cur.updatedAt }).company;
  };
  const ids = {};
  ids.mgmt = add({ name: 'テストセンター', kind: 'mgmt', stage: '適性検査', dueAt: at(5) }).id;
  ids.a = add({ name: '株式会社エー', stage: 'ES', dueAt: at(1, 23, 59), url: 'https://a.example', loginId: 'ida', pw: 'secret-pw' }).id;
  ids.b = add({ name: 'ビー銀行', stage: 'エントリー', dueAt: at(8) }).id;
  const late = add({ name: 'シー商事', stage: 'ES' });
  op(late, 'setDue', { dueAt: at(-2) });      // 締切を過ぎた対応中
  ids.late = late.id;
  const w = add({ name: 'ディー通信', stage: '適性検査' });
  op(w, 'done');
  ids.w = w.id;
  const f = add({ name: 'イー電機', stage: '面接' });
  op(f, 'fail');
  ids.f = f.id;
  ids.h = add({ name: 'エイチ本選考', term: '本選考', stage: 'エントリー' }).id;
  return ids;
}

/* 裏で取り直したときに中身が変わるよう、サーバー側で1社を書き換える（同じ中身なら画面は作り直さない） */
function touchServer(R) {
  const c = R.T.api('getData', {}).companies[0];
  R.T.api('mutate', { id: c.id, op: 'setIndustry', args: { industry: c.industry === '金融' ? '商社' : '金融' }, updatedAt: c.updatedAt });
}

async function boot(opts = {}) {
  /* opts.T を渡すと、前の起動と同じ模擬のサーバーにつなぐ（アプリを閉じて開き直すのを試すため） */
  const T = opts.T || mk({ API_KEY: 'k' });
  let ids = opts.ids || {};
  if (!opts.T) {
    /* 前からある会社として試すので、ルートを渡さずに足した会社は前の初期のルート（エントリー → … → 内定）にする */
    const api0 = T.api;
    T.api = (action, args, key) => api0(action,
      action === 'addCompany' && args && !args.route ? Object.assign({ route: Domain.LEGACY_ROUTE }, args) : args, key);
    ids = opts.seed === false ? {} : standard(T);
    if (opts.after) opts.after(T, ids);
  }
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push(e.message));
  const dom = new JSDOM(PAGE, { url: 'https://example.github.io/shukatsu/v2/', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window;
  global.window = w;
  global.document = w.document;
  global.Domain = Domain;
  w.Domain = Domain;
  global.requestAnimationFrame = (f) => setTimeout(f, 0);
  global.cancelAnimationFrame = (t) => clearTimeout(t);
  Object.defineProperty(w, 'innerWidth', { value: opts.width || 390, configurable: true });
  if (opts.ua) Object.defineProperty(w.navigator, 'userAgent', { value: opts.ua, configurable: true });
  w.scrollTo = () => {};
  w.confirm = () => true;
  w.CSS = { escape: (s) => String(s).replace(/[^\w-]/g, (c) => '\\' + c) };
  /* jsdom は画像を読まないので、ロゴ探しの確かめはすぐ失敗させる */
  w.Image = class { set src(v) { if (v) setTimeout(() => this.onerror && this.onerror(), 0); } };
  const clip = { text: null };
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async (t) => { clip.text = t; } }, configurable: true });

  const ls = w.localStorage;
  if (opts.config !== false) { ls.setItem('sk2_ep', EP); ls.setItem('sk2_key', opts.key || 'k'); }
  for (const [k, v] of Object.entries(opts.ls || {})) ls.setItem(k, v);

  const calls = [];
  /* drop：届く前に切れる（true を返した回だけ）。lose：GAS では処理されたのに、応答が届く前に切れる */
  const net = { fail: opts.fail || null, delay: opts.delay || null, down: false, drop: null, lose: null, hang: opts.hang || null,
    http: null, after404: null, hollow: null, late: null };
  /* EP は開発用、EP2 は本番に見立てた別のウェブアプリ（中身は別の模擬環境） */
  const T2 = opts.other || null;
  w.fetch = async (url, o) => {
    if (!String(url).startsWith('https://script.google.com/')) return opts.web ? opts.web(String(url)) : { ok: true, json: async () => ({}) };
    const body = JSON.parse(o.body);
    calls.push(Object.assign({ keepalive: !!o.keepalive, url: String(url) }, body));
    if (net.delay) await sleep(net.delay(body) || 0);
    /* hang：返事が来ないまま止まる（スマホが裏に回って止まった通信のつもり）。打ち切られたときだけ失敗する */
    if (net.hang && net.hang(body)) {
      return new Promise((_, rej) => { if (o.signal) o.signal.addEventListener('abort', () => rej(new TypeError('aborted'))); });
    }
    if (net.down) throw new TypeError('offline');
    if (net.drop && net.drop(body)) throw new TypeError('offline');
    /* http：GAS の手前で 404 などが返る（書き込まれない） */
    const st = net.http && net.http(body);
    if (st) return { ok: false, status: st, text: async () => '<html>404</html>' };
    const msg = net.fail && net.fail(body);
    const backend = String(url) === EP2 && T2 ? T2 : T;
    const text = msg ? JSON.stringify({ ok: false, error: msg }) : backend.ctx.route_(body);
    /* late：サーバーで読んだあと、返事だけ遅れて届く（その間にほかの保存が先に届く） */
    if (net.late) await sleep(net.late(body) || 0);
    if (net.lose && net.lose(body)) throw new TypeError('offline');
    /* after404：GAS では書き込まれたのに、返事の転送で 404 になる */
    if (net.after404 && net.after404(body)) return { ok: false, status: 404, text: async () => '<html>404</html>' };
    /* hollow：「ok」だけで中身の無い返事 */
    if (net.hollow && net.hollow(body)) return { ok: true, status: 200, text: async () => '{"ok":true}' };
    return { ok: true, status: 200, text: async () => text };
  };

  if (!main) main = await import(pathToFileURL(path.join(__dirname, '../js/main.js')).href);
  main.setSlowWait(opts.slow || 6000);
  /* 送り直すまでの間も、テストでは縮める */
  (await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href)).setResendWait([100, 200, 300]);
  /* iPhone のキーボードやアドレスバーで変わる、見えている範囲の大きさ（jsdom には無いので、試すときだけ渡す） */
  if (opts.vv) w.visualViewport = opts.vv(w);
  /* 「取り消す」の待ち時間。ふだんのテストではすぐ送る */
  (await import(pathToFileURL(path.join(__dirname, '../js/views/detail.js')).href)).setUndoWait(opts.undo || 0);
  const app = main.start();
  if (opts.wait !== false) await app.ready;
  const d = w.document;
  const $ = (s) => d.querySelector(s);
  const $$ = (s) => Array.from(d.querySelectorAll(s));
  /*
   * 確かめるポップアップ（js/ui/dialog.js）には、テストごとに差し替えた w.confirm で答えを決める。
   * w.confirm(本文) が true なら「OK」を押し、つまみを引かせる確認ならキーボードの End で右端まで送る。false なら「キャンセル」を押す
   */
  const answer = () => {
    const box = d.querySelector('.dlgwrap:not(.out) .dlg');
    if (!box) return;
    const ok = w.confirm(box.querySelector('.dlg-m').textContent);
    const knob = box.querySelector('.slide-knob');
    if (ok && knob) knob.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    else box.querySelector(ok ? '.dlg-ok' : '.dlg-no').click();
  };
  const click = (el) => { if (typeof el === 'string') el = $(el); assert.ok(el, 'ボタンが無い'); el.click(); answer(); };
  const R = {
    w, d, T, ids, calls, net, clip, errors, app, $, $$, click, answer,
    rows: () => $$('#view .row .name').map((n) => n.textContent),
    chip: (k) => { const b = $(`.chiprow [data-v="${k}"] b`); return b ? +b.textContent : 0; },
    toast: () => $('#toast').textContent,
    mutates: () => calls.filter((c) => c.action === 'mutate'),
    stop: () => { if (!running.has(R)) return; running.delete(R); app.stop(); w.close(); }
  };
  running.add(R);
  return R;
}

/* テストが途中で失敗しても、起動した画面を止める（1秒ごとの見出しの更新でプロセスが終わらなくなるため） */
const running = new Set();
test.afterEach(() => { for (const R of Array.from(running)) R.stop(); });

// ============================================================
// 接続と同期
// ============================================================

test('接続設定：未設定なら設定画面。URL の形と鍵を確かめ、端末にだけ保存する', async () => {
  /* 初めての端末は端末内保存で始まる（localui.test.js）。ここは GAS の互換モードを選んだ端末 */
  const R = await boot({ config: false, ls: { sk2_mode: 'gas' } });
  assert.ok(R.$('#cfgEp'));
  assert.equal(R.$('#tabbar').style.display, 'none');
  R.$('#cfgEp').value = 'https://evil.example/exec';
  R.$('#cfgKey').value = 'k';
  R.click('[data-act="setup"]');
  assert.match(R.$('.setupErr').textContent, /script\.google\.com/);
  R.$('#cfgEp').value = EP;
  R.$('#cfgKey').value = 'k';
  R.click('[data-act="setup"]');
  await until(() => R.rows().length);
  assert.equal(R.w.localStorage.getItem('sk2_ep'), EP);
  assert.equal(R.$('#tabbar').style.display, '');
  R.stop();
});

test('キーボードの見張り：文字を入れていない間は、見えている範囲が変わってもページの変数を書き換えない（iPhone のスクロールを重くしない）', async () => {
  let vv;
  const R = await boot({ vv: (w) => {
    vv = new w.EventTarget();
    Object.assign(vv, { height: w.innerHeight, offsetTop: 0 });
    return vv;
  } });
  const html = R.d.documentElement;
  let writes = 0;
  const orig = html.style.setProperty.bind(html.style);
  html.style.setProperty = (k, v) => { if (k === '--kb') writes++; return orig(k, v); };
  /* スクロールでアドレスバーが縮んだり伸びたりした（文字は入れていない） */
  for (let i = 0; i < 10; i++) { vv.height = R.w.innerHeight - (i % 2 ? 60 : 0); vv.dispatchEvent(new R.w.Event('resize')); }
  assert.equal(writes, 0);
  assert.equal(R.d.body.classList.contains('kb-open'), false);
  /* 追加の画面で会社名の欄に入ると、キーボードの高さを入れる */
  R.click('[data-act="add"]');
  R.$('#nC').focus();
  vv.height = R.w.innerHeight - 340;
  vv.dispatchEvent(new R.w.Event('resize'));
  assert.equal(html.style.getPropertyValue('--kb'), '340px');
  assert.ok(R.d.body.classList.contains('kb-open'));
  R.stop();
});

test('通信：一覧の取得は、一瞬切れても少し置いてやり直す', async () => {
  const R = await boot();
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  let n = 0;
  R.net.drop = (b) => b.action === 'getData' && n++ === 0;      // 1回目だけ切れる
  const before = R.calls.filter((c) => c.action === 'getData').length;
  await store.refresh();                                        // 失敗を投げずに取れる
  assert.equal(R.calls.filter((c) => c.action === 'getData').length - before, 2);
  R.stop();
});

test('通信：一覧の取得の返事が遅いときは、もう1本並べて出し、先に返ったほうを使う', async () => {
  const R = await boot();
  const api = await import(pathToFileURL(path.join(__dirname, '../js/api.js')).href);
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  api.setHedgeWait(150);
  try {
    let first = true;
    R.net.hang = (b) => { if (b.action !== 'getData' || !first) return false; first = false; return true; };   // 1本目だけ止まる
    const before = R.calls.filter((c) => c.action === 'getData').length;
    const t0 = Date.now();
    await store.refresh();
    assert.ok(Date.now() - t0 < 2000);                                  // 40秒待たずに、2本目で取れた
    assert.equal(R.calls.filter((c) => c.action === 'getData').length - before, 2);
    const log = JSON.parse(R.w.localStorage.getItem('sk2_netlog'));
    assert.ok(log.some((x) => /もう1本出した/.test(x.result)));
    assert.equal(log.filter((x) => x.what === 'getData' && /取り下げ|通信できません/.test(x.result)).length, 0);   // 取り下げた1本目は記録しない
  } finally { api.setHedgeWait(8000); }
  R.stop();
});

test('通信：手元に会社があるのに0社で返ってきたら、一覧も端末の控えも空で上書きしない', async () => {
  const R = await boot();
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  const n = R.rows().length;
  const f = R.w.fetch;
  R.w.fetch = async (u, o) => (JSON.parse(o.body).action === 'getData'
    ? { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, companies: [], events: [] }) }
    : f(u, o));
  await assert.rejects(store.refresh(), /空の一覧/);
  assert.equal(R.rows().length, n);
  assert.ok(JSON.parse(R.w.localStorage.getItem('sk2_cache')).companies.length > 0);
  R.stop();
});

test('通信：アプリに戻ったときの裏の取り直しは、失敗しても一覧が出ていれば赤い知らせを出さない', async () => {
  const R = await boot();
  R.net.down = true;
  /* 知らせは3秒ほどで消えるので、途中で一度でも出たかを見張る */
  const seen = [];
  new R.w.MutationObserver(() => seen.push(R.$('#stale').textContent))
    .observe(R.$('#stale'), { childList: true, characterData: true, subtree: true });
  const real = Date.now;
  Date.now = () => real() + 240000;                             // 前に取ってから4分たった
  try {
    R.d.dispatchEvent(new R.w.Event('visibilitychange'));
    await until(() => R.calls.filter((c) => c.action === 'getData').length >= 2, 3000);
    await sleep(4500);                                          // やり直しの2回が済むまで待つ
  } finally { Date.now = real; }
  assert.equal(seen.some((t) => /取得できませんでした/.test(t)), false);
  assert.ok(R.rows().length > 0);
  R.stop();
});

test('通信：裏に回って止まったままの取得は、アプリに戻ったときに打ち切ってやり直す。重ねて取りに行かない', async () => {
  const R = await boot();
  const gets = () => R.calls.filter((c) => c.action === 'getData').length;
  let hang = true;
  R.net.hang = (b) => b.action === 'getData' && hang;
  const real = Date.now;
  let skew = 240000;
  Date.now = () => real() + skew;                               // 前に取ってから4分たって戻ってきた
  try {
    R.d.dispatchEvent(new R.w.Event('visibilitychange'));
    await until(() => gets() === 2, 3000);                       // 取りに行ったが、返事が来ないまま止まった
    R.d.dispatchEvent(new R.w.Event('visibilitychange'));
    await sleep(1200);
    assert.equal(gets(), 2);                                     // 取りに行っている最中は、もう1本出さない
    hang = false;
    skew += 60000;                                               // 裏にいる間に1分たった（打ち切りの時計は止まっていた）
    R.d.dispatchEvent(new R.w.Event('visibilitychange'));
    await until(() => gets() === 3, 4000);                       // 止まっていた分を打ち切って、やり直した
  } finally { Date.now = real; }
  assert.ok(R.rows().length > 0);
  R.stop();
});

test('控えが無くて返事が遅いときは、読み込みの画面に「再読み込み」を出す', async () => {
  let hang = true;
  const R = await boot({ hang: (b) => b.action === 'getData' && hang, slow: 150, wait: false });
  await until(() => R.$('#splashMore [data-act="reload"]'), 2000);
  assert.match(R.$('#splashMore').textContent, /サーバーの返事を待っています/);
  /* 止まった通信を片付けてから終える（40秒の打ち切りの時計が残らないように） */
  hang = false;
  const api = await import(pathToFileURL(path.join(__dirname, '../js/api.js')).href);
  const real = Date.now;
  Date.now = () => real() + 60000;
  try { api.abortStale(); } finally { Date.now = real; }
  await R.app.ready;
  assert.ok(R.rows().length > 0);
  R.stop();
});

test('通信の記録：記録タブの下に出す。鍵や送った中身は残さない', async () => {
  const R = await boot();
  const log = JSON.parse(R.w.localStorage.getItem('sk2_netlog'));
  assert.deepEqual(log.map((x) => x.what), ['起動', 'getData']);
  assert.match(log[1].result, /^ok \d+社$/);
  log.forEach((x) => assert.deepEqual(Object.keys(x).sort(), ['bg', 'ms', 'ng', 'result', 't', 'what']));
  /* 失敗だけを赤くする。送り直しや起動のお知らせは赤くしない */
  assert.deepEqual(log.map((x) => x.ng), [0, 0]);
  R.click('#tb-pass');
  assert.match(R.$('.netlog summary').textContent, /通信の記録/);
  assert.equal(R.$$('.netrows > div').length, 2);
  R.stop();
});

test('通信：保存は1回だけやり直す。1回目が実は届いていたら、失敗とは言わずに最新を出す', async () => {
  const R = await boot();
  let n = 0;
  R.net.lose = (b) => b.action === 'mutate' && n++ === 0;       // 保存はされたが、応答が届かない
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="done"]');
  await until(() => /最新を読み直しました/.test(R.toast()), 3000);
  assert.doesNotMatch(R.toast(), /保存できませんでした/);
  assert.equal(R.mutates().length, 2);
  assert.equal(R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b).status, 'waiting');
  assert.match(R.$('#sheet .card-head').textContent, /結果待ち/);  // 元に戻さない
  R.stop();
});

test('通信：404 などが続いても、保存は捨てずに少し置いて送り直す。その間も画面は戻さない', async () => {
  const R = await boot();
  const server = () => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b);
  let n = 0;
  R.net.http = (b) => (b.action === 'mutate' && n++ < 3 ? 404 : null);     // 最初の送信（やり直し込みで2回）と、送り直しの1回目が 404
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="done"]');
  await until(() => /あとで自動で送り直します/.test(R.toast()), 4000);
  assert.match(R.$('#sheet .card-head').textContent, /結果待ち/);          // 画面は戻さない
  assert.equal(server().status, 'todo');
  assert.ok(R.w.localStorage.getItem('sk2_outbox'));                       // 閉じても消えないよう控えてある
  await until(() => server().status === 'waiting', 8000);
  await until(() => /保存できました/.test(R.toast()), 2000);
  assert.equal(R.w.localStorage.getItem('sk2_outbox'), null);
  R.stop();
});

test('通信：書き込まれたのに返事だけ 404 だった保存は、送り直しで二重にかけない', async () => {
  const R = await boot();
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  const server = () => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.w);
  const before = server().stage;
  let lost = true;
  R.net.after404 = (b) => b.action === 'mutate' && lost;
  R.click(`.row[data-id="${R.ids.w}"]`);
  R.click('#sheet [data-act="pass"]');
  await until(() => /あとで自動で送り直します/.test(R.toast()), 4000);
  const after = server().stage;
  assert.notEqual(after, before);                                          // GAS では1回目で通過が保存されている
  lost = false;
  await store.refresh();                                                   // 送り直す前に、保存後の一覧が届いた
  await sleep(1500);
  assert.equal(server().stage, after);                                     // もう1段階は進めない
  assert.ok(JSON.parse(R.w.localStorage.getItem('sk2_netlog')).some((x) => x.result === 'もう届いていた'));
  R.stop();
});

test('通信：「ok」だけで中身の無い返事は、届いたとはみなさない', async () => {
  const R = await boot();
  const server = () => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b);
  let n = 0;
  R.net.hollow = (b) => b.action === 'mutate' && n++ < 2;
  R.T.api('mutate', { id: R.ids.b, op: 'setIndustry', args: { industry: '金融' }, updatedAt: server().updatedAt });
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  await store.refresh();
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="done"]');
  await until(() => /あとで自動で送り直します/.test(R.toast()), 4000);
  await until(() => server().status === 'waiting', 8000);
  R.stop();
});

test('通信：1回目が届いていないのに、やり直しの前にほかの端末で変わっていたら、届いたとはみなさず、最新にかけ直す', async () => {
  const R = await boot();
  let n = 0;
  R.net.drop = (b) => {
    if (b.action !== 'mutate' || n++ > 0) return false;
    /* 1回目は届かない。その間に、ほかの端末で業種が変わった */
    const cur = R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b);
    R.T.api('mutate', { id: R.ids.b, op: 'setIndustry', args: { industry: '金融' }, updatedAt: cur.updatedAt });
    return true;
  };
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="done"]');
  const server = () => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b);
  await until(() => server().status === 'waiting', 4000);      // 最新（業種が変わった形）に、完了をかけ直して保存した
  assert.equal(server().industry, '金融');                     // ほかの端末の変更は上書きしない
  assert.doesNotMatch(R.toast(), /最新を読み直しました/);
  assert.ok(JSON.parse(R.w.localStorage.getItem('sk2_netlog')).some((x) => x.what === 'かけ直し'));
  R.stop();
});

test('通信：鍵が違うと言われても、一覧が出ていれば消さずに上で知らせる', async () => {
  const R = await boot();
  R.w.localStorage.setItem('sk2_key', 'wrong');
  const touch = (type, y) => {
    const e = new R.w.Event(type, { bubbles: true });
    e.touches = y == null ? [] : [{ clientX: 100, clientY: y }];
    R.d.getElementById('view').dispatchEvent(e);
  };
  touch('touchstart', 10); touch('touchmove', 30); touch('touchmove', 200); touch('touchend');
  await until(() => /鍵が違う/.test(R.$('#stale').textContent), 3000);
  assert.equal(R.$('.setupBox'), null);
  assert.ok(R.rows().length > 0);
  R.stop();
});

test('接続設定：鍵が違えば、理由を添えて設定画面に戻す', async () => {
  const R = await boot({ key: 'wrong' });
  assert.match(R.$('.setupErr').textContent, /鍵が違います/);
  R.stop();
});

test('接続先を変える：記録タブの下から開き、「やめる」で戻れる', async () => {
  const R = await boot();
  R.click('#tb-pass');
  R.click('[data-act="setup-open"]');
  assert.equal(R.$('#cfgEp').value, EP);
  assert.equal(R.$('#tabbar').style.display, 'none');
  R.click('[data-act="setup-cancel"]');
  assert.ok(R.$('.ptitle'));
  assert.equal(R.$('#tabbar').style.display, '');
  R.stop();
});

test('接続先を変えたら、前のシートの控えと画像ロゴを捨て、旧版の手動ロゴを新しい id で写し直す', async () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  /* 本番に見立てた別のシート。同じ会社名でも id は違う */
  const P = mk({ API_KEY: 'k2' });
  const prodA = P.api('addCompany', { name: '株式会社エー', stage: 'ES' }).company;
  P.api('saveLogo', { id: prodA.id, logo: 'none', manual: false });
  const R = await boot({ other: P, ls: { sk_manual_logos: JSON.stringify({ '株式会社エー': PNG }) } });
  assert.equal(JSON.parse(R.w.localStorage.getItem('sk2_file_logos'))[R.ids.a], PNG);
  R.click('#tb-pass');
  R.click('[data-act="setup-open"]');
  R.$('#cfgEp').value = EP2;
  R.$('#cfgKey').value = 'k2';
  R.click('[data-act="setup"]');
  await until(() => R.$('.ptitle') || R.rows().length);
  R.click('#tb-list');
  assert.deepEqual(R.rows(), ['エー']);
  const files = JSON.parse(R.w.localStorage.getItem('sk2_file_logos'));
  assert.deepEqual(Object.keys(files), [prodA.id]);            // 前のシートの id は捨て、新しい id で写し直した
  assert.equal(R.$(`.row[data-id="${prodA.id}"] .logo img`).getAttribute('src'), PNG);
  assert.equal(JSON.parse(R.w.localStorage.getItem('sk2_cache')).companies.length, 1);
  assert.equal(R.calls[R.calls.length - 1].url, EP2);
  R.stop();
});

test('同じ接続先のまま鍵だけ直したときは、端末の保存を捨てない', async () => {
  const R = await boot();
  R.click('#tb-pass');
  R.click('[data-act="setup-open"]');
  R.$('#cfgKey').value = 'k';
  R.click('[data-act="setup"]');
  await until(() => R.$('.ptitle'));
  assert.equal(R.w.localStorage.getItem('sk2_legacy_logos_done'), '1');
  R.stop();
});

test('起動時は端末の保存分を先に出し、裏で最新を取る。くるくるを出す', async () => {
  const R0 = await boot();
  const cache = R0.w.localStorage.getItem('sk2_cache');
  R0.stop();
  const R = await boot({ ls: { sk2_cache: cache }, delay: () => 150, wait: false });
  await until(() => R.rows().length);
  assert.ok(R.$('#stale').classList.contains('on'));
  assert.ok(R.$('#stale.spin .spinner[aria-label="更新中"]'));
  assert.equal(R.$('#stale').textContent, '');
  assert.equal(R.calls.length, 1);
  await R.app.ready;
  assert.equal(R.$('#stale').classList.contains('on'), false);
  R.stop();
});

test('起動してすぐ引っぱって更新しても、くるくるは1個だけ出す', async () => {
  const R0 = await boot();
  const cache = R0.w.localStorage.getItem('sk2_cache');
  R0.stop();
  const R = await boot({ ls: { sk2_cache: cache }, delay: () => 400, wait: false });
  await until(() => R.rows().length);
  const touch = (type, y) => {
    const e = new R.w.Event(type, { bubbles: true, cancelable: true });
    e.touches = y == null ? [] : [{ clientX: 50, clientY: y }];
    R.d.body.dispatchEvent(e);
  };
  assert.equal(R.d.querySelectorAll('#ptr, .ptrRing').length, 0);
  const s = R.$('#stale');
  assert.ok(s.classList.contains('on'));
  touch('touchstart', 10); touch('touchmove', 30); touch('touchmove', 200);
  await until(() => s.classList.contains('pull'));
  assert.match(s.style.transform, /56/);
  assert.equal(+s.style.opacity, 1);
  assert.equal(R.d.querySelectorAll('.spinner').length, 1);
  touch('touchend');
  assert.equal(s.classList.contains('pull'), false);
  assert.equal(s.style.transform, '');
  assert.ok(s.classList.contains('on') && s.classList.contains('spin'));
  await until(() => !s.classList.contains('on'), 3000);

  /* 少しだけ引いて離したときは、更新せずに戻す */
  const n = R.calls.length;
  touch('touchstart', 10); touch('touchmove', 30); touch('touchmove', 70);
  await until(() => s.classList.contains('pull'));
  assert.ok(+s.style.opacity < 1);
  touch('touchend');
  assert.equal(s.classList.contains('pull') || s.classList.contains('on'), false);
  assert.equal(R.calls.length, n);
  R.stop();
});

test('最新が取れなければ、保存分を出したまま「取得できませんでした」と出す', async () => {
  const R0 = await boot();
  const cache = R0.w.localStorage.getItem('sk2_cache');
  R0.stop();
  const R = await boot({ ls: { sk2_cache: cache }, fail: () => '通信に失敗しました。' });
  assert.ok(R.rows().length > 0);
  assert.match(R.$('#stale').textContent, /取得できませんでした/);
  assert.ok(!R.$('#stale').classList.contains('spin'));
  R.stop();
});

test('保存分が無く取得も失敗したら、再読み込みと接続設定を出す', async () => {
  const R = await boot({ fail: () => 'だめ' });
  assert.ok(R.$('[data-act="reload"]') && R.$('[data-act="setup-open"]'));
  R.stop();
});

test('保存を待たずに画面を先に変え、裏で送る。送るときは updatedAt を付ける', async () => {
  const R = await boot({ delay: (b) => (b.action === 'mutate' ? 200 : 0) });
  const before = R.chip('wait');
  R.click(`.row[data-id="${R.ids.b}"]`);
  const head = () => R.$('#sheet .card-head').textContent;
  R.click('#sheet [data-act="done"]');
  assert.match(head(), /結果待ち/);                     // 応答より先に変わっている
  assert.equal(R.mutates().length, 1);
  assert.ok(R.mutates()[0].args.updatedAt);
  /* スマホで詳細を開いている間は、後ろの一覧を描き直さない。閉じたら1回で追いつく */
  assert.equal(R.chip('wait'), before);
  R.click('#sheet [data-act="close-detail"]');
  await until(() => R.chip('wait') === before + 1);
  await until(() => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b).status === 'waiting');
  R.stop();
});

test('保存に失敗したら元に戻し、理由を出す', async () => {
  const R = await boot({ fail: (b) => (b.action === 'mutate' ? 'シートに書けませんでした。' : null) });
  R.click(`.row[data-id="${R.ids.b}"]`);
  const head = () => R.$('#sheet .card-head').textContent;
  R.click('#sheet [data-act="skip"]');
  assert.match(head(), /見送り/);
  await until(() => /対応中/.test(head()));
  assert.match(R.toast(), /保存できませんでした：シートに書けませんでした/);
  R.stop();
});

test('ほかの端末で先に書き換えられていたら、上書きせずに最新を読み込み、かけられる操作だけかけ直す', async () => {
  const R = await boot();
  const server = () => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b);
  /* ほかの端末で業種を変えた。完了は最新にもかけられるので、かけ直して保存する */
  R.T.api('mutate', { id: R.ids.b, op: 'setIndustry', args: { industry: '金融' }, updatedAt: server().updatedAt });
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="done"]');
  await until(() => server().status === 'waiting');
  assert.equal(server().industry, '金融');
  /* ほかの端末で対応中に戻したあと、古い画面のまま「通過」を押した。最新は対応中なので通過は… */
  R.T.api('mutate', { id: R.ids.b, op: 'reopen', updatedAt: server().updatedAt });
  R.click('#sheet [data-act="pass"]');
  /* …対応中でも通過はかけられるので、かけ直す。かけられない操作だけ、捨てて知らせる */
  await until(() => server().stage !== 'ES');
  const stage = server().stage;
  R.T.api('mutate', { id: R.ids.b, op: 'skip', updatedAt: server().updatedAt });   // ほかの端末で見送りにした
  R.click('#sheet [data-act="skip"]');                                            // 古い画面で見送り（もう見送りなのでかけられない）
  await until(() => /ほかの端末/.test(R.toast()));
  assert.equal(server().status, 'skipped');
  assert.equal(server().stage, stage);
  R.stop();
});

test('入力中は裏の再取得で詳細を描き直さない。描き直すときは書きかけとカーソルを残す', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  const input = R.$('#sheet #coUrl');
  input.focus();
  input.value = 'https://書きかけ';
  input.setSelectionRange(3, 5);
  await R.app.ready;
  /* 裏で最新を取った */
  R.T.api('mutate', { id: R.ids.a, op: 'setIndustry', args: { industry: 'x' }, updatedAt: R.T.api('getData', {}).companies.find((c) => c.id === R.ids.a).updatedAt });
  const view = R.d.getElementById('view');
  await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href).then((s) => s.refresh());
  assert.equal(R.$('#sheet #coUrl'), input);          // 詳細は描き直していない
  assert.equal(R.d.getElementById('view'), view);
  input.blur();
  await sleep(10);
  const again = R.$('#sheet #coUrl');
  assert.notEqual(again, input);                       // 入力が終わってから描き直した
  assert.equal(again.value, 'https://書きかけ');        // 書きかけは残る
  R.stop();
});

test('ルートの編集は 400ms まとめて送り、保存待ちの分は届いた一覧の上に重ねる', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="tab"][data-v="route"]');
  const det = await import(pathToFileURL(path.join(__dirname, '../js/views/detail.js')).href);
  det.moveStage(0, 1);                                 // ≡ をつかんで並べ替えたのと同じ
  det.moveStage(1, 2);
  const want = ['ES', '適性検査', 'エントリー', 'GD', '面接', '最終面接', '内定'];
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  await store.refresh();                               // 送る前に最新が届いた
  assert.deepEqual(store.company(R.ids.b).route, want);
  assert.equal(R.mutates().length, 0);
  await until(() => R.mutates().length === 1, 1500);
  assert.deepEqual(R.mutates()[0].args.args.route, want);
  await sleep(50);
  assert.deepEqual(R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b).route, want);
  R.stop();
});

test('画面を離れるときに、保存待ちの編集を送り切る', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="tab"][data-v="route"]');
  (await import(pathToFileURL(path.join(__dirname, '../js/views/detail.js')).href)).moveStage(0, 1);
  R.w.dispatchEvent(new R.w.Event('pagehide'));
  assert.equal(R.mutates().length, 1);
  assert.equal(R.mutates()[0].keepalive, true);
  R.stop();
});

test('引っ張って更新は最新を取り直す', async () => {
  const R = await boot();
  const n = R.calls.length;
  const touch = (type, y) => {
    const e = new R.w.Event(type, { bubbles: true });
    e.touches = y == null ? [] : [{ clientX: 100, clientY: y }];
    R.d.getElementById('view').dispatchEvent(e);
  };
  touch('touchstart', 10);
  touch('touchmove', 30);
  touch('touchmove', 200);
  touch('touchend');
  await until(() => R.calls.length > n);
  assert.equal(R.calls[R.calls.length - 1].action, 'getData');
  R.stop();
});

// ============================================================
// 一覧
// ============================================================

test('区分の切り替えと各区分の件数', async () => {
  const R = await boot();
  assert.equal(R.$('#sg0 .sgn').textContent, '6');
  assert.equal(R.$('#sg1 .sgn').textContent, '1');
  R.click('#sg1');
  assert.deepEqual(R.rows(), ['エイチ本選考']);
  assert.equal(JSON.parse(R.w.localStorage.getItem('sk2_ui')).term, '本選考');
  R.stop();
});

test('管理用の行は上の帯に出し、レーンには入れない', async () => {
  const R = await boot();
  assert.match(R.$('.strip').textContent, /テストセンター/);
  assert.equal(R.rows().includes('テストセンター'), false);
  R.stop();
});

test('締切を過ぎた対応中は結果待ちとして扱い、「締切を過ぎたので結果待ちにしました。」と出す', async () => {
  const R = await boot();
  assert.equal(R.chip('wait'), 2);
  const row = R.$(`#view .lane[data-lane="wait"] .row[data-id="${R.ids.late}"]`);
  assert.ok(row);
  assert.match(row.textContent, /締切を過ぎたので結果待ちにしました。/);
  R.stop();
});

test('見出しは次の締切を秒単位で数え、期限が切れたら一覧を組み直す', async () => {
  const R = await boot({ after: (T) => {
    /* 1分と少し先の締切。見出しに出るよう、どの締切より先にする */
    const c = T.api('addCompany', { name: 'すぐ締切', dueAt: atMs(61000) }).company;
    T.api('saveLogo', { id: c.id, logo: 'none', manual: false });
  } });
  assert.match(R.$('.hero h1').textContent, /すぐ締切/);
  await until(() => /\d+h\d+m\d+s/.test(R.$('#heroCd').textContent.replace(/\s/g, '')), 1500);
  R.stop();
});

test('見出しが開催中の予定を出している間も、ほかの会社の締切が過ぎたら結果待ちへ組み直す', async () => {
  let cid;
  const R = await boot({ after: (T) => {
    const c = T.api('addCompany', { name: 'まもなく締切', dueAt: atMs(61000) }).company;
    T.api('saveLogo', { id: c.id, logo: 'none', manual: false });
    /* 締切より前に始まった説明会を、見出しに出す */
    T.api('addEvent', { companyId: c.id, kind: '説明会', startAt: atMs(-300000), endAt: atMs(600000) });
    cid = c.id;
  } });
  const real = Date.now;
  try {
    assert.match(R.$('#heroCd').textContent, /開催中/);
    assert.ok(R.$(`.lane[data-lane="todo"] .row[data-id="${cid}"]`));
    /* 時計を2分進める。見出しの説明会はまだ開催中のまま */
    const shift = 120000;
    Date.now = () => real() + shift;
    await until(() => R.$(`.lane[data-lane="wait"] .row[data-id="${cid}"]`), 2500);
    assert.match(R.$('#heroCd').textContent, /開催中/);
  } finally {
    Date.now = real;
    R.stop();
  }
});

test('見送り・落選にした会社のこれからの予定は、一覧の「予定」にも見出しにも出さない', async () => {
  let open, closed;
  const R = await boot({ seed: false, after: (T) => {
    open = T.api('addCompany', { name: '続ける社', logo: 'none' }).company;
    closed = T.api('addCompany', { name: 'やめた社', logo: 'none' }).company;
    T.api('addEvent', { companyId: open.id, kind: '説明会', startAt: atMs(86400000 * 3), endAt: atMs(86400000 * 3 + 3600000) });
    /* やめた社の説明会のほうが近い。出ていれば見出しを取ってしまう */
    T.api('addEvent', { companyId: closed.id, kind: '説明会', startAt: atMs(86400000), endAt: atMs(86400000 + 3600000) });
    const c = T.api('getData').companies.find((x) => x.id === closed.id);
    T.api('mutate', { id: closed.id, op: 'skip', args: {}, updatedAt: c.updatedAt });
  } });
  try {
    assert.ok(R.$(`.lane[data-lane="event"] .row[data-id="${open.id}"]`));
    assert.equal(R.$(`.lane[data-lane="event"] .row[data-id="${closed.id}"]`), null);
    assert.equal(R.$('.hero').dataset.id, open.id);
  } finally {
    R.stop();
  }
});

test('区分の切り替えは「インターン」「本選考」。端末に前の名前「夏インターン」が残っていても、その行ごと開ける', async () => {
  let old;
  const R = await boot({
    ls: { sk2_ui: JSON.stringify({ page: 'list', term: '夏インターン', filt: 'all' }) },
    after: (T) => {
      old = T.api('addCompany', { name: '前の名前社', logo: 'none' }).company;
      const sh = T.sheet('companies');
      sh.d.find((r) => r[0] === old.id)[sh.d[0].indexOf('term')] = '夏インターン';
    }
  });
  assert.deepEqual(R.$$('#seg button').map((b) => b.querySelector('span').textContent), ['インターン', '本選考']);
  assert.ok(R.$(`.row[data-id="${old.id}"]`));
  R.click(`.row[data-id="${old.id}"]`);
  assert.ok(R.$('#sheet .tabs [data-act="carry"], #sheet .tabs .carry.done'));
  R.stop();
});

test('落選の会社で「対応中に戻す」を押したときだけ、記録が消えることと受け直し方を確かめる', async () => {
  const R = await boot();
  const asked = [];
  let answer = false;
  R.w.confirm = (m) => { asked.push(m); return answer; };
  R.click('[data-act="toggle-lane"][data-v="end"]');
  R.click(`.row[data-id="${R.ids.f}"]`);
  R.click('#sheet [data-act="reopen"]');
  assert.equal(asked.length, 1);
  assert.equal(asked[0], '落選の記録が消えます。受け直すなら、設定の『同じマイページで別の選考を追加』を使うと記録が残ります。');
  assert.equal(R.mutates().length, 0);                        // やめたら何も送らない
  answer = true;
  R.click('#sheet [data-act="reopen"]');
  await until(() => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.f).status === 'todo');
  /* 落選以外（結果待ち）では確かめない */
  R.click('#sheet [data-act="close-detail"]');
  await sleep(800);
  R.click(`.row[data-id="${R.ids.w}"]`);
  await until(() => /ディー通信/.test(R.$('#sheet').textContent) && R.$('#sheet [data-act="reopen"]'));
  R.click('#sheet [data-act="reopen"]');
  assert.equal(asked.length, 2);                             // 増えていない（落選の2回だけ）
  await until(() => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.w).status === 'todo');
  R.stop();
});

test('絞り込み：件数を出し、選択を保存する。対象が0件なら「すべて」に戻す', async () => {
  const R = await boot({ ls: { sk2_ui: JSON.stringify({ page: 'list', term: '夏インターン', filt: 'offer' }) } });
  assert.equal(R.$('.chiprow .on').dataset.v, 'all');
  R.click('.chiprow [data-v="todo"]');
  assert.equal(JSON.parse(R.w.localStorage.getItem('sk2_ui')).filt, 'todo');
  assert.ok(R.$('.lane[data-lane="wait"]').classList.contains('is-filt-hidden'));
  assert.equal(R.$('.lane[data-lane="todo"]').classList.contains('is-filt-hidden'), false);
  R.stop();
});

test('レーンの並び：対応中は締切の近い順、終了は折りたたみ', async () => {
  const R = await boot();
  const todo = R.$$('.lane[data-lane="todo"] .row .name').map((n) => n.textContent);
  assert.deepEqual(todo, ['エー', 'ビー銀行']);
  assert.equal(R.$$('.lane[data-lane="end"] .row').length, 0);
  R.click('[data-act="toggle-lane"][data-v="end"]');
  assert.equal(R.$$('.lane[data-lane="end"] .row').length, 1);
  R.stop();
});

test('iPhone（Chrome も）のときだけ html に ios を付け、軽い見た目に切り替える', async () => {
  const I = await boot({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1' });
  assert.ok(I.d.documentElement.classList.contains('ios'));
  I.stop();
  const A = await boot({ ua: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36' });
  assert.equal(A.d.documentElement.classList.contains('ios'), false);
  A.stop();
});

test('終了の絞り込みを何度押しても、「すべて」に並ぶ社数は変わらない', async () => {
  const R = await boot();
  const shown = () => R.$$('.lane:not(.is-filt-hidden) .row').length;
  const first = shown();
  R.click('.chiprow [data-v="end"]');
  assert.equal(R.$$('.lane[data-lane="end"] .row').length, 1);   // 絞り込み中は開く
  R.click('[data-act="toggle-lane"][data-v="end"]');             // 絞り込み中は閉じない
  assert.equal(R.$$('.lane[data-lane="end"] .row').length, 1);
  R.click('.chiprow [data-v="end"]');                            // もう一度押すと「すべて」に戻る
  assert.equal(R.$('.chiprow .on').dataset.v, 'all');
  assert.equal(shown(), first);
  R.click('.chiprow [data-v="end"]');
  R.click('.chiprow [data-v="end"]');
  assert.equal(shown(), first);
  R.stop();
});

test('タイル：短くした社名、段階、2日以内は赤く、終了は薄く', async () => {
  const R = await boot();
  const a = R.$(`.row[data-id="${R.ids.a}"]`);
  assert.equal(a.querySelector('.name').textContent, 'エー');
  assert.equal(a.querySelector('.stage').textContent, 'ES');
  assert.ok(a.classList.contains('is-hot'));
  R.click('[data-act="toggle-lane"][data-v="end"]');
  assert.ok(R.$(`.row[data-id="${R.ids.f}"]`).classList.contains('is-muted'));
  R.stop();
});

test('表示中のページ・区分・絞り込みを保存し、次に開いたときに戻す', async () => {
  const R = await boot();
  R.click('#tb-pass');
  R.click('#sg1');
  const saved = R.w.localStorage.getItem('sk2_ui');
  R.stop();
  const R2 = await boot({ ls: { sk2_ui: saved } });
  assert.ok(R2.$('.ptitle'));
  assert.match(R2.$('.ptitle').textContent, /本選考/);
  R2.stop();
});

test('会社名などに記号が入っていても、HTML として解釈しない', async () => {
  const R = await boot({ after: (T) => T.api('addCompany', { name: '<img src=x onerror=alert(1)>"社' }) });
  assert.equal(R.$$('#view img[src="x"]').length, 0);
  assert.ok(R.rows().includes('<img src=x onerror=alert(1)>"社'));
  R.stop();
});

// ============================================================
// 詳細
// ============================================================

test('スマホはシートで開き、戻る操作で閉じる。幅 1000px 以上は右パネル', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.a}"]`);
  assert.ok(R.$('#sheet .card.detail'));
  assert.ok(R.d.body.classList.contains('sheet-open'));
  R.w.history.back();
  await until(() => !R.$('#sheet .sheet'), 1000);
  assert.equal(R.d.body.classList.contains('sheet-open'), false);
  R.stop();

  const W = await boot({ width: 1280 });
  W.click(`.row[data-id="${W.ids.a}"]`);
  assert.ok(W.$('#side .card-head'));
  assert.equal(W.$('#sheet').children.length, 0);
  W.click('#side [data-act="close-detail"]');
  assert.ok(W.$('#sideEmpty'));
  W.stop();
});

test('詳細：別の会社を開いても、カードの先頭に置いたガラスの canvas は残る（PC の右パネル）', async () => {
  const W = await boot({ width: 1280 });
  W.click(`.row[data-id="${W.ids.a}"]`);
  const card = W.$('#side > .card');
  /* ガラス（js/ui/glass.js）は canvas をカードの先頭の子に入れる */
  const canvas = W.d.createElement('canvas');
  card.insertBefore(canvas, card.firstChild);
  W.click(`.row[data-id="${W.ids.b}"]`);
  assert.equal(W.$('#side > .card'), card);
  assert.equal(card.firstElementChild, canvas);
  assert.equal(card.querySelectorAll('.card-head').length, 1);
  assert.equal(card.querySelectorAll('.tab-pane').length, 1);
  assert.match(card.querySelector('.card-head').textContent, /ビー銀行/);
  W.stop();
});

test('詳細：Chrome で開くスイッチを切り替えても、スイッチ自体は作り直さない（つまみが滑って渡るように）', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.a}"]`);
  Object.defineProperty(R.w.navigator, 'userAgent', { value: 'iPhone', configurable: true });
  const sw = R.$('#sheet #chromeSw');
  sw.checked = true;
  sw.dispatchEvent(new R.w.Event('change', { bubbles: true }));
  assert.equal(R.$('#sheet #chromeSw'), sw);
  const my = R.$$('#sheet a.big').find((a) => a.textContent === 'マイページ');
  assert.equal(my.getAttribute('href'), 'googlechromes://a.example');
  R.stop();
});

test('記録：下の2つの操作は1枚のまとまり（Button Group）に並ぶ', async () => {
  const R = await boot();
  R.click('#tb-pass');
  await until(() => R.$('#view .btngroup'));
  const g = R.$('#view .btngroup');
  assert.equal(g.getAttribute('role'), 'group');
  assert.deepEqual([...g.querySelectorAll('button')].map((b) => b.dataset.act), ['swap-terms', 'setup-open']);
  assert.equal(R.$$('#view .pcard[style*="gradient"]').length, 0);
  R.stop();
});

test('詳細は、何もないところを押しただけでは閉じない（PC もスマホも）', async () => {
  const press = (R, el) => {
    el.dispatchEvent(new R.w.PointerEvent('pointerdown', { bubbles: true }));
    el.click();
  };
  const W = await boot({ width: 1280 });
  W.click(`.row[data-id="${W.ids.a}"]`);
  press(W, W.$('#view'));
  press(W, W.d.body);
  assert.ok(W.$('#side .card-head'));
  W.stop();

  const R = await boot();
  R.click(`.row[data-id="${R.ids.a}"]`);
  press(R, R.$('#sheet .sheet'));
  await sleep(400);
  assert.ok(R.$('#sheet .card.detail'));
  /* 追加の画面は、背景を押せば閉じる */
  R.click('#sheet [data-act="close-detail"]');
  await until(() => !R.$('#sheet .sheet'), 1000);
  R.click('[data-act="add"]');
  press(R, R.$('#sheet .sheet'));
  await until(() => !R.$('#sheet .sheet'), 1000);
  R.stop();
});

test('タブ：概要／予定（件数つき）／選考ルート', async () => {
  const R = await boot({ after: (T, ids) => T.api('addEvent', { companyId: ids.a, kind: '面接', startAt: at(3) }) });
  R.click(`.row[data-id="${R.ids.a}"]`);
  assert.deepEqual(R.$$('#sheet .tabs [data-act="tab"]').map((b) => b.textContent), ['概要', '予定 1', '選考ルート']);
  R.click('#sheet [data-act="tab"][data-v="route"]');
  assert.ok(R.$('#sheet .rail'));
  R.stop();
});

test('概要：締切を保存・未定にする（日時は1つのボタンからリールで選ぶ）', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  /* 値は見えない欄に持ち、見えるのは日付と時刻を並べた1つのボタン */
  assert.deepEqual(R.$$('#sheet #coDueWrap input').map((i) => [i.id, i.type]),
    [['coDueD', 'hidden'], ['coDueH', 'hidden'], ['coDueM', 'hidden']]);
  assert.ok(R.$('#sheet #coDueWrap .dtf-btn'));
  R.$('#sheet #coDueD').value = '2030-04-01';
  R.$('#sheet #coDueH').value = '09';
  R.$('#sheet #coDueM').value = '30';
  R.click('#sheet [data-act="set-due"]');
  await until(() => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b).dueAt === '2030-04-01T09:30');
  R.click('#sheet [data-act="clear-due"]');
  await until(() => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b).dueAt === '');
  R.stop();
});

test('概要：結果待ちの経過日数と「通過／落選」。最後の手前なら内定・参加決定と出す', async () => {
  const R = await boot({ after: (T) => {
    const c = T.api('addCompany', { name: '最終社', stage: '最終面接' }).company;
    T.api('mutate', { id: c.id, op: 'done', args: {}, updatedAt: c.updatedAt });
  } });
  const id = R.T.api('getData', {}).companies.find((c) => c.name === '最終社').id;
  R.click(`.row[data-id="${id}"]`);
  assert.match(R.$('#sheet .cd').textContent, /日経過/);
  assert.equal(R.$('#sheet [data-act="pass"]').textContent, '参加決定');
  R.click('#sheet [data-act="pass"]');
  await until(() => R.T.api('getData', {}).companies.find((c) => c.id === id).status === 'joined');
  R.stop();
});

test('概要：落選・見送り・完了などは、押した直後の「取り消す」で戻せる。取り消したら何も送らない', async () => {
  const R = await boot({ undo: 600 });
  const server = () => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.w);
  R.click(`.row[data-id="${R.ids.w}"]`);
  assert.equal(R.$('#sheet [data-act="prev"]'), null);                 // 「1段階戻す」のボタンはもう無い
  R.click('#sheet [data-act="fail"]');
  assert.match(R.$('#sheet .card-head').textContent, /選考終了/);       // 画面は先に変わる
  assert.match(R.toast(), /取り消す/);
  R.click('#toast button');
  assert.match(R.toast(), /取り消しました/);
  assert.match(R.$('#sheet .card-head').textContent, /結果待ち/);
  await sleep(900);
  assert.equal(R.mutates().length, 0);                                 // 取り消した操作は送らない
  assert.equal(server().status, 'waiting');
  /* 取り消さなければ、待ったあとで送る */
  R.click('#sheet [data-act="join"]');
  assert.equal(R.mutates().length, 0);
  await until(() => server().status === 'joined');
  R.click('#sheet [data-act="reopen"]');
  await until(() => server().status === 'todo');
  R.stop();
});

test('通信：古い画面で押した「通過」は、ほかの端末でもう通過していたら、かけ直さない（2段階進めない）', async () => {
  const R = await boot({ undo: 50 });
  const server = () => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.w);
  const cur = server();
  R.T.api('mutate', { id: R.ids.w, op: 'pass', args: {}, updatedAt: cur.updatedAt });   // ほかの端末で通過
  const once = server().stage;
  R.click(`.row[data-id="${R.ids.w}"]`);
  R.click('#sheet [data-act="pass"]');
  await until(() => /ほかの端末/.test(R.toast()), 3000);
  await sleep(200);
  assert.equal(server().stage, once);
  assert.equal(R.mutates().length, 1);
  R.stop();
});

test('通信：1回目が届いていたと分かったあとも、後ろに並んだ操作は捨てずに送る', async () => {
  const R = await boot();
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  const server = () => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b);
  let n = 0;
  R.net.lose = (b) => b.action === 'mutate' && n++ === 0;
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="done"]');
  store.mutate(R.ids.b, 'setIndustry', { industry: '金融' });
  await until(() => server().industry === '金融', 4000);
  assert.equal(server().status, 'waiting');
  R.stop();
});

test('通信：送れずに控えた同じ会社の操作が2件あっても、次に開いたときに順に全部送る', async () => {
  const T = mk({ API_KEY: 'k' });
  const ids = standard(T);
  const cur = T.api('getData', {}).companies.find((c) => c.id === ids.b);
  const at = new Date().toISOString();
  const outbox = [
    { id: ids.b, op: 'done', args: {}, at, base: cur.updatedAt },
    { id: ids.b, op: 'setIndustry', args: { industry: '金融' }, at, base: cur.updatedAt }
  ];
  const R = await boot({ T, ids, ls: { sk2_outbox: JSON.stringify(outbox) } });
  const server = () => R.T.api('getData', {}).companies.find((c) => c.id === ids.b);
  await until(() => server().industry === '金融', 4000);
  assert.equal(server().status, 'waiting');
  await until(() => !R.w.localStorage.getItem('sk2_outbox'));
  R.stop();
});

test('通信：一覧を取っている間に予定の追加が届いても、古い一覧で予定を消さない', async () => {
  const R = await boot();
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  R.net.late = (b) => (b.action === 'getData' ? 200 : 0);
  const p = store.refresh();
  await sleep(20);
  const r = await store.run('addEvent', { companyId: R.ids.b, kind: '説明会', startAt: '2030-06-01T10:00', endAt: '2030-06-01T11:00' });
  await p;
  assert.ok(store.eventsOf(R.ids.b).some((e) => e.id === r.events.find((x) => x.kind === '説明会').id));
  R.stop();
});

test('通信：一覧を取り直して中身が同じなら、裏の枠を捨てずに使い回す', async () => {
  const R = await boot();
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  const first = R.$('#view .row');
  R.click('#tb-pass');
  await store.refresh();
  R.click('#tb-list');
  assert.equal(R.$('#view .row'), first);
  R.stop();
});

test('接続設定：やり直したあとに別の URL を入れたら、前の接続先の控え（送れていない操作も）を捨てる', async () => {
  const R = await boot();
  const api = await import(pathToFileURL(path.join(__dirname, '../js/api.js')).href);
  const setup = await import(pathToFileURL(path.join(__dirname, '../js/views/setup.js')).href);
  R.w.localStorage.setItem('sk2_outbox', '[{"id":"x"}]');
  R.w.localStorage.setItem('sk2_file_logos', '{"x":"data:"}');
  api.clearConfig();
  for (const [id, v] of [['cfgEp', 'https://script.google.com/macros/s/OTHER/exec'], ['cfgKey', 'k2']]) {
    const el = R.w.document.createElement('input');
    el.id = id;
    el.value = v;
    R.w.document.body.appendChild(el);
  }
  assert.equal(setup.readSetup().changed, true);
  assert.equal(R.w.localStorage.getItem('sk2_outbox'), null);
  assert.equal(R.w.localStorage.getItem('sk2_file_logos'), null);
  R.stop();
});

test('確認を出している間に別の会社を開いたら、確認のあとでその会社に操作をかけない', async () => {
  const R = await boot();
  const server = (id) => R.T.api('getData', {}).companies.find((c) => c.id === id);
  const ui = (await import(pathToFileURL(path.join(__dirname, '../js/state.js')).href)).ui;
  const nameW = server(R.ids.w).name;
  /* 確認に答える前に、ほかの会社を開いた */
  R.w.confirm = () => { ui.openId = R.ids.w; return true; };
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.$('#sheet #renName').value = '新しい名前';
  R.click('#sheet [data-act="rename"]');
  await sleep(200);
  assert.equal(server(R.ids.w).name, nameW);
  assert.equal(R.mutates().length, 0);
  R.stop();
});

test('「取り消す」の待ち時間中に閉じても、次に開いたときに送り直す。サーバーで変わっていたら送らない', async () => {
  const R = await boot({ undo: 5000 });
  const server = (T, id) => T.api('getData', {}).companies.find((c) => c.id === id);
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="done"]');
  const ls = { sk2_outbox: R.w.localStorage.getItem('sk2_outbox'), sk2_cache: R.w.localStorage.getItem('sk2_cache') };
  assert.ok(ls.sk2_outbox);
  assert.doesNotMatch(ls.sk2_outbox, /"pw"/);                          // 控えにパスワードは入らない
  R.stop();                                                           // 送る前にアプリが閉じた
  assert.equal(server(R.T, R.ids.b).status, 'todo');
  const R2 = await boot({ T: R.T, ids: R.ids, ls });
  await until(() => server(R.T, R.ids.b).status === 'waiting');
  await until(() => !R2.w.localStorage.getItem('sk2_outbox'));
  R2.stop();

  /* 閉じている間にほかの端末で変わっていたら、控えは捨てて送らない */
  const R3 = await boot({ undo: 5000 });
  R3.click(`.row[data-id="${R3.ids.b}"]`);
  R3.click('#sheet [data-act="skip"]');
  const ls3 = { sk2_outbox: R3.w.localStorage.getItem('sk2_outbox'), sk2_cache: R3.w.localStorage.getItem('sk2_cache') };
  R3.stop();
  const cur = server(R3.T, R3.ids.b);
  R3.T.api('mutate', { id: R3.ids.b, op: 'setIndustry', args: { industry: '金融' }, updatedAt: cur.updatedAt });
  const R4 = await boot({ T: R3.T, ids: R3.ids, ls: ls3 });
  await sleep(300);
  assert.equal(server(R3.T, R3.ids.b).status, 'todo');
  assert.equal(R4.mutates().length, 0);
  assert.equal(R4.w.localStorage.getItem('sk2_outbox'), null);
  R4.stop();
});

test('「取り消す」の待ち中に別のアプリを見て戻っても、送らずに取り消せる', async () => {
  const R = await boot({ undo: 600 });
  try {
    R.click(`.row[data-id="${R.ids.b}"]`);
    R.click('#sheet [data-act="done"]');
    const setHidden = (v) => {
      Object.defineProperty(R.w.document, 'hidden', { value: v, configurable: true });
      R.w.document.dispatchEvent(new R.w.Event('visibilitychange'));
    };
    setHidden(true);
    await sleep(100);
    assert.equal(R.mutates().length, 0);
    setHidden(false);
    R.click('#toast button');
    assert.doesNotMatch(R.toast(), /取り消せませんでした/);
    await sleep(800);
    assert.equal(R.mutates().length, 0);
  } finally {
    R.stop();
  }
});

test('「取り消す」は、もう送ったあとなら取り消せないと伝える（画面を離れて送り切ったときなど）', async () => {
  const R = await boot({ undo: 600 });
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="done"]');
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  store.flush();
  await until(() => R.mutates().length === 1);
  R.click('#toast button');
  assert.match(R.toast(), /取り消せませんでした/);
  R.stop();
});

test('概要：マイページを開く（Chrome で開く設定つき）、書類フォルダ、ログインIDをコピー', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.a}"]`);
  const my = R.$$('#sheet a.big').find((a) => a.textContent === 'マイページ');
  assert.equal(my.getAttribute('href'), 'https://a.example');
  assert.ok(R.$$('#sheet a.big').some((a) => a.textContent === '書類フォルダ'));
  R.click('#sheet [data-act="copy-id"]');
  await until(() => R.clip.text === 'ida');
  Object.defineProperty(R.w.navigator, 'userAgent', { value: 'iPhone', configurable: true });
  const sw = R.$('#sheet #chromeSw');
  sw.checked = true;
  sw.dispatchEvent(new R.w.Event('change', { bubbles: true }));
  const mine = () => R.$$('#sheet a.big').find((a) => a.textContent === 'マイページ');
  assert.equal(mine().getAttribute('href'), 'googlechromes://a.example');
  assert.equal(mine().getAttribute('target'), null);           // Chrome へ渡すときは同じ画面のまま
  assert.equal(R.w.localStorage.getItem('sk2_chrome'), '1');
  /* もう Chrome のタブの中なら、ふつうの URL を新しいタブで開く（Chrome 行きの URL は自分宛てで何も起きない） */
  Object.defineProperty(R.w.navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CriOS/140.0 Mobile', configurable: true });
  sw.checked = false;
  sw.dispatchEvent(new R.w.Event('change', { bubbles: true }));
  R.$('#sheet #chromeSw').checked = true;
  R.$('#sheet #chromeSw').dispatchEvent(new R.w.Event('change', { bubbles: true }));
  assert.equal(mine().getAttribute('href'), 'https://a.example');
  assert.equal(mine().getAttribute('target'), '_blank');
  R.stop();
});

test('パスワード：押したときだけ取りに行き、控え帳へ入れる。画面・端末・一覧には残さない', async () => {
  const R = await boot();
  assert.equal(R.calls.some((c) => c.action === 'getPassword'), false);
  R.click(`.row[data-id="${R.ids.a}"]`);
  assert.match(R.$('#sheet').textContent, /••••••/);
  R.click('#sheet [data-act="copy-pw"]');
  await until(() => R.clip.text === 'secret-pw');
  assert.equal(R.calls.filter((c) => c.action === 'getPassword').length, 1);
  assert.equal(R.d.documentElement.outerHTML.includes('secret-pw'), false);
  for (let i = 0; i < R.w.localStorage.length; i++) {
    assert.equal(R.w.localStorage.getItem(R.w.localStorage.key(i)).includes('secret-pw'), false);
  }
  R.stop();
});

test('パスワード：伏せ字の欄から変える。保存したら欄を空にする', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  const pw = R.$('#sheet #coPw');
  assert.equal(pw.type, 'password');
  pw.value = 'new-pw';
  R.click('#sheet [data-act="set-pw"]');
  await until(() => R.$('#sheet #coPw').value === '');
  assert.equal(R.T.api('getPassword', { id: R.ids.b }).pw, 'new-pw');
  R.stop();
});

test('パスワード：保存できなかったときは、入れた文字を残す', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.net.fail = (b) => b.action === 'setPassword' && '鍵が違います。';
  R.$('#sheet #coPw').value = 'keep-me';
  R.click('#sheet [data-act="set-pw"]');
  await until(() => /鍵が違います/.test(R.toast()));
  assert.equal(R.$('#sheet #coPw').value, 'keep-me');
  R.stop();
});

test('「取り消す」を出している間は、うまくいった知らせで上書きしない（だめだった知らせは出す）', async () => {
  const R = await boot({ undo: 600 });
  R.click(`.row[data-id="${R.ids.w}"]`);
  R.click('#sheet [data-act="fail"]');
  assert.match(R.toast(), /取り消す/);
  /* うまくいった知らせを出す操作として、「Chrome で開く」を切り替える */
  const sw = R.$('#sheet #chromeSw');
  sw.checked = !sw.checked;
  sw.dispatchEvent(new R.w.Event('change', { bubbles: true }));
  assert.match(R.toast(), /取り消す/);
  R.click('#toast button');
  assert.match(R.toast(), /取り消しました/);
  R.stop();
});

test('本選考に引き継いだら、端末にだけ置いた画像のロゴも新しい行に写し、区分を端末に覚える', async () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  /* 端末の保存は、会社の id が決まってから（after）入れる */
  const ls = {};
  const R2 = await boot({ ls, after: (T, ids) => { ls.sk2_file_logos = JSON.stringify({ [ids.a]: PNG }); } });
  R2.click(`.row[data-id="${R2.ids.a}"]`);
  R2.click('#sheet .tabs [data-act="carry"]');
  await until(() => R2.$('#sg1.on'));
  const files = JSON.parse(R2.w.localStorage.getItem('sk2_file_logos'));
  const ids = Object.keys(files);
  assert.equal(ids.length, 2);
  assert.ok(ids.every((id) => files[id] === PNG));
  assert.equal(JSON.parse(R2.w.localStorage.getItem('sk2_ui')).term, '本選考');
  R2.stop();
});

test('本選考に引き継ぐ：タブの右端の小さなボタンから。概要のボタンの列には並べない。引き継いだら本選考に切り替えて新しい行を開く', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.a}"]`);
  assert.equal(R.$('#sheet .tab-pane [data-act="carry"]'), null);
  R.click('#sheet [data-act="tab"][data-v="route"]');
  assert.ok(R.$('#sheet .tabs [data-act="carry"]').classList.contains('carry'));   // タブを切り替えても見た目を保つ
  R.click('#sheet .tabs [data-act="carry"]');                    // どのタブを開いていても押せる
  await until(() => R.$('#sg1.on'));
  await until(() => /エー/.test((R.$('#sheet .card-head') || { textContent: '' }).textContent));
  assert.ok(R.rows().includes('エー'));
  assert.equal(R.$('#sheet .carry'), null);                       // 本選考の行には出さない
  R.click('#sg0');
  R.click(`.row[data-id="${R.ids.a}"]`);
  await until(() => R.$('#sheet .tabs .carry.done'));               // 引き継ぎ済みは押せない印だけ
  R.stop();
});

test('設定：開閉を覚える。業種（候補つき）・会社名の変更・別の選考を追加', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  const det = R.$('#sheet #setwrap');
  det.open = true;
  det.dispatchEvent(new R.w.Event('toggle'));
  assert.equal(R.w.localStorage.getItem('sk2_set_open'), '1');
  /* 業種はプルダウン。選んだらすぐ保存する */
  const pick = (v) => {
    const sel = R.$('#sheet #indSel');
    sel.value = v;
    sel.dispatchEvent(new R.w.Event('change', { bubbles: true }));
  };
  assert.equal(R.$('#sheet #indSel').tagName, 'SELECT');
  assert.ok(R.$$('#sheet #indSel option').length > 5);
  pick('商社');
  await until(() => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b).industry === '商社');
  /* 候補に無い名前は「自分で入力」から */
  assert.equal(R.$('#sheet #indOwn').style.display, 'none');
  pick('__own');
  assert.equal(R.$('#sheet #indOwn').style.display, 'block');
  R.$('#sheet #indVal').value = 'NTT系';
  R.click('#sheet [data-act="set-industry"]');
  await until(() => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b).industry === 'NTT系');
  await until(() => R.$('#sheet #indSel').value === 'NTT系');   // 自分で入れた名前も選ばれた形で出る
  pick('金融');
  R.$('#sheet #renName').value = '株式会社エー';
  R.click('#sheet [data-act="rename"]');
  assert.match(R.toast(), /すでに登録/);
  R.$('#sheet #renName').value = 'ビー銀行（新）';
  R.click('#sheet [data-act="rename"]');
  await until(() => R.T.api('getData', {}).companies.some((c) => c.name === 'ビー銀行（新）' && c.industry === '金融'));
  R.$('#sheet #splitName').value = 'ビー銀行（別コース）';
  R.click('#sheet [data-act="split"]');
  await until(() => R.T.api('getData', {}).companies.some((c) => c.name === 'ビー銀行（別コース）'));
  R.stop();
});

test('ロゴ探し：Wikidata に断られたら「見つからなかった」と保存せず、次に開いたときに探し直す', async () => {
  let cid;
  const asked = [];
  const R = await boot({
    after: (T) => { cid = T.api('addCompany', { name: '混雑商事' }).company.id; },   // ロゴもドメインも空
    web: (url) => { asked.push(url); return { ok: false, status: 429, json: async () => ({}) }; }
  });
  await until(() => asked.length > 0);
  await sleep(300);
  const c = R.T.api('getData', {}).companies.find((x) => x.id === cid);
  assert.equal(c.logo, '');                                   // none にしない
  assert.equal(asked.length, 1);                              // 断られたら、続けて問い合わせない
  R.stop();
});

test('ロゴ探し：Wikidata は公式ロゴを持つ項目を優先し、ロゴとサイトを1回でまとめて引く', async () => {
  const asked = [];
  const R = await boot({
    web: (url) => {
      asked.push(url);
      let body = {};
      if (/wbsearchentities/.test(url)) body = { search: [{ id: 'Q5061', label: '州' }, { id: 'Q1054787', label: 'NTT' }] };
      if (/wbgetentities/.test(url)) {
        body = { entities: {
          Q5061: { claims: { P856: [{ mainsnak: { datavalue: { value: 'http://www.nttprov.go.id' } } }] } },
          Q1054787: { claims: {
            P154: [{ mainsnak: { datavalue: { value: 'NTT 2025.svg' } } }],
            P856: [{ mainsnak: { datavalue: { value: 'https://group.ntt/en/' } } }] } }
        } };
      }
      return { ok: true, status: 200, json: async () => body };
    }
  });
  const L = await import(pathToFileURL(path.join(__dirname, '../js/logo.js')).href);
  const got = await L.wdLogoAndSite('NTT');
  assert.equal(got.logoUrl, 'https://commons.wikimedia.org/wiki/Special:FilePath/NTT%202025.svg?width=240');
  assert.equal(got.domain, 'group.ntt');                        // 州のサイトではなく、ロゴを持つ会社のサイト
  assert.ok(asked.some((u) => /wbgetentities&ids=Q5061\|Q1054787&/.test(u)));
  assert.equal(asked.some((u) => /wbgetclaims/.test(u)), false);
  assert.equal((await L.wdClaims('Q1054787', true)).domain, 'group.ntt');   // 追加の画面で選んだときも
  R.stop();
});

test('ロゴ：描き直しても、読み終わった画像は作り直さずに使い回す（記録タブを挟んでも。白飛びさせない）', async () => {
  let cid;
  const R = await boot({ after: (T) => {
    cid = T.api('addCompany', { name: 'ロゴ商事', dueAt: at(3) }).company.id;
    T.api('saveLogo', { id: cid, logo: 'https://logo.example/r.png', manual: true });
  } });
  const img = () => R.$(`#view .row[data-id="${cid}"] .logo img`);
  const first = img();
  assert.ok(first);
  /* jsdom は画像を読まないので、読み終わったことにする */
  Object.defineProperty(first, 'complete', { value: true });
  Object.defineProperty(first, 'naturalWidth', { value: 64 });
  R.click('#tb-pass');                                          // ロゴの無い記録タブを挟む
  assert.ok(R.$('.ptitle'));
  R.click('#tb-list');
  await until(() => img());
  assert.equal(img(), first);                                   // 同じ img がそのまま戻る
  assert.ok(img().parentNode.classList.contains('rdy'));
  R.stop();
});

test('ロゴ探し：社名のカッコ書きを外して探す。確かめられるアイコンが無ければ、地球儀ではなく頭文字にする', async () => {
  const R = await boot({ web: () => ({ ok: true, status: 200, json: async () => ({}) }) });
  const L = await import(pathToFileURL(path.join(__dirname, '../js/logo.js')).href);
  assert.equal(L.cleanName('三菱UFJ銀行（One to One Career）'), '三菱UFJ銀行');
  assert.equal(L.cleanName('三菱UFJ(システムデジタル)'), '三菱UFJ');
  assert.equal(L.cleanName('(株)エー商事'), 'エー商事');
  /* Wikidata に無く、サイトの favicon.ico も読めない。Google のアイコンは確かめられないので使わない */
  assert.equal(await L.resolveBest({ id: 'x', name: '無名商事', domain: 'mumei.example', url: '' }), 'none');
  /* 見つからなかった会社は、ドメインがあっても頭文字（代わりの絵を出さない） */
  assert.match(String(L.logo({ id: 'x', name: '無名商事', logo: 'none', domain: 'mumei.example' }, 28)), /class="logo mono"/);
  R.stop();
});

test('ロゴ探し：断られずに何も見つからなければ「見つからなかった」と保存する', async () => {
  let cid;
  const R = await boot({
    after: (T) => { cid = T.api('addCompany', { name: '写真商事' }).company.id; },
    web: (url) => ({ ok: true, status: 200, json: async () => (/ja\.wikipedia/.test(url)
      ? { query: { pages: { 1: { thumbnail: { source: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/HQ_building.jpg/200px-HQ_building.jpg' } } } } }
      : {}) })
  });
  await until(() => R.T.api('getData', {}).companies.find((x) => x.id === cid).logo === 'none', 5000);
  R.stop();
});

test('設定：ロゴを URL で指定するとシートにも保存し、手動の印を付ける', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.$('#sheet #logoUrl').value = 'https://logo.example/b.png';
  R.click('#sheet [data-act="logo-set"]');
  await until(() => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b).logoManual === true);
  assert.ok(R.$$('#sheet .card-head img').some((i) => i.getAttribute('src') === 'https://logo.example/b.png'));
  R.click('#sheet [data-act="close-detail"]');                 // 一覧は閉じたときに描き直す
  await until(() => R.$$(`.row[data-id="${R.ids.b}"] img`).some((i) => i.getAttribute('src') === 'https://logo.example/b.png'));
  R.stop();
});

test('設定：削除は1回の確認で、つまみを右端まで引いたときだけ行と予定を消す', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  let n = 0;
  R.w.confirm = () => { n++; return false; };
  R.click('#sheet [data-act="delete-company"]');
  assert.equal(n, 1);
  await sleep(300);
  assert.equal(R.$('.dlgwrap'), null);
  assert.ok(R.rows().includes('ビー銀行'));
  /* 押すだけで消えないよう、OK のボタンは置かず、つまみだけにする */
  R.$('#sheet [data-act="delete-company"]').click();
  assert.ok(R.$('.dlg .slide-knob'));
  assert.equal(R.$('.dlg .dlg-ok'), null);
  R.w.confirm = () => true;
  R.answer();
  await until(() => !R.rows().includes('ビー銀行'));
  assert.equal(R.T.api('getData', {}).companies.some((c) => c.id === R.ids.b), false);
  R.stop();
});

/* 「戻る」を呼んだ回数を数える。ブラウザは呼んだ回数だけ戻るが、jsdom は続けて呼ぶと1回分にまとめてしまい、
   戻った先を見ても戻りすぎに気付けない */
function countBacks(R) {
  const back = R.w.history.back.bind(R.w.history);
  const seen = { n: 0 };
  R.w.history.back = () => { seen.n++; back(); };
  seen.closed = async () => { await until(() => !R.$('#sheet .sheet')); await sleep(100); };   // 遅れて呼ぶ分まで待つ
  return seen;
}

test('スマホで会社を消しても、戻るのは1回だけ（アプリの前に見ていたページまで戻らない）', async () => {
  const R = await boot();
  const backs = countBacks(R);
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.w.confirm = () => true;
  R.click('#sheet [data-act="delete-company"]');
  await until(() => !R.rows().includes('ビー銀行'));
  await backs.closed();
  assert.equal(backs.n, 1);
  /* 次に開いたシートも、ふつうに開いて閉じられる */
  R.click(`.row[data-id="${R.ids.a}"]`);
  assert.ok(R.$('#sheet .card.detail'));
  R.click('#sheet [data-act="close-detail"]');
  await backs.closed();
  assert.equal(backs.n, 2);
  R.stop();
});

test('スマホのシートは、閉じるが続けて呼ばれても戻るのは1回だけ', async () => {
  const R = await boot();
  const backs = countBacks(R);
  const { closeSheet, closeThen } = await import(pathToFileURL(path.join(__dirname, '../js/ui/sheet.js')).href);
  const open = () => R.click(`.row[data-id="${R.ids.a}"]`);
  open();
  const x = R.$('#sheet [data-act="close-detail"]');
  x.click();
  x.click();
  await backs.closed();
  assert.equal(backs.n, 1);
  /* 閉じている途中に、閉じ終わってから次へ進む処理（検索の候補など）が来たとき。逆の順でも同じ */
  let after = 0;
  open();
  closeSheet();
  closeThen(() => { after++; });
  await until(() => after === 1);
  await backs.closed();
  assert.equal(backs.n, 2);
  open();
  closeThen(() => { after++; });
  closeSheet();
  await until(() => after === 2);
  await backs.closed();
  assert.equal(backs.n, 3);
  R.stop();
});

test('予定タブ：残り日数つきの一覧、追加（終日・連日・場所）、削除', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="tab"][data-v="events"]');
  const set = (id, v) => { R.$('#sheet #' + id).value = v; };
  set('evKind', 'インターン');
  set('evAtD', '2030-08-01'); set('evAtH', '10'); set('evAtM', '00');
  set('evEndD', '2030-08-03'); set('evEndH', '17'); set('evEndM', '00');
  R.$('#sheet #evDaily').checked = true;
  set('evPlace', '本社');
  R.click('#sheet [data-act="add-event"]');
  await until(() => R.$$('#sheet [data-act="delete-event"]').length === 1);
  assert.match(R.$('#sheet .tab-pane').textContent, /3日間 連日/);
  assert.equal(R.$('#sheet #evPlace').value, '');     // 追加できたら欄を空にする
  const allDay = R.$('#sheet #evAll');
  allDay.checked = true;
  allDay.dispatchEvent(new R.w.Event('change', { bubbles: true }));
  assert.ok(R.$('#sheet #evAtWrap').classList.contains('no-time'));
  R.click('#sheet [data-act="delete-event"]');
  await until(() => R.$$('#sheet [data-act="delete-event"]').length === 0);
  R.stop();
});

test('予定タブ：追加できたら、終日・自分で入力した種別・日付のボタンも最初の形に戻す', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="tab"][data-v="events"]');
  const kind = R.$('#sheet #evKind');
  kind.value = '__own';
  kind.dispatchEvent(new R.w.Event('change', { bubbles: true }));
  assert.equal(R.$('#sheet #evKindOwnWrap').style.display, 'block');
  R.$('#sheet #evKindOwn').value = 'リクルーター面談';
  const all = R.$('#sheet #evAll');
  all.checked = true;
  all.dispatchEvent(new R.w.Event('change', { bubbles: true }));
  R.$('#sheet #evAtD').value = '2030-08-01';
  R.click('#sheet [data-act="add-event"]');
  await until(() => R.$$('#sheet [data-act="delete-event"]').length === 1);
  assert.equal(R.$('#sheet #evKindOwnWrap').style.display, 'none');
  assert.notEqual(R.$('#sheet #evKind').value, '__own');
  assert.equal(R.$('#sheet #evAtWrap').classList.contains('no-time'), false);
  assert.equal(R.$('#sheet #evAtLab').textContent, '開始日時');
  R.stop();
});

test('一覧の日数は日本時間のカレンダーで数える。24時間以内でも明日なら TODAY にしない', async () => {
  const R = await boot();
  const f = await import(pathToFileURL(path.join(__dirname, '../js/format.js')).href);
  const now = f.instant('2026-10-15T20:00');                        // 夜8時に見た
  assert.equal(f.rem('2026-10-16T10:00', now).days, 1);             // 14時間後だが明日の朝 → 1
  assert.equal(f.rem('2026-10-16T10:00', now).d, 0);                // カウントダウン（残り時間）は 0日
  assert.equal(f.rem('2026-10-15T23:59', now).days, 0);             // 今日の夜 → TODAY
  assert.equal(f.rem('2026-10-17T00:30', f.instant('2026-10-15T00:10')).days, 2);
  assert.equal(f.rem('2026-10-15T23:59', f.instant('2026-10-15T00:00')).days, 0);
  R.stop();
});

test('結果の履歴：通過すると選考ルートのタブの「結果の履歴」に1件出て、記録タブに日数が出る', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.w}"]`);                              // 結果待ちの会社
  R.click('#sheet [data-act="pass"]');
  await until(() => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.w).history.length === 1);
  R.click('#sheet [data-act="tab"][data-v="route"]');
  assert.match(R.$('#sheet .tab-pane').textContent, /結果の履歴/);
  assert.equal(R.$$('#sheet .hist').length, 1);
  assert.match(R.$('#sheet .hist .ho').textContent, /通過（\d+日）/);
  R.click('#sheet [data-act="close-detail"]');
  await sleep(500);
  R.click('#tb-pass');
  assert.match(R.$('#view').textContent, /結果が出るまでの日数/);
  /* 会社ごとの一覧に出て、押すとその会社の詳細が開く */
  const row = R.$(`#view .spdco .coRow[data-id="${R.ids.w}"]`);
  assert.ok(row);
  assert.match(row.textContent, /1件/);
  assert.equal(row.querySelectorAll('.coIt').length, 1);
  assert.match(row.querySelector('.coIt').textContent, /通過/);
  R.click(`#view .spdco .coRow[data-id="${R.ids.w}"]`);
  await until(() => R.$('#sheet .tab-pane'));
  R.stop();
});

test('記録タブのボタンで、インターンと本選考の並びを入れ替えられる。見ている区分はそのまま', async () => {
  const R = await boot();
  const names = () => [R.$('#sg0 span').textContent, R.$('#sg1 span').textContent];
  assert.deepEqual(names(), ['インターン', '本選考']);
  R.click('#tb-pass');
  const before = R.$('#view .ptitle').textContent;
  R.click('#view [data-act="swap-terms"]');
  assert.deepEqual(names(), ['本選考', 'インターン']);
  assert.equal(R.$('#view .ptitle').textContent, before);
  assert.match(R.$('#view [data-act="swap-terms"]').textContent, /インターンを先に/);
  /* 入れ替えた方のボタンを押すと、その区分に切り替わる */
  R.click('#sg0');
  assert.match(R.$('#view .ptitle').textContent, /本選考/);
  R.click('#view [data-act="swap-terms"]');
  assert.deepEqual(names(), ['インターン', '本選考']);
  R.stop();
});

test('締切の分はリールで 0〜59 の好きな分にできる。範囲の外は保存しない', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  const set = (id, v) => { R.$('#sheet #' + id).value = v; };
  set('coDueD', '2030-09-01'); set('coDueH', '18'); set('coDueM', '75');
  R.click('#sheet [data-act="set-due"]');
  assert.match(R.toast(), /0〜59/);
  set('coDueM', '00');
  /* リールを開き、分の輪をキーボードで 15 まで回す（1目盛り1分） */
  R.click('#sheet #coDueWrap .dtf-btn');
  const wm = R.$('.reelmenu .wheel.wm');
  assert.ok(wm, 'リールが開かない');
  for (let i = 0; i < 15; i++) wm.dispatchEvent(new R.w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  await until(() => R.$('#sheet #coDueM').value === '15');
  R.click('.reelmenu .rdone');
  assert.match(R.$('#sheet #coDueWrap .dtf-tv').textContent, /18:15/);
  R.click('#sheet [data-act="set-due"]');
  await until(() => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b).dueAt === '2030-09-01T18:15');
  R.stop();
  /* 開き直すと、15 分のまま */
  const R2 = await boot({ T: R.T, ids: R.ids });
  R2.click(`.row[data-id="${R.ids.b}"]`);
  assert.equal(R2.$('#sheet #coDueM').value, '15');
  R2.stop();
});

test('予定タブ：種別は「自分で入力…」で好きな名前にでき、次から候補に出る', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="tab"][data-v="events"]');
  const set = (id, v) => { R.$('#sheet #' + id).value = v; };
  const sel = R.$('#sheet #evKind');
  sel.value = '__own';
  sel.dispatchEvent(new R.w.Event('change', { bubbles: true }));
  assert.equal(R.$('#sheet #evKindOwnWrap').style.display, 'block');
  set('evAtD', '2030-08-01'); set('evAtH', '10'); set('evAtM', '00');
  R.click('#sheet [data-act="add-event"]');
  assert.match(R.toast(), /種別の名前を入れてください/);             // 名前が空なら追加しない
  set('evKindOwn', 'リクルーター面談');
  R.click('#sheet [data-act="add-event"]');
  await until(() => R.$$('#sheet [data-act="delete-event"]').length === 1);
  assert.equal(R.T.api('getData', {}).events.find((e) => e.companyId === R.ids.b).kind, 'リクルーター面談');
  assert.ok(R.$$('#sheet #evKind option').some((o) => o.textContent === 'リクルーター面談'));
  R.stop();
});

test('ルートタブ：現在地・並べ替え・削除・候補から追加・名前を付けて追加', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="tab"][data-v="route"]');
  R.w.confirm = () => false;                                  // 今の段階を消すのは、確かめてやめる
  R.click('#sheet [data-act="route-rm"][data-v="0"]');
  assert.match(R.$('#sheet .card-head').textContent, /エントリー/);
  R.w.confirm = () => true;
  R.$('#sheet #newStage').value = 'リクルーター面談';
  R.click('#sheet [data-act="route-custom"]');
  assert.match(R.$('#sheet .railtxt').textContent, /リクルーター面談/);
  assert.ok(JSON.parse(R.w.localStorage.getItem('sk2_stages')).includes('リクルーター面談'));
  R.click('#sheet [data-act="route-cur"][data-v="2"]');
  assert.match(R.$('#sheet .card-head').textContent, /適性検査/);
  await until(() => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b).stage === '適性検査', 1500);
  R.stop();
});

test('ルートの行：⊖で削除・段階名で現在地・≡をつかんで並べ替え・左右のスワイプで削除', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.a}"]`);                      // ES にいるインターンの会社（前の初期のルート）
  R.click('#sheet [data-act="tab"][data-v="route"]');
  const rows = () => R.$$('#sheet .rrow[data-i]');
  assert.equal(rows().length, Domain.LEGACY_ROUTE.length);
  rows().forEach((r) => {
    assert.ok(r.querySelector('.rminus') && r.querySelector('.rname') && r.querySelector('.rgrip'));
  });
  assert.equal(R.$$('#sheet [data-act="route-up"], #sheet [data-act="route-down"]').length, 0);
  assert.ok(rows()[1].classList.contains('cur'));              // 現在地の行は色を変える
  const route = () => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.a).route;

  /* 行の位置を決めておく（jsdom は並べて描かないので） */
  const place = () => rows().forEach((r, i) => { r.getBoundingClientRect = () => ({ top: 100 + i * 96, height: 52, left: 0, width: 300 }); });
  const fire = (el, type, x, y) => {
    const e = new R.w.Event(type, { bubbles: true, cancelable: true });
    Object.assign(e, { pointerId: 1, clientX: x, clientY: y });
    el.dispatchEvent(e);
  };
  /* ≡ をつかんで、エントリー（1番目）を2つ下へ */
  place();
  const grip = rows()[0].querySelector('.rgrip');
  fire(grip, 'pointerdown', 280, 120);
  assert.ok(R.d.body.classList.contains('route-dragging'));    // 動かしている間は描き直さない
  fire(grip, 'pointermove', 280, 320);
  await sleep(20);                                              // 書くのは次の描画の前に1回だけ
  assert.match(rows()[0].style.transform, /200px/);
  assert.match(rows()[1].style.transform, /translate3d/);       // 行き先までの行は上へずれる
  fire(grip, 'pointerup', 280, 320);
  assert.equal(R.d.body.classList.contains('route-dragging'), false);
  await until(() => route()[2] === 'エントリー', 1500);
  assert.deepEqual(route().slice(0, 3), ['ES', '適性検査', 'エントリー']);

  /* GD の行を右へ払うと削除（今の段階ではないので確かめない） */
  place();
  const gd = rows().find((r) => r.querySelector('.rname').textContent === 'GD');
  fire(gd.querySelector('.rname'), 'pointerdown', 60, 400);
  fire(gd.querySelector('.rname'), 'pointermove', 220, 402);
  assert.ok(gd.classList.contains('swipe'));
  fire(gd.querySelector('.rname'), 'pointerup', 220, 402);
  await until(() => !route().includes('GD'), 1500);

  /* 縦に動かしただけでは消さない（スクロール） */
  place();
  const mt = rows().find((r) => r.querySelector('.rname').textContent === '面接');
  fire(mt.querySelector('.rname'), 'pointerdown', 60, 400);
  fire(mt.querySelector('.rname'), 'pointermove', 64, 520);
  fire(mt.querySelector('.rname'), 'pointerup', 64, 520);
  assert.equal(mt.classList.contains('swipe'), false);
  await sleep(500);
  assert.ok(route().includes('面接'));

  /* ≡ を下へ動かしても、詳細は閉じない（下へ引いて閉じる動きに使わない） */
  const g2 = rows()[0].querySelector('.rgrip');
  const touch = (type, y) => {
    const e = new R.w.Event(type, { bubbles: true, cancelable: true });
    e.touches = y == null ? [] : [{ clientX: 280, clientY: y }];
    g2.dispatchEvent(e);
  };
  touch('touchstart', 100); touch('touchmove', 110); touch('touchmove', 400); touch('touchend');
  await sleep(400);
  assert.ok(R.$('#sheet .card'));

  /* ⊖ でも削除できる */
  R.click(rows().find((r) => r.querySelector('.rname').textContent === '最終面接').querySelector('.rminus'));
  await until(() => !route().includes('最終面接'), 1500);
  R.stop();
});

test('ルートで最後の段階を現在地にすると参加決定になり、前に戻すと対応中に戻る', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.a}"]`);
  R.click('#sheet [data-act="tab"][data-v="route"]');
  const co = () => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.a);
  const last = R.$$('#sheet .rrow[data-i]').length - 1;
  R.click(`#sheet [data-act="route-cur"][data-v="${last}"]`);   // 内定（最後）
  assert.match(R.toast(), /参加決定にしました/);
  await until(() => co().status === 'joined', 1500);
  assert.equal(co().dueAt, '');
  R.click('#sheet [data-act="route-cur"][data-v="1"]');          // ES に戻す
  assert.match(R.toast(), /対応中に戻しました/);
  await until(() => co().status === 'todo', 1500);
  R.stop();
});

test('つなぐ印：ルートタブの段階の間で付け外しでき、つながった段階は1つの枠と帯になる。印の段階では「提出して〇〇へ」を出す', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.a}"]`);                     // ES にいる会社
  assert.ok(R.$('#sheet [data-act="done"]'));
  R.click('#sheet [data-act="tab"][data-v="route"]');
  const n = Domain.LEGACY_ROUTE.length;
  assert.equal(R.$$('#sheet [data-act="route-link"]').length, n - 1);
  assert.equal(R.$('#sheet [data-act="route-link"][data-v="1"]').textContent, 'つなぐ');
  assert.equal(R.$$('#sheet .rgate.linked').length, 0);
  R.click('#sheet [data-act="route-link"][data-v="1"]');      // ES と適性検査をつなぐ
  const link = R.$('#sheet [data-act="route-link"][data-v="1"]');
  assert.equal(link.getAttribute('aria-pressed'), 'true');
  assert.equal(link.textContent, '切る');
  /* つながった2つは1つの枠に入り、枠の上に見出しが付く。「切る」は枠の中の境目にある */
  const box = R.$('#sheet .rgate.linked');
  assert.deepEqual(Array.from(box.querySelectorAll('.rname')).map((b) => b.dataset.v), ['1', '2']);
  assert.ok(box.contains(link));
  assert.equal(box.previousElementSibling.textContent, 'ES＋適性検査（結果は1回）');
  assert.equal(R.$$('#sheet .rail u.lk').length, 1);
  R.click('#sheet [data-act="tab"][data-v="info"]');
  const adv = R.$('#sheet [data-act="advance"]');
  assert.equal(adv.textContent, '提出して適性検査へ');
  assert.equal(R.$('#sheet [data-act="done"]'), null);
  adv.click();
  await until(() => {
    const c = R.T.api('getData', {}).companies.find((x) => x.id === R.ids.a);
    return c.stage === '適性検査' && c.status === 'todo' && c.dueAt === '';
  });
  assert.deepEqual(R.T.api('getData', {}).companies.find((x) => x.id === R.ids.a).routeLinks, ['ES']);
  R.click('#sheet [data-act="tab"][data-v="route"]');
  R.click('#sheet [data-act="route-link"][data-v="1"]');      // 切る
  assert.equal(R.$$('#sheet .rgate.linked').length, 0);
  assert.equal(R.$('#sheet [data-act="route-link"][data-v="1"]').textContent, 'つなぐ');
  await until(() => R.T.api('getData', {}).companies.find((x) => x.id === R.ids.a).routeLinks.length === 0);
  R.stop();
});

test('今の段階も消せる。消す前に「〇〇を消して、現在地を△△にします」と確かめ、締切は残す', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.a}"]`);                     // ES にいて締切がある
  R.click('#sheet [data-act="tab"][data-v="route"]');
  let asked = '';
  R.w.confirm = (m) => { asked = m; return false; };
  R.click('#sheet [data-act="route-rm"][data-v="1"]');
  assert.equal(asked, 'ESを消して、現在地を適性検査にします。');
  assert.equal(R.mutates().length, 0);                        // やめたら何もしない
  R.w.confirm = () => true;
  R.click('#sheet [data-act="route-rm"][data-v="1"]');
  await until(() => R.T.api('getData', {}).companies.find((x) => x.id === R.ids.a).stage === '適性検査');
  const c = R.T.api('getData', {}).companies.find((x) => x.id === R.ids.a);
  assert.equal(c.route.includes('ES'), false);
  assert.ok(c.dueAt);
  asked = '';
  R.w.confirm = (m) => { asked = m; return true; };
  R.click('#sheet [data-act="route-rm"][data-v="0"]');        // 今の段階でなければ確かめない
  assert.equal(asked, '');
  R.stop();
});

test('追加フォームの段階は、その区分の初期のルートを先に並べ、ES を選んでおく', async () => {
  const R = await boot();
  R.click('[data-act="add"]');
  const opts = R.$$('#nS option').map((o) => o.value);
  assert.deepEqual(opts.slice(0, 4), ['ES', 'テスト', '面接', 'インターン']);
  assert.equal(R.$('#nS').value, 'ES');
  R.$('#nC').value = '新規社';
  R.click('[data-act="add-company"]');
  await until(() => R.T.api('getData', {}).companies.some((x) => x.name === '新規社'));
  const c = R.T.api('getData', {}).companies.find((x) => x.name === '新規社');
  assert.deepEqual([c.stage, c.route], ['ES', ['ES', 'テスト', '面接', 'インターン']]);
  R.stop();
});

test('スマホで詳細を開いている間は、後ろの見出しを数え直さない（手前の操作をカクつかせない）', async () => {
  const R = await boot();
  const cd = () => R.$('#heroCd').textContent;
  await until(() => /s/.test(cd()));
  const before = cd();
  await until(() => cd() !== before, 1500);                      // 閉じている間は1秒ごとに進む
  R.click(`.row[data-id="${R.ids.a}"]`);
  await sleep(100);
  const frozen = cd();
  await sleep(1300);
  assert.equal(cd(), frozen);
  R.click('#sheet [data-act="close-detail"]');
  await until(() => cd() !== frozen, 2500);                      // 閉じたら追いつく
  R.stop();
});

test('詳細を下へ引く：カードが指に付いてくる。後ろの一覧は動かさない。最初の一歩から中身のスクロールを止め、離したら戻す', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.a}"]`);
  await sleep(100);
  const card = R.$('#sheet .card');
  const fire = (type, y) => {
    const e = new R.w.Event(type, { bubbles: true, cancelable: true });
    e.touches = y == null ? [] : [{ clientX: 100, clientY: y }];
    card.querySelector('.tab-pane').dispatchEvent(e);
    return e;
  };
  assert.equal(R.$('#app').style.transform, '');
  fire('touchstart', 100);
  assert.equal(fire('touchmove', 103).defaultPrevented, true);   // まだ引き始める前でも、中身は跳ねさせない
  fire('touchmove', 160);
  await sleep(20);
  assert.match(card.style.transform, /translate3d\(0,\s*60px/);
  /* 引いている途中で2本目の指が触れても、見張りは外れない（外れると途中で固まる） */
  const two = new R.w.Event('touchstart', { bubbles: true, cancelable: true });
  two.touches = [{ clientX: 100, clientY: 160 }, { clientX: 200, clientY: 300 }];
  card.querySelector('.tab-pane').dispatchEvent(two);
  fire('touchmove', 180);
  await sleep(20);
  assert.match(card.style.transform, /translate3d\(0,\s*80px/);
  assert.equal(R.$('#app').style.transform, '');                  // 後ろの一覧は縮めない（重くてカクつくため）
  assert.equal(R.d.body.style.getPropertyValue('--bgs'), '');
  await sleep(200);                                              // ゆっくり引いて離す（速く払うと閉じる）
  fire('touchend');
  await sleep(400);
  assert.ok(R.$('#sheet .card'));                                // 少しだけなら閉じずに戻る

  /* 中を下までスクロールしてある状態から引いても、閉じず、中身のスクロールも止めない（ブラウザに任せる） */
  const pane = card.querySelector('.tab-pane');
  Object.defineProperty(pane, 'scrollTop', { value: 50, configurable: true });
  fire('touchstart', 100);
  assert.equal(fire('touchmove', 103).defaultPrevented, false);
  fire('touchmove', 300);
  await sleep(20);
  assert.equal(card.style.transform, '');
  fire('touchend');
  /* 上まで戻したら、指を離してもう一度引くと閉じる動きになる */
  Object.defineProperty(pane, 'scrollTop', { value: 0, configurable: true });
  fire('touchstart', 100);
  fire('touchmove', 160);
  await sleep(20);
  assert.match(card.style.transform, /translate3d\(0,\s*60px/);
  await sleep(200);                                              // ゆっくり離す（速いと閉じて、閉じる処理が次のテストに漏れる）
  fire('touchend');
  await sleep(400);
  assert.ok(R.$('#sheet .card'));
  R.stop();
});

test('追加画面：キーボードが出ている間は下へスワイプしても閉じない。会社名の候補はシートの上の層に出て、候補の上でスワイプしても閉じない', async () => {
  const web = (url) => ({ ok: true, json: async () => (url.includes('wbsearchentities')
    ? { search: [{ id: 'Q1', label: '三菱商事', description: '日本の総合商社' }, { id: 'Q2', label: '三菱電機', description: '' }] }
    : {}) });
  const R = await boot({ web });
  R.click('[data-act="add"]');
  await sleep(100);
  /* 高さは CSS で決める（キーボードが出たら縮めるため、直書きしない） */
  assert.equal(R.$('#addCard').getAttribute('style'), null);
  const swipe = (el) => {
    const fire = (type, y) => {
      const e = new R.w.Event(type, { bubbles: true, cancelable: true });
      e.touches = y == null ? [] : [{ clientX: 100, clientY: y }];
      el.dispatchEvent(e);
    };
    fire('touchstart', 100); fire('touchmove', 120); fire('touchmove', 400); fire('touchend');
  };
  R.d.body.classList.add('kb-open');
  swipe(R.$('#nC'));
  await sleep(400);
  assert.ok(R.$('#addCard'), 'キーボードが出ている間に閉じた');
  R.d.body.classList.remove('kb-open');
  const nc = R.$('#nC');
  nc.value = '三菱';
  nc.dispatchEvent(new R.w.Event('input', { bubbles: true }));
  await until(() => R.$('#nCSug'), 2000);
  const sug = R.$('#nCSug');
  /* 一覧はシートの外（body 直下）に置き、4段目の層に出す */
  assert.equal(sug.parentNode, R.d.body);
  assert.ok(sug.classList.contains('gmenu'));
  assert.equal(sug.getAttribute('role'), 'listbox');
  assert.equal(nc.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(R.$$('#nCSug .sugopt .sl').map((x) => x.textContent), ['三菱商事', '三菱電機']);
  swipe(sug);
  await sleep(400);
  assert.ok(R.$('#addCard'), '候補の上でスワイプしたら閉じた');
  R.click('#nCSug .sugopt');
  assert.equal(nc.value, '三菱商事');
  await until(() => !R.$('#nCSug'));
  assert.equal(nc.getAttribute('aria-expanded'), 'false');
  /* どちらでもなければ、今までどおり閉じる */
  swipe(nc);
  await until(() => !R.$('#addCard'), 1500);
  R.stop();
});

// ============================================================
// 追加と検索
// ============================================================

test('追加：URL・ID・ドメイン・段階・締切を入れられる。同じ区分の重複は弾く', async () => {
  const R = await boot();
  R.click('[data-act="add"]');
  R.$('#nC').value = 'ビー銀行';
  R.click('[data-act="add-company"]');
  assert.match(R.toast(), /すでに登録/);
  R.$('#nC').value = 'ジェイ工業';
  R.$('#nU').value = 'https://j.example';
  R.$('#nD').value = 'j.example';
  R.$('#nS').value = 'GD';
  R.$('#nDueD').value = '2030-02-01';
  R.click('[data-act="add-company"]');
  await until(() => R.rows().includes('ジェイ工業'));
  const c = R.T.api('getData', {}).companies.find((x) => x.name === 'ジェイ工業');
  assert.deepEqual([c.url, c.domain, c.stage, c.dueAt], ['https://j.example', 'j.example', 'GD', '2030-02-01T23:59']);
  R.stop();
});

test('検索：両方の区分から探し、Enter で先頭を開く。Ctrl+K で開く', async () => {
  const R = await boot();
  R.d.dispatchEvent(new R.w.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  const q = R.$('#q');
  assert.ok(q);
  q.value = 'エイチ';
  q.dispatchEvent(new R.w.Event('input', { bubbles: true }));
  assert.equal(R.$$('#qres button').length, 1);
  q.dispatchEvent(new R.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => R.$('#sg1.on') && R.$('#sheet .card.detail'), 2000);
  assert.match(R.$('#sheet .card-head').textContent, /エイチ本選考/);
  R.stop();
});

// ============================================================
// 記録タブ
// ============================================================

test('記録タブ：社数・通過数・段階別・結果待ち・業界別・内訳を出す', async () => {
  const R = await boot();
  R.click('#tb-pass');
  const text = R.$('#view').textContent;
  assert.match(text, /エントリー社数/);
  assert.match(text, /段階別の通過率/);
  assert.match(text, /結果待ち/);
  assert.match(text, /業界別の進み方/);
  assert.match(text, /進行中の内訳/);
  assert.match(text, /社が面接で終了/);
  R.stop();
});

// ============================================================
// ロゴ・端末の保存
// ============================================================

test('ロゴの表示に失敗したら次の候補へ。同じ URL は繰り返さない', async () => {
  const R = await boot({ after: (T) => T.api('addCompany', { name: 'ロゴ社', domain: 'logo.example' }) });
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  const logo = await import(pathToFileURL(path.join(__dirname, '../js/logo.js')).href);
  const id = R.T.api('getData', {}).companies.find((c) => c.name === 'ロゴ社').id;
  store.setLogoLocal(id, '', false);
  const img = () => R.$(`.row[data-id="${id}"] .logo img`);
  R.click('.chiprow [data-v="all"]');
  const first = img().getAttribute('src');
  assert.match(first, /duckduckgo/);
  logo.logoFailed(img());
  const second = img().getAttribute('src');
  assert.notEqual(second, first);
  assert.match(second, /google\.com\/s2/);
  logo.logoFailed(img());
  assert.ok(R.$(`.row[data-id="${id}"] .logo.mono`));
  R.stop();
});

test('旧版の画面で手で入れたロゴを、初めて開いたときに一度だけ写す。旧版の保存は消さない', async () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  const legacy = JSON.stringify({ '株式会社エー': PNG, 'エイチ本選考': 'https://logo.example/h.png', '無い社': PNG });
  const R = await boot({ ls: { sk_manual_logos: legacy } });
  /* 画像ファイルは端末にだけ写し、手動の扱いにする（自動のロゴ探しで上書きしない） */
  const img = R.$(`.row[data-id="${R.ids.a}"] .logo img`);
  assert.equal(img.getAttribute('src'), PNG);
  assert.equal(JSON.parse(R.w.localStorage.getItem('sk2_file_logos'))[R.ids.a], PNG);
  /* URL はシートにも手動として保存する */
  await until(() => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.h).logoManual === true);
  assert.equal(R.T.api('getData', {}).companies.find((c) => c.id === R.ids.h).logo, 'https://logo.example/h.png');
  /* 画像ファイルはシートには送らない */
  assert.equal(R.calls.some((c) => JSON.stringify(c).includes('base64')), false);
  assert.equal(R.w.localStorage.getItem('sk_manual_logos'), legacy);
  assert.equal(R.w.localStorage.getItem('sk2_legacy_logos_done'), '1');
  const saved = {};
  for (let i = 0; i < R.w.localStorage.length; i++) saved[R.w.localStorage.key(i)] = R.w.localStorage.getItem(R.w.localStorage.key(i));
  R.stop();

  /* 2回目に開いたときは写さない（新版で変えたロゴを、旧版の値で戻さない） */
  const changed = Object.assign({}, saved, { sk2_file_logos: '{}', sk_manual_logos: JSON.stringify({ 'ビー銀行': PNG }) });
  delete changed.sk2_cache;
  const R2 = await boot({ ls: changed });
  assert.notEqual(R2.$(`.row[data-id="${R2.ids.b}"] .logo img`) && R2.$(`.row[data-id="${R2.ids.b}"] .logo img`).getAttribute('src'), PNG);
  assert.equal(R2.w.localStorage.getItem('sk2_file_logos'), '{}');
  R2.stop();
});

test('シートを移し直して id が変わったら、旧版の手動ロゴを新しい id で写し直す', async () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  /* 前の移行のときの id で写してあった */
  const R = await boot({ ls: {
    sk_manual_logos: JSON.stringify({ '株式会社エー': PNG }),
    sk2_legacy_logos_done: '1',
    sk2_file_logos: JSON.stringify({ c_old_id: PNG })
  } });
  const files = JSON.parse(R.w.localStorage.getItem('sk2_file_logos'));
  assert.deepEqual(Object.keys(files), [R.ids.a]);
  assert.equal(R.$(`.row[data-id="${R.ids.a}"] .logo img`).getAttribute('src'), PNG);
  R.stop();
});

test('写し済みで、写した画像が無い（旧版に手動ロゴが無かった）ときは、写し直さない', async () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  /* 旧版の値があとから変わっていても、写し直さない（新版で入れ直したものを戻さない） */
  const R = await boot({ ls: { sk_manual_logos: JSON.stringify({ 'ビー銀行': PNG }), sk2_legacy_logos_done: '1' } });
  assert.equal(R.w.localStorage.getItem('sk2_file_logos'), null);
  R.stop();
});

test('旧版の手動ロゴが無ければ、何もせずに済んだ印だけ付ける', async () => {
  const R = await boot();
  assert.equal(R.w.localStorage.getItem('sk2_legacy_logos_done'), '1');
  assert.equal(R.w.localStorage.getItem('sk2_file_logos'), null);
  R.stop();
});

test('ロゴ探しに、採用管理システムのドメインは使わない', async () => {
  const logo = await import(pathToFileURL(path.join(__dirname, '../js/logo.js')).href);
  assert.deepEqual(logo.logoDomains({ url: 'https://axol.jp/zw/s/x/mypage', domain: '' }), []);
  assert.deepEqual(logo.logoDomains({ url: 'https://job.mynavi.jp/x', domain: 'sample.co.jp' }), ['sample.co.jp']);
  assert.deepEqual(logo.logoDomains({ url: '', domain: 'recruit.example.co.jp' }), ['recruit.example.co.jp', 'example.co.jp']);
});

test('新版の保存は sk2_ だけを使い、旧版の保存分には触らない', async () => {
  const R = await boot({ ls: { sk_cache: 'legacy', sk_ep: 'legacy-ep' } });
  R.click('#sg1');
  assert.equal(R.w.localStorage.getItem('sk_cache'), 'legacy');
  assert.equal(R.w.localStorage.getItem('sk_ep'), 'legacy-ep');
  for (let i = 0; i < R.w.localStorage.length; i++) {
    const k = R.w.localStorage.key(i);
    assert.ok(k.startsWith('sk2_') || k === 'sk_cache' || k === 'sk_ep', k);
  }
  R.stop();
});

test('動きは開いたとき・切り替えたときだけ。保存後の描き直しや裏の再取得では流れ直さない（スマホ）', async () => {
  const R = await boot();
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  R.click(`.row[data-id="${R.ids.b}"]`);
  const head = () => R.$('#sheet .card-head');
  const pane = () => R.$('#sheet .tab-pane');
  assert.equal(head().style.animation, '');           // 開いたときは動く
  R.$('#sheet #coDueD').value = '2030-04-01';
  R.click('#sheet [data-act="set-due"]');
  assert.equal(head().style.animation, 'none');       // 保存で描き直しても動かない
  assert.equal(pane().style.animation, 'none');
  assert.equal(R.$('#view').classList.contains('enter'), false);
  await until(() => R.T.api('getData', {}).companies.find((c) => c.id === R.ids.b).dueAt === '2030-04-01T12:00');
  await store.refresh();                               // 裏で最新を取っても動かない
  assert.equal(head().style.animation, 'none');
  assert.equal(R.$('#view').classList.contains('enter'), false);
  R.click('#sheet [data-act="tab"][data-v="route"]');  // タブを切り替えたときは動く
  assert.equal(pane().style.animation, '');
  R.stop();
});

test('動きは開いたとき・切り替えたときだけ（PC）。区分を切り替えた直後の保存でも流れ直さない', async () => {
  const R = await boot({ width: 1280 });
  R.click(`.row[data-id="${R.ids.a}"]`);
  assert.equal(R.$('#side .card-head').style.animation, '');
  R.click('#sg1');
  assert.ok(R.$('#view').classList.contains('enter'));  // 区分の切り替えは動く
  R.click('#sg0');
  R.click(`.row[data-id="${R.ids.b}"]`);               // 別の会社を開いたら動く
  assert.equal(R.$('#side .card-head').style.animation, '');
  R.click('#side [data-act="done"]');
  assert.equal(R.$('#side .card-head').style.animation, 'none');
  assert.equal(R.$('#view').classList.contains('enter'), false);
  R.click(`.row[data-id="${R.ids.b}"]`);               // 右に出ている会社をもう一度押しても、中身は同じなので動かさない
  assert.equal(R.$('#side .card-head').style.animation, 'none');
  R.click('#side [data-act="close-detail"]');          // 閉じても一覧は流れ直さない
  assert.equal(R.$('#view').classList.contains('enter'), false);
  R.click(`.row[data-id="${R.ids.b}"]`);               // 閉じてから開き直したときは動く
  assert.equal(R.$('#side .card-head').style.animation, '');
  R.stop();
});

test('どの画面を通っても、スクリプトのエラーを出さない', async () => {
  const R = await boot({ width: 1280 });
  R.click(`.row[data-id="${R.ids.a}"]`);
  for (const t of ['events', 'route', 'info']) R.click(`#side [data-act="tab"][data-v="${t}"]`);
  R.click('#tb-pass');
  R.click('#tb-list');
  R.click('#sg1');
  assert.deepEqual(R.errors.filter((e) => !/Not implemented/.test(e)), []);
  R.stop();
});

test('ページに読み込みの制限（CSP）があり、ページの中に直接書いたスクリプトが無い', () => {
  const src = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const m = src.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  assert.ok(m, 'CSP の meta がない');
  const csp = m[1];
  assert.match(csp, /script-src 'self';/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe/);
  assert.match(csp, /connect-src 'self' https:\/\/script\.google\.com /);
  assert.doesNotMatch(csp, /connect-src[^;]*https: /, '送り先を広げると鍵をよそへ送れてしまう');
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'none'/);
  /* meta より前のスクリプトには制限が効かないので、meta はスクリプトより前に置く */
  assert.ok(src.indexOf('Content-Security-Policy') < src.indexOf('<script'));
  for (const s of src.match(/<script[^>]*>[\s\S]*?<\/script>/g)) {
    assert.match(s, /^<script[^>]*src="[^"]+"[^>]*><\/script>$/, 'スクリプトはファイルにする：' + s.slice(0, 40));
  }
  assert.doesNotMatch(src, / on[a-z]+="/, 'onclick などは CSP で止まる');
});

test('接続設定を開き直しても、保存した鍵を画面に書き戻さない。鍵を空のまま保存すれば今の鍵を使う', async () => {
  const T = mk({ API_KEY: 'saved-key' });
  T.api('addCompany', { name: 'A社', stage: 'ES' }, 'saved-key');
  const R = await boot({ key: 'saved-key', T });
  R.click('#tb-pass');
  R.click('[data-act="setup-open"]');
  assert.equal(R.$('#cfgKey').value, '');
  assert.doesNotMatch(R.w.document.body.innerHTML, /saved-key/);
  assert.match(R.$('#cfgKey').getAttribute('placeholder'), /保存済み/);
  R.click('[data-act="setup"]');
  assert.equal(R.w.localStorage.getItem('sk2_key'), 'saved-key');
  await until(() => R.$('.ptitle'));
  /* 接続先を変えるときは、鍵を入れ直してもらう */
  R.click('[data-act="setup-open"]');
  R.$('#cfgEp').value = EP2;
  R.click('[data-act="setup"]');
  assert.match(R.$('.setupErr').textContent, /鍵を入れて/);
  assert.equal(R.w.localStorage.getItem('sk2_ep'), EP);
  R.stop();
});

test('保存領域の接続先がよその URL に書き換えられていたら、鍵を送らない', async () => {
  const sent = [];
  const R = await boot({ ls: { sk2_ep: 'https://evil.example/exec' }, web: (u) => { sent.push(u); return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) }; } });
  await sleep(50);
  assert.deepEqual(sent.filter((u) => u.startsWith('https://evil.example')), []);
  assert.equal(R.calls.length, 0);
  R.stop();
});

test('shift のページ：読み込みの制限があり、スクリプトはファイルだけ。画面に入れる値はエスケープし、送り先を確かめる', () => {
  const page = fs.readFileSync(path.join(__dirname, '../../shift/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../../shift/app.js'), 'utf8');
  const m = page.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  assert.ok(m);
  assert.match(m[1], /script-src 'self';/);
  assert.match(m[1], /connect-src https:\/\/script\.google\.com /);
  assert.ok(page.indexOf('Content-Security-Policy') < page.indexOf('<script'));
  for (const sc of page.match(/<script[^>]*>[\s\S]*?<\/script>/g)) assert.match(sc, /^<script src="[^"]+"><\/script>$/);
  assert.match(page, /<input type="password" id="sToken"/);
  assert.ok(js.includes('if (!validUrl(url)) throw'));
  /* サーバーから来る値（警告・日付・時刻・エラー文）は esc を通す */
  for (const v of ['esc(w)', 'esc(x.start)', 'esc(x.date)', 'esc(e.message)', 'esc(p.start)']) assert.ok(js.includes(v), v);
  for (const raw of ['${w}', '${e.message}', '${x.start}']) assert.ok(!js.includes(raw), raw);
});

test('スマホで詳細を見るだけで閉じたら、一覧を作り直さない。開いている間に変わったときだけ作り直す', async () => {
  const R = await boot();
  const first = R.$('#view .row');
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="close-detail"]');
  await sleep(50);
  assert.equal(R.$('#view .row'), first, '見るだけなら同じ要素のまま');
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="done"]');
  R.click('#sheet [data-act="close-detail"]');
  await until(() => R.$('#view .row') !== first);              // 変えたあとは作り直す
  R.stop();
});

test('見出しの秒読みは、要素を作り直さずに数字だけ書き換える', async () => {
  const R = await boot();
  const sec = () => R.$('#heroCd b[data-u="s"]');
  const el = sec();
  assert.ok(el);
  const t0 = el.textContent;
  await until(() => sec().textContent !== t0, 2500);
  assert.equal(sec(), el);
  R.stop();
});

test('絞り込みを続けて押すと、入場の動きの印を filt-in と filt-in-b で交互に付け替える（流し直すため）', async () => {
  const R = await boot();
  const lanes = () => R.$('.lanes');
  R.click('.chiprow [data-v="todo"]');
  const a = lanes().classList.contains('filt-in') ? 'filt-in' : 'filt-in-b';
  R.click('.chiprow [data-v="all"]');
  const b = lanes().classList.contains('filt-in') ? 'filt-in' : 'filt-in-b';
  assert.notEqual(a, b);
  assert.ok(R.$$('.lanes .row').slice(0, 10).every((r) => !r.hasAttribute('data-still')));
  R.stop();
});

test('終了・見送りを開け閉めしても、上に並ぶ欄のタイルは動かさない（入場の動きを流すのは絞り込みを切り替えたときだけ）', async () => {
  const R = await boot();
  const moving = () => ['filt-in', 'filt-in-b'].some((k) => R.$('.lanes').classList.contains(k));
  assert.equal(moving(), false);
  R.click('[data-act="toggle-lane"][data-v="end"]');
  assert.ok(R.$('.lane[data-lane="end"] > .rows').classList.contains('acc-in'));
  assert.equal(moving(), false);
  R.click('[data-act="toggle-lane"][data-v="end"]');
  assert.equal(R.$('.lane[data-lane="end"] > .rows'), null);
  assert.equal(moving(), false);
  R.click('.chiprow [data-v="todo"]');
  assert.equal(moving(), true);
  R.stop();
});

test('終了を開け閉めすると、下の見送りの見出しは飛ばずに、前に見えていた所からすべる。絞り込みの切り替えでは動かさない', async () => {
  const R = await boot();
  const end = R.$('.lane[data-lane="end"]');
  /* 試しのデータには見送りが無いので、同じ形の欄を下に置く */
  const skip = end.cloneNode(false);
  skip.dataset.lane = 'skip';
  end.after(skip);
  /* 行が入っているあいだは、見送りが 87px 下にある */
  skip.getBoundingClientRect = () => ({ top: end.querySelector('.rows') ? 740 : 653 });
  const slides = (el) => ['acc-slide', 'acc-slide-b'].filter((k) => el.classList.contains(k));
  R.click('[data-act="toggle-lane"][data-v="end"]');
  assert.equal(skip.style.getPropertyValue('--acc-dy'), '-87.0px');
  const first = slides(skip);
  assert.equal(first.length, 1);
  assert.equal(slides(end).length, 0, '動いていない欄には付けない');
  R.click('[data-act="toggle-lane"][data-v="end"]');
  assert.equal(skip.style.getPropertyValue('--acc-dy'), '87.0px');
  assert.notDeepEqual(slides(skip), first, '続けて押しても、初めから流れる');
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(slides(skip).length, 0);
  assert.equal(skip.style.getPropertyValue('--acc-dy'), '');
  R.click('.chiprow [data-v="end"]');
  assert.equal(slides(skip).length, 0);
  R.stop();
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'views', 'list', 'filter.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'app.css'), 'utf8');
  assert.equal(+/ACC_SLIDE_MS = (\d+)/.exec(src)[1], +/accSlide \.(\d+)s/.exec(css)[1] * 10);
});

test('起動の幕は、ガラスの用意を待ってから外す。用意が終わらなくても0.5秒で外し、止めたあとは動かさない', async () => {
  const R = await boot();
  /* jsdom ではガラスが描けないと分かった時点で、すぐ外す */
  await until(() => !R.$('#splash') || R.$('#splash').classList.contains('gone'), 400);
  await until(() => !R.$('#splash'), 1500);
  assert.equal(R.$('#splash'), null);
  R.stop();
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'app', 'splash.js'), 'utf8');
  assert.match(src, /SPLASH_WAIT_MS = 500;/);
  /* 一覧を描く前に待った分も、0.5秒の中に数える */
  assert.match(src, /setTimeout\(off, glass \? Math\.max\(0, SPLASH_WAIT_MS - waited\) : 0\)/);
  /* 薄くなりきる前に外さない：長さは css と同じで、数え始めるのは次のコマから */
  const fade = +/FADE_MS = (\d+);/.exec(src)[1];
  const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'app.css'), 'utf8');
  assert.equal(+/#splash\{[^}]*transition:opacity ([\d.]+)s/.exec(css)[1] * 1000, fade);
  assert.match(src, /nextRaf\(\(\) => \{ if \(timer === wait\) timer = setTimeout\([^\n]+, FADE_MS\); \}\)/);
});

test('起動：ガラスの用意を先に始め、少しだけ待ってから一覧を1回だけ描く。ほかの部品は、幕が外れ始めてから読む', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'app', 'startup.js'), 'utf8');
  assert.match(src, /export async function boot\(\) \{\r?\n[^\n]*\r?\n  loadGlass\(\);/);
  assert.equal(src.split(/await glassFirst\(\);\r?\n\s+hideSplash\(true\);\r?\n\s+renderAll\(true\);/).length - 1, 2);
  assert.match(src, /glass\.finally\(\(\) => afterPaint\(\(\) => \{\r?\n\s+Promise\.all\(\[detail,/);
  /* 用意が終わらない端末でも、一覧を待たせるのは 0.15 秒まで */
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'js', 'app', 'splash.js'), 'utf8'), /LIST_WAIT_MS = 150;/);
});

test('終了の欄は薄くなってから閉じる。閉じかけで開き直したら、同じ行のまま開いて消えない', async () => {
  const R = await boot();
  const rows = () => R.$$('.lane[data-lane="end"] > .rows');
  const push = () => R.click('[data-act="toggle-lane"][data-v="end"]');
  push();
  const box = rows()[0];
  /* 動きを出せるブラウザと同じ道を通す */
  box.animate = () => {};
  push();
  assert.equal(rows()[0], box);
  assert.ok(box.classList.contains('acc-out'));
  assert.equal(R.$('[data-act="toggle-lane"][data-v="end"]').getAttribute('aria-expanded'), 'false');
  push();
  assert.equal(rows().length, 1);
  assert.equal(box.classList.contains('acc-out'), false);
  await new Promise((r) => setTimeout(r, 260));
  assert.equal(rows().length, 1);
  push();
  await until(() => rows().length === 0, 1000);
  assert.equal(rows().length, 0);
  R.stop();
});

test('選んである「すべて」をもう一度押しても、入場の動きを流し直さない', async () => {
  const R = await boot();
  const moving = () => ['filt-in', 'filt-in-b'].some((k) => R.$('.lanes').classList.contains(k));
  const row = R.$('#view .row');
  R.click('.chiprow [data-v="all"]');
  assert.equal(moving(), false);
  assert.equal(R.$('#view .row'), row);
  R.stop();
});

test('検索から同じ区分の会社を開いても、後ろの一覧は出し直さない。区分が変わるときだけ切り替えの動きを見せる', async () => {
  const R = await boot({ width: 1280 });
  await until(() => !R.$('#view').classList.contains('enter'), 2500);
  const { ui } = await import(pathToFileURL(path.join(__dirname, '../js/state.js')).href);
  const D = R.w.Domain || globalThis.Domain;
  const all = R.T.api('getData', {}).companies.filter((c) => c.kind !== 'mgmt');
  const same = all.find((c) => D.termOf(c.term) === ui.term), other = all.find((c) => D.termOf(c.term) !== ui.term);
  const pick = async (id) => {
    R.click('#tabbar [data-act="search"]');
    await until(() => R.$('.spotbox input'));
    const b = R.document ? R.document.createElement('button') : document.createElement('button');
    b.dataset.act = 'pick'; b.dataset.id = id;
    R.$('.spotbox').appendChild(b);
    b.click();
    await until(() => ui.openId === id && R.$('#side .card') && R.$('#side .card').dataset.id === id);
  };
  const row = R.$('#view .row');
  await pick(same.id);
  assert.equal(R.$('#view').classList.contains('enter'), false);
  assert.equal(R.$('#view .row'), row);
  if (other) {
    await pick(other.id);
    assert.equal(R.$('#view').classList.contains('enter'), true);
  }
  R.stop();
});

test('広い画面で、右に出ている会社をもう一度押しても詳細を組み立て直さない。ほかのタブなら概要へ戻す', async () => {
  const R = await boot({ width: 1280 });
  const id = R.$('#view .row').dataset.id;
  R.click('#view .row');
  await until(() => R.$('#side .card') && R.$('#side .card').dataset.id === id);
  const head = R.$('#side .card-head'), pane = R.$('#side .tab-pane');
  const first = pane.firstElementChild;
  R.click('#view .row');
  assert.equal(R.$('#side .card-head'), head);
  assert.equal(R.$('#side .tab-pane').firstElementChild, first);
  R.click('#side .tabs [data-v="route"]');
  R.click('#view .row');
  assert.equal(R.$('#side .card-head'), head);
  assert.ok(R.$('#side .tabs [data-v="info"]').classList.contains('on'));
  R.stop();
});

test('面接の予定を足すとき、締切が別の日時なら聞いてから変える。つながったら締切と予定の両方に書く', async () => {
  let ids = {};
  const R = await boot({ after: (T) => {
    ids.m = T.api('addCompany', { name: '面接中', stage: '面接', dueAt: '2030-05-01T10:00', route: Domain.LEGACY_ROUTE }).company.id;
    /* つなぐ仕組みより前に入れた締切（つないだ予定が無い）として試すので、追加でできた予定の行を外す */
    T.sheet('events').d.splice(1);
  } });
  const asked = [];
  R.w.confirm = (m) => { asked.push(m); return true; };
  R.click(`.row[data-id="${ids.m}"]`);
  assert.match(R.$('#sheet .tab-pane').textContent, /予定タブにも同じ日時の予定を作ります/);
  R.click('#sheet [data-act="tab"][data-v="events"]');
  const set = (id, v) => { R.$('#sheet #' + id).value = v; };
  set('evKind', '面接');
  set('evAtD', '2030-05-03'); set('evAtH', '14'); set('evAtM', '00');
  R.click('#sheet [data-act="add-event"]');
  await until(() => R.$$('#sheet [data-act="delete-event"]').length === 1);
  assert.match(asked[0], /締切.*変えますか/);
  assert.equal(R.calls.find((c) => c.action === 'addEvent').args.replaceDue, true);
  assert.match(R.$('#sheet .tab-pane').textContent, /締切とつながっています/);
  assert.equal(R.T.api('getData', {}).companies.find((c) => c.id === ids.m).dueAt, '2030-05-03T14:00');
  /* 消すときは、締切も未定になると知らせる */
  R.click('#sheet [data-act="delete-event"]');
  assert.match(asked[1], /締切も未定/);
  R.stop();
});

test('記録タブから一覧へ戻るとき、変化が無ければ使い回して秒読みも動き続ける。間に更新・区分変更・期限切れがあれば作り直す', async () => {
  const R = await boot();
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  const first = R.$('#view .row');
  assert.ok(first);
  R.click('#tb-pass');
  assert.equal(R.$('#view .row'), null);                         // 記録タブ中は一覧の要素を出さない
  R.click('#tb-list');
  assert.equal(R.$('#view .row'), first, '変化が無ければ同じ要素を使い回す');
  /* 戻ったあとも秒読みが動き続ける */
  const sec = () => R.$('#heroCd b[data-u="s"]');
  const t0 = sec().textContent;
  await until(() => sec().textContent !== t0, 2500);

  /* 記録タブを見ている間に更新が来たら、戻るときに作り直す */
  R.click('#tb-pass');
  touchServer(R);
  await store.refresh();
  R.click('#tb-list');
  const afterRefresh = R.$('#view .row');
  assert.notEqual(afterRefresh, first);

  /* 記録タブを見ている間に区分を変えたら、戻るときに作り直す */
  R.click('#tb-pass');
  R.click('#sg1');
  R.click('#tb-list');
  assert.notEqual(R.$('#view .row'), afterRefresh);
  R.click('#sg0');

  /* 日付の変わり目や期限切れ（dataset.next 過ぎ）が来ていたら、戻るときに作り直す */
  const beforeExp = R.$('#view .row');
  R.$('#view').dataset.next = String(Date.now() - 1000);
  R.click('#tb-pass');
  R.click('#tb-list');
  assert.notEqual(R.$('#view .row'), beforeExp);
  R.stop();
});

test('画面の幅は matchMedia の change で切り替え、描画のたびに window.innerWidth を読まない', async () => {
  const R = await boot();
  const listeners = new Map();
  let wideMatches = false;
  R.w.matchMedia = (q) => ({
    get matches() { return q.includes('1000') || q.includes('820') ? wideMatches : false; },
    addEventListener: (_t, fn) => { listeners.set(q, fn); },
    removeEventListener: () => {}
  });
  let reads = 0;
  Object.defineProperty(R.w, 'innerWidth', { get() { reads++; return wideMatches ? 1280 : 390; }, configurable: true });
  const state = await import(pathToFileURL(path.join(__dirname, '../js/state.js')).href);
  state.resetUi();
  assert.equal(state.isWide(), false);
  R.click('#tb-pass');
  R.click('#tb-list');
  assert.equal(reads, 0);                                        // matchMedia がある環境では innerWidth を読まない
  wideMatches = true;
  listeners.get('(min-width: 1000px)')({ matches: true });
  assert.equal(state.isWide(), true);
  R.stop();
});

test('失敗したロゴは開いている間だけ覚えて再描画で繰り返さず、端末の保存領域には書かない', async () => {
  const R = await boot({ after: (T) => T.api('addCompany', { name: '失敗ロゴ社', domain: 'dead.example' }) });
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  const logo = await import(pathToFileURL(path.join(__dirname, '../js/logo.js')).href);
  const id = R.T.api('getData', {}).companies.find((c) => c.name === '失敗ロゴ社').id;
  store.setLogoLocal(id, '', false);
  R.click('.chiprow [data-v="all"]');
  /* 2つの候補とも失敗して頭文字に落ちる */
  const keysBefore = Object.keys(R.w.localStorage).sort();
  logo.logoFailed(R.$(`.row[data-id="${id}"] .logo img`));
  logo.logoFailed(R.$(`.row[data-id="${id}"] .logo img`));
  assert.ok(R.$(`.row[data-id="${id}"] .logo.mono`));
  /* 失敗ロゴの記録を端末の保存領域には書かない */
  assert.deepEqual(Object.keys(R.w.localStorage).sort(), keysBefore);
  /* 再描画しても壊れた img を作り直さない */
  R.click('#tb-pass');
  await store.refresh();
  R.click('#tb-list');
  assert.equal(R.$(`.row[data-id="${id}"] .logo img`), null);
  assert.ok(R.$(`.row[data-id="${id}"] .logo.mono`));
  R.stop();
});

test('記録タブも変化が無ければ使い回し、間に更新・区分変更・通信記録の変化があれば作り直す', async () => {
  const R = await boot();
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  const api = await import(pathToFileURL(path.join(__dirname, '../js/api.js')).href);
  R.click('#tb-pass');
  const first = R.$('#view .pwrap');
  assert.ok(first);
  R.click('#tb-list');
  assert.equal(R.$('#view .pwrap'), null);
  R.click('#tb-pass');
  assert.equal(R.$('#view .pwrap'), first, '変化が無ければ同じ記録タブを使い回す');

  /* 一覧を見ている間に通信記録が増えたら、記録タブへ戻るときに作り直す */
  R.click('#tb-list');
  api.note('テスト', 'ok');
  R.click('#tb-pass');
  const afterLog = R.$('#view .pwrap');
  assert.notEqual(afterLog, first);

  /* 一覧を見ている間に更新が来たら作り直す */
  R.click('#tb-list');
  touchServer(R);
  await store.refresh();
  R.click('#tb-pass');
  const afterRefresh = R.$('#view .pwrap');
  assert.notEqual(afterRefresh, afterLog);

  /* 区分を変えたら作り直す */
  R.click('#tb-list');
  R.click('#sg1');
  R.click('#tb-pass');
  assert.notEqual(R.$('#view .pwrap'), afterRefresh);
  R.stop();
});

test('index.html の modulepreload はすべて実在するファイルだけを指し、ブロッキング script に defer が付いている', () => {
  const htmlText = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const hrefs = [...htmlText.matchAll(/<link\s+rel="modulepreload"\s+href="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(hrefs.length >= 16);
  for (const h of hrefs) {
    assert.ok(fs.existsSync(path.join(__dirname, '..', h)), '無いファイル: ' + h);
  }
  assert.match(htmlText, /<script\s+defer\s+src="shared\/domain\.js"><\/script>/);
  assert.match(htmlText, /<script\s+defer\s+src="js\/fallback\.js"><\/script>/);
});

test('終了・見送りレーンの絞り込みとアコーディオン開閉は、該当レーンだけ差し替えて他のレーンの行を作り直さない', async () => {
  const R = await boot();
  const todoRow = R.$('#view .lane[data-lane="todo"] .row');
  assert.ok(todoRow);

  /* 終了で絞り込むと終了レーンだけ展開され、隠れた対応中レーンは inert になるが DOM 自体は残る */
  R.click('.chiprow [data-v="end"]');
  assert.ok(R.$$('#view .lane[data-lane="end"] .row').length >= 1);
  const todoLane = R.$('#view .lane[data-lane="todo"]');
  assert.equal(todoLane.classList.contains('is-filt-hidden'), true);
  assert.equal(todoLane.inert, true);
  assert.equal(todoLane.getAttribute('aria-hidden'), 'true');
  assert.equal(R.$('#view .lane[data-lane="todo"] .row'), todoRow);

  /* すべてへ戻すと終了レーンが閉じ、対応中レーンの行は同じ要素のまま、ずれ（animation-delay）も付く */
  R.click('.chiprow [data-v="all"]');
  assert.equal(R.$$('#view .lane[data-lane="end"] .row').length, 0);
  assert.equal(todoLane.classList.contains('is-filt-hidden'), false);
  assert.equal(todoLane.inert, false);
  assert.equal(R.$('#view .lane[data-lane="todo"] .row'), todoRow);
  assert.equal(todoRow.style.animationDelay, '0ms');

  /* アコーディオンで開け閉めしても対応中レーンの行を作り直さない */
  R.click('#view [data-act="toggle-lane"][data-v="end"]');
  assert.ok(R.$$('#view .lane[data-lane="end"] .row').length >= 1);
  assert.equal(R.$('#view .lane[data-lane="todo"] .row'), todoRow);
  R.click('#view [data-act="toggle-lane"][data-v="end"]');
  assert.equal(R.$$('#view .lane[data-lane="end"] .row').length, 0);
  assert.equal(R.$('#view .lane[data-lane="todo"] .row'), todoRow);
  R.stop();
});

test('インターンと本選考の一覧は別枠で使い回し、データ更新時だけ裏の枠を破棄する（#view と #heroCd は常に1つ）', async () => {
  const R = await boot();
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  const internFirst = R.$('#view .row');
  assert.ok(internFirst);

  /* 本選考へ切り替え */
  R.click('#sg1');
  const mainFirst = R.$('#view .row');
  assert.ok(mainFirst);
  assert.equal(R.$$('#view').length, 1);
  assert.ok(R.$$('#heroCd').length <= 1);

  /* インターンへ戻ると変化が無ければ使い回す */
  R.click('#sg0');
  assert.equal(R.$('#view .row'), internFirst);
  assert.equal(R.$$('#view').length, 1);
  assert.ok(R.$$('#heroCd').length <= 1);

  /* 再び本選考へ切り替えても使い回す */
  R.click('#sg1');
  assert.equal(R.$('#view .row'), mainFirst);

  /* 本選考を見ている間に更新が来たら、インターンへ戻るときに作り直す */
  touchServer(R);
  await store.refresh();
  R.click('#sg0');
  assert.notEqual(R.$('#view .row'), internFirst);
  R.stop();
});

test('スマホで詳細シートを開いたまま画面復帰しても、期限切れでなければ閉じたあとに一覧を作り直さない', async () => {
  const R = await boot({ width: 390 });
  const row0 = R.$('#view .row');
  const tabbar = R.$('#tabbar');
  R.click(`.row[data-id="${R.ids.a}"]`);
  assert.equal(tabbar.classList.contains('sheet-hidden'), true);

  /* 期限切れでない状態で画面復帰（dataset.next を未来の目印にして再描画されないことを確かめる） */
  const futureMark = String(Date.now() + 99999999);
  R.$('#view').dataset.next = futureMark;
  Object.defineProperty(R.d, 'hidden', { value: false, configurable: true });
  R.d.dispatchEvent(new R.w.Event('visibilitychange'));
  R.click('#sheet [data-act="close-detail"]');
  await until(() => !R.$('#sheet .sheet'));
  assert.equal(tabbar.classList.contains('sheet-hidden'), false);
  assert.equal(R.$('#view .row'), row0, '期限切れでなければ一覧の行を使い回す');
  assert.equal(R.$('#view').dataset.next, futureMark, '期限切れでなければ renderList が走らない');

  /* 期限切れ（dataset.next 過ぎ）の状態で画面復帰したら、閉じたあとに作り直して dataset.next も更新される */
  R.click(`.row[data-id="${R.ids.a}"]`);
  const expiredMark = String(Date.now() - 1000);
  R.$('#view').dataset.next = expiredMark;
  R.d.dispatchEvent(new R.w.Event('visibilitychange'));
  R.click('#sheet [data-act="close-detail"]');
  await until(() => !R.$('#sheet .sheet'));
  assert.notEqual(R.$('#view').dataset.next, expiredMark, '期限切れが来ていれば閉じたあとに一覧を再計算する');
  R.stop();
});

test('端末の控えと同じ内容なら refresh で localStorage を書き直さず、hasMainCompany も追加に追従する', async () => {
  const R1 = await boot();
  const cached = R1.w.localStorage.getItem('sk2_cache');
  assert.ok(cached);
  const T = R1.T;
  const ids = R1.ids;
  R1.stop();

  const R = await boot({ T, ids, ls: { sk2_cache: cached } });
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  let cacheWrites = 0;
  const proto = R.w.Storage.prototype;
  const origSet = proto.setItem;
  proto.setItem = function (k, v) {
    if (k === 'sk2_cache') cacheWrites++;
    return origSet.call(this, k, v);
  };
  try {
    /* 同じ内容の refresh では書き直さない */
    await store.refresh();
    assert.equal(cacheWrites, 0);

    /* 本選考の同名判定が追加に追従し、データ変化時は控えも書き直す */
    assert.equal(store.hasMainCompany('エイチ本選考'), true);
    assert.equal(store.hasMainCompany('新規本選考社'), false);
    T.api('addCompany', { name: '新規本選考社', term: '本選考', stage: 'ES' });
    await store.refresh();
    assert.equal(cacheWrites, 1);
    assert.equal(store.hasMainCompany('新規本選考社'), true);
  } finally {
    proto.setItem = origSet;
  }
  R.stop();
});

test('stop で液状つまみの登録（dataset.liquid）が外れて後片付けされる', async () => {
  const R = await boot();
  const seg = R.$('#seg');
  const bar = R.$('#tabbar');
  assert.equal(seg.dataset.liquid, '1');
  assert.equal(bar.dataset.liquid, '1');
  R.stop();
  assert.equal(seg.dataset.liquid, undefined);
  assert.equal(bar.dataset.liquid, undefined);
});

test('絞り込みチップの数字にインライン color を付けず、.on 切替だけで白背景の黒文字に勝てる', async () => {
  const R = await boot({ after: (T, ids) => {
    T.api('addEvent', { companyId: ids.a, kind: '面接', startAt: at(2, 14, 0) });
  } });
  for (const b of R.$$('.chiprow button b')) {
    assert.equal(b.style.color, '', 'インラインの color があると .on の黒文字に勝って白飛びする');
  }
  R.click('.chiprow [data-v="event"]');
  assert.equal(R.$('.chiprow [data-v="event"]').classList.contains('on'), true);
  assert.equal(R.$('.chiprow [data-v="event"] b').style.color, '');
  R.stop();
});

test('右端で見切れた絞り込みチップを押すと、次フレームで前方へスクロールして見切れを直す', async () => {
  const R = await boot({ after: (T, ids) => {
    T.api('addEvent', { companyId: ids.a, kind: '面接', startAt: at(2, 14, 0) });
  } });
  const row = R.$('.chiprow');
  const endBtn = R.$('.chiprow [data-v="end"]');
  const scrolled = [];
  Object.defineProperty(row, 'clientWidth', { value: 358, configurable: true });
  Object.defineProperty(row, 'scrollWidth', { value: 640, configurable: true });
  row.scrollLeft = 0;
  row.getBoundingClientRect = () => ({ left: 16, right: 374, width: 358 });
  endBtn.getBoundingClientRect = () => ({ left: 320, right: 410, width: 90 });
  row.scrollTo = (o) => { scrolled.push(o); row.scrollLeft = o.left; };

  R.click('.chiprow [data-v="end"]');
  /* 押した瞬間（同期）にはまだスクロールせず、rAF で寄せる（強制レイアウトを避ける） */
  assert.equal(scrolled.length, 0);
  await until(() => scrolled.length === 1);
  assert.equal(scrolled[0].behavior, 'smooth');
  assert.ok(scrolled[0].left > 0 && scrolled[0].left <= 640 - 358);
  R.stop();
});

test('詳細の概要タブで状態や締切を変えても、設定欄が変わっていなければ #setwrap を作り直さない', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.a}"]`);
  const set0 = R.$('#sheet #setwrap');
  assert.ok(set0);

  /* 完了にして結果待ちへ移しても、設定欄の要素自体はそのまま残る */
  R.click('#sheet [data-act="done"]');
  assert.equal(R.$('#sheet #setwrap'), set0);

  /* Chrome で開くスイッチを変えたときは設定欄の控えも追従する */
  const sw = R.$('#sheet #chromeSw');
  sw.checked = true;
  sw.dispatchEvent(new R.w.Event('change', { bubbles: true }));
  assert.equal(R.$('#sheet #chromeSw').checked, true);
  R.stop();
});

test('スマホで詳細シートを開いたまま保存したときは裏枠をその場で壊さず、閉じたときに片付ける', async () => {
  const R = await boot({ width: 390 });
  /* 本選考を一度開いて退避枠を作っておく */
  R.click('#sg1');
  const mainPane = R.$('.view[data-pane="list:本選考"]');
  assert.ok(mainPane.firstChild);
  R.click('#sg0');
  assert.ok(mainPane.firstChild);

  /* 詳細シートを開いて完了を押した瞬間は、まだ裏枠の DOM 破棄を走らせない */
  R.click(`.row[data-id="${R.ids.a}"]`);
  R.click('#sheet [data-act="done"]');
  assert.ok(mainPane.firstChild, 'シート表示中の操作フレームでは裏枠を壊さない');

  /* シートを閉じたら裏枠が片付けられ、切り替え時には最新で描かれる */
  R.click('#sheet [data-act="close-detail"]');
  await until(() => !R.$('#sheet .sheet'));
  assert.equal(mainPane.firstChild, null);
  R.click('#sg1');
  assert.ok(R.$('#view .lanes'));
  R.stop();
});

test('終了レーンは同じ一覧の間は組み立て済みの行要素を使い回し、データ更新後は作り直す', async () => {
  const R = await boot();
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  R.click('#view [data-act="toggle-lane"][data-v="end"]');
  const firstEndRow = R.$('#view .lane[data-lane="end"] .row');
  assert.ok(firstEndRow);

  /* 一度閉じて開き直すと、同じ要素がそのまま戻る */
  R.click('#view [data-act="toggle-lane"][data-v="end"]');
  assert.equal(R.$$('#view .lane[data-lane="end"] .row').length, 0);
  R.click('#view [data-act="toggle-lane"][data-v="end"]');
  assert.equal(R.$('#view .lane[data-lane="end"] .row'), firstEndRow);

  /* データを取り直したあとは新しく作り直す */
  R.click('#view [data-act="toggle-lane"][data-v="end"]');
  touchServer(R);
  await store.refresh();
  R.click('#view [data-act="toggle-lane"][data-v="end"]');
  assert.notEqual(R.$('#view .lane[data-lane="end"] .row'), firstEndRow);
  R.stop();
});

test('同じタブボタンの二度押しで動きを流し直さず、取り消しトースト消去後はボタンを手放す', async () => {
  const R = await boot({ undo: 80 });
  await sleep(650);
  assert.equal(R.$('#view').classList.contains('enter'), false);
  /* すでに選考タブにいる状態で選考ボタンを押しても、入場の動きは付け直さない */
  R.click('#tb-list');
  assert.equal(R.$('#view').classList.contains('enter'), false);

  /* 取り消しトーストが時間切れ（最低2.5秒＋消える動き0.34秒）で消えたあと、中のボタンが片付けられる */
  R.click(`.row[data-id="${R.ids.a}"]`);
  R.click('#sheet [data-act="done"]');
  assert.ok(R.$('#toast button'));
  await until(() => !R.$('#toast button'), 3600);
  R.stop();
});

// ============================================================
// 確認・一覧・リール・入力欄などの部品（Liquid Glass の部品）
// ============================================================

const partMod = (p) => import(pathToFileURL(path.join(__dirname, '..', p)).href);
const keyOn = (R, el, key, o = {}) => el.dispatchEvent(new R.w.KeyboardEvent('keydown', Object.assign({ key, bubbles: true, cancelable: true }, o)));
/* jsdom には PointerEvent が無いので、MouseEvent に pointerId を足して代わりにする */
const ptrOn = (R, el, type, x) => {
  const e = new R.w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, button: 0 });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  el.dispatchEvent(e);
};
/* 日本時間の「今日から n 日後」の日付（YYYY-MM-DD） */
const jstDay = (n) => new Date(Date.now() + 9 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);

test('確認（Dialog）：開くと後ろを押せなくし、Tab は板の中を回り、Esc・暗幕は「いいえ」。シートは閉じない', async () => {
  const R = await boot();
  const { ask } = await partMod('js/ui/dialog.js');
  R.click(`.row[data-id="${R.ids.b}"]`);
  const opener = R.$('#sheet [data-act="tab"][data-v="events"]');
  opener.focus();
  let p = ask({ title: '見出し', message: '本文です。', ok: 'はい', cancel: 'いいえ' });
  const dlg = R.$('.dlg');
  assert.equal(dlg.getAttribute('role'), 'alertdialog');
  assert.equal(dlg.getAttribute('aria-modal'), 'true');
  assert.equal(R.$('#' + dlg.getAttribute('aria-labelledby')).textContent, '見出し');
  assert.equal(R.$('#' + dlg.getAttribute('aria-describedby')).textContent, '本文です。');
  /* 5段目：板は body 直下で、後ろのシートと一覧は押せない */
  assert.equal(R.$('.dlgwrap').parentNode, R.d.body);
  assert.ok(R.$('#sheet').hasAttribute('inert'));
  assert.ok(R.$('#app').hasAttribute('inert'));
  /* ふつうの確認は「はい」を先に選び、Tab では板の外へ出ない */
  assert.equal(R.d.activeElement, R.$('.dlg-ok'));
  keyOn(R, R.d.activeElement, 'Tab');
  assert.equal(R.d.activeElement, R.$('.dlg-no'));
  keyOn(R, R.d.activeElement, 'Tab');
  assert.equal(R.d.activeElement, R.$('.dlg-ok'));
  keyOn(R, R.d.activeElement, 'Tab', { shiftKey: true });
  assert.equal(R.d.activeElement, R.$('.dlg-no'));
  keyOn(R, R.d.activeElement, 'Escape');
  assert.equal(await p, false);
  assert.equal(R.$('.dlgwrap'), null);
  assert.ok(R.$('#sheet .card.detail'), 'Esc で後ろのシートまで閉じた');
  assert.equal(R.$('#sheet').hasAttribute('inert'), false);
  assert.equal(R.d.activeElement, opener);
  /* 暗幕を押すと「いいえ」、「はい」を押すと true */
  p = ask({ message: 'もう一度。' });
  R.$('.dlgveil').click();
  assert.equal(await p, false);
  p = ask({ message: 'もう一度。' });
  R.$('.dlg-ok').click();
  assert.equal(await p, true);
  /* 消すなどの赤い確認は、うっかり Enter で決まらないよう「いいえ」を先に選ぶ */
  p = ask({ message: '消しますか？', tone: 'red' });
  assert.equal(R.d.activeElement, R.$('.dlg-no'));
  assert.ok(R.$('.dlg-ok.red'));
  R.$('.dlg-no').click();
  assert.equal(await p, false);
  assert.deepEqual(R.errors, []);
  R.stop();
});

test('光の輪の印：最後の操作が指かマウスなら付け、キーなら外す', async () => {
  const R = await boot();
  const on = () => R.d.documentElement.hasAttribute('data-by-hand');
  assert.equal(on(), false);
  ptrOn(R, R.$('#view'), 'pointerdown', 0);
  assert.equal(on(), true);
  keyOn(R, R.d.body, 'Tab');
  assert.equal(on(), false);
  assert.deepEqual(R.errors, []);
  R.stop();
});

test('つまみを引いて決める（Slide to Confirm）：途中で離すとばねで戻り、右端まで引くか End で決まる', async () => {
  const R = await boot();
  const { ask } = await partMod('js/ui/dialog.js');
  let p = ask({ message: '消しますか？', slide: '引いて削除', tone: 'red' });
  let knob = R.$('.slide-knob');
  assert.equal(R.d.activeElement, knob);
  assert.equal(knob.getAttribute('role'), 'slider');
  assert.equal(knob.getAttribute('aria-label'), '引いて削除');
  assert.equal(R.$('.dlg-ok'), null);
  ptrOn(R, knob, 'pointerdown', 0);
  ptrOn(R, knob, 'pointermove', 100);
  const mid = +knob.getAttribute('aria-valuenow');
  assert.ok(mid > 0 && mid < 100, String(mid));
  ptrOn(R, knob, 'pointerup', 100);
  assert.equal(knob.getAttribute('aria-valuenow'), '0');
  assert.ok(R.$('.slide').classList.contains('springing'));
  assert.ok(R.$('.dlgwrap'), '途中で離したのに決まった');
  /* キーボード：→ で 1/4 ずつ、End で右端（決まる） */
  keyOn(R, knob, 'ArrowRight');
  assert.equal(knob.getAttribute('aria-valuenow'), '25');
  keyOn(R, knob, 'Home');
  assert.equal(knob.getAttribute('aria-valuenow'), '0');
  keyOn(R, knob, 'End');
  assert.ok(R.$('.slide').classList.contains('done'));
  assert.equal(await p, true);
  assert.equal(R.$('.dlgwrap'), null);
  /* 指で右端まで引き切っても決まる */
  p = ask({ message: '消しますか？', slide: '引いて削除', tone: 'red' });
  knob = R.$('.slide-knob');
  ptrOn(R, knob, 'pointerdown', 0);
  ptrOn(R, knob, 'pointermove', 400);
  assert.equal(await p, true);
  /* Esc ならつまみの確認でも「いいえ」 */
  p = ask({ message: '消しますか？', slide: '引いて削除', tone: 'red' });
  keyOn(R, R.$('.slide-knob'), 'Escape');
  assert.equal(await p, false);
  R.stop();
});

test('日時のリール（Date Reel）：上の層に開き、すぐ選べるボタンで日時が入る。Esc は開く前に戻し、終日では時刻の輪を出さない', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="tab"][data-v="events"]');
  const btn = R.$('#sheet #evAtWrap .dtf-btn');
  assert.match(btn.textContent, /日付を選ぶ/);
  R.click(btn);
  const menu = R.$('.reelmenu');
  assert.ok(menu, 'リールが開かない');
  assert.equal(menu.parentNode, R.d.body);
  assert.equal(menu.getAttribute('role'), 'dialog');
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(R.$$('.reelmenu .wheel').map((w) => [w.getAttribute('role'), w.getAttribute('aria-label')]),
    [['spinbutton', '日付'], ['spinbutton', '時'], ['spinbutton', '分']]);
  assert.deepEqual(R.$$('.reelmenu .rq').map((b) => b.textContent), ['明日 10:00', '明後日 10:00', '1週間後 10:00']);
  R.click(R.$$('.reelmenu .rq')[0]);
  assert.equal(R.$('#sheet #evAtD').value, jstDay(1));
  assert.equal(R.$('#sheet #evAtH').value, '10');
  assert.equal(R.$('#sheet #evAtM').value, '00');
  assert.equal(R.$('#sheet #evAtWrap .dtf-tv').textContent, '10:00');
  assert.doesNotMatch(btn.textContent, /日付を選ぶ/);
  /* Esc は開く前（空）に戻し、ボタンに戻る */
  keyOn(R, R.$$('.reelmenu .rq')[0], 'Escape');
  assert.equal(R.$('.reelmenu'), null);
  assert.equal(R.$('#sheet #evAtD').value, '');
  assert.match(btn.textContent, /日付を選ぶ/);
  assert.equal(R.d.activeElement, btn);
  assert.ok(R.$('#sheet .card.detail'), 'Esc でシートまで閉じた');
  /* 日付の輪を ↓ で1日進め、決定で閉じる（日付が空なら今日から数える） */
  R.click(btn);
  keyOn(R, R.$('.reelmenu .wheel.wd'), 'ArrowDown');
  await until(() => R.$('#sheet #evAtD').value === jstDay(1));
  R.click('.reelmenu .rdone');
  assert.equal(R.$('.reelmenu'), null);
  assert.equal(R.$('#sheet #evAtD').value, jstDay(1));
  /* 終わりの欄は、開始の欄から数える */
  R.$('#sheet #evAtH').value = '13';
  R.click('#sheet #evEndWrap .dtf-btn');
  assert.deepEqual(R.$$('.reelmenu .rq').map((b) => b.textContent), ['開始と同じ日 17:00', '開始の1時間後', '開始の翌日 17:00']);
  R.click(R.$$('.reelmenu .rq')[1]);
  assert.deepEqual(['evEndD', 'evEndH', 'evEndM'].map((id) => R.$('#sheet #' + id).value), [jstDay(1), '14', '00']);
  /* 任意の欄は「日付を消す」で空に戻せる */
  R.click('.reelmenu .rclear');
  assert.equal(R.$('#sheet #evEndD').value, '');
  assert.equal(R.$('.reelmenu'), null);
  /* 終日にすると、時刻の輪も時刻つきのボタンも出さない */
  const allDay = R.$('#sheet #evAll');
  allDay.checked = true;
  allDay.dispatchEvent(new R.w.Event('change', { bubbles: true }));
  assert.ok(R.$('#sheet #evAtWrap').classList.contains('no-time'));
  R.click('#sheet #evAtWrap .dtf-btn');
  assert.deepEqual(R.$$('.reelmenu .wheel').map((w) => w.getAttribute('aria-label')), ['日付']);
  assert.deepEqual(R.$$('.reelmenu .rq').map((b) => b.textContent), ['明日', '明後日', '1週間後']);
  R.click('.reelmenu .rdone');
  assert.deepEqual(R.errors, []);
  R.stop();
});

test('日時のリールは、ボタンで回している途中の位置を値にしない。手前で止まったら回し直し、自分で回したら止まった所を値にする', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  const val = () => ['D', 'H', 'M'].map((k) => R.$('#sheet #coDue' + k).value).join(' ');
  const wheel = (c) => R.$('.reelmenu .wheel.' + c);
  const press = () => R.click(R.$$('.reelmenu .rq').find((b) => b.textContent === '明日 23:59'));
  const asked = {};
  /* jsdom には滑らかに回す仕組みが無い。頼まれた先だけを控えて、途中の位置はテストから動かす */
  const open = () => {
    R.click('#sheet #coDueWrap .dtf-btn');
    for (const c of ['wd', 'wh', 'wm']) { asked[c] = []; wheel(c).scrollTo = (o) => asked[c].push(o.top / 36); }
    press();
  };
  const at = (c, i) => { wheel(c).scrollTop = i * 36; wheel(c).dispatchEvent(new R.w.Event('scroll')); };
  const want = jstDay(1) + ' 23 59';

  /* 合図が 0.11秒より間をあけて届いても、途中の位置は値にならない */
  open();
  for (const [d, h, m] of [[30, 9, 20], [45, 15, 38], [55, 20, 51]]) {
    at('wd', d); at('wh', h); at('wm', m);
    await sleep(150);
    assert.equal(val(), want, '回っている途中の位置が値になった');
  }
  R.click('.reelmenu .rdone');
  assert.equal(val(), want);
  assert.match(R.$('#sheet #coDueWrap .dtf-tv').textContent, /23:59/);
  await until(() => !R.$('.reelmenu'));

  /* はじいた勢いに負けて手前で止まったら、もう一度回し、それでもだめならその場で合わせる */
  open();
  await until(() => asked.wm.length === 1);
  at('wm', 2);
  await until(() => asked.wm.length === 2);
  assert.deepEqual(asked.wm, [59, 59]);
  await until(() => wheel('wm').scrollTop === 59 * 36);
  assert.equal(val(), want);

  /* 指やホイールで回し直したら、行き先は忘れる。マウスで押しただけでは忘れない */
  for (const [type, extra, i, m] of [['pointerdown', { pointerType: 'mouse' }, 31, '59'], ['pointerdown', { pointerType: 'touch' }, 32, '32'], ['wheel', { deltaY: 40 }, 33, '33']]) {
    press();
    /* 分の輪は3番目に回り始める（0.18秒後） */
    await sleep(260);
    wheel('wm').dispatchEvent(Object.assign(new R.w.Event(type, { bubbles: true }), extra));
    at('wm', i);
    await sleep(150);
    assert.equal(R.$('#sheet #coDueM').value, m, type + ' ' + JSON.stringify(extra));
  }
  assert.deepEqual(R.errors, []);
  R.stop();
});

test('日時のリールは、はじいてすぐ「決定」を押しても、見えている所が値になる。Esc と「日付を消す」では入らない', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  const f = (k) => R.$('#sheet #coDue' + k);
  const val = () => ['D', 'H', 'M'].map((k) => f(k).value).join(' ');
  const flick = (c, i) => { const w = R.$('.reelmenu .wheel.' + c); w.scrollTop = i * 36; w.dispatchEvent(new R.w.Event('scroll')); };
  const open = () => { f('D').value = '2030-09-01'; f('H').value = '18'; f('M').value = '00'; R.click('#sheet #coDueWrap .dtf-btn'); };
  const gone = () => until(() => !R.$('.reelmenu'));

  open(); flick('wm', 2.4); flick('wh', 9);
  R.click('.reelmenu .rdone');
  assert.equal(val(), '2030-09-01 09 02');
  assert.match(R.$('#sheet #coDueWrap .dtf-tv').textContent, /09:02/);
  await gone();

  open(); flick('wm', 30);
  keyOn(R, R.$('.reelmenu .wheel.wm'), 'Escape');
  assert.equal(val(), '2030-09-01 18 00');
  await gone();

  open(); flick('wm', 30);
  R.click('.reelmenu .rclear');
  assert.equal(f('D').value, '');
  await gone();

  /* 輪の位置がまだ合っていない、開いた直後に閉じても、元の値のまま */
  canMove(R);
  open();
  R.click('.reelmenu .rdone');
  assert.equal(val(), '2030-09-01 18 00');
  await gone();
  assert.deepEqual(R.errors, []);
  R.stop();
});

test('開いた一覧：項目が多くて切れているときも、隠れた分まで測って置き、ボタンに重ねない', async () => {
  const R = await boot();
  R.click('[data-act="add"]');
  await sleep(100);
  const btn = R.$('#addCard .gsel-btn');
  /* 画面の高さ 956、ボタンは 778 から。一覧は中身 614 ＋ 余白 18 で、CSS の上限（574）で切れている */
  R.w.innerHeight = 956;
  btn.getBoundingClientRect = () => ({ left: 20, right: 420, top: 778, bottom: 824, width: 400, height: 46 });
  const P = R.w.HTMLElement.prototype;
  const size = (name, menu, inner) => Object.defineProperty(P, name, { configurable: true,
    get() { return this.classList.contains('gmenu') ? menu : this.classList.contains('gmenu-in') ? inner : 0; } });
  size('offsetHeight', 574, 556);
  size('clientHeight', 572, 556);
  size('scrollHeight', 572, 614);
  btn.click();
  const el = R.$('.gmenu');
  assert.equal(el.dataset.side, 'top');
  const top = parseFloat(el.style.top), gap = 778 - (top + 632);
  assert.ok(gap > 0 && gap < 20, 'ボタンとのすき間 ' + gap);
});

test('選ぶ欄（Select）：ボタンから一覧が上の層に開き、矢印キーで動いて選べる。選ぶと change が流れ、Esc は何も変えない', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="tab"][data-v="events"]');
  const sel = R.$('#sheet #evKind');
  const btn = sel.parentNode.querySelector('.gsel-btn');
  /* 値は隠した select に持つ（保存や data-change は今までどおり） */
  assert.equal(sel.getAttribute('aria-hidden'), 'true');
  assert.equal(sel.tabIndex, -1);
  assert.equal(btn.getAttribute('aria-haspopup'), 'listbox');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  const first = sel.options[0].textContent;
  assert.equal(btn.querySelector('.gsel-v').textContent, first);
  /* ↓ で開き、今の値に印が付いて選ばれている */
  btn.focus();
  keyOn(R, btn, 'ArrowDown');
  const list = R.$('.selmenu [role="listbox"]');
  assert.ok(list, '一覧が開かない');
  assert.equal(R.$('.selmenu').parentNode, R.d.body);
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.equal(btn.getAttribute('aria-controls'), list.id);
  assert.equal(R.d.activeElement.getAttribute('aria-selected'), 'true');
  assert.equal(R.d.activeElement.textContent, first);
  keyOn(R, R.d.activeElement, 'ArrowDown');
  assert.equal(R.d.activeElement.textContent, sel.options[1].textContent);
  /* Esc は閉じるだけ。ボタンに戻る */
  keyOn(R, R.d.activeElement, 'Escape');
  assert.equal(R.$('.selmenu'), null);
  assert.equal(sel.value, sel.options[0].value);
  assert.equal(R.d.activeElement, btn);
  assert.ok(R.$('#sheet .card.detail'));
  /* 最後（自分で入力…）を選ぶと、change が流れて名前の欄が出る */
  R.click(btn);
  keyOn(R, R.d.activeElement, 'End');
  assert.equal(R.d.activeElement.textContent, '自分で入力…');
  R.click(R.d.activeElement);
  assert.equal(R.$('.selmenu'), null);
  assert.equal(sel.value, '__own');
  assert.equal(btn.querySelector('.gsel-v').textContent, '自分で入力…');
  assert.equal(R.$('#sheet #evKindOwnWrap').style.display, 'block');
  /* 外を押すと閉じる */
  R.click(btn);
  R.$('#sheet .card-head').dispatchEvent(new R.w.MouseEvent('pointerdown', { bubbles: true }));
  assert.equal(R.$('.selmenu'), null);
  R.stop();
});

test('入力欄（Input）：打っている間だけ消すボタンのしずくが出て、押すと空にして欄に戻る。離れると片付ける', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="tab"][data-v="events"]');
  const place = R.$('#sheet #evPlace');
  place.focus();
  const clr = place.parentNode.querySelector('.fclear');
  assert.ok(clr, 'しずくの置き場が無い');
  assert.equal(clr.tabIndex, -1);
  assert.equal(clr.getAttribute('aria-label'), '入力を消す');
  assert.equal(clr.classList.contains('on'), false);
  place.value = '本社';
  place.dispatchEvent(new R.w.Event('input', { bubbles: true }));
  assert.ok(clr.classList.contains('on'));
  assert.ok(place.classList.contains('has-drop'));
  clr.click();
  assert.equal(place.value, '');
  assert.equal(clr.classList.contains('on'), false);
  assert.equal(R.d.activeElement, place);
  place.blur();
  await sleep(450);
  assert.equal(place.parentNode.querySelector('.fclear'), null);
  /* 日付のボタン（.f の button）には付けない */
  R.$('#sheet #evAtWrap .dtf-btn').focus();
  assert.equal(R.$('#sheet #evAtWrap .fclear'), null);
  R.stop();
});

test('検索（Search）：空のまま手が止まると区分のしずくが出て、押すとその区分だけに絞る。打ち始めると引っ込む', async () => {
  const R = await boot();
  R.d.dispatchEvent(new R.w.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  const q = R.$('#q');
  assert.ok(q);
  await until(() => R.$('.spotbox .qfield.budding'), 2000);
  const buds = R.$$('.qbud');
  assert.deepEqual(buds.map((b) => b.textContent), ['インターン', '本選考']);
  assert.ok(buds.every((b) => b.tabIndex === 0));
  R.click(buds[1]);
  assert.equal(buds[1].getAttribute('aria-pressed'), 'true');
  assert.deepEqual(R.$$('#qres .qn').map((x) => x.textContent), ['エイチ本選考']);
  assert.equal(R.d.activeElement, q);
  q.value = 'ビー';
  q.dispatchEvent(new R.w.Event('input', { bubbles: true }));
  assert.equal(R.$('.spotbox .qfield.budding'), null);
  /* 消すボタンは測って置かない。区分のしずくが引っ込んで欄が広がったあとも、途中の位置に残って文字に重なるため */
  const clr = R.$('#q + .fclear.on');
  assert.ok(clr);
  assert.equal(clr.style.left, '');
  assert.match(R.$('#qres').textContent, /見つかりません/);   // ビー銀行はインターン
  /* 押したしずくは打っている間も残り、もう一度押すと絞り込みを外す */
  assert.equal(buds[1].tabIndex, 0);
  assert.equal(buds[0].tabIndex, -1);
  R.click(buds[1]);
  assert.deepEqual(R.$$('#qres .qn').map((x) => x.textContent), ['ビー銀行']);
  R.stop();
});

test('開閉（Accordion）：終了レーンの見出しと、設定・記録の開く欄は aria-expanded・open で今の状態を伝える', async () => {
  const R = await boot();
  const btn = R.$('#view .lane > .accord-btn');
  assert.ok(btn);
  const was = btn.getAttribute('aria-expanded');
  assert.match(btn.querySelector('.acc-t').textContent, /\d+件/);
  R.click(btn);
  const now = R.$('#view .lane > .accord-btn');
  assert.notEqual(now.getAttribute('aria-expanded'), was);
  R.click(`.row[data-id="${R.ids.b}"]`);
  assert.ok(R.$('#sheet details.setwrap.acc > summary'));
  R.stop();
});

test('進むボタン（Action Button）：矢印はしずくとして別に置き、押すと今までどおり進む', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.a}"]`);
  const b = R.$('#sheet .primary .big.actbtn');
  assert.ok(b);
  const drop = b.querySelector('.ab-drop');
  assert.ok(drop.hasAttribute('data-glass-drop'));
  assert.equal(drop.getAttribute('aria-hidden'), 'true');
  /* 読み上げは文字だけ */
  assert.equal(b.textContent.trim(), b.querySelector('.ab-l').textContent);
  const act = b.dataset.act;
  R.click(b);
  await until(() => R.mutates().some((c) => c.args.op === act));
  R.stop();
});

// ============================================================
// 中身を後から足す組み立て（引っかかりを減らすため、1コマに全部は並べない）
// ============================================================

/* jsdom には動きの仕組み（animate）が無く、ふだんのテストは一度に全部並べる道を通る。
   ここでだけ用意して、ブラウザと同じ「後から足す」道を通す */
function canMove(R) {
  R.w.Element.prototype.animate = () => ({ cancel() {}, finish() {}, finished: Promise.resolve(), addEventListener() {} });
}
/* 秒の数字は撮るたびに変わるので、比べる前にそろえる */
const still = (h) => h.replace(/\d+(?=<)/g, '0');

test('詳細は分けて並べても、一度に並べたときと同じ中身にそろう。開いた直後に「概要」を押しても途中で止まらない', async () => {
  const R = await boot();
  const pane = () => R.$('#sheet .sheet:not(.out) .tab-pane');
  const open = () => R.click(`.row[data-id="${R.ids.a}"]`);
  const tab = (v) => R.click(`#sheet .sheet:not(.out) [data-act="tab"][data-v="${v}"]`);
  const whole = {};
  open();
  whole.info = still(pane().innerHTML);
  for (const v of ['events', 'route', 'info']) { tab(v); whole[v] = still(pane().innerHTML); }
  R.click('#sheet [data-act="close-detail"]');
  await until(() => !R.$('#sheet .sheet'));

  canMove(R);
  open();
  assert.ok(pane().innerHTML.length < whole.info.length, '1コマ目から全部並べている');
  tab('info');
  await until(() => still(pane().innerHTML) === whole.info);
  for (const v of ['events', 'route', 'info']) {
    tab(v);
    await until(() => still(pane().innerHTML) === whole[v]);
  }
  /* 足し終わる前に別のタブへ移ったら、前のタブの残りは足さない */
  tab('events');
  tab('route');
  await sleep(60);
  assert.equal(still(pane().innerHTML), whole.route);
  R.stop();
});

test('記録は移ってきたときだけ分けて並べる。見ている途中の更新では一度に入れ替える（短くなって送った位置が飛ぶのを防ぐ）', async () => {
  const R = await boot();
  const store = await import(pathToFileURL(path.join(__dirname, '../js/store.js')).href);
  canMove(R);
  R.click('#tb-pass');
  const first = R.$$('#view .pcard').length;
  await until(() => R.$('#view .pacts') && !R.$('#view').dataset.passPending);
  const all = R.$$('#view .pcard').length;
  assert.ok(first < all, '1コマ目から全部並べている');

  const least = [];
  const watch = new R.w.MutationObserver(() => least.push(R.$$('#view .pcard').length));
  watch.observe(R.$('#view'), { childList: true, subtree: true });
  R.w.scrollY = 300;
  touchServer(R);
  await store.refresh();
  await until(() => least.length > 0);
  await sleep(60);
  watch.disconnect();
  assert.equal(Math.min(...least), all);
  assert.ok(R.$('#view .pacts'));
  R.stop();
});

test('日時のリールの遠い日付は、開いたあとで後ろにだけ足す。選んでいる日の位置は変わらない', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.b}"]`);
  R.click('#sheet [data-act="tab"][data-v="events"]');
  const btn = R.$('#sheet #evAtWrap .dtf-btn');
  const wheel = () => R.$('.reelmenu .wheel.wd');
  const labels = () => R.$$('.reelmenu .wheel.wd .wi').map((e) => e.textContent);
  const gone = () => until(() => !R.$('.reelmenu'));
  R.click(btn);
  const whole = labels();
  const at0 = wheel().getAttribute('aria-valuenow');
  keyOn(R, wheel(), 'Escape');
  await gone();

  canMove(R);
  R.click(btn);
  const few = labels();
  assert.ok(few.length < whole.length / 2, '開くコマで全部並べている');
  assert.deepEqual(few, whole.slice(0, few.length), '前の日を後回しにすると、足したときに位置がずれる');
  assert.equal(wheel().getAttribute('aria-valuenow'), at0);
  await until(() => labels().length === whole.length);
  assert.deepEqual(labels(), whole);
  assert.equal(wheel().getAttribute('aria-valuenow'), at0);
  assert.equal(wheel().getAttribute('aria-valuemax'), String(whole.length - 1));
  assert.deepEqual(R.$$('.reelmenu .wheel.wd .wi').map((e) => +e.dataset.i), whole.map((_, i) => i));
  keyOn(R, wheel(), 'Escape');
  await gone();

  /* 足す前にキーで回したら、その場で全部そろえてから動かす */
  R.click(btn);
  await sleep(20);
  keyOn(R, wheel(), 'ArrowDown');
  assert.equal(labels().length, whole.length);
  await until(() => R.$('#sheet #evAtD').value === jstDay(1));
  R.stop();
});

test('一覧の行は6件ずつの塊に入れる。並びは変わらない', async () => {
  const R = await boot({ after: (T) => { for (let i = 0; i < 8; i++) T.api('addCompany', { name: '塊' + i, stage: 'ES', logo: 'none', dueAt: at(20 + i) }); } });
  const rows = R.$$('#view .lane[data-lane="todo"] .row');
  assert.ok(rows.length >= 9);
  assert.ok(R.$$('#view .rblk').every((b) => b.children.length >= 1 && b.children.length <= 6));
  assert.ok(R.$$('#view .rblk').some((b) => b.children.length === 6));
  const named = rows.map((r) => r.querySelector('.name').textContent).filter((n) => /^塊/.test(n));
  assert.deepEqual(named, Array.from({ length: 8 }, (_, i) => '塊' + i));
  R.stop();
});

// ============================================================
// 待っている間・動いている途中に、ほかのことが起きたとき
// ============================================================

const mod = (f) => import(pathToFileURL(path.join(__dirname, '../js/' + f)).href);
const company = (R, id) => R.T.api('getData', {}).companies.find((x) => x.id === id);

/* ほかの端末で変えて、それがこの端末に届いたのと同じ */
async function fromOther(R, id, ...ops) {
  for (const [op, args] of ops) R.T.api('mutate', { id, op, args, updatedAt: company(R, id).updatedAt });
  await (await mod('store.js')).refresh();
}

test('詳細を開いている間に変更が届いたら、触っていない欄は新しい値に替わり、書きかけだけが残る', async () => {
  const R = await boot({ width: 1200 });
  const id = R.ids.a, v = (k) => R.$('#side #' + k).value;
  const due = () => ['D', 'H', 'M'].map((k) => v('coDue' + k)).join(' ');
  R.click(`.row[data-id="${id}"]`);
  R.$('#side #coId').value = '書きかけ';
  await fromOther(R, id, ['setInfo', { url: 'https://new.example', loginId: 'new-id' }], ['rename', { name: '新しい名前' }], ['setDue', { dueAt: at(9, 8, 5), hasTime: true }]);
  assert.deepEqual([v('coUrl'), v('coId'), v('renName'), due()], ['https://new.example', '書きかけ', '新しい名前', jstDay(9) + ' 08 05']);

  /* そのまま保存しても、ほかの端末で変えた URL は消えない */
  R.click('#side [data-act="set-info"]');
  await until(() => company(R, id).loginId === '書きかけ');
  assert.equal(company(R, id).url, 'https://new.example');
  /* 保存した欄はもう書きかけではないので、次の変更も入る */
  await until(() => !R.w.document.querySelector('#busy.on'));
  await fromOther(R, id, ['setInfo', { url: 'https://new.example', loginId: 'もう一度' }]);
  await until(() => v('coId') === 'もう一度');

  /* 日時は、選び直していれば残す */
  R.$('#side #coDueH').value = '21';
  await fromOther(R, id, ['setDue', { dueAt: at(12, 7, 0), hasTime: true }]);
  assert.equal(due(), jstDay(9) + ' 21 05');
  assert.match(R.$('#side #coDueWrap .dtf-tv').textContent, /21:05/);
  R.stop();
});

test('予定の「終日」を付けた書きかけは、変更が届いて描き直しても、時刻を隠したままにする', async () => {
  const R = await boot({ width: 1200 });
  R.click(`.row[data-id="${R.ids.a}"]`);
  R.click('#side [data-act="tab"][data-v="events"]');
  R.click('#side #evAll');
  await fromOther(R, R.ids.a, ['setDue', { dueAt: at(9), hasTime: true }]);
  assert.equal(R.$('#side #evAll').checked, true);
  assert.ok(R.$('#side #evAtWrap').classList.contains('no-time'));
  assert.ok(R.$('#side #evEndWrap').classList.contains('no-time'));
  assert.equal(R.$('#side #evAtLab').textContent, '開始日');
  assert.equal(R.$('#side #evDailyWrap').style.display, 'none');
  R.stop();
});

test('進むボタンは、溶け込むのを待つ間にタブを替えても閉じても別の会社へ移っても、押した会社を進める', async () => {
  /* 進むボタンだけを、動きを出せるブラウザと同じにする（待ってから進むのはそのときだけ） */
  const press = (R, box) => { const b = R.$(box + ' .actbtn'); b.animate = () => ({}); b.click(); };
  for (const how of ['tab', 'close', 'redraw']) {
    const R = await boot();
    R.click(`.row[data-id="${R.ids.a}"]`);
    press(R, '#sheet');
    assert.equal(company(R, R.ids.a).status, 'todo');
    if (how === 'tab') R.click('#sheet [data-act="tab"][data-v="route"]');
    if (how === 'close') R.w.history.back();
    if (how === 'redraw') await fromOther(R, R.ids.a, ['setInfo', { url: 'https://z.example', loginId: '' }]);
    await until(() => company(R, R.ids.a).status === 'waiting');
    R.stop();
  }
  const R = await boot({ width: 1200 });
  R.click(`.row[data-id="${R.ids.a}"]`);
  press(R, '#side');
  R.click(`.row[data-id="${R.ids.b}"]`);
  await until(() => company(R, R.ids.a).status === 'waiting');
  assert.equal(company(R, R.ids.b).status, 'todo');
  assert.equal(R.$('#side').dataset.id, R.ids.b);
  R.stop();
});

test('選考ルート：指の操作が途中で取り消されたら（着信など）、並べ替えも削除もしない。離したときだけ決まる', async () => {
  const R = await boot({ seed: false });
  const { bindReorder } = await mod('ui/reorder.js');
  const list = R.d.createElement('div');
  for (let i = 0; i < 3; i++) {
    const row = R.d.createElement('div');
    row.className = 'rrow';
    row.dataset.i = String(i);
    row.appendChild(R.d.createElement('span')).className = 'rgrip';
    row.getBoundingClientRect = () => ({ top: i * 50, height: 50 });
    list.appendChild(row);
  }
  R.d.body.appendChild(list);
  const got = [];
  bindReorder(list, { onMove: (a, b) => got.push('動かす' + a + b), onRemove: (i) => got.push('消す' + i) });
  const fire = (el, type, x, y) => el.dispatchEvent(Object.assign(new R.w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }), { pointerId: 1 }));
  const row = list.children[0], grip = row.firstChild;
  const drag = async (end) => { fire(grip, 'pointerdown', 10, 10); fire(row, 'pointermove', 10, 90); await sleep(10); fire(row, end, 10, 90); };
  const swipe = async (end) => { fire(row, 'pointerdown', 200, 10); fire(row, 'pointermove', 150, 10); fire(row, 'pointermove', 40, 10); await sleep(10); fire(row, end, 40, 10); };
  await drag('pointercancel');
  await swipe('pointercancel');
  assert.deepEqual(got, []);
  assert.deepEqual([row.style.transform, row.className, R.d.body.classList.contains('route-dragging')], ['', 'rrow', false]);
  await drag('pointerup');
  await swipe('pointerup');
  assert.deepEqual(got, ['動かす01', '消す0']);
  R.stop();
});

/* 板を下へ引く。type は、終わりの知らせ（離した touchend か、取り消された touchcancel） */
function pullDown(R, type) {
  const card = R.$('#sheet .card');
  const fire = (t, y) => card.dispatchEvent(Object.assign(new R.w.Event(t, { bubbles: true, cancelable: true }), { touches: y == null ? [] : [{ clientX: 100, clientY: y }] }));
  fire('touchstart', 100); fire('touchmove', 120); fire('touchmove', 400); fire(type);
}

test('シート：引いている途中で取り消されたら閉じない。引き下げてすぐ別の板を開いても、その板は動きを付けて閉じる', async () => {
  const R = await boot();
  R.click(`.row[data-id="${R.ids.a}"]`);
  pullDown(R, 'touchcancel');
  await sleep(400);
  assert.ok(R.$('#sheet .card.detail'));
  assert.equal(R.$('#sheet .card').style.transform, '');

  pullDown(R, 'touchend');
  await sleep(50);
  R.click('[data-act="search"]');
  await until(() => R.$('#sheet #q'));
  await sleep(400);
  assert.ok(R.$('#sheet #q'), '前の板を片付けるときに、開いた板まで消えた');
  R.w.history.back();
  await until(() => R.$('#sheet .sheet.out'), 200);
  await until(() => !R.$('#sheet .sheet'));
  R.stop();
});

test('シート：前の板の「戻る」を待つ間に次の板を開いたら、その板は閉じずに、もう一度「戻る」で閉じる', async () => {
  const R = await boot();
  const { showSheet, closeSheet } = await mod('ui/sheet.js');
  const { html } = await mod('html.js');
  R.click(`.row[data-id="${R.ids.a}"]`);
  closeSheet();
  showSheet(html`<div class="sheet"><div class="card" id="次の板"></div></div>`);
  await sleep(450);
  assert.ok(R.$('#次の板'));
  R.w.history.back();
  await until(() => !R.$('#sheet .sheet'));
  R.stop();
});

test('スマホで会社を閉じている途中に別の会社を押したら、抜けきってからその会社を開く', async () => {
  const R = await boot();
  for (const how of ['back', 'pull']) {
    R.click(`.row[data-id="${R.ids.a}"]`);
    if (how === 'back') R.w.history.back(); else pullDown(R, 'touchend');
    await until(() => R.$('#sheet .sheet.out'));
    R.click(`.row[data-id="${R.ids.b}"]`);
    await until(() => R.$(`#sheet .sheet:not(.out) .card.detail[data-id="${R.ids.b}"]`));
    await sleep(450);
    assert.ok(R.$(`#sheet .card.detail[data-id="${R.ids.b}"]`), how + '：前の板と一緒に消えた');
    R.w.history.back();
    await until(() => !R.$('#sheet .sheet'));
  }
  R.stop();
});

test('日時のリールを開いている間に変更が届いても、選んだ日時が欄に入る。届いた分は閉じてから出す', async () => {
  const R = await boot({ width: 1200 });
  R.click(`.row[data-id="${R.ids.a}"]`);
  R.click('#side #coDueWrap .dtf-btn');
  await fromOther(R, R.ids.a, ['setInfo', { url: 'https://z.example', loginId: 'あとから' }], ['setDue', { dueAt: at(9), hasTime: true }]);
  assert.doesNotMatch(R.$('#side .idval').textContent, /あとから/);
  R.click(R.$$('.reelmenu .rq').find((b) => b.textContent === '今日 23:59'));
  R.click('.reelmenu .rdone');
  await until(() => /あとから/.test(R.$('#side .idval').textContent));
  assert.deepEqual(['D', 'H', 'M'].map((k) => R.$('#side #coDue' + k).value), [jstDay(0), '23', '59']);
  R.stop();
});

test('段階の行をつかんでいる間に届いた変更は、離したら出す。押している最中には描き直さない', async () => {
  const R = await boot({ width: 1200 });
  const names = () => R.$$('#side .rrow').map((r) => r.dataset.s);
  const fire = (type) => R.$('#side .rlist').dispatchEvent(new R.w.MouseEvent(type, { bubbles: true }));
  R.click(`.row[data-id="${R.ids.a}"]`);
  R.click('#side [data-act="tab"][data-v="route"]');
  const old = names();
  fire('pointerdown');
  R.d.body.classList.add('route-dragging');
  await fromOther(R, R.ids.a, ['setRoute', { route: ['ES', '面接', '最終面接'], stage: '' }]);
  assert.deepEqual(names(), old);

  /* 画面が古いままでも、押した名前の段階だけを消す。もう無い段階なら、何も消さずに知らせる */
  R.click(R.$$('#side [data-act="route-rm"]')[old.indexOf('面接')]);
  await until(() => company(R, R.ids.a).route.join() === 'ES,最終面接');
  await sleep(50);                                              // 消した返事が画面に届くまで
  R.click(R.$$('#side [data-act="route-rm"]')[old.indexOf('適性検査')]);
  assert.match(R.toast(), /ほかの端末で選考ルートが変わっています/);

  R.d.body.classList.remove('route-dragging');
  R.d.dispatchEvent(new R.w.Event('focusout'));
  await sleep(20);
  assert.deepEqual(names(), old, '押している最中に描き直した');
  fire('pointerup');
  await until(() => names().join() === 'ES,最終面接');
  assert.equal(company(R, R.ids.a).route.join(), 'ES,最終面接');
  R.stop();
});

test('ボタンを押している間に変更が届いても、離したときに押したことになる。届いた分は離してから出す', async () => {
  const R = await boot({ width: 1200 });
  const fire = (el, type) => el.dispatchEvent(new R.w.MouseEvent(type, { bubbles: true }));
  const name = () => R.$(`#view .row[data-id="${R.ids.a}"] .name`).textContent;
  R.click(`.row[data-id="${R.ids.a}"]`);
  const was = name();
  R.$('#side #coId').focus();
  const btn = R.$('#side .actbtn');
  fire(btn, 'pointerdown');
  R.$('#side #coId').blur();                                    // ボタンを押すと、入力欄からフォーカスが外れる
  await fromOther(R, R.ids.a, ['rename', { name: '押している間に変えた' }], ['setDue', { dueAt: at(9), hasTime: true }]);
  await sleep(200);
  assert.ok(btn.isConnected, '押しているボタンが入れ替わった');
  assert.equal(name(), was);
  fire(btn, 'pointerup');
  await sleep(20);                                              // 指では、click が少し遅れて届く
  assert.ok(btn.isConnected);
  btn.click();
  await until(() => company(R, R.ids.a).status === 'waiting');
  await until(() => name() === '押している間に変えた');

  /* 押しただけで click が来ないとき（スクロールを始めた・ほかの窓へ移った）も、届いた分は出す */
  for (const end of [() => fire(R.d.body, 'pointercancel'), () => R.w.dispatchEvent(new R.w.Event('blur'))]) {
    const next = name() + '2';
    fire(R.d.body, 'pointerdown');
    await fromOther(R, R.ids.a, ['rename', { name: next }]);
    await sleep(20);
    assert.notEqual(name(), next);
    end();
    await until(() => name() === next);
  }
  R.stop();
});

test('会社名の候補：選んですぐ追加してもドメインが入る。開き直したあとや別の名前には、前の候補のドメインを入れない', async () => {
  const web = async (url) => {
    if (url.includes('wbgetentities')) {
      await sleep(250);
      return { ok: true, json: async () => ({ entities: { Q1: { claims: { P856: [{ mainsnak: { datavalue: { value: 'https://www.sakura.example/' } } }] } } } }) };
    }
    return { ok: true, json: async () => (url.includes('wbsearchentities') ? { search: [{ id: 'Q1', label: 'さくら商事', description: '' }] } : {}) };
  };
  const R = await boot({ web });
  const pick = async () => {
    R.click('[data-act="add"]');
    await until(() => R.$('#sheet .sheet:not(.out) #nC'));
    R.$('#nC').value = 'さくら';
    R.$('#nC').dispatchEvent(new R.w.Event('input', { bubbles: true }));
    await until(() => R.$('#nCSug .sugopt'));
    R.click('#nCSug .sugopt');
  };
  await pick();
  R.$('#nC').value = 'べつの会社';
  await sleep(400);
  assert.equal(R.$('#nD').value, '');
  R.w.history.back();
  await until(() => !R.$('#sheet .sheet'));

  await pick();
  R.w.history.back();
  await until(() => !R.$('#sheet .sheet'), 600);
  R.click('[data-act="add"]');
  await sleep(400);
  assert.equal(R.$('#nD').value, '');
  R.w.history.back();
  await until(() => !R.$('#sheet .sheet'));

  await pick();
  R.click('[data-act="add-company"]');
  await until(() => R.T.api('getData', {}).companies.some((c) => c.name === 'さくら商事'));
  assert.equal(R.T.api('getData', {}).companies.find((c) => c.name === 'さくら商事').domain, 'sakura.example');
  R.stop();
});

test('ロゴ：自動で取り直している間に手で入れたら、手で入れたほうが残る', async () => {
  const R = await boot({ web: async () => { await sleep(120); return { ok: true, json: async () => ({}) }; } });
  R.click(`.row[data-id="${R.ids.a}"]`);
  R.click('#sheet [data-act="logo-get"]');
  await sleep(20);
  R.$('#sheet #logoUrl').value = 'https://logo.example/mine.png';
  R.click('#sheet [data-act="logo-set"]');
  await until(() => company(R, R.ids.a).logoManual);
  await sleep(900);
  assert.equal(company(R, R.ids.a).logo, 'https://logo.example/mine.png');
  assert.equal(company(R, R.ids.a).logoManual, true);
  assert.match(R.toast(), /ロゴを設定しました/);
  R.stop();
});

test('この会社の設定：閉じかけでもう一度押すと開き直す。閉じ終わる前に別の会社へ移っても、閉じたことを覚えている', async () => {
  const R = await boot({ width: 1200 });
  R.click(`.row[data-id="${R.ids.a}"]`);
  /* 高さを測る所で使う。jsdom の中にしか無いので、外からも呼べるようにする */
  global.getComputedStyle = R.w.getComputedStyle.bind(R.w);
  let last;
  const press = () => {
    const d = R.$('#side #setwrap');
    d.animate = () => { const a = { cancel() { setTimeout(() => a.oncancel && a.oncancel(), 0); } }; last = a; return a; };
    d.querySelector('summary').click();
    return d;
  };
  const d = press();
  last.onfinish();
  assert.equal(d.open, true);
  press();
  assert.ok(d.classList.contains('acc-closing'));
  press();
  assert.equal(d.classList.contains('acc-closing'), false);
  last.onfinish();
  await sleep(10);
  assert.equal(d.open, true);
  assert.equal(d.className, 'setwrap acc');
  press();
  R.click(`.row[data-id="${R.ids.b}"]`);
  assert.equal(R.$('#side #setwrap').open, false);
  delete global.getComputedStyle;
  R.stop();
});

test('先頭の締切が入力の途中で切れても、入力をやめたら一覧を組み直す', async () => {
  let cid;
  const R = await boot({ width: 1200, after: (T) => {
    cid = T.api('addCompany', { name: 'まもなく締切', stage: 'ES', dueAt: atMs(61000), logo: 'none' }).company.id;
  } });
  const real = Date.now;
  try {
    assert.equal(R.$('.hero').dataset.id, cid);
    R.click(`.row[data-id="${R.ids.b}"]`);
    const box = R.$('#side #coId');
    box.focus();
    Date.now = () => real() + 120000;
    await until(() => /期限切れ/.test(R.$('#heroCd').textContent));
    await sleep(1500);
    assert.match(R.$('#heroCd').textContent, /期限切れ/);
    box.blur();
    await until(() => R.$(`.lane[data-lane="wait"] .row[data-id="${cid}"]`), 2500);
    assert.notEqual(R.$('.hero').dataset.id, cid);
  } finally {
    Date.now = real;
    R.stop();
  }
});

test('つまみを引き切ったら、印を見せている間に Esc を押しても「はい」になる', async () => {
  const R = await boot();
  const { ask } = await mod('ui/dialog.js');
  const key = (el, k) => el.dispatchEvent(new R.w.KeyboardEvent('keydown', { key: k, bubbles: true }));
  const sure = ask({ message: '消しますか？', slide: '引いて削除', tone: 'red' });
  key(R.$('.slide-knob'), 'End');
  key(R.w, 'Escape');
  assert.equal(await sure, true);
  const not = ask({ message: '消しますか？', slide: '引いて削除', tone: 'red' });
  key(R.$('.dlgwrap:not(.out) .slide-knob'), 'ArrowRight');
  key(R.w, 'Escape');
  assert.equal(await not, false);
  R.stop();
});

test('ガラスを使えないときのつまみ：途中で取り消されたら、引いた先を選ばない', async () => {
  const R = await boot({ seed: false });
  const { attachLiquid } = await mod('ui/liquid.js');
  const host = R.d.createElement('div');
  ['zA', 'zB'].forEach((id, i) => {
    const b = R.d.createElement('button');
    b.id = id;
    Object.defineProperty(b, 'offsetLeft', { value: i * 100 });
    host.appendChild(b);
  });
  host.appendChild(R.d.createElement('i')).className = 'pill';
  R.d.body.appendChild(host);
  const got = [];
  const off = attachLiquid(host, ['zA', 'zB'], (i) => got.push(i), (i) => i === 0);
  const fire = (type, x) => host.dispatchEvent(new R.w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x }));
  for (const end of ['pointercancel', 'pointerup']) {
    fire('pointerdown', 20);
    await sleep(200);
    fire('pointermove', 110);
    fire(end, 110);
  }
  assert.deepEqual(got, [1]);
  off();
  R.stop();
});
