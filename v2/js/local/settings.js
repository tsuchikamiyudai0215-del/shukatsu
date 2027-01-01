/*
 * 全部の端末で同じにする設定。今は、カレンダーの登録に使う GAS の URL と鍵だけ。
 *
 * 会社と同じく1件のレコード（kind 's'）にして、暗号化した同期でほかの端末へ渡す。1台で入れれば、どの端末で変えても
 * カレンダーに届く。鍵が入っているので、一覧（getData）・書き出し・記録には載せない。
 * 端末ごとの設定（外部サービスの ON / OFF など）は prefs.js にある。
 */
import * as db from './db.js';
import * as storage from '../storage.js';
import { newId } from './records.js';
import { syncEnabled } from '../prefs.js';

const CALENDAR = 'calendar';

/* 2台がオフラインでそれぞれ始めると2件並ぶ。どの端末でも同じものを使うよう、新しい方（同じなら id の大きい方）を先にする。
   残りは同期のあとで片付く（sync/records.js の dropDuplicates） */
function rows() {
  return db.list('s').filter((x) => x.name === CALENDAR)
    .sort((a, b) => db.record(b.id).updated_at - db.record(a.id).updated_at || (a.id < b.id ? 1 : -1));
}

/** カレンダーを登録する GAS の { ep, key }。自動登録を使っていなければ null。
    同期しているときだけにするのは、ログアウトして古くなっていく端末が、ほかの端末の入れた予定を昔の中身に戻さないように */
export function calendarLink() {
  const x = syncEnabled() && rows()[0];
  return x && x.ep && x.key ? { ep: String(x.ep), key: String(x.key) } : null;
}

export function calendarOn() { return !!calendarLink(); }

export function setCalendarLink(ep, key) {
  db.reset();
  const [cur, ...rest] = rows();
  rest.forEach((x) => db.remove(x.id, { quiet: true }));
  const id = cur ? cur.id : newId();
  db.put('s', id, { id, name: CALENDAR, ep, key }, { quiet: true });
  db.commit();
}

/** 自動登録をやめる。消した印が同期で伝わり、ほかの端末からの登録も止まる */
export function clearCalendarLink() {
  db.reset();
  rows().forEach((x) => db.remove(x.id, { quiet: true }));
  db.commit();
}

/** つなぎ先が変わった・同期をやめたときに、手元からだけ外す（同じ所につなぎ直せば、また届く）。
    残すと、別のアカウントの会社で前のアカウントの予定を入れ替えてしまい、使わない鍵も端末に残る */
export function forgetSettings() {
  db.rewrite((m) => {
    const left = new Map(Array.from(m).filter(([, r]) => r.kind !== 's'));
    return left.size < m.size ? left : null;
  });
}

/** 端末ごとに置いてあった URL と鍵を、レコードに移す。同期が済んでから呼ぶ（ほかの端末が先に入れた分を上書きしないため） */
export function adoptOldCalendar() {
  if (!syncEnabled() || storage.get('cal', '') !== '1') return;
  const ep = storage.get('ep', ''), key = storage.get('key', '');
  if (ep && key && !calendarOn()) setCalendarLink(ep, key);
  ['cal', 'ep', 'key'].forEach(storage.remove);
}
