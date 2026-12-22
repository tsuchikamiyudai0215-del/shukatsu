/*
 * クラウド（Cloudflare Workers + D1）との同期。端末内モードで、同期キーを作ったときだけ動く。
 *
 * 送るのは、端末内の保存（js/local/db.js）で dirty の付いたレコード（未送信キュー）だけ。
 * どれも1件ずつ暗号化し（js/e2ee.js）、サーバーには id・時刻・IV・暗号文しか渡さない。
 * 1往復で「送る」と「差分を取る」をまとめて行う。差分の目印（cursor）はサーバーの受付時刻（server_updated_at）。
 *
 * いつ動くか：起動したとき・オンラインに戻ったとき・アプリに戻ったとき・書き換えてから少し後（まとめて送る）。
 * 送れなかった分は dirty のまま残るので、次の機会に送る。
 */
import * as db from '../local/db.js';
import * as storage from '../storage.js';
import { deriveKeys, seal, open, newSyncKey, parseSyncKey, checkLoginPassword, deriveLogin, loginName, parseLoginId, wrapSyncKey, unwrapSyncKey } from '../e2ee.js';
import { note } from '../api.js';
import { isLocal } from '../prefs.js';

/* 書き換えてから送るまでの間。続けて操作したときに1回にまとめる */
const DEBOUNCE_MS = 1500;
/* 1回に送る件数と量。サーバーの本文の上限（1MB）に収まるように、量でも区切る */
const PUSH_BATCH = 100;
const PUSH_BYTES = 700 * 1024;
/* 1回の同期で往復する上限（取り切れなくても、次の機会に続きを取る） */
const MAX_ROUNDS = 30;
const TIMEOUT_MS = 30000;
/* サーバーの上限（worker の MAX_RECORDS と同じ）。知らせの文言にだけ使う */
const LIMIT_TEXT = '500件';

/* epoch：つなぎ先の世代。同期キーや同期先を変える・やめるたびに増やし、前の先から遅れて届いた返事を見分ける */
const S = { keys: null, keyOf: '', timer: 0, running: null, owner: null, epoch: 0, ctl: null, again: false, listeners: [], statusFns: [], fetch: null, lastError: '', offline: false, loginRev: 0,
  /* 登録の途中で作った同期キー（signUp）。登録が終わるまで、端末の保存には残さない */
  draft: null };

/* つなぎ先が変わった。前の先との通信は、返事を待たずに打ち切る（つながりにくいと最長 TIMEOUT_MS 待たされるため） */
function nextEpoch() {
  S.epoch++;
  if (S.ctl) S.ctl.abort();
  S.ctl = null;
}

/* テストで fetch を差し替えるため */
export function setFetch(fn) { S.fetch = fn; }

export function resetSync() {
  clearTimeout(S.timer);
  S.timer = 0;
  S.running = null;
  S.owner = null;
  nextEpoch();
  S.again = false;
  S.listeners = [];
  S.statusFns = [];
  S.offline = false;
  S.keys = null;
  S.keyOf = '';
  S.lastError = '';
  S.draft = null;
}

/* ほかの端末の変更を取り込んだら呼ぶ（画面を描き直すため） */
export function onRemoteChange(fn) { S.listeners.push(fn); }

/* 同期が終わるたびに呼ぶ（うまくいったかを、一覧のアイコンに出すため） */
export function onStatus(fn) { S.statusFns.push(fn); }
function tellStatus() { S.statusFns.forEach((fn) => { try { fn(); } catch (x) { /* 何もしない */ } }); }

// ============================================================
// 設定
// ============================================================

/*
 * 使ってよい同期先。人から送られた連携リンクで、よその Worker につながせないため、自分で置いた1つだけにする。
 * 変えるときは、index.html の CSP の connect-src も同じ URL にする（worker/README.md の手順）。
 * 空にすると https://〜.workers.dev ならどれでも通す。
 */
export const SYNC_ENDPOINTS = ['https://shukatsu-sync.yuinaty.workers.dev'];

