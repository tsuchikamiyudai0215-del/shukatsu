/*
 * 端末内保存・同期・外部サービスの OFF・「アカウント」の画面のテスト。
 * jsdom の上で本物の画面のコードを起動する（選考の操作は ui.test.js）。
 * 同期先は本物の Worker（worker/src/index.js）を同じプロセスで動かす。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM, VirtualConsole } = require('jsdom');
const { mk } = require('./gas_mock.js');

const PAGE = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const Domain = require('../shared/domain.js');
const GAS_EP = 'https://script.google.com/macros/s/test/exec';
/* 公開しているページの見立てなので、同期先は https の workers.dev（手元の http は使えない） */
const SYNC_EP = 'https://sync-test.example.workers.dev';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const imp = (p) => import(pathToFileURL(path.join(__dirname, p)).href);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('待っても変わらなかった');
    await sleep(10);
  }
}

let main, W, D1, e2ee;
const running = new Set();
test.afterEach(() => { for (const R of Array.from(running)) R.stop(); });

/* 端末内の保存に、画面を開く前から会社を入れておく（前に使っていた端末のつもり） */
async function seedLocal(ls, list) {
  const backend = await imp('../js/local/backend.js');
  const db = await imp('../js/local/db.js');
  const keep = global.window;
  global.window = { localStorage: ls };
  global.Domain = Domain;
  db.reset();
  const out = list.map((f) => backend.route('addCompany', f).company);
  db.reset();
  global.window = keep;
  return out;
}

