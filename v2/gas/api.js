/*
 * 画面から呼ぶ API。受けるのは、カレンダーの登録（syncCalendar）と、書類フォルダ作り（makeFolder）だけ。
 * 会社と予定の本体は端末の中にあり、ここには来ない。
 *
 * デプロイ設定：実行するユーザーは「自分」、アクセスできるユーザーは「全員」。
 * URL は知られても、API_KEY を知らないと全部弾かれる。
 * 鍵が URL に残らないよう、呼び出しは POST だけで受ける。
 *
 * ロックはこのルーターで1回だけ取る。処理の中では取らない（二重に取ると、内側の解放で外側まで外れる）。
 */

var LOCK_WAIT_MS = 20000;

/* 別のファイル（calendar_push.js・folder.js）の関数。GAS はファイルを順に読むので、ここで名前を書くとまだ無い。呼ぶときに探す */
var ACTIONS = {
  syncCalendar: function (args) { return pushCalendar_(args); },
  makeFolder: function (args) { return makeFolder_(args); }
};

function doPost(e) {
  var payload;
  try { payload = JSON.parse(e.postData.contents); }
  catch (err) { return out_(JSON.stringify({ ok: false, error: 'bad payload' })); }
  var t0 = Date.now();
  return out_(withTime_(route_(payload), t0));
}

/* 返事に、GAS の中でかかった時間（ミリ秒）を付ける。画面の「通信の記録」に出し、
   遅いのが GAS のコードなのか、Google の途中（転送など）なのかを見分けるため */
function withTime_(json, t0) {
  if (typeof json !== 'string' || json.charAt(0) !== '{') return json;
  return '{"gasMs":' + (Date.now() - t0) + (json.length > 2 ? ',' : '') + json.slice(1);
}

function doGet() {
  return out_(JSON.stringify({ ok: true, service: '就活ボード API' }));
}

function out_(s) {
  return ContentService.createTextOutput(s).setMimeType(ContentService.MimeType.JSON);
}

/*
 * 鍵の間違いが続いたら、しばらく全部断る。
 * ウェブアプリは誰でも呼べるので、放っておくと鍵を当てるまで何度でも試せてしまう。
 * GAS では呼んだ相手を見分けられないので、止めるときは正しい鍵でも断る（正しい鍵だけ通すと、当てた瞬間に通ってしまう）。
 * 自分が止められたら、エディタから unlockApi を実行すればすぐ戻る。
 */
var AUTH_FAIL_KEY = 'authFail';
var AUTH_LOCK_KEY = 'authLock';
var AUTH_FAIL_MAX = 20;
/* 最後の間違いからこの秒数あくと、数え直す */
var AUTH_FAIL_WINDOW_SEC = 600;
/* 止める時間は短めにする。鍵は長いでたらめな文字列で当てられる見込みはまず無く、
   長く止めるほど、URL を知った人が少し間違えるだけで本人を締め出せてしまうため */
var AUTH_LOCK_SEC = 900;
var AUTH_LOCKED_MSG = '鍵の間違いが続いたので、15分止めています。';

function authLocked_() {
  try { return !!CacheService.getScriptCache().get(AUTH_LOCK_KEY); } catch (e) { return false; }
}

function noteAuthFail_() {
  try {
    var cache = CacheService.getScriptCache();
    var n = Number(cache.get(AUTH_FAIL_KEY) || 0) + 1;
    if (n >= AUTH_FAIL_MAX) {
      cache.put(AUTH_LOCK_KEY, String(Date.now()), AUTH_LOCK_SEC);
      cache.remove(AUTH_FAIL_KEY);
      console.warn('鍵の間違いが ' + n + ' 回続いたので止めました：' + new Date().toISOString());
    } else {
      cache.put(AUTH_FAIL_KEY, String(n), AUTH_FAIL_WINDOW_SEC);
    }
  } catch (e) { /* キャッシュが使えないときは数えられないので、そのまま通す */ }
}

/* 止まったのを戻す。エディタから実行する */
function unlockApi() {
  var cache = CacheService.getScriptCache();
  cache.remove(AUTH_LOCK_KEY);
  cache.remove(AUTH_FAIL_KEY);
  return 'ok';
}

function keyOk_(key) {
  var want = prop_('API_KEY');
  if (!want || typeof key !== 'string' || key.length !== want.length) return false;
  /* 1文字ずつ全部比べる。途中で抜けると、合っている長さが時間でわかってしまう */
  var diff = 0;
  for (var i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ key.charCodeAt(i);
  return diff === 0;
}

/* 返すのは JSON の文字列 */
function route_(payload) {
  resetRun_();
  try {
    if (authLocked_()) return JSON.stringify({ ok: false, locked: true, error: AUTH_LOCKED_MSG });
    if (!payload || !keyOk_(payload.key)) {
      noteAuthFail_();
      return JSON.stringify({ ok: false, error: 'unauthorized' });
    }
    /* toString などの継承したプロパティを、関数として呼ばないようにする */
    if (!has_(ACTIONS, payload.action)) {
      return JSON.stringify({ ok: false, error: '知らない操作です：' + payload.action });
    }
    var args = payload.args && typeof payload.args === 'object' ? payload.args : {};
    var lock = LockService.getScriptLock();
    lock.waitLock(LOCK_WAIT_MS);
    try {
      return JSON.stringify(ACTIONS[payload.action](args));
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return JSON.stringify({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}
