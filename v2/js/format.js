/*
 * 日時の見せ方と、予定の読み方。
 *
 * 日時は日本時間の文字列（2026-10-03T23:59）で届く。Domain.parseWall で数に直してから計算するので、
 * 端末の時計の地域に左右されない。
 */

const JST_MS = 9 * 3600000;
const WD = ['日', '月', '火', '水', '木', '金', '土'];

/* 同じ日時文字列は1回の描画で何度も読まれるので、直近の解釈結果だけ軽く控えておく */
const wallCache = new Map();
function parseWallCached(s) {
  /* 後ろを切ってから読むと、「2026-10-10T10:00ゴミ」のような壊れた値まで読めてしまうので、そのまま読む */
  const k = String(s == null ? '' : s);
  if (!k) return null;
  if (wallCache.has(k)) return wallCache.get(k);
  const w = Domain.parseWall(k);
  if (wallCache.size > 512) wallCache.clear();
  wallCache.set(k, w);
  return w;
}

/* 日本時間の文字列 → その瞬間の数（ミリ秒）。読めなければ null */
export function instant(s) {
  const w = parseWallCached(s);
  return w == null ? null : w - JST_MS;
}

function wall(s) {
  const w = parseWallCached(s);
  return w == null ? null : new Date(w);
}

const p2 = (n) => ('0' + n).slice(-2);

/* 同じ日付の表示文字列も1回の描画で何度も作るので、日付部分（YYYY-MM-DD）ごとに控えて new Date の連発を避ける */
const dateCache = new Map();

export function fdate(s) {
  if (!s) return '';
  const k = String(s).trim().slice(0, 10);
  if (!k) return '';
  if (dateCache.has(k)) return dateCache.get(k);
  const w = parseWallCached(k);
  const out = w == null ? '' : (() => {
    const d = new Date(w);
    return (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + '(' + WD[d.getUTCDay()] + ')';
  })();
  if (dateCache.size > 512) dateCache.clear();
  dateCache.set(k, out);
  return out;
}

export function ftime(s) {
  if (!s) return '';
  const t = String(s).trim();
  if (t.length < 16) return '';
  return parseWallCached(t) != null ? t.slice(11, 16) : '';
}

/* 日本時間の今日の0時（瞬間の数） */
function todayStart(now) {
  return Math.floor((now + JST_MS) / 86400000) * 86400000 - JST_MS;
}

/**
 * 残り時間。過ぎていれば null。
 * d・h・m・s は残りの時間をそのまま割ったもの（カウントダウン用）。
 * days は日本時間のカレンダーで何日先か（今日なら 0、明日なら 1）。一覧の「TODAY」と日数はこちらで出す。
 * 24時間で割ると、夜に翌朝の締切を見たときも 0 になって「TODAY」と出てしまうため
 */
export function rem(s, now = Date.now(), at) {
  /* 日数は s の日付で数え、残り時間は at（渡されたとき）までで数える */
  const t = at === undefined ? instant(s) : at;
  if (t == null) return null;
  const ms = t - now;
  if (ms <= 0) return null;
  const x = Math.floor(ms / 1000);
  const days = Math.round((dayStart(s) - todayStart(now)) / 86400000);
  return { ms, d: Math.floor(x / 86400), h: Math.floor((x % 86400) / 3600), m: Math.floor((x % 3600) / 60), s: x % 60, days };
}

/* 締切が切れる瞬間（日付だけの締切は翌日 0:00）。無ければ null */
export function dueInstant(c) {
  const w = Domain.dueEnd(c);
  return w == null ? null : w - JST_MS;
}

/* 締切までの残り。見出し・行・詳細で、切れる時刻を Domain.isOverdue とそろえる */
export function dueRem(c, now = Date.now()) {
  return c && c.dueAt ? rem(c.dueAt, now, dueInstant(c)) : null;
}

export function since(date, now = Date.now()) {
  return Domain.daysSince(date, new Date(now));
}

// ============================================================
// 予定
// ============================================================

function dayStart(s) { return instant(String(s).slice(0, 10)); }

/* 予定が終わる瞬間。長さの決まりはカレンダーやつながりと同じ（Domain.eventEnd）。読めなければ null */
export function evEndAt(e) {
  const w = Domain.eventEnd(e);
  return w == null ? null : w - JST_MS;
}

export function evActive(e, now = Date.now()) {
  const end = evEndAt(e);
  return end != null && end > now;
}

export function evOngoing(e, now = Date.now()) {
  return evActive(e, now) && !rem(e.startAt, now);
}

export function evDays(e) {
  if (!e.endAt) return 1;
  const a = dayStart(e.startAt), b = dayStart(e.endAt);
  if (a == null || b == null) return 1;
  return Math.max(1, Math.round((b - a) / 86400000) + 1);
}

export function evWhen(e) {
  const n = evDays(e);
  if (n > 1 && e.daily) return fdate(e.startAt) + '〜' + fdate(e.endAt) + ' 毎日 ' + ftime(e.startAt) + '〜' + ftime(e.endAt);
  if (n > 1) {
    return e.allDay ? fdate(e.startAt) + ' 〜 ' + fdate(e.endAt)
      : fdate(e.startAt) + ' ' + ftime(e.startAt) + ' 〜 ' + fdate(e.endAt) + ' ' + ftime(e.endAt);
  }
  if (e.allDay) return fdate(e.startAt) + ' 終日';
  return e.endAt ? fdate(e.startAt) + ' ' + ftime(e.startAt) + '〜' + ftime(e.endAt) : fdate(e.startAt) + ' ' + ftime(e.startAt);
}

/* 一覧のタイル用。細かい時間帯は詳細に任せ、1行に収める */
export function evTile(e) {
  if (evDays(e) > 1) return fdate(e.startAt) + '〜' + fdate(e.endAt);
  if (e.allDay) return fdate(e.startAt) + ' 終日';
  return fdate(e.startAt) + ' ' + ftime(e.startAt);
}

export function evShort(e) {
  if (evDays(e) > 1) return fdate(e.startAt) + '〜' + fdate(e.endAt);
  if (e.allDay) return fdate(e.startAt) + ' 終日';
  return fdate(e.startAt) + ' 実施';
}

export function spanText(e) {
  const n = evDays(e);
  return n > 1 ? n + '日間' + (e.daily ? ' 連日' : '') : e.allDay ? '終日' : '';
}

/* ISO 形式の ASCII 文字列なので、localeCompare（Safari で特に重い）ではなく単純な文字順で比べる */
export function byStart(a, b) {
  const x = String(a.startAt || ''), y = String(b.startAt || '');
  return x < y ? -1 : x > y ? 1 : 0;
}

/* Googleカレンダーの追加画面を開く URL */
export function gcalUrl(title, at, details, allDay) {
  const w = Domain.parseWall(String(at).slice(0, 16));
  if (w == null) return '#';
  const f = (ms, t) => {
    const d = new Date(ms);
    const day = d.getUTCFullYear() + p2(d.getUTCMonth() + 1) + p2(d.getUTCDate());
    return t ? day + 'T' + p2(d.getUTCHours()) + p2(d.getUTCMinutes()) + '00' : day;
  };
  const dates = allDay ? f(w, false) + '/' + f(w + 86400000, false) : f(w, true) + '/' + f(w + 3600000, true);
  return 'https://calendar.google.com/calendar/render?action=TEMPLATE&text=' + encodeURIComponent(title) +
    '&dates=' + dates + '&ctz=Asia/Tokyo&details=' + encodeURIComponent(details || '');
}