/* 決まった同期先。1つだけ決めてあれば、URL を入れなくても始められ、連携リンクにも載せない（QR が小さくなる）。
   手元で開いているときは決めない。手元の試しで本番の同期先へ送らず、wrangler dev の URL を入れられるように */
export function defaultEndpoint() { return SYNC_ENDPOINTS.length === 1 && !isDevPage() ? SYNC_ENDPOINTS[0] : ''; }

/*
 * 新しい人の登録を受け付けるか。サーバーを誰でも使える設定（OPEN_REGISTRATION = "1"）にしたときだけ true にする。
 * 閉じている間に登録の画面を出すと、入れたあとで断られる。サーバーに聞けば分かるが、
 * それだと初めて開いただけで通信してしまうので、ここに書いておく
 */
export const SIGNUP = { open: false };
export function signupOpen() { return SIGNUP.open || isDevPage(); }

const isDevPage = () => typeof window !== 'undefined' && window.location && /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname);

/* 同期先。パスや問い合わせは付けない。平文の http（手元で試す localhost）は、画面も手元で開いているときだけ */
export function validSyncEndpoint(ep) {
  const s = String(ep || '');
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(s)) return isDevPage();
  if (SYNC_ENDPOINTS.length) return SYNC_ENDPOINTS.includes(s);
  return /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.workers\.dev$/i.test(s);
}

export function syncConfig() {
  return { ep: storage.get('sync_ep', ''), key: storage.get('sync_key', '') };
}

export function enabled() {
  const c = syncConfig();
  return isLocal() && !!c.ep && !!c.key;
}

/* 同期を始める。鍵は自動で作ったものだけを受け付ける */
export function setSync(ep, key) {
  const e = String(ep || '').trim().replace(/\/+$/, '');
  if (!validSyncEndpoint(e)) throw new Error('同期先の URL は https://〜.workers.dev の形です。');
  parseSyncKey(key);
  const prev = syncConfig();
  storage.set('sync_ep', e);
  storage.set('sync_key', key);
  /* 鍵か同期先が変わったら、前の続きの目印は使えない。全部を取り直す */
  if (prev.ep !== e || prev.key !== key) {
    storage.setJson('sync_meta', { cursor: 0, offset: 0 });
    ['sync_login', 'login_set'].forEach(storage.remove);
  }
  /* 別のアカウントにつないだら、途中で終わった登録の鍵は忘れる。あとでその鍵をまた使うと、サーバーに残っている前の会社が、
     端末から消したあとでも次の登録に入ってしまう */
  if (S.draft && S.draft.key !== key) S.draft = null;
  S.keys = null;
  nextEpoch();
  S.lastError = '';
}

/* 新しい同期キーを作り、この端末のデータを送って始める。
   作ったばかりの鍵なのでログインはまだ無いと分かっている。サーバーには聞かない */
export async function startNew(ep) {
  db.markAllDirty();
  const key = newSyncKey();
  setSync(ep, key);
  await syncNow('始める');
  /* 待っている間につなぎ替えていたら、今つながっているのは別のアカウント。ログインがあるかもしれない */
  if (enabled() && syncConfig().key === key && meta().last) storage.set('login_set', '0');
}

/* 前の続きの目印を捨てて、次の同期で全部を取り直させる（「置き換え」でつなぎ直したときなど） */
export function restartCursor() { nextEpoch(); setMeta({ cursor: 0 }); }

/* 同期をやめる（この端末のデータは残す） */
export function clearSync() {
  ['sync_ep', 'sync_key', 'sync_meta', 'sync_login', 'login_set'].forEach(storage.remove);
  S.keys = null;
  S.keyOf = '';
  nextEpoch();
  clearTimeout(S.timer);
  /* やめた同期の失敗を出し続けない（一覧のアイコンの印も消す） */
  S.lastError = '';
  S.offline = false;
  tellStatus();
}

