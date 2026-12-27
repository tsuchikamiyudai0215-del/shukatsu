/*
 * 端末内の保存（ローカル優先モードの本体）。
 *
 * 会社・予定・パスワードを、それぞれ1件ずつのレコードとして持つ。
 *   kind … 'c'（会社）／'e'（予定）／'p'（パスワード。会社とは別にして、一覧やキャッシュに混ぜない）
 *          ／'l'（ロゴ。見た目だけの値なので会社とは別にし、ロゴの保存が会社の変更に LWW で勝たないようにする）
 * 会社と予定を別のレコードにするのは、別の端末で予定と会社を同時に直したときに、
 * 「新しい方が勝つ」（LWW）でもう片方の変更を消さないようにするため。
 *
 * ここは読み書きだけにする。会社や予定の処理は companies.js・events.js、同期のための書き換えは sync/records.js に書く。
 *
 * 保存先は localStorage の1つのキー（sk2_db）。数百件・数百 KB で足り、jsdom のテストでもそのまま動く。
 * 書くたびに dirty（未送信）の印を付け、同期（js/sync/engine.js）が送り終えたら外す。
 *
 * 同じ端末でタブを2つ開いても消し合わないよう、同期から使う関数は、毎回保存領域から読み直してから書く
 * （同期は通信を待つ間に、別のタブが書いていることがある）。
 * 読み直すのは、保存領域の文字列が前に読んだ・書いたときと違うときだけ。同じなら解釈し直しても同じ物になる。
 */
import * as storage from '../storage.js';
import * as merge from '../sync/merge.js';

const KEY = 'db';
let map = null;
/* map と同じ中身の、保存領域の文字列。手元だけを書き換えて、まだ書いていない間は null（比べずに読み直す） */
let raw = null;
/* 次に使う前に、保存領域と同じかを確かめる */
let check = false;
let listeners = [];
/* サーバーとの時計のずれ（ミリ秒）。同期の返事で直す。端末の時計が狂っていても、LWW の順が大きく狂わないように */
let offset = 0;

function load() {
  if (map && !check) return map;
  check = false;
  const now = storage.get(KEY, '');
  if (!map || raw === null || raw !== now) {
    map = new Map();
    raw = now;
    let j = null;
    try { j = now ? JSON.parse(now) : null; } catch (e) { j = null; }
    if (j && Array.isArray(j.recs)) for (const r of j.recs) if (r && r.id) map.set(r.id, r);
  }
  offset = Number(storage.getJson('sync_meta', {}).offset) || 0;
  return map;
}

/* 書けなかったら投げる。ここがデータの本体なので、黙って進めると「保存した」と出たのに、次に開いたら消えている。
   一覧の控え（cache）は作り直せるので、容量が足りないときは先にそれを捨ててもう1回試す */
function save() {
  const body = JSON.stringify({ v: 1, recs: Array.from(map.values()) });
  raw = body;
  if (storage.set(KEY, body)) return;
  storage.remove('cache');
  if (storage.set(KEY, body)) return;
  map = null;   // 書けていない中身を手元に残さない
  throw new Error('この端末の保存領域の容量が足りず、書き込めませんでした。');
}

/* 書いたことを知らせる（同期のデバウンスを始めるため） */
export function onWrite(fn) { listeners.push(fn); return () => { listeners = listeners.filter((x) => x !== fn); }; }
function emit() { listeners.forEach((fn) => { try { fn(); } catch (e) { /* 何もしない */ } }); }

/* テストや「置き換え」のあと、別のタブが書いたあとで、読み直させる */
export function reset() { check = true; }
/* 保存領域の今の中身から始める */
function fresh() { check = true; return load(); }

export function now() { return Date.now() + offset; }
export function setOffset(ms) {
  offset = Number(ms) || 0;
  const meta = storage.getJson('sync_meta', {});
  meta.offset = offset;
  storage.setJson('sync_meta', meta);
}

export function get(id) {
  const r = load().get(id);
  return r && !r.deleted_at ? r.data : null;
}

export function record(id) { return load().get(id) || null; }

export function list(kind) {
  const out = [];
  for (const r of load().values()) if (r.kind === kind && !r.deleted_at) out.push(r.data);
  return out;
}

/* この端末で一度でも使ったか（会社を全部消したあとでも true） */
export function used() { return !!storage.get(KEY, ''); }

export function hasData() {
  for (const r of load().values()) if (!r.deleted_at && r.kind === 'c') return true;
  return false;
}

/**
 * 書く。updated_at は前より必ず大きくする。返すのは書いた時刻（会社の updatedAt にそろえるため）
 */
export function put(kind, id, data, opts = {}) {
  const m = load();
  const prev = m.get(id);
  const t = opts.at || merge.nextStamp(prev, now());
  raw = null;
  m.set(id, { id, kind, data, updated_at: t, deleted_at: null, sut: prev ? prev.sut || 0 : 0, dirty: true });
  if (!opts.quiet) { save(); emit(); }
  return t;
}

/* 消す。中身は捨て、削除の印（deleted_at）だけを残して同期で伝える */
export function remove(id, opts = {}) {
  const m = load();
  const prev = m.get(id);
  if (!prev || prev.deleted_at) return false;
  const t = merge.nextStamp(prev, now());
  raw = null;
  m.set(id, { id, kind: prev.kind, data: null, updated_at: t, deleted_at: t, sut: prev.sut || 0, dirty: true });
  if (!opts.quiet) { save(); emit(); }
  return true;
}

/* 何件かをまとめて書いたあと、1回だけ保存して知らせる */
export function commit() { save(); emit(); }

/* まだ送っていないレコードを、送る順に */
export function outbox() { return merge.outbox(fresh()); }

/**
 * 保存領域の今の中身を読み直してから、まとめて書き換える（同期の処理が使う。sync/records.js）。
 * fn は中身（id → レコードの Map）の写しを受け取り、書き換えた Map を返す。変えていなければ null を返し、保存しない。
 * 写しを渡すのは、途中で失敗したときに、書きかけを手元に残さないため。
 * tell は、書いたことを知らせて同期を始めさせるとき
 */
export function rewrite(fn, tell) {
  const next = fn(new Map(fresh()));
  if (!next) return;
  map = next;
  raw = null;
  save();
  if (tell) emit();
}

/* 全部を、削除の印も残さずに消す。別の同期キーにつなぎ直すときだけに使う（つなぐ先には、もともと無い id なので）。
   同じ同期先のまま中身を入れ替えるときは、remove で削除の印を残す（残さないと、ほかの端末に古い分が残る） */
export function wipe() {
  map = new Map();
  raw = null;
  check = false;
  save();
}

/* 書き出し用。生きているレコードだけを、種類ごとに */
export function snapshot() {
  return { companies: list('c'), events: list('e'), passwords: list('p'), logos: list('l') };
}
