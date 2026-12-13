/*
 * sw.js のテスト。保存版を先に返しつつ、裏の更新で新旧が混ざらないこと・オフライン・版上げを確かめる。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const ORIGIN = 'https://example.github.io';
const BASE = ORIGIN + '/shukatsu/v2/';
const SRC = fs.readFileSync(path.join(__dirname, '../sw.js'), 'utf8');
/* 版は sw.js から読む。保存するファイルを変えるたびに上げるので、ここに書くと合わなくなる */
const VERSION = SRC.match(/const VERSION = '([^']+)'/)[1];
const CODE = 'shukatsu2-code-' + VERSION, ASSET = 'shukatsu2-asset-' + VERSION, LOGO = 'shukatsu2-logo-' + VERSION;

function env(net) {
  const stores = {};
  const keyOf = (k) => (typeof k === 'string' ? new URL(k, BASE).href : k.url);
  class Cache {
    constructor() { this.m = new Map(); this.puts = 0; }
    /* 本物の put は呼んだ時点で中身を読み始めるので、await の前に「読んだ」にする */
    put(k, r) {
      if (r && typeof r === 'object') {
        if (r.bodyUsed) return Promise.reject(new TypeError('Response body is already used'));
        r.bodyUsed = true;
      }
      this.puts++; this.m.delete(keyOf(k)); this.m.set(keyOf(k), r);
      return Promise.resolve();
    }
    /* 本物の match は、毎回まだ読んでいない新しい応答を返す */
    async match(k) {
      const r = this.m.get(keyOf(k));
      return r && typeof r === 'object' ? Object.assign({}, r, { bodyUsed: false }) : r;
    }
    async add(k) { const r = await E.net(keyOf(k), {}); if (!r.ok) throw Error('add failed ' + keyOf(k)); await this.put(k, r); }
    async addAll(a) { for (const k of a) await this.add(k); }
    async keys() { return [...this.m.keys()].map((url) => ({ url })); }
    async delete(k) { return this.m.delete(keyOf(k)); }
  }
  const caches = {
    open: async (n) => stores[n] || (stores[n] = new Cache()),
    keys: async () => Object.keys(stores),
    delete: async (n) => delete stores[n],
    match: async (k) => { for (const c of Object.values(stores)) { const r = await c.match(k); if (r) return r; } }
  };
  const L = {};
  const self = { location: new URL(BASE + 'sw.js'), addEventListener: (t, f) => { L[t] = f; }, skipWaiting: async () => {}, clients: { claim: async () => {} } };
  const Req = function (u, o) { return Object.assign({ url: new URL(u, BASE).href }, o); };
  const E = {
    stores, net,
    ctx: null,
    req: (u, o = {}) => Object.assign({ url: new URL(u, BASE).href, method: 'GET', mode: o.mode || 'no-cors', destination: o.destination || '' }, o),
    async fire(type, ev) {
      const w = [];
      let rw;
      const e = Object.assign({}, ev, { waitUntil: (p) => w.push(p), respondWith: (p) => { rw = p; } });
      L[type](e);
      const r = rw ? await rw : undefined;
      for (let i = 0; i < 4; i++) await Promise.all(w.map((p) => Promise.resolve(p).catch(() => {})));
      const settled = await Promise.allSettled(w);
      return { r, handled: !!rw, failed: settled.filter((s) => s.status === 'rejected').map((s) => String(s.reason)) };
    },
    cache: (n) => caches.open(n)
  };
  E.ctx = {
    self, caches, Request: Req, URL, Set, Promise, console, Date, Object, Error,
    /* ネットを待つ上限は、テストでは短くする */
    setTimeout: (f, ms) => setTimeout(f, Math.min(ms, 30)),
    clearTimeout,
    fetch: (u, o) => E.net(typeof u === 'string' ? u : u.url, o || {}),
    Response: { error: () => ({ type: 'error' }), redirect: (u, s) => ({ type: 'redirect', u, s }) }
  };
  vm.createContext(E.ctx);
  vm.runInContext(SRC, E.ctx);
  return E;
}