/* ほかの端末で「クラウド上のデータを完全に消す」を押した。この端末も同期を止める（データは残す） */
function stopRevoked() {
  clearSync();
  S.lastError = 'クラウド上のデータが消されたので、この端末の同期を止めました。この端末のデータは残っています。';
}

export function meta() { return storage.getJson('sync_meta', { cursor: 0, offset: 0 }); }
function setMeta(patch) { storage.setJson('sync_meta', Object.assign(meta(), patch)); }

export function status() {
  const m = meta();
  /* 圏外でつながらないだけのときは alert にしない（よくあることで、つながれば自分で直る） */
  return { enabled: enabled(), pending: db.outbox().length, last: m.last || 0, error: S.lastError, alert: !!S.lastError && !S.offline };
}

/* 同期キーから作った鍵。同期キーが変わったときだけ作り直す */
async function keys() {
  const { key } = syncConfig();
  if (S.keys && S.keyOf === key) return S.keys;
  S.keys = await deriveKeys(key);
  S.keyOf = key;
  return S.keys;
}

// ============================================================
// 通信
// ============================================================

/* token が空なら付けない（ログインのときは、まだ持っていない）。at は、まだつないでいない同期先へ送るとき */
async function post(path, token, body, method, at) {
  const ep = at || syncConfig().ep;
  if (!validSyncEndpoint(ep)) throw new Error('同期先の URL が正しくありません。');
  const f = S.fetch || window.fetch;
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : 0;
  /* つなぎ先が変わったら打ち切るのは、今つないでいる先との同期だけ（peek は、まだつないでいない先を見るもの） */
  if (path === '/v1/sync' && !at) S.ctl = ctl;
  let res, text;
  try {
    res = await f(ep + path, {
      method: method || 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
      body: body == null ? undefined : JSON.stringify(body),
      /* 同期先へは利用者の情報（Cookie など）を一切付けない */
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: ctl ? ctl.signal : undefined
    });
    text = await res.text();
  } catch (e) {
    const err = new Error('同期先につながりませんでした。');
    err.offline = true;
    throw err;
  } finally {
    clearTimeout(timer);
    if (S.ctl === ctl) S.ctl = null;
  }
  let j = null;
  try { j = JSON.parse(text); } catch (e) { j = null; }
  if (!res.ok || !j || j.ok !== true) {
    const err = new Error(j && j.message ? String(j.message) : '同期できませんでした（' + res.status + '）。');
    err.status = res.status;
    err.code = j && j.error;
    throw err;
  }
  return j;
}

const KINDS = new Set(['c', 'e', 'p', 'l']);

/* サーバーから来た1件を開く。kind は暗号文の中にだけ入れてある（サーバーに種類も見せないため） */
async function unwrap(encKey, w) {
  const r = await open(encKey, w);
  let kind = null, data = null;
  if (!r.deleted_at) {
    const d = r.data;
    if (!d || !KINDS.has(d.k) || !d.v || typeof d.v !== 'object' || d.v.id !== r.id) {
      throw new Error('中身の形が違います。');
    }
    kind = d.k;
    data = d.v;
  }
  return { id: r.id, kind, data, updated_at: r.updated_at, deleted_at: r.deleted_at, sut: Number(w.server_updated_at) || 0 };
}

async function wrap(encKey, rec) {
  return seal(encKey, { id: rec.id, updated_at: rec.updated_at, deleted_at: rec.deleted_at,
    data: rec.deleted_at ? null : { k: rec.kind, v: rec.data } });
}

/* 送る分を暗号化して、件数と量の上限まで詰める。この同期で断られた id（skip）は送らない */
async function nextBatch(encKey, skip) {
  const push = [];
  let bytes = 0;
  for (const r of db.outbox()) {
    if (skip.has(r.id)) continue;
    const w = await wrap(encKey, r);
    const size = JSON.stringify(w).length + 1;
    if (push.length && bytes + size > PUSH_BYTES) break;
    push.push(w);
    bytes += size;
    if (push.length >= PUSH_BATCH) break;
  }
  return push;
}