async function boot(opts = {}) {
  if (!W) {
    W = await imp('../../worker/src/index.js');
    D1 = await imp('../../worker/test/d1.js');
    e2ee = await imp('../js/e2ee.js');
  }
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push(e.message));
  const dom = new JSDOM(PAGE, { url: 'https://example.github.io/shukatsu/v2/' + (opts.hash || ''), pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window;
  global.window = w;
  global.document = w.document;
  global.Domain = Domain;
  w.Domain = Domain;
  global.requestAnimationFrame = (f) => setTimeout(f, 0);
  global.cancelAnimationFrame = (t) => clearTimeout(t);
  Object.defineProperty(w, 'innerWidth', { value: 390, configurable: true });
  w.scrollTo = () => {};
  w.confirm = opts.confirm || (() => true);
  w.CSS = { escape: (s) => String(s).replace(/[^\w-]/g, (c) => '\\' + c) };
  const images = [];
  w.Image = class { set src(v) { images.push(v); if (v) setTimeout(() => this.onerror && this.onerror(), 0); } };
  const clip = { text: null, paste: '' };
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async (t) => { clip.text = t; }, readText: async () => clip.paste }, configurable: true });
  if (opts.ua) Object.defineProperty(w.navigator, 'userAgent', { value: opts.ua, configurable: true });
  const reloads = [];
  const ls = w.localStorage;
  /* 多くのテストは、最初の画面（ログイン・この端末だけで使う）を通ったあとから始める */
  if (!opts.fresh) ls.setItem('sk2_welcomed', '1');
  for (const [k, v] of Object.entries(opts.ls || {})) ls.setItem(k, v);
  if (opts.seed) await seedLocal(ls, opts.seed);

  /* 送り先ごとに記録する。外へ出た問い合わせを確かめるため */
  const sent = [];
  const env = opts.env || { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const net = { down: !!opts.offline };
  const T = opts.gas || null;
  w.fetch = async (url, o = {}) => {
    const u = String(url);
    sent.push({ url: u, body: o.body, headers: o.headers || {} });
    if (net.down) throw new TypeError('offline');
    if (u.startsWith(SYNC_EP)) {
      const req = new Request(u, { method: o.method, headers: Object.assign({ Origin: 'https://example.github.io' }, o.headers), body: o.body });
      return W.handle(req, D1.invocation(Object.assign({ ALLOWED_ORIGINS: 'https://example.github.io' }, env)));
    }
    if (u.startsWith('https://script.google.com/') && T) {
      const text = T.ctx.route_(JSON.parse(o.body));
      return { ok: true, status: 200, text: async () => text };
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' };
  };
  const sync = await imp('../js/sync/engine.js');
  /* 実際に決めてある同期先は外し、作り物の同期先を使う */
  sync.SYNC_ENDPOINTS.length = 0;
  sync.SIGNUP.open = !!opts.signup;
  sync.setFetch(null);
  if (!main) main = await imp('../js/main.js');
  (await imp('../js/views/detail.js')).setUndoWait(0);
  const d = w.document;
  const $ = (s) => d.querySelector(s);
  const $$ = (s) => Array.from(d.querySelectorAll(s));
  const answer = () => {
    const box = d.querySelector('.dlgwrap:not(.out) .dlg');
    if (!box) return false;
    const ok = w.confirm(box.querySelector('.dlg-m').textContent, box);
    const knob = box.querySelector('.slide-knob');
    if (ok && knob) knob.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    else box.querySelector(ok ? '.dlg-ok' : '.dlg-no').click();
    return true;
  };
  const app = main.start();
  /* 起動の途中で出る確かめ（連携リンクで開いたときの「統合か置き換えか」）にも答える。答えないと起動が終わらない */
  const auto = setInterval(answer, 5);
  try { await app.ready; } finally { clearInterval(auto); }
  /* 確かめが出るのを待って答える（裏で動く処理の確かめ用） */
  const answerWhenAsked = async () => { await until(() => d.querySelector('.dlgwrap:not(.out) .dlg')); answer(); await sleep(0); };
  const click = (el) => { if (typeof el === 'string') el = $(el); assert.ok(el, 'ボタンが無い'); el.click(); answer(); };
  const R = {
    w, d, $, $$, click, reloads, answer, answerWhenAsked, sent, net, env, clip, images, errors, app, sync, T,
    rows: () => $$('#view .row .name').map((n) => n.textContent),
    toast: () => $('#toast').textContent,
    db: () => JSON.parse(ls.getItem('sk2_db') || '{"recs":[]}').recs,
    stop: () => { if (!running.has(R)) return; running.delete(R); app.stop(); w.close(); }
  };
  running.add(R);
  return R;
}

/* 「アカウント」を閉じて、シートが消えるまで待つ */
async function closeData(R) {
  R.click('#sheet [data-act="d-close"]');
  await until(() => !R.$('#sheet .sheet'));
}

async function openData(R) {
  R.click('#tb-pass');
  await until(() => R.$('[data-act="data-open"]'));
  R.click('[data-act="data-open"]');
  await until(() => R.$('.dataBox'));
  /* 読み込み直しの代わりを差し込む（jsdom は読み込み直せないため）。main.js が入れた分のあとで上書きする */
  (await imp('../js/views/data.js')).setDataHooks({ reload: () => R.reloads.push(1) });
}

// ============================================================

test('初めての端末：最初の画面から「この端末だけで使う」で、ログインも接続設定も無しで始まる。外へは何も問い合わせない', async () => {
  const R = await boot({ fresh: true });
  assert.ok(R.$('.welcome form[data-submit="d-login"]'), 'ログインの欄がそのまま出る');
  assert.equal(R.$('#tabbar').style.display, 'none');
  assert.ok(!R.$('[data-act="w-signup"]'), '登録を受け付けていない間は、登録のボタンを出さない');
  R.$('#dLoginId').value = '入力の途中';
  R.w.dispatchEvent(new R.w.Event('resize'));
  assert.equal(R.$('#dLoginId').value, '入力の途中');
  R.click('[data-act="w-skip"]');
  await until(() => R.$('#view'));
  assert.equal(R.$('#tabbar').style.display, '');
  assert.match(R.$('#view').textContent, /まだ会社が登録されていません/);
  assert.notEqual(R.w.localStorage.getItem('sk2_ext'), '1', '外部サービスは最初 OFF');
  /* 外の画像を読ませない制限が足されている */
  assert.match(R.$('#cspNoExt').getAttribute('content'), /img-src 'self' data: blob:/);
  await sleep(30);
  assert.deepEqual(R.sent, []);
  R.stop();
});

test('端末内：オフラインでも追加・状態の変更・削除がすぐ画面に出て、端末に残る（同期していればあとで送る）', async () => {
  const R = await boot({ offline: true });
  R.click('[data-act="add"]');
  await until(() => R.$('#nC'));
  R.$('#nC').value = 'オフライン工業';
  R.click('[data-act="add-company"]');
  await until(() => R.rows().includes('オフライン工業'));
  const c = R.db().find((x) => x.kind === 'c');
  assert.match(c.id, UUID);
  assert.equal(c.dirty, true, '未送信キューに積まれている');
  /* 詳細から「完了にして結果待ちへ」 */
  R.click(R.$(`.row[data-id="${c.id}"]`));
  await until(() => R.$('[data-act="done"]'));
  R.click('[data-act="done"]');
  await until(() => R.db().find((x) => x.id === c.id).data.status === 'waiting');
  /* 閉じて開き直しても残る */
  R.stop();
  const R2 = await boot({ offline: true, ls: Object.fromEntries(Object.entries({ sk2_db: R.w.localStorage.getItem('sk2_db'), sk2_ext: '0' })) });
  await until(() => R2.rows().length);
  assert.deepEqual(R2.rows(), ['オフライン工業']);
  R2.stop();
});

test('XSS：会社名や URL に HTML を入れても、文字として出すだけで動かない', async () => {
  const evil = '<img src=x onerror="window.__pwned=1">"><script>window.__pwned=2</script>';
  const R = await boot({ seed: [{ name: evil, stage: 'ES', url: 'https://a.example/"><script>window.__pwned=3</script>' }] });
  await until(() => R.rows().length);
  assert.equal(R.rows()[0], Domain.shortName(evil));
  assert.equal(R.$$('#view img[src="x"]').length, 0);
  assert.equal(R.$$('#view script').length, 0);
  R.click('#view .row');
  await until(() => R.$('#sheet .sheet') || R.$('#side .card'));
  assert.equal(R.w.__pwned, undefined);
  assert.equal(R.$$('a[href^="javascript:"]').length, 0);
  R.stop();
});

test('外部サービス OFF：保存してあるロゴの URL も読みに行かず頭文字にする。ロゴ探しも会社名の候補も問い合わせない', async () => {
  const R = await boot({ seed: [{ name: 'ロゴの会社', stage: 'ES', domain: 'example.co.jp' }] });
  await until(() => R.rows().length);
  assert.ok(R.$('#view .row .logo.mono'));
  assert.equal(R.$$('#view .logo img').length, 0);
  /* 追加の画面で会社名を打っても、Wikidata へは送らない */
  R.click('[data-act="add"]');
  await until(() => R.$('#nC'));
  R.$('#nC').value = 'トヨタ';
  R.$('#nC').dispatchEvent(new R.w.Event('input', { bubbles: true }));
  await sleep(600);
  assert.deepEqual(R.sent.map((x) => x.url), []);
  assert.deepEqual(R.images, []);
  R.stop();
});

test('外部サービス：ON にするには確かめてから読み込み直す。OFF にするとすぐ外の画像を止める', async () => {
  const R = await boot({ ls: { sk2_ext: '1' } });
  assert.equal(R.$('#cspNoExt'), null);
  await openData(R);
  const sw = () => R.$('[data-change="d-ext"]');
  assert.equal(sw().checked, true);
  R.click(sw());
  await until(() => R.w.localStorage.getItem('sk2_ext') === '0');
  assert.ok(R.$('#cspNoExt'));
  /* 確かめでやめたら、スイッチも戻る */
  const yes = R.w.confirm;
  R.w.confirm = () => false;
  R.click(sw());
  await R.answerWhenAsked();
  await until(() => !sw().checked);
  assert.equal(R.w.localStorage.getItem('sk2_ext'), '0');
  R.w.confirm = yes;
  R.click(sw());
  await R.answerWhenAsked();
  await until(() => R.reloads.length);
  assert.equal(R.w.localStorage.getItem('sk2_ext'), '1');
  assert.equal(R.reloads.length, 1);
  R.stop();
});

test('アカウント：記録タブの下から開いて戻れる。ログイン・外で探すスイッチ・バックアップ・説明と免責が並び、同期していなければカレンダーとログアウトは出さない', async () => {
  const R = await boot();
  await openData(R);
  const text = R.$('.dataBox').textContent;
  for (const s of ['ログインと同期', 'ロゴと会社名を外で探す', 'バックアップ', '説明と免責', '元に戻す方法はありません']) assert.ok(text.includes(s), s);
  for (const s of ['カレンダーに自動で登録', 'ほかの端末をつなぐQR', 'ログアウト']) assert.ok(!text.includes(s), s);
  /* 詳細と同じシートで出し、後ろの画面は残しておく */
  assert.ok(R.$('#sheet .sheet > .card.dataView'));
  assert.ok(R.$('#view .ptitle') || R.$('#view'));
  assert.ok(R.$('#tabbar').classList.contains('sheet-hidden'));
  await closeData(R);
  assert.ok(!R.$('#tabbar').classList.contains('sheet-hidden'));
  R.stop();
});

test('アカウント：Esc と、外側を押したときも閉じる。描き直しても開いたままで、スクロールの位置を保つ', async () => {
  const R = await boot({ seed: [{ name: 'A社', stage: 'ES' }] });
  const view = R.$('#view');
  await openData(R);
  R.d.dispatchEvent(new R.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await until(() => !R.$('#sheet .sheet'));
  await openData(R);
  const sheet = R.$('#sheet .sheet');
  sheet.dispatchEvent(new R.w.Event('pointerdown', { bubbles: true }));
  sheet.dispatchEvent(new R.w.MouseEvent('click', { bubbles: true }));
  await until(() => !R.$('#sheet .sheet'));
  await openData(R);
  const box = R.$('.dataBox');
  box.scrollTop = 120;
  R.$('details[data-key="backup"]').open = true;
  (await imp('../js/views/data.js')).renderData();
  assert.equal(R.$('.dataBox'), box, '箱は作り直さない');
  assert.equal(box.scrollTop, 120);
  assert.deepEqual(R.$$('.dataBox details[open]').map((d) => d.dataset.key), ['backup'], '開いた行は開いたまま');
  assert.ok(view.isConnected, '後ろの一覧は作り直さない');
  R.stop();
});

test('同期を始める：鍵を自動で作り、暗号化して送る。リンクは # の後ろに鍵を置き、コピーする前に確かめる', async () => {
  const R = await boot({ seed: [{ name: '同期する会社', stage: 'ES', pw: 'sync-pw' }] });
  await openData(R);
  R.$('#dEp').value = 'https://evil.example';
  R.click('[data-act="d-sync-new"]');
  assert.match(R.toast(), /workers\.dev/);
  R.$('#dEp').value = SYNC_EP;
  R.click('[data-act="d-sync-new"]');
  await until(() => R.sent.some((x) => x.url === SYNC_EP + '/v1/sync'));
  await until(() => R.$('.dataBox') && /同期は最新です/.test(R.$('.dataBox').textContent));
  const req = R.sent.find((x) => x.url === SYNC_EP + '/v1/sync');
  assert.match(req.headers.Authorization, /^Bearer [A-Za-z0-9_-]{43}$/);
  const key = R.w.localStorage.getItem('sk2_sync_key');
  assert.match(key, /^[A-Za-z0-9_-]{43}$/);
  for (const s of ['同期する会社', 'sync-pw', key]) assert.ok(!req.body.includes(s), s);
  R.click('[data-act="d-sync-link"]');
  await until(() => R.clip.text);
  assert.ok(R.clip.text.startsWith('https://example.github.io/shukatsu/v2/#sync=' + key + '&ep='));
  R.stop();
});

test('連携リンクで開く：読んだらすぐ URL から鍵を消す。手元にデータがあれば統合か置き換えかを聞き、統合なら両方を残す', async () => {
  const env = { DB: null, OPEN_REGISTRATION: '1' };
  const key = (await imp('../js/e2ee.js')).newSyncKey();
  /* 先に別の端末（A）が同期を始めて、1社を送っておく */
  const A = await boot({ seed: [{ name: 'A の会社', stage: 'ES' }] });
  env.DB = A.env.DB;
  A.w.localStorage.setItem('sk2_sync_ep', SYNC_EP);
  A.w.localStorage.setItem('sk2_sync_key', key);
  A.w.localStorage.setItem('sk2_sync_meta', '{"cursor":0}');
  (await imp('../js/local/db.js')).reset();
  await A.sync.syncNow('test');
  A.stop();
  /* B：手元に別の会社があり、リンクで開く */
  const asked = [];
  const B = await boot({ env, seed: [{ name: 'B の会社', stage: 'ES' }], hash: '#sync=' + key + '&ep=' + encodeURIComponent(SYNC_EP), confirm: (m) => { asked.push(m); return true; } });
  assert.equal(B.w.location.hash, '', 'フラグメントは消した');
  assert.ok(!B.w.location.href.includes(key));
  await until(() => B.rows().length === 2);
  assert.deepEqual(B.rows().sort(), ['A の会社', 'B の会社']);
  assert.ok(asked.some((m) => /統合/.test(m)));
  assert.equal(B.w.localStorage.getItem('sk2_sync_key'), key);
  B.stop();
});

test('連携リンクで開く：「置き換え」はつまみを引いて確かめてから、この端末の分を消してつなぐ先の分だけにする', async () => {
  const key = (await imp('../js/e2ee.js')).newSyncKey();
  const A = await boot({ seed: [{ name: 'クラウドの会社', stage: 'ES' }] });
  A.w.localStorage.setItem('sk2_sync_ep', SYNC_EP);
  A.w.localStorage.setItem('sk2_sync_key', key);
  (await imp('../js/local/db.js')).reset();
  await A.sync.syncNow('test');
  const env = A.env;
  A.stop();
  /* つなぐ先の確かめは「つなぐ」、統合か置き換えかは「置き換える」、消してよいかは引いて決める */
  const seen = new Map();
  const B = await boot({ env, seed: [{ name: '消える会社', stage: 'ES' }], hash: '#sync=' + key + '&ep=' + encodeURIComponent(SYNC_EP),
    confirm: (m, box) => { if (!seen.has(box)) seen.set(box, !/統合/.test(m)); return seen.get(box); } });
  await until(() => B.rows().length === 1 && B.rows()[0] === 'クラウドの会社');
  assert.equal(seen.size, 3);
  assert.match([...seen.keys()].map((b) => b.textContent).join(), /引いて置き換え/);
  B.stop();
});

test('連携リンク：形の違う鍵（人が打った合言葉など）は受け付けず、URL からは消す', async () => {
  const R = await boot({ hash: '#sync=password123&ep=' + encodeURIComponent(SYNC_EP) });
  assert.equal(R.w.location.hash, '');
  await until(() => /同期キー/.test(R.toast()));
  assert.equal(R.w.localStorage.getItem('sk2_sync_key'), null);
  R.stop();
});

test('バックアップ：JSON で書き出し、パスワードは選んだときだけ。読み込むと id を振り直して統合する', async () => {
  const R = await boot({ seed: [{ name: '書き出す会社', stage: 'ES', pw: 'bk-pw' }] });
  const blobs = [];
  R.w.URL.createObjectURL = (b) => { blobs.push(b); return 'blob:x'; };
  R.w.URL.revokeObjectURL = () => {};
  await openData(R);
  R.click('[data-act="d-export"]');
  await until(() => blobs.length === 1);
  const plain = JSON.parse(await blobs[0].text());
  assert.equal(plain.format, 'shukatsu-board-export');
  assert.equal(plain.companies[0].name, '書き出す会社');
  assert.ok(!JSON.stringify(plain).includes('bk-pw'));
  R.$('#dPwExport').checked = true;
  R.click('[data-act="d-export"]');
  await until(() => blobs.length === 2);
  assert.ok((await blobs[1].text()).includes('bk-pw'));
  /* 読み込む（別の端末の書き出しのつもりで、名前を変えて） */
  const other = JSON.parse(JSON.stringify(plain));
  other.companies[0].name = '読み込んだ会社';
  const file = new R.w.File([JSON.stringify(other)], 'b.json', { type: 'application/json' });
  const input = R.$('#dFile');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new R.w.Event('change', { bubbles: true }));
  await R.answerWhenAsked();
  await until(() => /読み込みました/.test(R.toast()));
  R.click('#tb-list');
  await until(() => R.rows().length === 2);
  const ids = R.db().filter((x) => x.kind === 'c').map((x) => x.id);
  assert.equal(new Set(ids).size, 2);
  /* 元の会社はそのまま。読み込んだ分は、書き出した id ではなく新しい id で入る */
  assert.equal(ids.filter((x) => x === other.companies[0].id).length, 1);
  const added = R.db().find((x) => x.kind === 'c' && x.data.name === '読み込んだ会社');
  assert.notEqual(added.id, other.companies[0].id);
  assert.match(added.id, UUID);
  R.stop();
});

test('クラウドのデータを完全に消す：つまみを引いて確かめ、サーバーの行を消して同期を止める。端末のデータは残る', async () => {
  const key = (await imp('../js/e2ee.js')).newSyncKey();
  const R = await boot({ seed: [{ name: '残る会社', stage: 'ES' }], ls: { sk2_sync_ep: SYNC_EP, sk2_sync_key: key } });
  await until(() => R.env.DB.raw.prepare('SELECT COUNT(*) AS n FROM records').get().n === 1);
  await openData(R);
  R.click('[data-act="d-cloud-delete"]');
  await until(() => R.env.DB.raw.prepare('SELECT COUNT(*) AS n FROM records').get().n === 0);
  await until(() => R.w.localStorage.getItem('sk2_sync_key') == null);
  await closeData(R);
  await until(() => R.$('[data-act="page"]') && R.rows !== null);
  R.click('#tb-list');
  await until(() => R.rows().length);
  assert.deepEqual(R.rows(), ['残る会社']);
  R.stop();
});

// ============================================================
// 監査で見つかったもの
// ============================================================

test('監査 H2：データの無い端末でも、連携リンクを開いただけではつながない。つなぐ先を見せて確かめ、やめたら何も残さない', async () => {
  const key = (await imp('../js/e2ee.js')).newSyncKey();
  const evil = 'https://evil.workers.dev';
  const asked = [];
  const R = await boot({ hash: '#sync=' + key + '&ep=' + encodeURIComponent(evil), confirm: (m) => { asked.push(m); return false; } });
  assert.equal(R.w.location.hash, '');
  assert.equal(asked.length, 1);
  assert.ok(asked[0].includes(evil), 'つなぐ先の URL を見せる');
  assert.match(asked[0], /自分の端末で作ったリンクでなければ/);
  assert.equal(R.w.localStorage.getItem('sk2_sync_key'), null);
  assert.equal(R.w.localStorage.getItem('sk2_sync_ep'), null);
  assert.deepEqual(R.sent, []);
  R.stop();
});

test('監査 H2：同期している端末で別の同期先のリンクを開くと、今の同期をやめることを赤い確かめで知らせる', async () => {
  const key = (await imp('../js/e2ee.js')).newSyncKey();
  const other = (await imp('../js/e2ee.js')).newSyncKey();
  const boxes = [];
  const R = await boot({ ls: { sk2_sync_ep: SYNC_EP, sk2_sync_key: key }, confirm: (m, box) => { boxes.push(box); return false; } });
  R.w.location.hash = '#sync=' + other + '&ep=' + encodeURIComponent(SYNC_EP);
  R.w.dispatchEvent(new R.w.HashChangeEvent('hashchange'));
  await R.answerWhenAsked();
  assert.equal(boxes.length, 1);
  assert.equal(R.w.location.hash, '', '開いたままでも、読んだら URL から消す');
  assert.ok(boxes[0].querySelector('.dlg-ok.red'));
  assert.match(boxes[0].textContent, /今の同期/);
  assert.equal(R.w.localStorage.getItem('sk2_sync_key'), key, 'やめたら今の同期のまま');
  R.stop();
});

test('監査（低）：連携リンクの欄は伏せ字。控えのある起動で同期を2回走らせない', async () => {
  const key = (await imp('../js/e2ee.js')).newSyncKey();
  const R0 = await boot({ seed: [{ name: '控えのある会社', stage: 'ES' }], ls: { sk2_sync_ep: SYNC_EP, sk2_sync_key: key } });
  await until(() => R0.rows().length);
  await sleep(50);
  const ls = {};
  for (let i = 0; i < R0.w.localStorage.length; i++) { const k = R0.w.localStorage.key(i); ls[k] = R0.w.localStorage.getItem(k); }
  const env = R0.env;
  R0.stop();
  /* 控え（sk2_cache）がある2回目の起動 */
  const R = await boot({ ls, env });
  await until(() => R.rows().length);
  await sleep(100);
  assert.equal(R.sent.filter((x) => x.url.endsWith('/v1/sync')).length, 1);
  R.stop();
  const R2 = await boot();
  await openData(R2);
  assert.equal(R2.$('#dLink').type, 'password');
  R2.stop();
});

test('監査（低）：外部サービスを OFF にすると、Wikidata・Wikipedia への送り先も止める', async () => {
  const R = await boot();
  const c = R.$('#cspNoExt').getAttribute('content');
  assert.match(c, /connect-src 'self' https:\/\/script\.google\.com/);
  assert.doesNotMatch(c, /wikidata|wikipedia/);
  R.stop();
});

// ============================================================
// QR でつなぐ
// ============================================================

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

test('QR：同期している端末で出すと、連携リンクの QR が出る。しまう・裏に回る・画面を閉じると消える', async () => {
  const key = (await imp('../js/e2ee.js')).newSyncKey();
  const R = await boot({ ls: { sk2_sync_ep: SYNC_EP, sk2_sync_key: key } });
  await openData(R);
  assert.ok(!R.$('.dqr'), '最初は出さない');
  R.click('[data-act="d-sync-qr"]');
  await until(() => R.$('.dqr svg path'));
  const qr = await imp('../js/qr.js');
  const link = 'https://example.github.io/shukatsu/v2/#sync=' + key + '&ep=' + encodeURIComponent(SYNC_EP);
  assert.equal(R.$('.dqr path').getAttribute('d'), qr.qrPath(qr.makeQr(link)));
  assert.match(R.$('.dataBox').textContent, /写真に撮られ/);
  R.click('[data-act="d-sync-qr"]');
  assert.ok(!R.$('.dqr'));
  R.click('[data-act="d-sync-qr"]');
  /* 裏に回ったらしまう */
  Object.defineProperty(R.d, 'hidden', { value: true, configurable: true });
  R.d.dispatchEvent(new R.w.Event('visibilitychange'));
  assert.ok(!R.$('.dqr'), '裏に回ったらしまう');
  Object.defineProperty(R.d, 'hidden', { value: false, configurable: true });
  R.click('[data-act="d-sync-qr"]');
  assert.ok(R.$('.dqr'));
  await closeData(R);
  await openData(R);
  assert.ok(!R.$('.dqr'), '開き直したら出ていない');
  R.stop();
});

test('QR：コピーしたリンクでつなぐ。つなぐ先を確かめてからつなぐ。何もコピーしていなければ欄に貼るよう知らせる', async () => {
  const key = (await imp('../js/e2ee.js')).newSyncKey();
  const R = await boot({});
  await openData(R);
  R.click('[data-act="d-sync-paste"]');
  await until(() => /コピーした連携リンクが見つかりません/.test(R.toast()));
  R.clip.paste = '  https://example.github.io/shukatsu/v2/#sync=' + key + '&ep=' + encodeURIComponent(SYNC_EP) + ' ';
  R.click('[data-act="d-sync-paste"]');
  await R.answerWhenAsked();
  await until(() => R.w.localStorage.getItem('sk2_sync_key') === key);
  assert.equal(R.w.localStorage.getItem('sk2_sync_ep'), SYNC_EP);
  await until(() => R.sent.some((x) => x.url === SYNC_EP + '/v1/sync'));
  R.stop();
});

test('前に GAS でつないでいた端末：最初の画面から始まり、ログインすれば同じデータになる。GAS には何も送らず、一覧の控えは消す', async () => {
  const key = (await imp('../js/e2ee.js')).newSyncKey();
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const A = await boot({ env, seed: [{ name: '両方にある会社', stage: 'ES' }], ls: { sk2_sync_ep: SYNC_EP, sk2_sync_key: key } });
  await A.sync.syncNow('test');
  A.stop();
  const B = await boot({ env, fresh: true, ls: { sk2_mode: 'gas', sk2_ep: GAS_EP, sk2_key: 'k', sk2_cache: '{"companies":[{"id":"c_1","name":"両方にある会社"}],"events":[]}' } });
  assert.ok(B.$('.welcome'));
  B.click('[data-act="w-skip"]');
  await until(() => B.$('#view'));
  await openData(B);
  B.clip.paste = 'https://example.github.io/shukatsu/v2/#sync=' + key + '&ep=' + encodeURIComponent(SYNC_EP);
  B.click('[data-act="d-sync-paste"]');
  await B.answerWhenAsked();
  await until(() => B.db().length);
  assert.deepEqual(B.db().filter((x) => x.kind === 'c').map((x) => x.data.name), ['両方にある会社']);
  assert.ok(!B.sent.some((x) => x.url.startsWith('https://script.google.com/')));
  B.stop();
  const C = await boot({ env, ls: { sk2_mode: 'gas', sk2_cache: '{}' } });
  assert.equal(C.w.localStorage.getItem('sk2_cache'), null);
  C.stop();
});

test('QR：iPhone の Safari で開いたら、ホーム画面のアプリでつなぐかを聞く。アプリでならリンクをコピーするだけでつながない', async () => {
  const key = (await imp('../js/e2ee.js')).newSyncKey();
  const hash = '#sync=' + key + '&ep=' + encodeURIComponent(SYNC_EP);
  const asked = [];
  const R = await boot({ ua: IPHONE, hash, confirm: (m) => { asked.push(m); return true; } });
  await until(() => R.clip.text);
  assert.match(asked[0], /ホーム画面のアプリ/);
  assert.equal(R.clip.text, 'https://example.github.io/shukatsu/v2/' + hash);
  assert.equal(R.w.localStorage.getItem('sk2_sync_key'), null);
  assert.equal(R.w.location.hash, '');
  R.stop();
  /* 「このページでつなぐ」なら、いつもの確かめに進む */
  const asked2 = [];
  const R2 = await boot({ ua: IPHONE, hash, confirm: (m) => { asked2.push(m); return asked2.length > 1; } });
  await until(() => R2.w.localStorage.getItem('sk2_sync_key') === key);
  assert.match(asked2[1], /つなぐ先/);
  R2.stop();
});

test('QR：user_id をコピーすると、worker/scripts/user-id.mjs と同じ値になる', async () => {
  const e = await imp('../js/e2ee.js');
  const key = e.newSyncKey();
  const R = await boot({ ls: { sk2_sync_ep: SYNC_EP, sk2_sync_key: key } });
  await openData(R);
  R.click('[data-act="d-uid"]');
  await until(() => R.clip.text);
  assert.equal(R.clip.text, await W.sha256Hex((await e.deriveKeys(key)).token));
  assert.match(R.clip.text, /^[0-9a-f]{64}$/);
  R.stop();
});

test('QR：同期先を1つに決めてあれば、URL を入れずに始められ、連携リンクにも同期先を載せない', async () => {
  const R = await boot({ seed: [{ name: '既定の会社', stage: 'ES' }] });
  R.sync.SYNC_ENDPOINTS.push(SYNC_EP);
  try {
    await openData(R);
    await closeData(R);
    await openData(R);
    assert.ok(!R.$('#dEp'), 'URL の欄を出さない');
    R.click('[data-act="d-sync-new"]');
    await until(() => R.$('.dataBox') && /同期は最新です/.test(R.$('.dataBox').textContent));
    const key = R.w.localStorage.getItem('sk2_sync_key');
    R.click('[data-act="d-sync-link"]');
    await until(() => R.clip.text);
    assert.equal(R.clip.text, 'https://example.github.io/shukatsu/v2/#sync=' + key);
    assert.deepEqual(R.sync.parseLink('#sync=' + key), { key, ep: SYNC_EP });
    assert.equal(R.sync.parseLink('#sync=' + key + '&ep=' + encodeURIComponent('https://evil.workers.dev')).error, '同期先の URL が正しくありません。');
  } finally {
    R.sync.SYNC_ENDPOINTS.length = 0;
  }
  R.stop();
});

// ============================================================
// 総点検で見つけた所
// ============================================================

test('総点検：端末の容量が足りないときは、追加も読み込みも「書き込めませんでした」と出し、画面も元のまま', async () => {
  const R = await boot({ seed: [{ name: '前からある会社', stage: 'ES' }] });
  const P = R.w.Storage.prototype;
  const real = P.setItem;
  P.setItem = function (k, v) { if (k === 'sk2_db') throw new Error('QuotaExceededError'); return real.call(this, k, v); };
  R.click('.row');
  await until(() => R.$('[data-act="done"]'));
  R.click('[data-act="done"]');
  await until(() => /容量が足りず/.test(R.toast()));
  await until(() => R.$('[data-act="done"]'), 3000);
  assert.equal(R.db().find((x) => x.kind === 'c').data.status, 'todo');
  await openData(R);
  const file = new R.w.File([JSON.stringify({ companies: [{ name: '入らない会社', stage: 'ES' }] })], 'b.json', { type: 'application/json' });
  const input = R.$('#dFile');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  R.$('#toast').textContent = '';
  input.dispatchEvent(new R.w.Event('change', { bubbles: true }));
  await R.answerWhenAsked();
  await until(() => /容量が足りず/.test(R.toast()));
  assert.equal(R.db().filter((x) => x.kind === 'c').length, 1);
  P.setItem = real;
  R.stop();
});

/* フォームの送信。ボタンを押すのと同じ */
const submit = (R, name) => R.$(`form[data-submit="${name}"] button[type="submit"]`).click();

test('ログイン：1台目で ID とパスワードを決め、まっさらな2台目は最初の画面でログインするだけでデータが出る', async () => {
  const env = { DB: D1 ? D1.makeD1() : null, OPEN_REGISTRATION: '1' };
  const A = await boot({ env, seed: [{ name: 'ログインの会社', stage: 'ES', pw: 'my-pw' }] });
  await openData(A);
  A.$('#dEp').value = SYNC_EP;
  A.click('[data-act="d-sync-new"]');
  await until(() => A.$('form[data-submit="d-login-set"]') && /同期は最新です/.test(A.$('.dataBox').textContent));
  assert.equal(A.$('#dLoginPw').getAttribute('autocomplete'), 'new-password');
  A.$('#dLoginId').value = 'Taro';
  A.$('#dLoginPw').value = 'short';
  submit(A, 'd-login-set');
  await until(() => /12文字以上/.test(A.toast()));
  assert.equal(A.$('#dLoginId').value, 'Taro', '断られても、入れた分は残す');
  A.click('[data-act="d-login-gen"]');
  const pw = A.$('#dLoginPw').value;
  assert.match(pw, /^(\w{4}-){4}\w{4}$/);
  assert.equal(A.$('#dLoginPw').type, 'text', '控えられるように見せる');
  submit(A, 'd-login-set');
  assert.equal(A.$('#dLoginPw').type, 'password', '送るときは隠す');
  await until(() => /ログイン中：taro/.test(A.$('.dataBox').textContent));
  const put = A.sent.find((x) => x.url === SYNC_EP + '/v1/login' && x.body);
  for (const s of ['taro', pw, A.w.localStorage.getItem('sk2_sync_key')]) assert.ok(!put.body.includes(s), s);
  assert.ok(!JSON.stringify(Object.assign({}, A.w.localStorage)).includes(pw), 'パスワードは端末に残さない');
  A.stop();

  const asked = [];
  const B = await boot({ env, fresh: true, confirm: (m) => { asked.push(m); return true; } });
  assert.ok(B.$('.welcome form[data-submit="d-login"]'));
  assert.equal(B.$('#dLoginPw').getAttribute('autocomplete'), 'current-password');
  B.$('#dEp').value = SYNC_EP;
  B.$('#dLoginId').value = 'taro';
  B.$('#dLoginPw').value = 'wrong-password-x';
  submit(B, 'd-login');
  await until(() => /ID かパスワードが違います/.test(B.toast()));
  assert.equal(B.w.localStorage.getItem('sk2_sync_key'), null);
  B.$('#dLoginPw').value = pw;
  submit(B, 'd-login');
  await until(() => B.rows().includes('ログインの会社'));
  assert.deepEqual(asked, [], '何も聞かずに出る');
  assert.equal(B.w.localStorage.getItem('sk2_sync_login'), 'taro');
  assert.ok(!B.$('.emptyNote [data-act="data-open"]'));
  B.stop();
});

test('ログイン：この端末にデータがあれば、統合か置き換えかを聞く', async () => {
  const e = await imp('../js/e2ee.js');
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const PW = 'correct horse battery';
  const A = await boot({ env, seed: [{ name: 'クラウドの会社', stage: 'ES' }], ls: { sk2_sync_ep: SYNC_EP, sk2_sync_key: e.newSyncKey() } });
  await A.sync.syncNow('test');
  await A.sync.setLogin('taro', PW);
  A.stop();
  const go = async (R) => {
    await openData(R);
    R.$('#dEp').value = SYNC_EP;
    R.$('#dLoginId').value = 'taro';
    R.$('#dLoginPw').value = PW;
    submit(R, 'd-login');
    await R.answerWhenAsked();
  };
  const asked = [];
  const B = await boot({ env, seed: [{ name: '手元の会社', stage: 'ES' }], confirm: (m) => { asked.push(m); return true; } });
  await go(B);
  await until(() => B.db().filter((x) => x.kind === 'c').length === 2);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /統合.*クラウド/);
  B.stop();
});

