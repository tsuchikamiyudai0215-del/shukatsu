/*
 * 端末内保存の、会社・予定・パスワード・ロゴの読み書き。
 *
 * 会社は、選考の中身・パスワード・ロゴを別々のレコードに置く（理由は db.js の頭）。その分け方を知っているのはここだけにし、
 * 処理（companies.js・events.js）は、ここの関数を通して読み書きする。書いた分の保存は、受付（backend.js）が最後に1回だけする。
 */
import * as db from './db.js';
import { nextStamp } from '../sync/merge.js';

/* ランダムな UUID。サーバーに渡る id から、何も読み取れないようにする */
export function newId() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => ('0' + x.toString(16)).slice(-2)).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}

export const str = (v) => (v == null ? '' : String(v));
export const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/* 保存する会社。カレンダーの対応表は持たない。パスワードは別のレコードなので最初から入っていない */
function pub(c) {
  const o = Object.assign({}, c);
  delete o.pw;
  delete o.cal;
  return o;
}

/*
 * 会社1つにつき1件のはずのレコード（パスワード・ロゴ）を選ぶ。2台がオフラインでそれぞれ作ると、id の違うものが
 * 2件そろうことがある。どの端末でも同じものを選ぶよう、新しい方（同じなら id の大きい方）にする
 */
export function onlyOf(kind, companyId) {
  const all = db.list(kind).filter((x) => x.companyId === companyId);
  return all.sort((a, b) => db.record(b.id).updated_at - db.record(a.id).updated_at || (a.id < b.id ? 1 : -1));
}
/* 選ばなかった方は消す（残すと、選んだ方を消したときに古い値が出てくる） */
export function dropOthers(kind, companyId) {
  onlyOf(kind, companyId).slice(1).forEach((x) => db.remove(x.id, { quiet: true }));
}

export function logoRecord(companyId) {
  return onlyOf('l', companyId)[0] || null;
}

/* 画面へ返す会社。ロゴは別のレコードにあるので重ねる（無ければ会社に入っている値。読み込んだ分など） */
export function view(c) {
  const o = pub(c);
  const l = logoRecord(o.id);
  if (l) { o.logo = str(l.logo); o.logoManual = !!l.logoManual; }
  return o;
}

export function companies() { return db.list('c'); }
/* 画面と書き出しに出す会社の一覧（ロゴを重ねたもの） */
export function viewCompanies() { return companies().map(view); }
export function eventsOf(id) { return db.list('e').filter((e) => e.companyId === id); }

export function mustFind(id) {
  const c = db.get(str(id));
  if (!c || c.id !== str(id)) throw new Error('会社が見つかりません。');
  return Object.assign({}, c);
}

export function checkDuplicate(name, term, exceptId) {
  if (Domain.duplicateOf(companies(), name, term, exceptId)) throw new Error('その名前はすでに登録されています。');
}

/* 会社を書く。touch なら updatedAt（ほかの端末とのぶつかりを見る印）も進める */
export function writeCompany(c, touch) {
  const t = nextStamp(db.record(c.id), db.now());
  if (touch) c.updatedAt = new Date(t).toISOString();
  db.put('c', c.id, pub(c), { at: t, quiet: true });
  return c;
}

export function writeEvent(e) { db.put('e', e.id, Object.assign({}, e), { quiet: true }); }

/* 締切とつないだ予定の直し（Domain.syncLinked・linkExisting の結果）を書く */
export function applyLinked(plan) {
  plan.write.forEach(writeEvent);
  plan.remove.forEach((id) => db.remove(id, { quiet: true }));
}

export function pwRecord(companyId) {
  return onlyOf('p', companyId)[0] || null;
}

export function setPw(companyId, pw) {
  const cur = pwRecord(companyId);
  dropOthers('p', companyId);
  if (!str(pw)) { if (cur) db.remove(cur.id, { quiet: true }); return; }
  const id = cur ? cur.id : newId();
  db.put('p', id, { id, companyId, pw: str(pw) }, { quiet: true });
}

function conflict(c) {
  const err = new Error('ほかの端末で先に書き換えられました。最新の内容を読み込みました。');
  err.conflict = true;
  err.company = view(c);
  err.events = eventsOf(c.id);
  return err;
}

export function checkFresh(c, updatedAt) {
  if (str(updatedAt) !== str(c.updatedAt)) throw conflict(c);
}
export function checkFreshIfGiven(c, args) {
  if (args && has(args, 'updatedAt') && str(args.updatedAt)) checkFresh(c, args.updatedAt);
}

export function withEvents(c) { return { ok: true, company: view(c), events: eventsOf(c.id) }; }