/**
 * 1回の同期。送って、差分を取って、合わせる。ほかの端末の変更を取り込んだら true
 *
 * 目印（cursor）が 0 のときと、サーバーに「取り直して」（reset）と言われたときは、全件を取り直す。
 * 取り直しは何ページにも分かれるので、full（始めたときの floor）を付けて送り、途中で巻き戻されないようにする。
 * 全部のページを取り終えるまでは、「サーバーに無いものを手元から消す」をしない（途中でやると、まだ取っていない分を消す）。
 * 途中で止まったときは目印を 0 のままにして、次の同期で始めから取り直す。
 */
async function syncOnce() {
  /* 待っている間につなぎ先が変わったら、そこで捨てる。続けると、前の先の返事を手元に混ぜ、前の先で受け付けられた分を
     「送った」とみなして新しい先へ送らず、新しい先の目印も前の先の値で上書きしてしまう */
  const epoch = S.epoch;
  const check = () => {
    if (epoch === S.epoch) return;
    const err = new Error('つなぎ先が変わりました。');
    err.stale = true;
    throw err;
  };
  const { token, encKey } = await keys();
  check();
  const t0 = Date.now();
  let cursor = Number(meta().cursor) || 0;
  let fullFloor = cursor === 0 ? 0 : null;
  const seen = new Set();
  const skip = new Set();
  let changed = false, sent = 0, got = 0, bad = 0, warn = '', clockRetried = false;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    /* 最初の往復でサーバーの時刻が分かったら、進みすぎた時計で書いた分を直してから送る */
    if (round > 0) db.restampFuture(60000);
    const push = await nextBatch(encKey, skip);
    check();
    const skipped = skip.size;
    const body = { since: cursor, push };
    if (fullFloor != null) body.full = fullFloor;
    const sentAt = Date.now();
    let res;
    try { res = await post('/v1/sync', token, body); } catch (e) { check(); throw e; }
    check();
    /* 返事の時刻から、サーバーとの時計のずれを出す（行きと帰りの真ん中で受けたとみなす） */
    const serverNow = Number(res.now) || 0;
    if (serverNow) db.setOffset(Math.round(serverNow - (sentAt + Date.now()) / 2));
    if (res.reset) {
      /* サーバーで古い削除の印を片付けたあとで、この端末の目印はそれより前。全部を取り直す */
      fullFloor = Number(res.floor) || 0;
      setMeta({ cursor: 0 });
      /* 取り直しの途中でもう一度言われたら、それまでに見た分は数えない。その間に消されて片付けられた分を、
         「サーバーにある」と思って残してしまうため（このあと受け付けられた分と、取り直した分だけで数え直す） */
      seen.clear();
    }
    const acc = res.accepted || [];
    db.accepted(acc);
    sent += acc.length;
    /* 受け付けられた分はサーバーにある。返事の records には入らない（自分が送った分は返さない）ので、ここで数える。
       数えないと、全件を取り直す同期で「サーバーに無い」とみなして手元から消してしまう */
    acc.forEach((a) => seen.add(a.id));
    /* サーバーの方が新しかった分は、取り込んで手元を合わせる。読めなかったときも、この同期ではもう送らない */
    (res.rejected || []).forEach((w) => skip.add(String(w && w.id)));
    const incoming = [];
    for (const w of (res.records || []).concat(res.rejected || [])) {
      try {
        const r = await unwrap(encKey, w);
        incoming.push(r);
        seen.add(r.id);
      } catch (e) {
        /* 鍵の違うものや書き換えられたものは取り込まない。消しもしない（手元の分を守る） */
        bad++;
        seen.add(String(w && w.id));
      }
    }
    check();
    if (incoming.length) {
      const ch = db.mergeRemote(incoming);
      got += incoming.length;
      if (ch.length) changed = true;
    }
    if (Number.isSafeInteger(res.cursor)) cursor = res.cursor;
    /* 取り直しの途中は目印を残さない（途中で止まったら、次は 0 から） */
    if (fullFloor == null) setMeta({ cursor });
    const invalid = res.invalid || [];
    invalid.forEach((x) => skip.add(String(x.id)));
    if (invalid.some((x) => x.error === 'limit')) warn = 'クラウドの上限（1人' + LIMIT_TEXT + '）に達したので、送れていない変更があります。';
    else if (invalid.some((x) => x.error !== 'clock')) warn = 'サーバーが受け付けなかった変更があります（' + invalid.find((x) => x.error !== 'clock').error + '）。';
    /* 時計が進みすぎて断られた分は、時刻を直してもう1回だけ送る */
    if (!clockRetried && invalid.some((x) => x.error === 'clock')) {
      clockRetried = true;
      invalid.filter((x) => x.error === 'clock').forEach((x) => skip.delete(String(x.id)));
    }
    if (res.more) continue;
    if (fullFloor != null) {
      /* 全部のページを取り終えた。ここで初めて、サーバーに無い（片付けられた）ものを手元から消す */
      const dropped = db.dropMissing(seen);
      if (dropped.length) changed = true;
      fullFloor = null;
      setMeta({ cursor });
    }
    if (!db.outbox().some((r) => !skip.has(r.id))) break;
    /* 送っても1件も受け付けられず、断られた分も増えなければ、続けても進まない。
       断られた分が増えたなら、それを外した次の分（上限に関係ない書き換えなど）はまだ送れる */
    if (push.length && !acc.length && skip.size === skipped && !clockRetried) break;
  }
  if (db.sweepOrphans()) changed = true;
  db.prune();
  setMeta({ last: Date.now() });
  if (bad) warn = warn || '読めないデータが ' + bad + ' 件ありました（鍵が違うか、書き換えられています）。取り込まずに残しました。';
  note('同期', '送' + sent + '・受' + got + (bad ? '・読めない' + bad : ''), Date.now() - t0, bad > 0 || !!warn);
  return { changed, warn };
}

