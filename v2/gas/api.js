/*
 * 画面から呼ぶ API。
 *
 * デプロイ設定：実行するユーザーは「自分」、アクセスできるユーザーは「全員」。
 * URL は知られても、API_KEY を知らないと全部弾かれる。
 * 鍵が URL に残らないよう、呼び出しは POST だけで受ける。
 *
 * ロックはこのルーターで1回だけ取る。各処理の中では取らない（二重に取ると、内側の解放で外側まで外れる）。
 * 読むだけの getData と getPassword はロックを取らない。
 */

var LOCK_WAIT_MS = 20000;
var CACHE_KEY = 'data';
var CACHE_SEC = 25;

/* read: 書き込まない処理。lock: false ならロックも取らない。
   cache: false は、一覧（getData）に載らない値だけを書く処理。一覧のキャッシュを捨てなくてよい */
var ACTIONS = {
  getData:       { fn: getData_, read: true },
  getPassword:   { fn: getPassword_, read: true, lock: false },
  mutate:        { fn: mutate_ },
  saveLogo:      { fn: saveLogo_ },
  addCompany:    { fn: addCompany_ },
  carryOver:     { fn: carryOver_ },
  splitCompany:  { fn: splitCompany_ },
  deleteCompany: { fn: deleteCompany_ },
  addEvent:      { fn: addEvent_ },
  deleteEvent:   { fn: deleteEvent_ },
  moveEvent:     { fn: moveEvent_ },
  setPassword:   { fn: setPassword_, cache: false },
  /* 別のファイル（calendar_push.js）の関数。GAS はファイルを順に読むので、ここで名前を書くとまだ無い。呼ぶときに探す */
  syncCalendar:  { fn: function (args) { return pushCalendar_(args); }, cache: false }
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
      console.warn('鍵の間違いが ' + n + ' 回続いたので止めました：' + nowIso_());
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

/* 返すのは JSON の文字列。キャッシュをそのまま返せるようにするため */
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
    var a = ACTIONS[payload.action];
    var args = payload.args && typeof payload.args === 'object' ? payload.args : {};

    if (payload.action === 'getData') {
      var hit = cacheGet_();
      if (hit) return hit;
      /* 読むだけなのでロックは取らない。取ると、カレンダーを直している保存の後ろに並んで最長20秒待たされ、
         その間に画面がやり直すと待つ実行が積み上がって、同時に動ける数の上限を超える（「ページが見つかりません」になる）。
         保存の途中に読んだ一覧をキャッシュに入れないよう、読む前後で「書いた印」が変わっていないときだけ入れる */
      var stamp = writeStamp_();
      var fresh = JSON.stringify(a.fn(args));
      if (writeStamp_() === stamp) cachePut_(fresh);
      return fresh;
    }
    if (a.lock === false) return JSON.stringify(a.fn(args));

    var lock = LockService.getScriptLock();
    lock.waitLock(LOCK_WAIT_MS);
    var touches = a.cache !== false;
    try {
      /* 書き込みの前に捨てる。途中で失敗しても、古い一覧を配り続けないように */
      if (touches) doneWriting_();
      return JSON.stringify(a.fn(args));
    } finally {
      /* 書き終わったあとにも印を付け直す。書いている間に読み始めた一覧を、キャッシュに入れさせないため */
      if (touches) doneWriting_();
      lock.releaseLock();
    }
  } catch (err) {
    if (err && err.conflict) {
      return JSON.stringify({ ok: false, conflict: true, error: err.message, company: err.company, events: err.events });
    }
    return JSON.stringify({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

// ============================================================
// 読み取りの短期キャッシュ
// ============================================================

/*
 * キャッシュの1つの値は 100KB（UTF-8 のバイト数）まで。会社が増えると一覧がそれを超えて、毎回シートを読むことになるので、
 * 分けて入れる。CACHE_KEY には「印:かけらの数」を入れ、かけらは印つきの名前で置く。
 * 印は入れるたびに変えるので、別の時に入れたかけらどうしが混ざらない
 */
var CACHE_PART_CHARS = 30000;   // 1文字は UTF-8 で 3 バイトまで（サロゲートは 2 つで 4 バイト）なので、90KB に収まる

function cacheGet_() {
  try {
    var cache = CacheService.getScriptCache();
    var head = cache.get(CACHE_KEY);
    var m = head && /^([\w-]+):(\d+)$/.exec(head);
    if (!m) return null;
    var keys = [];
    for (var i = 0; i < Number(m[2]); i++) keys.push(CACHE_KEY + ':' + m[1] + ':' + i);
    var got = cache.getAll(keys);
    var out = '';
    for (var j = 0; j < keys.length; j++) {
      if (typeof got[keys[j]] !== 'string') return null;
      out += got[keys[j]];
    }
    return out;
  } catch (e) { return null; }
}
function cachePut_(json) {
  try {
    var tag = Utilities.getUuid().slice(0, 8), parts = {}, n = 0;
    for (var at = 0; at < json.length; at += CACHE_PART_CHARS) {
      parts[CACHE_KEY + ':' + tag + ':' + n] = json.slice(at, at + CACHE_PART_CHARS);
      n++;
    }
    var cache = CacheService.getScriptCache();
    cache.putAll(parts, CACHE_SEC);
    /* 頭は最後に入れる。かけらがそろう前に読まれないように */
    cache.put(CACHE_KEY, tag + ':' + n, CACHE_SEC);
  } catch (e) { /* 入らなければ、次もシートから読むだけ */ }
}
function bustCache_() {
  try { CacheService.getScriptCache().remove(CACHE_KEY); } catch (e) {}
}

/* 書いた印。書き込みのたびに変わる値。消えていたら空文字（読む前後で比べるだけなので、それでもよい） */
var STAMP_KEY = 'wrote';
function writeStamp_() {
  try { return CacheService.getScriptCache().get(STAMP_KEY) || ''; } catch (e) { return 'x' + Math.random(); }
}
function markWrite_() {
  try { CacheService.getScriptCache().put(STAMP_KEY, String(Date.now()) + Math.random(), 21600); } catch (e) {}
}

/* 書いた（書く）ことを知らせる。前後で呼び、書いている間に読んだ一覧をキャッシュに残さない。エディタから実行する処理も同じ */
function doneWriting_() {
  markWrite_();
  bustCache_();
}

// ============================================================
// 処理
// ============================================================

function mustFind_(id) {
  var c = companies_().find(str_(id));
  if (!c) throw new Error('会社が見つかりません。');
  return c;
}

function checkDuplicate_(name, term, exceptId) {
  if (Domain.duplicateOf(companies_().all(), name, term, exceptId)) {
    throw new Error('その名前はすでに登録されています。');
  }
}

/* カレンダーを合わせてから、会社の行を書く */
function saveWithCalendar_(c, now) {
  var evs = eventsOf_(c.id);
  var res = syncCalendar_(c, evs, now);
  c.cal = res.cal;
  companies_().write(c);
  var out = { ok: true, company: publicCompany_(c), events: evs.map(publicEvent_) };
  if (res.failed) out.warning = 'カレンダーの一部を直せませんでした。次に保存したときにもう一度試します。';
  return out;
}

function getData_() {
  return {
    ok: true,
    companies: companies_().all().map(publicCompany_),
    events: events_().all().map(publicEvent_)
  };
}

/**
 * 1社への操作。args は { id, op, args, updatedAt }。
 * updatedAt が保存済みの値と違えば書かない。スマホとPCで同時に触ったときに、
 * 後から届いた古い操作で上書きしないため。
 */
function mutate_(args) {
  var c = mustFind_(args.id);
  if (!has_(args, 'updatedAt')) throw new Error('updatedAt がありません。');
  checkFresh_(c, args.updatedAt);
  var op = {};
  var given = args.args && typeof args.args === 'object' ? args.args : {};
  for (var k in given) if (has_(given, k)) op[k] = given[k];
  op.type = str_(args.op);
  if (op.type === 'rename') checkDuplicate_(op.name, c.term, c.id);

  var now = new Date();
  var next = Domain.apply(c, op, now);
  next.updatedAt = stampAfter_(c.updatedAt);
  /* 予定にもカレンダーにも出ない値だけを変える操作は、予定を読まずに書く。予定は返さない（画面は今の予定を使い続ける）。
     前にカレンダーを直し切れなかった会社は、この保存で直し直す */
  if (!Domain.touchesEvents(op.type) && !calendarPending_(c)) {
    companies_().write(next);
    return { ok: true, company: publicCompany_(next) };
  }
  applyLinked_(Domain.syncLinked(c, next, eventsOf_(c.id), function () { return newId_('e'); }, op, now));
  return saveWithCalendar_(next, now);
}

/* 画面が見ていた updatedAt が今と違えば書かない。最新の会社と予定を付けて返し、画面に読み直させる */
function checkFresh_(c, updatedAt) {
  if (str_(updatedAt) === str_(c.updatedAt)) return;
  var err = new Error('ほかの端末で先に書き換えられました。最新の内容を読み込みました。');
  err.conflict = true;
  err.company = publicCompany_(c);
  err.events = eventsOf_(c.id).map(publicEvent_);
  throw err;
}

/* 予定の操作で締切（会社）も変えるとき。画面が updatedAt を付けてきたときだけ確かめる
   （保存を待っている操作がある間は、画面は付けずに送る。待ち中の自分の保存とぶつけないため） */
function checkFreshIfGiven_(c, args) {
  if (args && has_(args, 'updatedAt') && str_(args.updatedAt)) checkFresh_(c, args.updatedAt);
}

/* 締切とつないだ予定の直し（Domain.syncLinked の結果）をシートに書く */
function applyLinked_(plan) {
  plan.write.forEach(function (e) { events_().write(e); });
  if (plan.remove.length) events_().removeMany(plan.remove);
}

function folderFor_(name) {
  try {
    var parent = driveParent_();
    var it = parent.getFoldersByName(name);
    return (it.hasNext() ? it.next() : parent.createFolder(name)).getUrl();
  } catch (e) {
    console.warn('フォルダを作れませんでした（' + name + '）：' + e);
    return '';
  }
}

function addCompany_(f) {
  f = f || {};
  var c = Domain.create(newId_('c'), f);
  checkDuplicate_(c.name, c.term, null);
  var fo = Domain.folderFor(companies_().all(), c);
  c.folderUrl = fo.url || folderFor_(fo.name);
  c.pw = str_(f.pw);
  c.updatedAt = nowIso_();
  var now = new Date();
  /* 面接などの段階で締切を入れて足したら、詳細で締切を入れたときと同じく予定を作ってつなぐ */
  var none = Object.assign({}, c, { dueAt: '', dueHasTime: false });
  applyLinked_(Domain.syncLinked(none, c, [], function () { return newId_('e'); }, null, now));
  return saveWithCalendar_(c, now);
}

/* インターンの行から本選考の行を作る。パスワードとフォルダも引き継ぐ */
function carryOver_(args) {
  var src = mustFind_(args.id);
  var c = Domain.carryOver(src, newId_('c'), args.term);
  checkDuplicate_(c.name, c.term, null);
  c.pw = src.pw;
  c.updatedAt = nowIso_();
  return saveWithCalendar_(c, new Date());
}

/* 同じマイページで別の選考を足す */
function splitCompany_(args) {
  var src = mustFind_(args.id);
  var c = Domain.split(src, newId_('c'), args.name);
  checkDuplicate_(c.name, c.term, null);
  c.pw = src.pw;
  c.updatedAt = nowIso_();
  return saveWithCalendar_(c, new Date());
}

/* 行と予定とカレンダーをまとめて消す。Drive のフォルダは書類が入っているので残す */
function deleteCompany_(args) {
  var c = mustFind_(args.id);
  /* カレンダーの予定を消し切れなければ、行は残す。行を消すと予定の ID も無くなり、アプリから消せなくなる。
     消せた分はもう無いので、次に消すときは残りだけを消す */
  if (removeAllCalendar_(c)) throw new Error('カレンダーの予定を消せませんでした。少しあとでもう一度消してください。');
  var evIds = eventsOf_(c.id).map(function (e) { return e.id; });
  events_().removeMany(evIds);
  companies_().removeMany([c.id]);
  return { ok: true, id: c.id };
}

/* 予定を足す。今の段階の締切とつなげるなら、締切にも同じ日時を入れる（Domain.linkOnAdd）。
   締切がもう別の日時で入っているときは、画面が聞いてから replaceDue を付けて送ってくる */
function addEvent_(f) {
  f = f || {};
  var c = mustFind_(f.companyId);
  var now = new Date();
  var plan = Domain.linkOnAdd(c, Domain.createEvent(newId_('e'), c.id, f), eventsOf_(c.id), { replaceDue: !!f.replaceDue });
  if (plan.due) checkFreshIfGiven_(c, f);
  events_().write(plan.event);
  if (plan.due) {
    var next = Domain.apply(c, { type: 'setDue', dueAt: plan.due.dueAt, hasTime: plan.due.hasTime }, now);
    next.updatedAt = stampAfter_(c.updatedAt);
    c = next;
  }
  return saveWithCalendar_(c, now);
}

/* 予定の日時だけを変える（概要の「実施日まで」から）。締切とつないだ予定なら締切も合わせる */
function moveEvent_(args) {
  args = args || {};
  var e = events_().find(str_(args.id));
  if (!e) throw new Error('予定が見つかりません。');
  var c = mustFind_(e.companyId);
  var now = new Date();
  var plan = Domain.moveEvent(c, e, args, eventsOf_(c.id));
  if (plan.due) checkFreshIfGiven_(c, args);
  events_().write(plan.event);
  if (plan.due) {
    var next = Domain.apply(c, { type: 'setDue', dueAt: plan.due.dueAt, hasTime: plan.due.hasTime }, now);
    next.updatedAt = stampAfter_(c.updatedAt);
    c = next;
  }
  return saveWithCalendar_(c, now);
}

function deleteEvent_(args) {
  var e = events_().find(str_(args.id));
  if (!e) throw new Error('予定が見つかりません。');
  var c = mustFind_(e.companyId);
  var linked = str_(e.link) === 'due' && c.status === 'todo' && str_(c.dueAt);
  if (linked) checkFreshIfGiven_(c, args);
  events_().removeMany([e.id]);
  var now = new Date();
  /* 締切とつないだ予定を消したら、締切も未定にする（同じものなので） */
  if (linked) {
    var next = Domain.apply(c, { type: 'setDue', dueAt: '' }, now);
    next.updatedAt = stampAfter_(c.updatedAt);
    c = next;
  }
  return saveWithCalendar_(c, now);
}

/**
 * ロゴだけを書く。画面は開くたびに自動でロゴを探して保存するので、
 * updatedAt を変えると、同じ端末の操作とぶつかってしまう。見た目だけの値なので、ここでは変えない。
 */
function saveLogo_(args) {
  var c = mustFind_(args.id);
  var next = Domain.apply(c, { type: 'setLogo', logo: args.logo, manual: args.manual }, new Date());
  companies_().write({ id: c.id, logo: next.logo, logoManual: next.logoManual });
  c.logo = next.logo;
  c.logoManual = next.logoManual;
  return { ok: true, company: publicCompany_(c) };
}

/* パスワードは押したときに1社分だけ返す。キャッシュもしない。呼んだ時刻だけ実行ログに残す */
function getPassword_(args) {
  var c = mustFind_(args.id);
  console.log('getPassword：' + nowIso_() + ' id=' + c.id);
  return { ok: true, pw: str_(c.pw) };
}

function setPassword_(args) {
  var c = mustFind_(args.id);
  companies_().write({ id: c.id, pw: str_(args.pw) });
  return { ok: true };
}
