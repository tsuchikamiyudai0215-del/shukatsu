/*
 * 就活ボード（新版）のオフライン対応。
 *
 * 方針
 *   画面のコード（HTML・JS・CSS・domain.js）: 保存版を先に返し、起動が落ち着いてから裏でまとめて新しくする
 *     → 2回目以降は通信待ちなしで即座に開け、圏外でも同じ速さで開く。
 *       ファイルが分かれているので、1つずつバラバラに書き換えると古い HTML と新しい JS が混ざることがある。
 *       そのため裏の更新（revalidate）は全ファイルを先にネットから取り切り、全部そろって成功したときだけ
 *       変わった分をまとめて保存版へ反映する（1つでも失敗したら何も書き換えない）。
 *       保存版が無い初回や削除直後はネットから取り（上限 NET_WAIT_MS）、取れなければ index.html の保存版で代用する。
 *   アイコンなどの部品 : 保存版を先に返す。無ければネットから取って保存する
 *   会社ロゴの画像     : 保存版を先に返す。無ければネットから取って保存し、溜めすぎたら古いものから捨てる
 *                        （毎回90社分を裏で取り直すと起動と電池を食うため、保存済みなら通信しない。更新は設定の「自動で取り直す」か版上げで行う）
 *   Apps Script・Wikidata・同期先（Workers）への通信 : 一切触らない（古いデータを返さない。同期は POST なので素通し）
 *   端末内保存のデータは localStorage にあり、ここでは扱わない。画面のコードさえ保存版で開ければ、オフラインでも読み書きできる
 *
 * 旧版と同じ場所（同じオリジン）に置くので、保存領域は共有になる。
 * 消すのは自分の名前（shukatsu2-）の付いた古い版だけにして、旧版の保存分には触らない。
 *
 * 保存するファイルや方針を変えたら VERSION を上げること。古い保存分が捨てられる。
 */
const VERSION = 'v18';
/* 保存版が無いときにネットを待つ上限 */
const NET_WAIT_MS = 4000;
/* 裏の更新を重ねて走らせないための最小間隔 */
const REVALIDATE_GAP_MS = 5000;
const PREFIX = 'shukatsu2-';
const CODE = PREFIX + 'code-' + VERSION;
const ASSET = PREFIX + 'asset-' + VERSION;
const LOGO = PREFIX + 'logo-' + VERSION;