test('登録：受け付けているときは、最初の画面で ID とパスワードを決めるだけで同期まで始まる。使われている ID なら、同じ画面で決め直せる', async () => {
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const PW = 'correct horse battery';
  const signUp = async (R, id, pw) => {
    R.click('[data-act="w-signup"]');
    R.$('#dEp').value = SYNC_EP;
    R.$('#dNewId').value = id;
    R.$('#dNewPw').value = pw;
    submit(R, 'd-signup');
  };
  const A = await boot({ env, fresh: true, signup: true });
  assert.match(A.$('.welcome').textContent, /登録せずに使う/);
  await signUp(A, 'taro', 'short');
  await until(() => /12文字以上/.test(A.toast()));
  assert.equal(A.sent.length, 0, '弱いパスワードなら、何も送らない');
  A.$('#dNewPw').value = PW;
  submit(A, 'd-signup');
  await until(() => A.$('#view'));
  assert.equal(A.w.localStorage.getItem('sk2_sync_login'), 'taro');
  assert.match(A.$('.emptyNote').textContent, /まだ会社が登録されていません/);
  A.stop();
  const B = await boot({ env, fresh: true, signup: true });
  await signUp(B, 'taro', 'another long secret');
  await until(() => /使われています/.test(B.toast()));
  assert.equal(B.$('#dNewId').value, 'taro');
  assert.equal(B.w.localStorage.getItem('sk2_sync_key'), null, '登録が終わるまで、同期は始めない');
  B.$('#dNewId').value = 'jiro';
  submit(B, 'd-signup');
  submit(B, 'd-signup');
  await until(() => B.$('#view'));
  assert.ok(B.sync.enabled());
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM users').get().n, 2, '出し直しても、同期キーは作り直さない');
  B.stop();
  /* 登録をあきらめて「登録せずに使う」を選んだら、裏で同期を動かさない */
  const D = await boot({ env, fresh: true, signup: true });
  await signUp(D, 'taro', 'another long secret');
  await until(() => /使われています/.test(D.toast()));
  D.click('[data-act="w-login"]');
  D.click('[data-act="w-skip"]');
  await until(() => D.$('#view'));
  assert.equal(D.sync.enabled(), false);
  D.stop();
  /* サーバーが受け付けないときは、中途半端に同期を始めたままにしない */
  const C = await boot({ env: { DB: D1.makeD1() }, fresh: true, signup: true });
  await signUp(C, 'saburo', PW);
  await until(() => /この同期先は使えません/.test(C.toast()));
  assert.equal(C.w.localStorage.getItem('sk2_sync_key'), null);
  assert.ok(C.$('.welcome'));
  C.stop();
});