/**
 * 今すぐ同期する。動いている最中なら、終わったあとにもう1回だけ動かす（その間の書き換えを取りこぼさない）
 */
export function syncNow(reason) {
  clearTimeout(S.timer);
  S.timer = 0;
  if (!enabled()) return Promise.resolve(false);
  if (S.running) { S.again = true; return S.running; }
  const me = S.owner = {};
  S.running = (async () => {
    let changed = false, stopped = false;
    try {
      let warn = '';
      do {
        S.again = false;
        try {
          const r = await syncOnce();
          if (r.changed) changed = true;
          warn = r.warn;
        } catch (e) {
          if (!e.stale) throw e;
          /* 起動し直したあとの、前の起動の同期なら何もしない */
          if (S.owner !== me) return false;
          /* つなぎ替えたなら、新しい先で始めからやり直す。やめたなら、そこで終わる */
          S.again = enabled();
          stopped = !S.again;
        }
      } while (S.again);
      /* やめたあとの知らせ（クラウドが消された、など）は、やめた側が決めてある。やめる前の結果で上書きしない */
      if (!stopped) {
        S.lastError = warn;
        S.offline = false;
      }
    } catch (e) {
      S.offline = !!e.offline;
      S.lastError = e.message || '同期できませんでした。';
      if (e.code === 'revoked') { stopRevoked(); changed = true; }
      /* つながらないのはよくあること（圏外など）。記録には残すが赤くしない */
      note('同期', S.lastError + (reason ? '（' + reason + '）' : ''), null, !e.offline);
    } finally {
      if (S.owner === me) S.running = null;
    }
    tellStatus();
    if (changed) S.listeners.forEach((fn) => { try { fn(); } catch (x) { /* 何もしない */ } });
    return changed;
  })();
  return S.running;
}

/* 動いている同期が終わるのを待つ（動いていなければすぐ）。続けてもう1回は動かさない */
export function whenIdle() { return S.running || Promise.resolve(false); }

