/*
 * Google カレンダーへの自動登録。
 *
 * カレンダーを直せるのは GAS だけなので、GAS を「登録の係」として使う（受ける側は gas/calendar_push.js）。
 * 送るのは全社分の「あるべき予定」（Domain.desiredCalendar）。何を作る・直す・消すかは GAS が差分で決めるので、
 * ここでは操作ごとの処理を書かない。会社名・締切・マイページの URL・ログイン ID は Google に渡る。パスワードは送らない。
 *
 * 送り先の URL と鍵は、暗号化した同期で全部の端末に渡る（local/settings.js）。
 * 送るのは同期が終わったあと（app/cloud.js）。どの端末も送るので、変えた端末がすぐ閉じられても、次に開いた端末が登録する。
 * 同期でどこまで受け取ったか（cursor）を付けて送り、GAS は前より古いものを断る。
 */
import * as storage from './storage.js';
import * as db from './local/db.js';
import { calendarOn, calendarLink, setCalendarLink, clearCalendarLink } from './local/settings.js';
import { callGas, validEndpoint } from './gas.js';

/* 続きを頼む回数の上限。1回15秒ほどで区切って返ってくる */
const MAX_TURNS = 20;
/* 通信が続けてこれだけ失敗したら知らせる。1回だけの失敗は、次の同期でたいてい通る */
const LOUD_AFTER = 3;

let running = null;
let again = false;
let must = false;

const state = () => storage.getJson('cal_state', {});

/** 今の様子。alert は、本人に見てもらわないと直らないとき */
export function calendarStatus() {
  const s = state();
  return { on: calendarOn(), at: s.at || 0, error: s.error || '', alert: calendarOn() && !!s.error && (!!s.hard || s.fails >= LOUD_AFTER) };
}

/* 送る中身。会社は予定が無くても入れる（前に作った予定を、GAS が消せるように） */
function payload(now) {
  const events = db.list('e');
  return db.list('c').map((c) => ({
    id: c.id, name: c.name, term: Domain.termOf(c.term), closed: Domain.isClosed(c), items: Domain.desiredCalendar(c, events, now)
  }));
}

/* 前に送ったものと同じかを見る短い印。中身そのものを控えると、容量を二重に使う */
function markOf(text) {
  let a = 5381, b = 52711;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = (Math.imul(a, 33) ^ c) >>> 0;
    b = (Math.imul(b, 31) + c) >>> 0;
  }
  return a.toString(36) + '.' + b.toString(36) + '.' + text.length;
}

function hard(msg) { const e = new Error(msg); e.hard = true; return e; }

/* to は、始める前に試すつなぎ先。ふだんは、今のつなぎ先へ送る */
async function once(force, to) {
  const link = to || calendarLink();
  if (!link) return;
  /* 送り残しがあるうちは送らない。番号は同期で受け取った所までなので、手元だけの変更を混ぜると、番号と中身が合わなくなる */
  const pending = db.outbox().length;
  const meta = storage.getJson('sync_meta', {});
  const rev = Number(meta.cursor) || 0;
  const companies = payload(new Date());
  if (pending || !rev || !companies.length) return;
  /* 読めない会社は手元に無いので、送ると「消した」ことになって予定が消える */
  if ((meta.unread || []).length) throw hard('同期で読めないデータがあるので、カレンダーへの登録を止めています。');
  const mark = markOf(link.ep + rev + JSON.stringify(companies));
  if (!force && mark === storage.get('cal_sent', '')) return;
  let r;
  for (let n = 0; ; n++) {
    r = await callGas(link, 'syncCalendar', { rev, companies });
    if (!to && !calendarOn()) return;
    if (!r.more) break;
    if (n >= MAX_TURNS) throw new Error('カレンダーの登録が終わりませんでした。');
  }
  /* ほかの端末の方が新しい。次の同期で追いついてから送る */
  if (r.stale) return;
  if (r.failed) throw new Error('カレンダーの予定を ' + r.failed + ' 件直せませんでした。次の同期でもう一度試します。');
  storage.set('cal_sent', mark);
  storage.setJson('cal_state', { at: Date.now() });
}

function failed(e) {
  const s = state();
  const old = /知らない操作/.test(e.message);
  const error = old ? 'GAS が古いので、カレンダーに登録できません。GAS を新しくしてください。' : e.message;
  storage.setJson('cal_state', { at: s.at || 0, error, fails: (s.fails || 0) + 1, hard: old || !!e.unauthorized || !!e.hard });
}

/**
 * カレンダーを合わせる。前に送ったときから変わっていなければ何もしない（force なら必ず送る）。
 * 失敗しても投げず、様子（calendarStatus）に残す。動いている最中なら、終わったあとにもう1回だけ動かす
 */
export function sendCalendar(force) {
  if (!calendarOn()) return Promise.resolve();
  if (running) { again = true; must = must || !!force; return running; }
  return run(force);
}

function run(force, to) {
  const on = () => !!to || calendarOn();
  running = (async () => {
    try {
      do {
        again = false;
        const all = force || must;
        must = false;
        await once(all, to);
      } while (again && on());
    } catch (e) {
      if (on()) failed(e);
    } finally {
      running = null;
      must = false;
    }
  })();
  return running;
}

/** 自動登録を始める。URL か鍵が違う・GAS が古いときは、始めずに理由を投げる */
export async function startCalendar(ep, key) {
  const to = { ep: String(ep || '').trim(), key: String(key || '').trim() };
  if (!validEndpoint(to.ep)) throw new Error('URL は https://script.google.com/macros/s/.../exec の形です。');
  if (!to.key) throw new Error('鍵を入れてください。');
  forget();
  /* 先に送ってみる。使えない鍵をレコードに書くと、ほかの端末でも失敗が出る */
  await run(true, to);
  const s = state();
  if (s.hard) { forget(); throw new Error(s.error); }
  setCalendarLink(to.ep, to.key);
}

/** 自動登録を、どの端末からもやめる。作ってある予定は残す */
export function stopCalendar() {
  clearCalendarLink();
  forget();
}

function forget() { ['cal_sent', 'cal_state'].forEach(storage.remove); }
