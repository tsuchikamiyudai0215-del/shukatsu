/*
 * 端末内の保存（ローカル優先モードの本体）。
 *
 * 会社・予定・パスワードを、それぞれ1件ずつのレコードとして持つ。
 *   kind … 'c'（会社）／'e'（予定）／'p'（パスワード。会社とは別にして、一覧やキャッシュに混ぜない）
 *          ／'l'（ロゴ。見た目だけの値なので会社とは別にし、ロゴの保存が会社の変更に LWW で勝たないようにする）
 * 会社と予定を別のレコードにするのは、別の端末で予定と会社を同時に直したときに、
 * 「新しい方が勝つ」（LWW）でもう片方の変更を消さないようにするため。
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

/* 生きているレコードの数（会社・予定・パスワードの合計）。サーバーの上限と合わせて見る */
export function liveCount() {
  let n = 0;
  for (const r of load().values()) if (!r.deleted_at) n++;
  return n;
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

// ============================================================
// 同期から使う
// ============================================================

export function outbox() { return merge.outbox(fresh()); }

/*
 * 端末の時計が進みすぎていた間に書いた、まだ送っていないレコードの時刻を今に直す。
 * サーバーは未来の時刻を受けないので、直さないと送れないまま残る。自分の未送信の変更なので、直してよい
 */
export function restampFuture(slackMs) {
  const limit = now() + slackMs;
  let n = 0;
  for (const [id, r] of fresh()) {
    if (!r.dirty || Number(r.updated_at) <= limit) continue;
    const t = Math.floor(now());
    const next = Object.assign({}, r, { updated_at: t, deleted_at: r.deleted_at ? t : null });
    /* 会社の updatedAt（画面と食い違いの印）も一緒に直す。外側だけ直すと、画面の方が「未来の版」を持ち続け、
       そのあとの変更を古いとみなして出さなくなる */
    if (r.kind === 'c' && r.data && !r.deleted_at) next.data = Object.assign({}, r.data, { updatedAt: new Date(t).toISOString() });
    raw = null;
    map.set(id, next);
    n++;
  }
  if (n) save();
  return n;
}

export function accepted(list) {
  if (!list || !list.length) return;
  map = merge.markAccepted(fresh(), list);
  raw = null;
  save();
}

/* サーバーから来た（復号済みの）レコードを合わせる。手元が変わった id を返す */
export function mergeRemote(recs) {
  const r = merge.mergeAll(fresh(), recs);
  map = r.map;
  raw = null;
  if (r.changed.length) save();
  return r.changed;
}

export function dropMissing(seen) {
  const r = merge.dropMissing(fresh(), seen);
  map = r.map;
  if (r.dropped.length) { raw = null; save(); }
  return r.dropped;
}

export function prune() {
  const before = fresh().size;
  map = merge.pruneTombstones(map, now());
  if (map.size !== before) { raw = null; save(); }
}

/*
 * 親の会社が消えたのに残った予定・パスワード・ロゴを消す。
 * ある端末で会社を消し、オフラインの別の端末がその会社のパスワードを直すと、レコードごとの LWW では
 * パスワードだけが生き残る。画面からは見えず消せないまま、上限を使い、パスワードも残り続けるため。
 * 親が見当たらないだけのもの（まだ取っていないだけかもしれない）には触らない。
 * あわせて、重なったパスワードとロゴも片付ける。消した数を返す
 */
export function sweepOrphans() {
  const m = fresh();
  let n = 0;
  for (const [id, r] of m) {
    if (r.deleted_at || (r.kind !== 'e' && r.kind !== 'p' && r.kind !== 'l')) continue;
    const parent = r.data && m.get(String(r.data.companyId));
    if (!parent || !parent.deleted_at) continue;
    const t = merge.nextStamp(r, Math.max(now(), Number(parent.deleted_at)));
    raw = null;
    m.set(id, { id, kind: r.kind, data: null, updated_at: t, deleted_at: t, sut: r.sut || 0, dirty: true });
    n++;
  }
  n += dropDuplicates(m);
  if (n) { save(); emit(); }
  return n;
}

/*
 * 会社1つにつき1件のはずのパスワードとロゴが2件以上あれば、新しい方（同じなら id の大きい方）だけ残す。
 * 2台がオフラインでそれぞれ作ると、id の違うものが並ぶため。どの端末でも同じものを残すので、同期で落ち着く
 */
function dropDuplicates(m) {
  const best = new Map();
  const extra = [];
  for (const r of m.values()) {
    if (r.deleted_at || (r.kind !== 'p' && r.kind !== 'l') || !r.data) continue;
    const k = r.kind + ':' + String(r.data.companyId);
    const cur = best.get(k);
    if (!cur) { best.set(k, r); continue; }
    const win = r.updated_at > cur.updated_at || (r.updated_at === cur.updated_at && r.id > cur.id);
    extra.push(win ? cur : r);
    if (win) best.set(k, r);
  }
  for (const r of extra) {
    const t = merge.nextStamp(r, now());
    raw = null;
    m.set(r.id, { id: r.id, kind: r.kind, data: null, updated_at: t, deleted_at: t, sut: r.sut || 0, dirty: true });
  }
  return extra.length;
}

/* 全部を未送信にする（別の端末の同期キーに「統合」でつなぐとき。手元の分も向こうへ送るため） */
export function markAllDirty() {
  fresh();
  raw = null;
  for (const [id, r] of map) map.set(id, Object.assign({}, r, { dirty: true, sut: 0 }));
  save();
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