const R = (o = {}) => {
  const hdrs = o.headers || {};
  return {
    ok: (o.status || 200) >= 200 && (o.status || 200) < 300,
    status: o.status || 200,
    type: o.type || 'basic',
    redirected: !!o.redirected,
    url: o.url || '',
    headers: { get: (k) => hdrs[k.toLowerCase()] ?? hdrs[k] ?? null },
    /* 本物と同じく、中身を読んだ（保存した）あとは複製できない。ここが緩いと、保存してから複製する誤りを見逃す */
    bodyUsed: false,
    clone() {
      if (this.bodyUsed) throw new TypeError('Response body is already used');
      return Object.assign({}, this, { bodyUsed: false });
    },
    tag: o.tag
  };
};

test('保存するコードの一覧が、実際のファイルとそろっている（足したファイルの書き忘れを防ぐ）', () => {
  const listed = [...SRC.matchAll(/'\.\/((?:js|css|shared)\/[^']+)'/g)].map((m) => m[1]).sort();
  const walk = (dir) => fs.readdirSync(path.join(__dirname, '..', dir), { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? walk(dir + '/' + d.name) : [dir + '/' + d.name]);
  const onDisk = walk('js').concat(walk('css'), ['shared/domain.js']).filter((f) => /\.(js|css)$/.test(f)).sort();
  assert.deepEqual(listed, onDisk);
});

test('入れ替え：コードは全部そろえる。部品は1つ欠けても続ける', async () => {
  const E = env(async (u) => (u.endsWith('favicon-32.png') ? R({ status: 404 }) : R({ tag: u })));
  await E.fire('install', {});
  assert.ok(await (await E.cache(CODE)).match('./index.html'));
  assert.ok(await (await E.cache(CODE)).match('./js/main.js'));
  assert.ok(await (await E.cache(ASSET)).match('./icons/icon-192.png'));
  assert.equal(await (await E.cache(ASSET)).match('./icons/favicon-32.png'), undefined);
});

test('入れ替え：コードが1つでも取れなければ入れ替えない', async () => {
  let skipped = false;
  const E = env(async (u) => (u.endsWith('store.js') ? R({ status: 404 }) : R({})));
  E.ctx.self.skipWaiting = async () => { skipped = true; };
  const { failed } = await E.fire('install', {});
  assert.match(failed.join(), /add failed .*store\.js/);
  assert.equal(skipped, false);
});

test('コード：保存版があれば通信せず即座に返す（クエリ違いも共通・圏外でも同じ）', async () => {
  const E = env(async () => R({ tag: 'v1', headers: { etag: '"e1"' } }));
  await E.fire('install', {});
  let netCalls = 0;
  E.net = async () => { netCalls++; return R({ tag: 'v2' }); };
  let { r } = await E.fire('fetch', { request: E.req(BASE + 'js/store.js?v=1') });
  assert.equal(r.tag, 'v1');
  assert.equal(netCalls, 0);
  /* 圏外でも即座に保存版が返る */
  E.net = async () => { throw TypeError('offline'); };
  ({ r } = await E.fire('fetch', { request: E.req(BASE + '?q=2', { mode: 'navigate' }) }));
  assert.equal(r.tag, 'v1');
  /* 保存版に無い URL はネットを見に行き、取れなければ error */
  ({ r } = await E.fire('fetch', { request: E.req(BASE + 'js/none.js') }));
  assert.equal(r.type, 'error');
});

test('コード：裏の更新（revalidate）は全部そろって成功したときだけ反映し、1つでも失敗したら新旧を混ぜない', async () => {
  const E = env(async () => R({ tag: 'old', headers: { etag: '"e1"' } }));
  await E.fire('install', {});
  const codeCache = await E.cache(CODE);

  /* 途中（store.js）で 404 が混ざったら、1ファイルも書き換えない */
  E.net = async (u) => (u.endsWith('store.js') ? R({ status: 404 }) : R({ tag: 'half', headers: { etag: '"e2"' } }));
  await E.fire('message', { data: 'revalidate' });
  assert.equal((await codeCache.match('./index.html')).tag, 'old');
  assert.equal((await codeCache.match('./js/main.js')).tag, 'old');

  /* ETag が同じファイルは無駄に put し直さない。変わったファイルだけ更新する */
  E.ctx.Date = { now: () => Date.now() + 10000 };
  const putsBefore = codeCache.puts;
  E.net = async (u) => (u.endsWith('/main.js')
    ? R({ tag: 'new-main', headers: { etag: '"e2"' } })
    : R({ tag: 'same', headers: { etag: '"e1"' } }));
  await E.fire('message', { data: 'revalidate' });
  assert.equal((await codeCache.match('./js/main.js')).tag, 'new-main');
  assert.equal((await codeCache.match('./index.html')).tag, 'old');
  assert.equal(codeCache.puts - putsBefore, 1);
});

test('画面：保存版に無いパスはネットから取り、圏外なら index.html で代用する。転送は転送として返す', async () => {
  const E = env(async () => R({ tag: 'saved' }));
  await E.fire('install', {});
  E.net = async () => { throw TypeError('offline'); };
  let { r } = await E.fire('fetch', { request: E.req(ORIGIN + '/shukatsu/v2/other', { mode: 'navigate' }) });
  assert.equal(r.tag, 'saved');
  E.net = async () => R({ redirected: true, url: BASE });
  ({ r } = await E.fire('fetch', { request: E.req(ORIGIN + '/shukatsu/v2', { mode: 'navigate' }) }));
  assert.deepEqual([r.type, r.u], ['redirect', BASE]);
  /* 保存版が無いパスでネットが止まったら待ち上限で index.html に落とす */
  E.net = () => new Promise((res) => setTimeout(() => res(R({ tag: 'late' })), 300));
  ({ r } = await E.fire('fetch', { request: E.req(ORIGIN + '/shukatsu/v2/slow', { mode: 'navigate' }) }));
  assert.equal(r.tag, 'saved');
});

test('ロゴ：CORS で取れたら保存し、保存済みなら通信せずすぐ返す。404 は保存しない。CORS 不可なら次から直接', async () => {
  const logo = 'https://icons.duckduckgo.com/ip3/a.co.jp.ico';
  const modes = [];
  const E = env(async (u, o) => { modes.push(o.mode || 'req'); return R({ type: 'cors', tag: 'L1' }); });
  let { r } = await E.fire('fetch', { request: E.req(logo, { destination: 'image' }) });
  assert.equal(r.tag, 'L1');
  assert.equal(modes[0], 'cors');
  assert.ok(await (await E.cache(LOGO)).match(logo));
  /* 保存済みならネットへ一切通信しない */
  let hitNet = 0;
  E.net = async () => { hitNet++; return R({ type: 'cors', tag: 'L2' }); };
  ({ r } = await E.fire('fetch', { request: E.req(logo, { destination: 'image' }) }));
  assert.equal(r.tag, 'L1');
  assert.equal(hitNet, 0);
  /* clearLogoCache で消したあとは再びネットから取る */
  await E.fire('message', { data: 'clearLogoCache' });
  ({ r } = await E.fire('fetch', { request: E.req(logo, { destination: 'image' }) }));
  assert.equal(r.tag, 'L2');
  assert.equal(hitNet, 1);
  const miss = 'https://icons.duckduckgo.com/ip3/none.ico';
  E.net = async () => R({ status: 404, type: 'cors' });
  await E.fire('fetch', { request: E.req(miss, { destination: 'image' }) });
  assert.equal(await (await E.cache(LOGO)).match(miss), undefined);
  let seen = [];
  E.net = async (u, o) => { seen.push(o && o.mode); if (o && o.mode === 'cors') throw TypeError('cors'); return R({ status: 0, type: 'opaque', tag: 'op' }); };
  ({ r } = await E.fire('fetch', { request: E.req('https://www.google.com/s2/favicons?domain=b.jp&sz=256', { destination: 'image' }) }));
  assert.equal(r.tag, 'op');
  seen = [];
  await E.fire('fetch', { request: E.req('https://www.google.com/s2/favicons?domain=c.jp', { destination: 'image' }) });
  assert.equal(seen.length, 1);
  assert.notEqual(seen[0], 'cors');
});

test('ロゴ：件数の上限を超えたら古いものから捨てる', async () => {
  const E = env(async () => R({ type: 'cors' }));
  for (let i = 0; i < 340; i++) await E.fire('fetch', { request: E.req('https://icons.duckduckgo.com/ip3/d' + i + '.ico', { destination: 'image' }) });
  assert.ok((await (await E.cache(LOGO)).keys()).length <= 320);
});

test('Apps Script・Wikidata・POST は素通し', async () => {
  const E = env(async () => R({}));
  assert.equal((await E.fire('fetch', { request: E.req('https://script.google.com/macros/s/x/exec') })).handled, false);
  assert.equal((await E.fire('fetch', { request: E.req('https://www.wikidata.org/w/api.php?x') })).handled, false);
  assert.equal((await E.fire('fetch', { request: Object.assign(E.req(BASE), { method: 'POST' }) })).handled, false);
});

test('入れ替わったら、新版の古い保存分（v5・v6 など）だけを消し、旧版の保存分には触らない', async () => {
  const E = env(async () => R({}));
  for (const n of ['shukatsu2-code-v5', 'shukatsu2-code-v6', 'shukatsu2-asset-v6', 'shukatsu2-logo-v6', 'shukatsu-shell-v4', 'shukatsu-logo-v4', CODE, ASSET, LOGO]) {
    await E.cache(n);
  }
  await E.fire('activate', {});
  const keys = Object.keys(E.stores);
  assert.equal(keys.includes('shukatsu2-code-v5'), false);
  assert.equal(keys.includes('shukatsu2-code-v6'), false);
  assert.equal(keys.includes('shukatsu2-asset-v6'), false);
  assert.equal(keys.includes('shukatsu2-logo-v6'), false);
  assert.ok(keys.includes('shukatsu-shell-v4'));
  assert.ok(keys.includes('shukatsu-logo-v4'));
  assert.ok(keys.includes(CODE));
  assert.ok(keys.includes(ASSET));
  assert.ok(keys.includes(LOGO));
});

test('入れ替えと裏の更新：./ と ./index.html は1回の取得で両方に保存し、304 なら書き直さない', async () => {
  let htmlFetches = 0;
  const seenInm = [];
  const E = env(async (u, o) => {
    if (u.endsWith('/v2/') || u.endsWith('/index.html')) htmlFetches++;
    if (o && o.headers && o.headers['If-None-Match']) seenInm.push(o.headers['If-None-Match']);
    return R({ tag: 'v1', headers: { etag: '"etag-1"' } });
  });
  await E.fire('install', {});
  const codeCache = await E.cache(CODE);
  assert.equal(htmlFetches, 1, 'HTML の通信は ./index.html の1本だけ');
  assert.equal((await codeCache.match('./')).tag, 'v1');
  assert.equal((await codeCache.match('./index.html')).tag, 'v1');

  /* 裏の更新で ETag を添えて問い合わせ、304 が返ったら1ファイルも put し直さない */
  const putsBefore = codeCache.puts;
  htmlFetches = 0;
  E.net = async (u, o) => {
    if (u.endsWith('/v2/') || u.endsWith('/index.html')) htmlFetches++;
    if (o && o.headers && o.headers['If-None-Match'] === '"etag-1"') return R({ status: 304 });
    return R({ tag: 'v2', headers: { etag: '"etag-2"' } });
  };
  await E.fire('message', { data: 'revalidate' });
  assert.equal(htmlFetches, 1);
  assert.equal(codeCache.puts, putsBefore);
  assert.equal((await codeCache.match('./')).tag, 'v1');
});

test('裏の更新：index.html が変わった回も、./ と ./index.html と JS をそろって新しくする', async () => {
  const E = env(async () => R({ tag: 'v1', headers: { etag: '"etag-1"' } }));
  await E.fire('install', {});
  const codeCache = await E.cache(CODE);
  /* 次の版を出した。全部のファイルの ETag が変わる */
  E.net = async () => R({ tag: 'v2', headers: { etag: '"etag-2"' } });
  E.ctx.Date = { now: () => Date.now() + 10000 };
  await E.fire('message', { data: 'revalidate' });
  assert.equal((await codeCache.match('./index.html')).tag, 'v2');
  assert.equal((await codeCache.match('./')).tag, 'v2');
  assert.equal((await codeCache.match('./js/boot.js')).tag, 'v2');
});

test('ロゴ：SW が眠って数え直しになっても、起動後の最初の1枚目で件数の上限を確かめる', async () => {
  const E = env(async () => R({ type: 'cors' }));
  const logoCache = await E.cache(LOGO);
  for (let i = 0; i < 305; i++) {
    await logoCache.put('https://icons.duckduckgo.com/ip3/pre' + i + '.ico', R({ type: 'cors' }));
  }
  assert.equal((await logoCache.keys()).length, 305);
  /* 新しく起きた SW の最初の1枚目の保存で 300件以下に切り詰められる */
  await E.fire('fetch', { request: E.req('https://icons.duckduckgo.com/ip3/new1.ico', { destination: 'image' }) });
  assert.ok((await logoCache.keys()).length <= 300);
});