/* 画面を動かすのに要るファイル。1つでも取れなければ入れ替えない */
const CODE_URLS = [
  './',
  './index.html',
  './css/app.css',
  './shared/domain.js',
  './js/api.js',
  './js/app/actions.js',
  './js/app/cloud.js',
  './js/app/connect.js',
  './js/app/detail-sync.js',
  './js/app/events.js',
  './js/app/gate.js',
  './js/app/keyboard.js',
  './js/app/mods.js',
  './js/app/panes.js',
  './js/app/pull.js',
  './js/app/refresh.js',
  './js/app/render.js',
  './js/app/resume.js',
  './js/app/run.js',
  './js/app/shell.js',
  './js/app/splash.js',
  './js/app/startup.js',
  './js/app/tick.js',
  './js/boot.js',
  './js/calendar.js',
  './js/e2ee.js',
  './js/fallback.js',
  './js/folder.js',
  './js/format.js',
  './js/gas.js',
  './js/glass/controls/draw.js',
  './js/glass/controls/physics.js',
  './js/glass/controls/runtime.js',
  './js/glass/controls/tokens.js',
  './js/glass/dom-snapshot.js',
  './js/glass/engine.js',
  './js/glass/glass-layer.js',
  './js/glass/glass-lens.js',
  './js/glass/glass-switch.js',
  './js/html.js',
  './js/local/backend.js',
  './js/local/companies.js',
  './js/local/db.js',
  './js/local/events.js',
  './js/local/folders.js',
  './js/local/records.js',
  './js/local/settings.js',
  './js/local/transfer.js',
  './js/logo.js',
  './js/logo/domain.js',
  './js/logo/find.js',
  './js/logo/save.js',
  './js/logo/show.js',
  './js/logo/state.js',
  './js/main.js',
  './js/prefs.js',
  './js/qr.js',
  './js/state.js',
  './js/storage.js',
  './js/store.js',
  './js/sync/account.js',
  './js/sync/endpoint.js',
  './js/sync/engine.js',
  './js/sync/link.js',
  './js/sync/login.js',
  './js/sync/merge.js',
  './js/sync/net.js',
  './js/sync/records.js',
  './js/sync/run.js',
  './js/sync/state.js',
  './js/sync/wire.js',
  './js/ui/dialog.js',
  './js/ui/editing.js',
  './js/ui/fieldfx.js',
  './js/ui/glass.js',
  './js/ui/glow.js',
  './js/ui/liquid.js',
  './js/ui/notice.js',
  './js/ui/popover.js',
  './js/ui/reel.js',
  './js/ui/reorder.js',
  './js/ui/select.js',
  './js/ui/sheet.js',
  './js/ui/stage.js',
  './js/views/add.js',
  './js/views/data.js',
  './js/views/data/ask.js',
  './js/views/data/calendar.js',
  './js/views/data/common.js',
  './js/views/data/link.js',
  './js/views/data/login.js',
  './js/views/data/paint.js',
  './js/views/data/parts.js',
  './js/views/data/place.js',
  './js/views/detail.js',
  './js/views/detail/common.js',
  './js/views/detail/company.js',
  './js/views/detail/events.js',
  './js/views/detail/mypage.js',
  './js/views/detail/paint.js',
  './js/views/detail/parts.js',
  './js/views/detail/route.js',
  './js/views/fields.js',
  './js/views/ig.js',
  './js/views/list.js',
  './js/views/list/chips.js',
  './js/views/list/countdown.js',
  './js/views/list/filter.js',
  './js/views/list/lanes.js',
  './js/views/list/paint.js',
  './js/views/list/parts.js',
  './js/views/passport.js',
  './js/views/passport/paint.js',
  './js/views/passport/parts.js',
  './js/views/search.js'
];
const ASSET_URLS = [
  './manifest.json',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/favicon-32.png'
];

const LOGO_HOSTS = ['icons.duckduckgo.com', 'www.google.com', 'commons.wikimedia.org', 'upload.wikimedia.org'];
const LOGO_MAX = 300;
const TRIM_EVERY = 20;
let putCount = 0;

/* 開いた保存領域を使い回し、毎回の caches.open の手間を省く */
const cacheHandles = Object.create(null);
function openCache(name) {
  if (!cacheHandles[name]) {
    cacheHandles[name] = caches.open(name).catch(function (e) {
      delete cacheHandles[name];
      throw e;
    });
  }
  return cacheHandles[name];
}

/* CORS で取れなかったホスト。SW が眠るまでの間だけ覚えて、無駄な再挑戦を省く */
const noCorsHosts = new Set();
const NO_CORS_MAX = 200;

function isLogoRequest(url, req) {
  if (LOGO_HOSTS.indexOf(url.hostname) >= 0) {
    if (url.hostname === 'www.google.com') return url.pathname.indexOf('/s2/favicons') === 0;
    return true;
  }
  if (url.pathname === '/favicon.ico') return true;
  return req.destination === 'image' && url.origin !== self.location.origin;
}

function trimCache(name, max) {
  return openCache(name).then(function (c) {
    return c.keys().then(function (keys) {
      if (keys.length <= max) return;
      return Promise.all(keys.slice(0, keys.length - max).map(function (k) { return c.delete(k); }));
    });
  });
}

/* 保存の失敗（容量不足など）で、処理されないエラーを出さない */
function putSafe(name, key, res, trimMax) {
  return openCache(name)
    .then(function (c) { return c.put(key, res); })
    .then(function () {
      /* Safari は SW をすぐ眠らせて putCount が 0 に戻るため、起動直後の最初の1回目でも上限を確かめる */
      if (trimMax) {
        putCount++;
        if (putCount === 1 || putCount % TRIM_EVERY === 0) return trimCache(name, trimMax);
      }
    })
    .catch(function () {});
}