/* 書き換えたあと、少し待ってから送る */
export function schedule(ms) {
  if (!enabled()) return;
  clearTimeout(S.timer);
  S.timer = setTimeout(() => { S.timer = 0; syncNow('変更'); }, ms == null ? DEBOUNCE_MS : ms);
}

/*
 * サーバーでの自分の id（トークンの SHA-256 の16進）。同期サーバーを置いた人が ALLOWED_USER_IDS に入れるのに使う。
 * worker/scripts/user-id.mjs と同じ値。中身も鍵も分からない値なので、画面に出してよい
 */
export async function userId() {
  const { token } = await keys();
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

/* クラウド上の自分のデータを全部消す（物理削除）。この端末のデータは消さない */
export async function deleteCloud() {
  const { token } = await keys();
  const r = await post('/v1/data', token, null, 'DELETE');
  setMeta({ cursor: 0 });
  /* 端末に残っている分は、また同期すると送られる。消したあとは同期も止める */
  return r;
}

// ============================================================
// ログイン（ID とパスワード）
// ============================================================

/* この端末で決めた・ログインした ID。画面に出すだけで、パスワードはどこにも残さない */
export function loginId() { return storage.get('sync_login', ''); }

/* ID とパスワードで、つなぎ先（連携リンクと同じ形）を受け取る。ここではまだつながない */
export async function login(ep, id, password) {
  if (!validSyncEndpoint(ep)) throw new Error('同期先の URL は https://〜.workers.dev の形です。');
  const me = await deriveLogin(id, password);
  const box = await post('/v1/login', '', { name: me.name, auth: me.auth }, 'POST', ep);
  return { ep, key: await unwrapSyncKey(me, box), id: me.id };
}

/* ログインを決めてあるか。'1'：決めてある ／ '0'：まだ ／ ''：まだ聞いていない */
export function loginSet() { return storage.get('login_set', ''); }

/* つないだあとに、ログインした ID を控える */
export function keepLoginId(id) {
  S.loginRev++;
  storage.set('sync_login', id);
  storage.set('login_set', '1');
}

/* ログインを決めてあるかをサーバーに聞く。ほかの端末で ID が変わっていたら、控えた ID は捨てる。変わったら true */
export async function checkLogin() {
  if (!enabled()) return false;
  const epoch = S.epoch, rev = S.loginRev;
  const id = loginId(), set = loginSet();
  /* 待っている間につなぎ先が変わった・同期をやめた・この端末で決め直したなら、古い返事なので使わない */
  const stale = () => S.epoch !== epoch || S.loginRev !== rev || !enabled();
  const { token } = await keys();
  const mine = id ? await loginName(id) : null;
  if (stale()) return false;
  let r;
  try {
    r = await post('/v1/login', token, null, 'GET');
  } catch (e) {
    if (stale()) return false;
    if (e.code !== 'revoked') throw e;
    stopRevoked();
    tellStatus();
    return true;
  }
  if (stale()) return false;
  if (id && r.name !== mine) storage.remove('sync_login');
  storage.set('login_set', r.name ? '1' : '0');
  return loginId() !== id || loginSet() !== set;
}

/*
 * この端末のデータを消しても、ログインすれば全部戻せるか。前に聞いた答え（login_set）は、ほかの端末でログインやクラウドの
 * データが消されていても変わらないので使わず、今サーバーに送り切れて、ログインがあると答えたときだけ true にする。
 * 圏外なら投げる（分からないときに消させないため）
 */
export async function canRestore() {
  const epoch = S.epoch;
  await syncNow('ログアウト');
  /* 読めないデータがあったとき（lastError）も、この端末の分だけが無事かもしれないので消させない */
  if (!enabled() || S.lastError) return false;
  await checkLogin();
  return S.epoch === epoch && enabled() && loginSet() === '1' && !db.outbox().length;
}

/* まだつないでいない先に、この鍵で読める会社があるか。「置き換え」で手元を消す前に確かめる。届かない・使えない先なら投げる */
export async function peek(ep, key) {
  const { token, encKey } = await deriveKeys(key);
  let since = 0, full = 0;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const res = await post('/v1/sync', token, { since, push: [], full }, 'POST', ep);
    for (const w of res.records || []) {
      try { if ((await unwrap(encKey, w)).kind === 'c') return true; } catch (e) { /* 読めないものは数えない */ }
    }
    if (!res.more) return false;
    since = res.cursor;
    full = Number(res.floor) || 0;
  }
  return false;
}