test('アカウント：つながっている端末には入力の欄を見せない。リンクでつないだ端末にも、ID を決めてあるかをサーバーに聞いて出し分ける', async () => {
  const e = await imp('../js/e2ee.js');
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const ls = { sk2_sync_ep: SYNC_EP, sk2_sync_key: e.newSyncKey() };
  const shown = (R) => R.$$('.dataBox form').filter((f) => !f.closest('details'));
  const A = await boot({ env, seed: [{ name: 'A社', stage: 'ES' }], ls });
  await A.sync.syncNow('test');
  assert.ok(A.$('#acct'), '一覧の上に人のアイコンがある');
  A.click('#acct');
  await until(() => A.$$('.dataBox summary').some((s) => s.textContent === 'ID とパスワードを決める'));
  assert.equal(shown(A).length, 0);
  await A.sync.setLogin('taro', 'correct horse battery');
  A.stop();
  const B = await boot({ env, ls });
  B.click('#acct');
  await until(() => /ログイン中/.test((B.$('.dataBox') || { textContent: '' }).textContent));
  assert.equal(shown(B).length, 0);
  assert.ok(!B.$$('.dataBox summary').some((s) => s.textContent === 'ID とパスワードを決める'));
  B.stop();
  /* ほかの端末で ID を変えたら、前の ID を出し続けない */
  const C = await boot({ env, ls: Object.assign({ sk2_sync_login: 'old-id', sk2_login_set: '1' }, ls) });
  C.click('#acct');
  await until(() => C.$('.dataBox') && !/old-id/.test(C.$('.dataBox').textContent));
  C.stop();
});