/* ロゴはまず CORS で取る。CORS なら 404 が見分けられ、失敗を保存せずに済む。
   中身の見えない応答（opaque）は、ブラウザが1件あたり数MB分として数えるので、なるべく避ける */
function fetchLogo(req, url) {
  if (!noCorsHosts.has(url.hostname)) {
    return fetch(req.url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' })
      .catch(function () {
        if (noCorsHosts.size >= NO_CORS_MAX) noCorsHosts.clear();
        noCorsHosts.add(url.hostname);
        return fetch(req);
      });
  }
  return fetch(req);
}

/* 入れ替えのときは必ずサーバーへ最新かを確かめる。reload ではなく no-cache にすることで、
   直前に画面の表示で取ったばかりの同じ版は 304 で受け取り、二重の本体ダウンロードを避ける */
function fresh(u) { return new Request(u, { cache: 'no-cache', credentials: 'same-origin' }); }

/* ./ と ./index.html は同じファイルなので、通信は ./index.html の1本だけにして両方のキーへ保存する */
const CODE_FETCH_URLS = CODE_URLS.filter(function (u) { return u !== './'; });

/* 保存版と同じ内容かを ETag / Last-Modified で見比べる。両方無ければ変わったとみなす */
function sameVersion(oldRes, newRes) {
  if (!oldRes || !newRes || !oldRes.headers || !newRes.headers) return false;
  const oe = oldRes.headers.get('etag'), ne = newRes.headers.get('etag');
  if (oe && ne) return oe === ne;
  const om = oldRes.headers.get('last-modified'), nm = newRes.headers.get('last-modified');
  if (om && nm) return om === nm;
  return false;
}

/* 全ファイルを先にネットから取り切り、全部そろって成功したときだけ変わった分をまとめて保存する。
   保存版の ETag / Last-Modified を添えて問い合わせ、304 なら本体の通信も書き換えも省く。
   途中で1つでも失敗したら何も書き換えないので、新旧のファイルが混ざることはない */
let revalidating = null;
let lastRevalidate = 0;
function revalidateCode() {
  const now = Date.now();
  if (revalidating) return revalidating;
  if (now - lastRevalidate < REVALIDATE_GAP_MS) return Promise.resolve(false);
  lastRevalidate = now;
  const rootKey = (function () {
    const a = new URL('./', self.location.href);
    return a.origin + a.pathname;
  })();
  revalidating = openCache(CODE).then(function (c) {
    return Promise.all(CODE_FETCH_URLS.map(function (u) {
      const abs = new URL(u, self.location.href);
      const key = abs.origin + abs.pathname;
      return c.match(key).then(function (old) {
        const headers = {};
        const oe = old && old.headers && old.headers.get('etag');
        const om = old && old.headers && old.headers.get('last-modified');
        if (oe) headers['If-None-Match'] = oe;
        else if (om) headers['If-Modified-Since'] = om;
        return fetch(abs.href, { cache: 'no-cache', credentials: 'same-origin', headers: headers }).then(function (res) {
          if (res && res.status === 304 && old) return { u: u, key: key, old: old, res: null };
          if (!res || !res.ok || res.redirected) throw new Error('bad ' + u);
          return { u: u, key: key, old: old, res: res };
        });
      });
    })).then(function (items) {
      return Promise.all(items.map(function (it) {
        if (!it.res || sameVersion(it.old, it.res)) return;
        /* 保存すると中身を読み終えて複製できなくなるので、./ の分は保存する前に複製しておく */
        const root = it.u === './index.html' ? it.res.clone() : null;
        const puts = [c.put(it.key, it.res)];
        if (root) puts.push(c.put(rootKey, root));
        return Promise.all(puts);
      }));
    }).then(function () { return true; });
  }).catch(function () {
    return false;
  }).then(function (ok) {
    revalidating = null;
    return ok;
  });
  return revalidating;
}

self.addEventListener('install', function (e) {
  e.waitUntil(Promise.all([
    openCache(CODE).then(function (c) {
      return c.addAll(CODE_FETCH_URLS.map(fresh)).then(function () {
        return c.match('./index.html').then(function (r) {
          if (r) return c.put('./', r.clone());
        });
      });
    }),
    /* 部品は1つ欠けても入れ替えを止めない。欠けた物は使うときに取りに行く */
    openCache(ASSET).then(function (c) {
      return Promise.all(ASSET_URLS.map(function (u) { return c.add(fresh(u)).catch(function () {}); }));
    })
  ]).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k.indexOf(PREFIX) === 0 && k !== CODE && k !== ASSET && k !== LOGO) {
          delete cacheHandles[k];
          return caches.delete(k);
        }
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('message', function (e) {
  if (e.data === 'skipWaiting') self.skipWaiting();
  if (e.data === 'clearLogoCache') {
    delete cacheHandles[LOGO];
    e.waitUntil(caches.delete(LOGO));
  }
  if (e.data === 'revalidate') e.waitUntil(revalidateCode());
});

function isCode(url, req) {
  if (req.mode === 'navigate') return true;
  const p = url.pathname;
  return p.endsWith('/') || /\.(html|js|css)$/.test(p);
}

/* 保存版が無いときのネット取得。待ち時間の上限を設け、決着したらタイマーをすぐ消す。
   keep は e.waitUntil。保存し終わる前に SW が眠らされると、次に開いたときもネットを待つことになる */
function fetchWithFallback(req, key, nav, fallback, keep) {
  let timer = 0;
  let settled = false;
  const clear = function () { if (timer) { clearTimeout(timer); timer = 0; } };
  const viaNet = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then(function (res) {
    /* /v2 → /v2/ のような転送を中身ごと返すと、Safari が表示を拒む。転送は転送として返す */
    if (res.redirected && nav) return Response.redirect(res.url, 302);
    if (res.ok) {
      keep(putSafe(CODE, key, res.clone()));
      return res;
    }
    return fallback().then(function (hit) { return hit || res; });
  }, function () {
    return fallback().then(function (hit) { return hit || Response.error(); });
  }).then(function (r) {
    settled = true;
    clear();
    return r;
  });
  const late = new Promise(function (resolve) {
    timer = setTimeout(function () {
      timer = 0;
      if (settled) { resolve(viaNet); return; }
      resolve(fallback().then(function (hit) { return hit || viaNet; }));
    }, NET_WAIT_MS);
  });
  return Promise.race([viaNet, late]);
}

self.addEventListener('fetch', function (e) {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  /* --- 会社ロゴ。保存済みなら通信せずすぐ返す --- */
  if (url.origin !== self.location.origin && isLogoRequest(url, req)) {
    e.respondWith(
      openCache(LOGO).then(function (c) { return c.match(req); }).then(function (hit) {
        if (hit) return hit;
        return fetchLogo(req, url).then(function (res) {
          if (res && (res.ok || res.type === 'opaque')) e.waitUntil(putSafe(LOGO, req, res.clone(), LOGO_MAX));
          return res;
        }).catch(function () { return Response.error(); });
      })
    );
    return;
  }

  /* Apps Script・Wikidata の問い合わせは素通し */
  if (url.origin !== self.location.origin) return;

  if (isCode(url, req)) {
    /* ?以降が違うだけで別々に溜まらないよう、パスで保存する */
    const key = url.origin + url.pathname;
    const nav = req.mode === 'navigate';
    const fallbackNav = function () {
      if (!nav) return Promise.resolve(null);
      return openCache(CODE).then(function (c) {
        return c.match('./index.html').then(function (h) { return h || c.match('./'); });
      }).catch(function () { return null; });
    };
    e.respondWith(
      openCache(CODE).then(function (c) { return c.match(key); }).catch(function () { return null; }).then(function (hit) {
        if (hit) return hit;
        return fetchWithFallback(req, key, nav, fallbackNav, function (p) { e.waitUntil(p); });
      })
    );
    return;
  }

  /* アイコンなどの部品も保存済みならすぐ返す */
  e.respondWith(
    openCache(ASSET).then(function (c) { return c.match(req); }).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        if (res && res.ok) e.waitUntil(putSafe(ASSET, req, res.clone()));
        return res;
      }).catch(function () { return Response.error(); });
    })
  );
});