/*
 * 新しく登録する。同期キーを作って1回同期し（サーバーにこの人を覚えさせる）、受け取るための ID とパスワードを決める。
 * 最後まで行けなかったら、同期は始めなかったことにする。残すと、「登録せずに使う」を選んでも裏で同期が動いてしまう。
 * 作った鍵は開いている間だけ控えて、「この ID は使われています」のあとの出し直しで使う（サーバーに使わない人を増やさない）
 */
export async function signUp(ep, id, password) {
  checkLoginPassword(parseLoginId(id), password);
  if (enabled()) throw new Error('この端末はもうつながっています。');
  const key = S.draft && S.draft.ep === ep ? S.draft.key : newSyncKey();
  db.markAllDirty();
  setSync(ep, key);
  S.draft = { ep, key };
  try {
    await syncNow('登録');
    /* 待っている間に連携リンクなどで別のアカウントにつながっていたら、続けるとそのアカウントのログインを書き換えてしまう */
    if (syncConfig().key !== key) throw new Error('つなぎ先が変わったので、登録をやめました。');
    if (!meta().last) throw new Error(S.lastError || '登録できませんでした。');
    await setLogin(id, password);
  } catch (e) {
    if (syncConfig().key === key) clearSync();
    throw e;
  }
  S.draft = null;
}

/* 今の同期キーを受け取るための ID とパスワードを決める（前に決めた分は使えなくなる） */
export async function setLogin(id, password) {
  checkLoginPassword(parseLoginId(id), password);
  const { ep, key } = syncConfig();
  const { token } = await keys();
  const me = await deriveLogin(id, password);
  const box = await wrapSyncKey(me, key);
  await post('/v1/login', token, { name: me.name, auth: me.auth, iv: box.iv, ct: box.ct }, 'PUT', ep);
  /* 待っている間につなぎ先が変わったら、前の先の ID なので控えない */
  if (syncConfig().key === key) keepLoginId(me.id);
}

export async function removeLogin() {
  const { token } = await keys();
  await post('/v1/login', token, null, 'DELETE');
  S.loginRev++;
  storage.remove('sync_login');
  storage.set('login_set', '0');
}

// ============================================================
// スマホ連携のリンク
// ============================================================

/* 連携用のリンク。鍵は # のあと（フラグメント）に置き、サーバーにも Referer にも出ないようにする */
export function linkFor(base) {
  const { ep, key } = syncConfig();
  return linkOf(base, ep, key);
}

export function linkOf(base, ep, key) {
  if (!ep || !key) return '';
  return String(base).replace(/#.*$/, '') + '#sync=' + key + (ep === defaultEndpoint() ? '' : '&ep=' + encodeURIComponent(ep));
}

/* URL のフラグメントから同期キーを読む。形の違うものは null */
export function parseLink(hash) {
  const h = String(hash || '').replace(/^#/, '');
  if (!/(^|&)sync=/.test(h)) return null;
  const p = {};
  h.split('&').forEach((kv) => {
    const i = kv.indexOf('=');
    if (i > 0) { try { p[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); } catch (e) { /* 読めない値は無視 */ } }
  });
  try { parseSyncKey(p.sync); } catch (e) { return { error: e.message }; }
  const ep = String(p.ep || defaultEndpoint()).replace(/\/+$/, '');
  if (!validSyncEndpoint(ep)) return { error: '同期先の URL が正しくありません。' };
  return { key: p.sync, ep };
}