test('ログアウト：送り残しを送ってから、端末のデータを残すか消すかを選ぶ。消すと最初の画面に戻り、またログインすれば戻る', async () => {
  const e = await imp('../js/e2ee.js');
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const PW = 'correct horse battery';
  const ls = { sk2_sync_ep: SYNC_EP, sk2_sync_key: e.newSyncKey() };
  /* 1つ目の確かめは「消してログアウト」、2つ目はつまみを引く */
  const A = await boot({ env, seed: [{ name: '戻る会社', stage: 'ES' }], ls, confirm: (m) => !/残すか、消すか/.test(m) });
  await A.sync.syncNow('test');
  await A.sync.setLogin('taro', PW);
  (await imp('../js/local/backend.js')).route('addCompany', { name: '送り残し', stage: 'ES' });
  A.click('#acct');
  await until(() => A.$('[data-act="d-sync-stop"]'));
  A.click('[data-act="d-sync-stop"]');
  await A.answerWhenAsked();
  await A.answerWhenAsked();
  await until(() => A.$('.welcome'));
  assert.equal(A.db().length, 0);
  assert.equal(A.w.localStorage.getItem('sk2_sync_key'), null);
  A.$('#dEp').value = SYNC_EP;
  A.$('#dLoginId').value = 'taro';
  A.$('#dLoginPw').value = PW;
  submit(A, 'd-login');
  await until(() => A.rows().length === 2);
  assert.deepEqual(A.rows().sort(), ['戻る会社', '送り残し'].sort());
  A.stop();
  /* 圏外で送り残しがあるときは、消す選び方を出さない */
  const asked = [];
  const B = await boot({ env, seed: [{ name: '未送信の会社', stage: 'ES' }], ls: Object.assign({ sk2_sync_login: 'taro', sk2_login_set: '1' }, ls), offline: true, confirm: (m) => { asked.push(m); return true; } });
  B.click('#acct');
  await until(() => B.$('[data-act="d-sync-stop"]'));
  B.click('[data-act="d-sync-stop"]');
  await B.answerWhenAsked();
  await until(() => B.$('form[data-submit="d-login"]'));
  assert.equal(asked.length, 1);
  assert.match(asked[0], /まだ送れていない変更が 1 件/);
  assert.equal(B.db().filter((x) => x.kind === 'c').length, 1, '端末のデータは残る');
  B.stop();
});

/* 同期とログインが済んだ端末。confirm は確かめの本文を受けて答える */
async function loggedIn(env, confirm) {
  const e = await imp('../js/e2ee.js');
  const R = await boot({ env, seed: [{ name: '大事な会社', stage: 'ES' }], ls: { sk2_sync_ep: SYNC_EP, sk2_sync_key: e.newSyncKey() }, confirm });
  await R.sync.syncNow('test');
  await R.sync.setLogin('taro', 'correct horse battery');
  return R;
}
const live = (R) => R.db().filter((x) => x.kind === 'c' && !x.deleted_at);
async function tapLogout(R) {
  if (!R.$('.dataView')) R.click('#acct');
  await until(() => R.$('[data-act="d-sync-stop"]'));
  R.$('[data-act="d-sync-stop"]').click();
}

test('ログアウト：クラウドで戻せると今確かめられないときは、端末のデータを消す選び方を出さない', async () => {
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const asked = [];
  const R = await loggedIn(env, (m) => { asked.push(m); return !/残すか、消すか/.test(m); });
  /* 圏外 */
  R.net.down = true;
  await tapLogout(R);
  await R.answerWhenAsked();
  await until(() => R.$('form[data-submit="d-login"]'));
  assert.equal(asked.length, 1);
  assert.match(asked[0], /データは残ります.*消す方は選べません/);
  assert.equal(live(R).length, 1);
  R.stop();
  /* ほかの端末で ID とパスワードが消されていた */
  const env2 = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const B = await loggedIn(env2, (m) => { asked.push(m); return true; });
  env2.DB.raw.prepare('DELETE FROM logins').run();
  await tapLogout(B);
  await B.answerWhenAsked();
  await until(() => B.$('form[data-submit="d-login"]'));
  assert.match(asked[1], /データは残ります.*つなぎ直せません/);
  assert.equal(live(B).length, 1);
  B.stop();
  /* ほかの端末で「クラウド上のデータを完全に消す」が押されていた。手元が最後の1つ */
  const env3 = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const C = await loggedIn(env3, (m) => { asked.push(m); return true; });
  await C.sync.deleteCloud();
  await tapLogout(C);
  await until(() => C.$('form[data-submit="d-login"]'));
  assert.equal(asked.length, 2, '何も聞かずに、同期が止まった理由を出す');
  assert.match(C.$('.derr').textContent, /クラウド上のデータが消された/);
  assert.equal(live(C).length, 1);
  C.stop();
});

test('ログアウト：「取り消す」を待っている操作も送ってから消す。選んでいる間に増えた変更が送れなければ消さない', async () => {
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const store = await imp('../js/store.js');
  const backend = await imp('../js/local/backend.js');
  let R = null;
  const answers = (m) => {
    if (/残すか、消すか/.test(m)) return false;
    if (R.late) { R.late = false; backend.route('addCompany', { name: '選んでいる間の会社', stage: 'ES' }); R.net.down = true; }
    return true;
  };
  R = await loggedIn(env, answers);
  R.late = true;
  store.mutate(live(R)[0].id, 'done', {}, { delay: 60000, durable: true });
  assert.equal(R.sync.status().pending, 0, 'まだ端末内の保存に入っていない');
  await tapLogout(R);
  await R.answerWhenAsked();
  await R.answerWhenAsked();
  await until(() => /消しませんでした/.test(R.toast()));
  assert.equal(live(R).length, 2);
  assert.ok(R.sync.enabled(), 'ログアウトもしない');
  R.net.down = false;
  R.w.localStorage.setItem('sk2_file_logos', '{"x":"data:image/png;base64,AA=="}');
  await tapLogout(R);
  await R.answerWhenAsked();
  await R.answerWhenAsked();
  await until(() => R.$('.welcome'));
  assert.equal(R.db().length, 0);
  assert.equal(R.w.localStorage.getItem('sk2_file_logos'), null);
  const kept = Object.assign({}, R.w.localStorage);
  R.$('#dEp').value = SYNC_EP;
  R.$('#dLoginId').value = 'taro';
  R.$('#dLoginPw').value = 'correct horse battery';
  submit(R, 'd-login');
  await until(() => R.rows().length === 2 || live(R).length === 2);
  assert.ok(live(R).find((x) => x.data.name === '大事な会社').data.submittedAt, '待っていた「完了」もクラウドに届いている');
  R.stop();
  /* 消してログアウトした端末は、開き直しても最初の画面から */
  const S = await boot({ env, fresh: true, ls: kept });
  assert.ok(S.$('.welcome'));
  S.stop();
});

test('ログアウト：同期に失敗していたあとでも、やめたらエラーの文と人のアイコンの印を残さない', async () => {
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const R = await loggedIn(env, () => true);
  env.OPEN_REGISTRATION = '0';
  await R.sync.syncNow('test');
  assert.ok(R.$('#acct').classList.contains('warn'));
  await tapLogout(R);
  await R.answerWhenAsked();
  await until(() => R.$('form[data-submit="d-login"]'));
  assert.ok(!R.$('.derr'));
  await closeData(R);
  assert.equal(R.$('#acct').classList.contains('warn'), false);
  R.stop();
});

test('ログインを決めてあるかの返事：待っている間に同期をやめた・つなぎ直したなら使わない', async () => {
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const R = await loggedIn(env, () => true);
  const ls = R.w.localStorage;
  ls.removeItem('sk2_login_set');
  const a = R.sync.checkLogin();
  const { ep, key } = R.sync.syncConfig();
  R.sync.clearSync();
  assert.equal(await a, false);
  assert.equal(ls.getItem('sk2_login_set'), null);
  R.sync.setSync(ep, key);
  const b = R.sync.checkLogin();
  R.sync.clearSync();
  R.sync.setSync(ep, key);
  assert.equal(await b, false);
  assert.equal(ls.getItem('sk2_login_set'), null);
  R.stop();
});

/* 選んだ通信だけを、合図するまで待たせる。待たせている間に別の操作が重なったときの確かめ用 */
function holdNet(R, pick) {
  const f = R.w.fetch;
  const h = { waiting: 0, go: null };
  const gate = new Promise((r) => { h.go = () => { R.w.fetch = f; r(); }; });
  R.w.fetch = async (url, o) => {
    if (pick(String(url).replace(SYNC_EP, ''), o)) { h.waiting++; await gate; }
    return f(url, o);
  };
  return h;
}

test('同期の途中でクラウドが消されたと分かって止まったら、その知らせを、打ち切られた同期が消さない', async () => {
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const R = await loggedIn(env, () => true);
  const { ep, key } = R.sync.syncConfig();
  const { token } = await e2ee.deriveKeys(key);
  await R.w.fetch(ep + '/v1/data', { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } });
  const h = holdNet(R, (p) => p === '/v1/sync');
  const run = R.sync.syncNow('test');
  await until(() => h.waiting);
  assert.equal(await R.sync.checkLogin(), true);
  h.go();
  await run;
  assert.match(R.sync.status().error, /クラウド上のデータが消された/);
  assert.ok(R.$('#acct').classList.contains('warn'));
  R.stop();
});

test('ログアウト：続けて走る同期の途中でやめたら、1回目の同期の知らせを戻さない', async () => {
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const R = await loggedIn(env, () => true);
  env.MAX_RECORDS = '1';
  await (await imp('../js/store.js')).run('addCompany', { name: 'あふれる会社', stage: 'ES' });
  let n = 0;
  const h = holdNet(R, (p) => p === '/v1/sync' && ++n === 2);
  const run = R.sync.syncNow('test');
  R.sync.syncNow('続けて');
  await until(() => h.waiting);
  R.sync.clearSync();
  h.go();
  await run;
  assert.equal(R.sync.status().error, '');
  assert.equal(R.$('#acct').classList.contains('warn'), false);
  R.stop();
});

test('登録：失敗したあと別のアカウントを使って端末のデータを消したら、次の登録に前の会社を戻さない', async () => {
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const PW = 'correct horse battery';
  const db = await imp('../js/local/db.js');
  const R = await loggedIn(env, () => true);
  const other = R.sync.syncConfig();
  R.sync.clearSync();
  await assert.rejects(R.sync.signUp(SYNC_EP, 'taro', PW), /使われています/);
  R.sync.setSync(other.ep, other.key);
  R.sync.clearSync();
  db.wipe();
  await R.sync.signUp(SYNC_EP, 'jiro', PW);
  assert.equal(R.sync.loginId(), 'jiro');
  assert.deepEqual(live(R), []);
  R.stop();
});

test('登録・同期の開始：待っている間に別のアカウントへつなぎ替えたら、そのアカウントのログインを書き換えない', async () => {
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const PW = 'correct horse battery';
  const R = await loggedIn(env, () => true);
  const other = R.sync.syncConfig();
  const logins = () => env.DB.raw.prepare('SELECT user_id, name FROM logins').all();
  const before = logins();
  const begin = { signUp: () => R.sync.signUp(SYNC_EP, 'jiro', PW), startNew: () => R.sync.startNew(SYNC_EP) };
  for (const k of Object.keys(begin)) {
    R.sync.clearSync();
    const h = holdNet(R, (p) => p === '/v1/sync');
    const run = begin[k]().then(() => '', (e) => e.message);
    await until(() => h.waiting);
    R.sync.setSync(other.ep, other.key);
    R.sync.keepLoginId('taro');
    h.go();
    const msg = await run;
    if (k === 'signUp') assert.match(msg, /登録をやめました/);
    assert.equal(R.sync.syncConfig().key, other.key, k);
    assert.equal(R.sync.loginId(), 'taro', k);
    assert.equal(R.sync.loginSet(), '1', k);
    assert.deepEqual(logins(), before, k);
  }
  R.stop();
});

test('同期の開始：待っている間に一覧へ戻ったら、終わってもアカウントの画面へ引き戻さない', async () => {
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const R = await boot({ env, seed: [{ name: 'A社', stage: 'ES' }] });
  await openData(R);
  R.$('#dEp').value = SYNC_EP;
  const h = holdNet(R, (p) => p === '/v1/sync');
  R.click('[data-act="d-sync-new"]');
  await until(() => h.waiting);
  await closeData(R);
  assert.ok(R.$('#view'));
  h.go();
  await R.sync.whenIdle();
  await sleep(30);
  assert.ok(R.$('#view'));
  assert.ok(!R.$('.dataView'));
  assert.equal(R.sync.loginSet(), '0');
  R.stop();
});

test('連携リンク：使えない鍵や空の先に「置き換え」でつなごうとしても、手元のデータを消さない', async () => {
  const e = await imp('../js/e2ee.js');
  for (const [open, why] of [['0', /使えません/], ['1', /読めるデータがありません/]]) {
    const env = { DB: D1.makeD1(), OPEN_REGISTRATION: open };
    const seen = new Map();
    const R = await boot({ env, seed: [{ name: '残る会社', stage: 'ES' }], hash: '#sync=' + e.newSyncKey() + '&ep=' + encodeURIComponent(SYNC_EP),
      confirm: (m, box) => { if (!seen.has(box)) seen.set(box, !/統合/.test(m)); return seen.get(box); } });
    await until(() => why.test(R.toast()));
    assert.match(R.toast(), /そのままです/);
    assert.equal(live(R).length, 1);
    assert.equal(R.sync.enabled(), false);
    R.stop();
  }
});

test('最初の画面：会社を全部消しただけの前からの端末には出さない', async () => {
  const gone = JSON.stringify({ v: 1, recs: [{ id: '00000000-0000-4000-8000-000000000001', kind: 'c', data: null, updated_at: 1700000000000, deleted_at: 1700000000000, sut: 0, dirty: true }] });
  const R = await boot({ fresh: true, ls: { sk2_db: gone } });
  assert.ok(!R.$('.welcome'));
  assert.ok(R.$('#view'));
  R.stop();
});

test('アカウント：開いている間は、Ctrl+K で検索を出さず、幅が変わっても一覧へ飛ばさない。見出しと欄に名前がある', async () => {
  const R = await boot({ seed: [{ name: 'A社', stage: 'ES' }] });
  await openData(R);
  assert.equal(R.$('.dataView [role="heading"]').textContent, 'アカウント');
  for (const id of ['dEp', 'dLink']) assert.ok(R.$('#' + id).getAttribute('aria-label'), id);
  R.d.dispatchEvent(new R.w.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  await sleep(30);
  assert.ok(!R.$('#q'), '検索は開かない');
  Object.defineProperty(R.w, 'innerWidth', { value: 1200, configurable: true });
  R.w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  R.w.dispatchEvent(new R.w.Event('resize'));
  await sleep(30);
  assert.ok(R.$('.dataView'));
  R.stop();
});

test('読み込み：パスワードは1社に1つだけ取り込む', async () => {
  const { parseImport } = await imp('../js/local/transfer.js');
  const p = parseImport({ companies: [{ id: '1', name: 'A社' }], passwords: Array.from({ length: 5000 }, (_, i) => ({ companyId: '1', pw: 'p' + i })) });
  assert.deepEqual(p.passwords.map((x) => x.pw), ['p0']);
});

test('読み込み：知らない結果の印は落とす', async () => {
  const { parseImport } = await imp('../js/local/transfer.js');
  const p = parseImport({ companies: [{ id: '1', name: 'A社', history: [{ stage: 'ES', outcome: 'pass' }, { stage: '面接', outcome: 'x" onx' }] }] });
  assert.deepEqual(p.companies[0].history, [{ stage: 'ES', outcome: 'pass' }, { stage: '面接' }]);
});

test('intent: のリンクは、Chrome で開くために自分で組んだ形だけ通す', async () => {
  const { safeUrl } = await imp('../js/html.js');
  const ok = 'intent://a.example/my?x=1#Intent;scheme=https;package=com.android.chrome;end';
  assert.equal(safeUrl(ok), ok);
  for (const u of ['intent://a#Intent;scheme=https;package=com.evil;end', 'intent://a#Intent;package=com.evil;end#Intent;scheme=https;package=com.android.chrome;end', 'intent:#Intent;end']) assert.equal(safeUrl(u), '#', u);
});

test('端末内の起動：同じデータを読み直さず、一覧の控えも書かない。ほかのタブが書いたら読み直す', async () => {
  const db = await imp('../js/local/db.js');
  const parse = JSON.parse;
  let n = 0;
  JSON.parse = (s, f) => { if (/^\{"v":1,"recs"/.test(s)) n++; return parse(s, f); };
  try {
    const R = await boot({ seed: [{ name: 'A社', stage: 'ES' }], ls: { sk2_cache: '{"companies":[],"events":[]}' } });
    assert.deepEqual(R.rows(), ['A社']);
    /* seedLocal が書いたときの分が手元に残っているので、読むのは多くて1回 */
    assert.ok(n <= 1, String(n));
    assert.equal(R.w.localStorage.getItem('sk2_cache'), null);
    const id = R.db()[0].id;
    const other = R.w.localStorage.getItem('sk2_db').replace('A社', 'B社');
    R.w.localStorage.setItem('sk2_db', other);
    assert.equal(db.outbox().find((r) => r.id === id).data.name, 'B社');
    R.stop();
  } finally { JSON.parse = parse; }
});

test('最初の画面：詳細などの部品を待たずに起動を終える。登録・同期の開始でも、同じ問い合わせを2回送らない', async () => {
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const R = await boot({ env, fresh: true, signup: true });
  R.click('[data-act="w-signup"]');
  R.$('#dEp').value = SYNC_EP;
  R.$('#dNewId').value = 'taro';
  R.$('#dNewPw').value = 'correct horse battery';
  submit(R, 'd-signup');
  await until(() => R.$('#view'));
  await sleep(50);
  assert.deepEqual(R.sent.map((x) => x.url.replace(SYNC_EP, '')), ['/v1/sync', '/v1/login']);
  R.stop();
  const S = await boot({ env, seed: [{ name: 'A社', stage: 'ES' }] });
  await openData(S);
  S.$('#dEp').value = SYNC_EP;
  S.click('[data-act="d-sync-new"]');
  await until(() => S.$('form[data-submit="d-login-set"]'));
  await sleep(30);
  assert.deepEqual(S.sent.map((x) => x.url.replace(SYNC_EP, '')), ['/v1/sync']);
  /* 戻ると、押したアイコンに位置が戻る */
  S.$('[data-act="d-close"]').focus();
  await closeData(S);
  assert.equal(S.d.activeElement.id, 'acct');
  S.stop();
});

test('マイページ：URL の中に intent の指示があれば、Android でも Chrome 用のリンクに組み替えない', async () => {
  const UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0 Mobile Safari/537.36';
  for (const [url, want] of [['https://a.example/my', /^intent:\/\/a\.example\/my#Intent;/], ['https://a.example/#Intent;package=evil;end', /^https:\/\/a\.example/]]) {
    const R = await boot({ ua: UA, seed: [{ name: 'A社', stage: 'ES', url }] });
    const { ui } = await imp('../js/state.js');
    ui.openInChrome = true;
    R.click('#view .row');
    const a = await until(() => R.$$('.sheet a.big').find((x) => /マイページ/.test(x.textContent)));
    assert.match(a.getAttribute('href'), want);
    R.stop();
  }
});

test('はじめての端末で連携リンクを開く：最初の画面の上で確かめ、つなぐとそのまま一覧に出る。やめたら最初の画面のまま', async () => {
  const e = await imp('../js/e2ee.js');
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const key = e.newSyncKey();
  const A = await boot({ env, seed: [{ name: 'リンクの会社', stage: 'ES' }], ls: { sk2_sync_ep: SYNC_EP, sk2_sync_key: key } });
  await A.sync.syncNow('test');
  A.stop();
  const hash = '#sync=' + key + '&ep=' + encodeURIComponent(SYNC_EP);
  const B = await boot({ env, fresh: true, hash, confirm: () => false });
  assert.ok(B.$('.welcome'));
  assert.equal(B.sent.length, 0);
  B.stop();
  const C = await boot({ env, fresh: true, hash, confirm: () => true });
  await until(() => C.rows().length === 1);
  assert.ok(!C.$('.welcome'));
  assert.equal(C.w.localStorage.getItem('sk2_welcomed'), '1');
  C.stop();
});

test('アカウントのアイコン：サーバーに断られて同期が止まったら印を付け、直れば消す。圏外なだけなら付けない', async () => {
  const e = await imp('../js/e2ee.js');
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const R = await boot({ env, seed: [{ name: 'A社', stage: 'ES' }], ls: { sk2_sync_ep: SYNC_EP, sk2_sync_key: e.newSyncKey() } });
  await R.sync.syncNow('test');
  const warn = () => R.$('#acct').classList.contains('warn');
  assert.equal(warn(), false);
  R.net.down = true;
  await R.sync.syncNow('test');
  assert.equal(warn(), false);
  R.net.down = false;
  env.OPEN_REGISTRATION = '0';
  await R.sync.syncNow('test');
  assert.equal(warn(), true);
  assert.match(R.$('#acct').getAttribute('aria-label'), /止まっています/);
  env.OPEN_REGISTRATION = '1';
  await R.sync.syncNow('test');
  assert.equal(warn(), false);
  R.stop();
});

test('起動で同期の部品を読むかどうかの判定は、同期の側の判定といつも同じ', async () => {
  const R = await boot();
  const prefs = await imp('../js/prefs.js');
  const key = (await imp('../js/e2ee.js')).newSyncKey();
  const ls = R.w.localStorage;
  for (const [ep, k] of [['', ''], [SYNC_EP, ''], ['', key], [SYNC_EP, key]]) {
    if (ep) ls.setItem('sk2_sync_ep', ep); else ls.removeItem('sk2_sync_ep');
    if (k) ls.setItem('sk2_sync_key', k); else ls.removeItem('sk2_sync_key');
    assert.equal(prefs.syncEnabled(), R.sync.enabled(), `同期先${ep ? 'あり' : 'なし'}／鍵${k ? 'あり' : 'なし'}`);
  }
  R.stop();
});

test('同期：裏に回っている間に書き終えた分は、待たずにすぐ送る。見えている間は、まとめて送るために少し待つ', async () => {
  const key = (await imp('../js/e2ee.js')).newSyncKey();
  const R = await boot({ ls: { sk2_sync_ep: SYNC_EP, sk2_sync_key: key } });
  const db = await imp('../js/local/db.js');
  const backend = await imp('../js/local/backend.js');
  const posts = () => R.sent.filter((x) => x.url.startsWith(SYNC_EP) && x.body).length;
  await sleep(300);
  let n = posts();
  backend.route('addCompany', { name: '見えている間', logo: 'none' });
  await sleep(300);
  assert.equal(posts(), n, '見えている間なのに、待たずに送った');
  await until(() => posts() > n, 4000);
  await sleep(200);

  Object.defineProperty(R.d, 'hidden', { value: true, configurable: true });
  n = posts();
  backend.route('addCompany', { name: '離れたあと', logo: 'none' });
  await until(() => posts() > n, 600);
  Object.defineProperty(R.d, 'hidden', { value: false, configurable: true });
  assert.equal(R.db().length >= 2, true);
  assert.ok(db);
});

// ============================================================
// Google カレンダーへの自動登録（js/calendar.js と gas/calendar_push.js を、つないで動かす）
// ============================================================

const calSent = (R) => R.sent.filter((x) => x.url.startsWith('https://script.google.com/')).map((x) => JSON.parse(x.body));
const startText = (e) => new Date(e.start.getTime() + 9 * 3600000).toISOString().slice(0, 16);

test('カレンダー：同期している端末で始めると登録され、締切を変える・会社を消すと追いつく。パスワードは送らない', async () => {
  const e = await imp('../js/e2ee.js');
  const T = mk();
  const R = await boot({ gas: T, seed: [{ name: 'KDDI', stage: 'ES', dueAt: '2030-01-03T23:59', pw: 'himitsu-pw' }],
    ls: { sk2_sync_ep: SYNC_EP, sk2_sync_key: e.newSyncKey() } });
  await R.sync.syncNow('test');
  assert.equal(calSent(R).length, 0, '始めるまでは GAS に何も送らない');
  await openData(R);
  /* 鍵が違えば始めない */
  R.$('#dCalEp').value = GAS_EP;
  R.$('#dCalKey').value = 'chigau';
  R.click('[data-act="d-cal-on"]');
  await until(() => /鍵が違います/.test(R.toast()));
  assert.ok(!R.db().some((x) => x.kind === 's'));
  assert.equal(T.live().length, 0);
  R.$('#dCalEp').value = GAS_EP;
  R.$('#dCalKey').value = 'secret-key';
  R.click('[data-act="d-cal-on"]');
  await until(() => R.$('[data-act="d-cal-off"]'));
  assert.equal(T.live().length, 1);
  assert.equal(startText(T.live()[0]), '2030-01-03T23:59');

  /* 締切を変えると、何も押さなくても、同じ予定が動く */
  const backend = await imp('../js/local/backend.js');
  const c = backend.route('getData').companies[0];
  const id = T.live()[0].id;
  assert.equal(backend.route('mutate', { id: c.id, op: 'setDue', args: { dueAt: '2030-01-06T23:59' }, updatedAt: c.updatedAt }).ok, true);
  await until(() => startText(T.live()[0]) === '2030-01-06T23:59', 5000);
  assert.equal(T.live()[0].id, id);

  /* 変わっていない同期では、GAS に送らない */
  await sleep(50);
  const n = calSent(R).length;
  await R.sync.syncNow('test');
  await sleep(50);
  assert.equal(calSent(R).length, n);
  assert.ok(!R.sent.some((x) => String(x.body).includes('himitsu-pw')));

  /* 会社が残っているときに1社消すと、その予定も消える */
  backend.route('addCompany', { name: '残る会社', stage: 'ES', dueAt: '2030-02-01T12:00' });
  await until(() => T.live().length === 2, 5000);
  backend.route('deleteCompany', { id: c.id });
  await until(() => T.live().length === 1, 5000);
  assert.match(T.live()[0].title, /残る会社/);
});

test('カレンダー：失敗が続いたら人のアイコンに印を付け、つながれば次の同期で登録して消す。ログアウトしたら送らない', async () => {
  const e = await imp('../js/e2ee.js');
  const T = mk();
  const R = await boot({ gas: T, seed: [{ name: 'A社', stage: 'ES', dueAt: '2030-01-03T23:59' }],
    ls: { sk2_sync_ep: SYNC_EP, sk2_sync_key: e.newSyncKey(), sk2_ep: GAS_EP, sk2_key: 'secret-key', sk2_cal: '1' } });
  const cal = await imp('../js/calendar.js');
  await until(() => T.live().length === 1);
  await cal.sendCalendar();
  const made = T.calendars[Object.keys(T.calendars)[0]];
  const make = made.createEvent;
  made.createEvent = () => { throw new Error('混み合い'); };
  const backend = await imp('../js/local/backend.js');
  backend.route('addCompany', { name: 'B社', stage: 'ES', dueAt: '2030-02-01T12:00' });
  const warn = () => R.$('#acct').classList.contains('warn');
  for (let i = 0; i < 3; i++) { await R.sync.syncNow('test'); await cal.sendCalendar(); await sleep(20); }
  await until(warn);
  assert.match(R.$('#acct').getAttribute('aria-label'), /カレンダー/);
  made.createEvent = make;
  await R.sync.syncNow('test');
  await until(() => T.live().length === 2);
  await until(() => !warn());

  R.sync.clearSync();
  const n = calSent(R).length;
  await cal.sendCalendar(true);
  assert.equal(calSent(R).length, n);
  assert.ok(!R.db().some((x) => x.kind === 's'), '使わない鍵を端末に残さない');
});

/* 画面の「追加」と同じ道で足す */
const addCo = async (name) => (await (await imp('../js/store.js')).run('addCompany', { name, stage: 'ES', term: 'インターン' })).company.id;
const coOf = (R, id) => R.db().find((x) => x.id === id).data;
const folderTodo = async () => (await imp('../js/local/folders.js')).folderTodo();

test('書類フォルダ：会社を足すと GAS が作ってリンクが入る。前からある会社の分は作らず、同じ会社の別コースは同じフォルダを使う', async () => {
  const e = await imp('../js/e2ee.js');
  const T = mk();
  const R = await boot({ gas: T, seed: [{ name: '前からある会社', stage: 'ES', dueAt: '2030-01-03T23:59' }],
    ls: { sk2_sync_ep: SYNC_EP, sk2_sync_key: e.newSyncKey(), sk2_ep: GAS_EP, sk2_key: 'secret-key', sk2_cal: '1' } });
  await until(() => T.live().length === 1);
  const id = await addCo('KDDI（技術）');
  await until(() => coOf(R, id).folderUrl, 6000);
  assert.deepEqual(T.made().map((f) => f.name), ['KDDI']);
  assert.equal(coOf(R, id).folderUrl, T.made()[0].getUrl());
  const other = await addCo('KDDI（業務）');
  assert.equal(coOf(R, other).folderUrl, T.made()[0].getUrl());
  assert.deepEqual(await folderTodo(), []);
  await R.sync.syncNow('test');
  await sleep(50);
  assert.equal(T.made().length, 1);
  assert.deepEqual(calSent(R).filter((x) => x.action === 'makeFolder').map((x) => x.args), [{ name: 'KDDI' }]);
});

test('書類フォルダ：つながらない間は控えておいて、つながったら作る。断られ続けたら知らせてやめる', async () => {
  const e = await imp('../js/e2ee.js');
  const T = mk();
  const R = await boot({ gas: T, seed: [{ name: 'A社', stage: 'ES', dueAt: '2030-01-03T23:59' }],
    ls: { sk2_sync_ep: SYNC_EP, sk2_sync_key: e.newSyncKey(), sk2_ep: GAS_EP, sk2_key: 'secret-key', sk2_cal: '1' } });
  await until(() => T.live().length === 1);
  const folder = await imp('../js/folder.js');
  const real = T.ctx.makeFolder_;
  /* 混み合いは数えずに待つ */
  T.ctx.makeFolder_ = () => { throw new Error('サービスが混み合っています'); };
  const id = await addCo('B社');
  for (let i = 0; i < 2; i++) assert.deepEqual(await folder.makeFolders(), []);
  assert.deepEqual(await folderTodo(), [{ id, n: 0 }]);
  T.ctx.makeFolder_ = real;
  await until(async () => { await folder.makeFolders(); return !!coOf(R, id).folderUrl; }, 6000);
  /* ドライブ以外の場所が返ってきたら、リンクに入れない */
  T.ctx.makeFolder_ = () => ({ ok: true, url: 'https://evil.example/' });
  const c = await addCo('C社');
  let gone = [];
  for (let i = 0; i < 6 && !gone.length && (await folderTodo()).length; i++) { gone = await folder.makeFolders(); await sleep(10); }
  await until(async () => !(await folderTodo()).length, 6000);
  assert.ok(gone[0] === 'C社' || /C社 の書類フォルダを作れませんでした/.test(R.toast()));
  assert.equal(coOf(R, c).folderUrl, '');
  /* 頼む前に消した会社の分は作らない */
  T.ctx.makeFolder_ = real;
  const n = T.made().length;
  const d = await addCo('D社');
  await (await imp('../js/store.js')).run('deleteCompany', { id: d });
  await folder.makeFolders();
  assert.deepEqual(await folderTodo(), []);
  assert.equal(T.made().length, n);
});

test('書類フォルダ：GAS につないでいない端末では、控えも作りもしない', async () => {
  await boot({ seed: [{ name: 'A社', stage: 'ES' }] });
  await addCo('B社');
  assert.deepEqual(await folderTodo(), []);
});

test('カレンダー：読めないデータがある端末では、手で押しても送らない（読めない会社の予定を消さないため）', async () => {
  const e = await imp('../js/e2ee.js');
  const T = mk();
  const env = { DB: null, OPEN_REGISTRATION: '1' };
  const ls = { sk2_sync_ep: SYNC_EP, sk2_sync_key: e.newSyncKey(), sk2_ep: GAS_EP, sk2_key: 'secret-key', sk2_cal: '1' };
  const A = await boot({ gas: T, ls, seed: [{ name: 'A社', stage: 'ES', dueAt: '2030-01-03T23:59' }, { name: 'B社', stage: 'ES', dueAt: '2030-01-04T23:59' }] });
  await until(() => T.live().length === 2);
  env.DB = A.env.DB;
  const id = (await imp('../js/local/backend.js')).route('getData').companies[0].id;
  A.stop();
  const ct = (await env.DB.prepare('SELECT ct FROM records WHERE id = ?').bind(id).first()).ct;
  await env.DB.prepare('UPDATE records SET ct = ? WHERE id = ?').bind((ct[0] === 'A' ? 'B' : 'A') + ct.slice(1), id).run();
  const B = await boot({ env, gas: T, ls });
  await until(() => B.db().length);
  await sleep(100);
  await openData(B);
  const n = calSent(B).length;
  B.click('[data-act="d-sync-now"]');
  await until(() => /読めないデータ/.test((B.$('.dataBox .derr') || { textContent: '' }).textContent));
  assert.equal(calSent(B).length, n);
  assert.equal(T.live().length, 2);
});

test('カレンダー：2台で使っても二重にならず、古いままの端末の中身で戻らない', async () => {
  const e = await imp('../js/e2ee.js');
  const T = mk();
  const env = { DB: D1.makeD1(), OPEN_REGISTRATION: '1' };
  const ls = { sk2_sync_ep: SYNC_EP, sk2_sync_key: e.newSyncKey(), sk2_ep: GAS_EP, sk2_key: 'secret-key', sk2_cal: '1' };
  const backend = await imp('../js/local/backend.js');
  const cal = await imp('../js/calendar.js');
  const keep = (R) => Object.fromEntries(Object.keys(R.w.localStorage).map((k) => [k, R.w.localStorage.getItem(k)]));
  const A = await boot({ env, gas: T, ls, seed: [{ name: 'KDDI', stage: 'ES', dueAt: '2030-01-03T23:59' }] });
  await until(() => T.live().length === 1);
  await cal.sendCalendar();
  const old = keep(A);
  A.stop();

  const B = await boot({ env, gas: T, ls });
  await until(() => B.db().length);
  await cal.sendCalendar();
  const c = backend.route('getData').companies[0];
  backend.route('mutate', { id: c.id, op: 'setDue', args: { dueAt: '2030-01-06T23:59' }, updatedAt: c.updatedAt });
  await until(() => startText(T.live()[0]) === '2030-01-06T23:59', 5000);
  assert.equal(T.live().length, 1);
  await cal.sendCalendar();
  B.stop();

  /* 古い中身のまま、同期先にだけつながらない端末が送ろうとしても、GAS が断る */
  delete old.sk2_cal_sent;
  const A2 = await boot({ env, gas: T, ls: old, offline: true });
  A2.net.down = false;
  await cal.sendCalendar(true);
  assert.equal(calSent(A2).length, 1);
  assert.equal(startText(T.live()[0]), '2030-01-06T23:59');
  /* 同期で追いつくと、そのまま何も変わらない */
  await A2.sync.syncNow('test');
  await cal.sendCalendar();
  assert.equal(T.live().length, 1);
  assert.equal(startText(T.live()[0]), '2030-01-06T23:59');
});

test('カレンダー：1台で始めると、ほかの端末では何も入れなくても登録される。やめると、どの端末からも送らない', async () => {
  const e = await imp('../js/e2ee.js');
  const T = mk();
  const env = { DB: D1 ? D1.makeD1() : null, OPEN_REGISTRATION: '1' };
  const ls = { sk2_sync_ep: SYNC_EP, sk2_sync_key: e.newSyncKey() };
  const backend = await imp('../js/local/backend.js');
  const A = await boot({ env, gas: T, ls, seed: [{ name: 'KDDI', stage: 'ES', dueAt: '2030-01-03T23:59' }] });
  await A.sync.syncNow('test');
  await openData(A);
  assert.match(A.$('details[data-key="calendar"] summary').textContent, /OFF/);
  A.$('#dCalEp').value = GAS_EP;
  A.$('#dCalKey').value = 'secret-key';
  A.click('[data-act="d-cal-on"]');
  await until(() => A.$('[data-act="d-cal-off"]'));
  await A.sync.syncNow('test');
  A.stop();

  const B = await boot({ env, gas: T, ls });
  await until(() => B.db().some((x) => x.kind === 's'));
  const c = backend.route('getData').companies[0];
  backend.route('mutate', { id: c.id, op: 'setDue', args: { dueAt: '2030-01-06T23:59' }, updatedAt: c.updatedAt });
  await until(() => startText(T.live()[0]) === '2030-01-06T23:59', 5000);
  assert.equal(T.live().length, 1);
  await openData(B);
  assert.match(B.$('details[data-key="calendar"] summary').textContent, /ON/);
  assert.ok(!B.$('.dataBox').innerHTML.includes('secret-key'), '鍵は画面に出さない');
  B.click('[data-act="d-sync-now"]');
  await until(() => /同期とカレンダーを合わせました/.test(B.toast()));
  assert.match(B.$('.dataBox .ig').textContent, /同期もカレンダーも最新です/);
  B.click('[data-act="d-cal-off"]');
  await B.answerWhenAsked().catch(() => {});
  await until(() => B.$('[data-act="d-cal-on"]'));
  await B.sync.syncNow('test');
  B.stop();

  const A2 = await boot({ env, gas: T, ls });
  await A2.sync.syncNow('test');
  backend.route('addCompany', { name: 'あとの会社', stage: 'ES', dueAt: '2030-02-01T12:00' });
  await A2.sync.syncNow('test');
  await sleep(50);
  assert.equal(calSent(A2).length, 0);
  assert.equal(T.live().length, 1, '作ってある予定は残す');
});
