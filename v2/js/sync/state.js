/*
 * 同期の設定と、動いている間の様子。どのファイルも、つなぎ先と世代はここで見る。
 */
import * as db from '../local/db.js';
import * as storage from '../storage.js';
import { deriveKeys, parseSyncKey } from '../e2ee.js';
import { isLocal } from '../prefs.js';
import { validSyncEndpoint } from './endpoint.js';

/* epoch：つなぎ先の世代。同期キーや同期先を変える・やめるたびに増やし、前の先から遅れて届いた返事を見分ける */
export const S = { keys: null, keyOf: '', timer: 0, running: null, owner: null, epoch: 0, ctl: null, again: false, listeners: [], statusFns: [], fetch: null, lastError: '', offline: false, loginRev: 0,
  /* 登録の途中で作った同期キー（signUp）。登録が終わるまで、端末の保存には残さない */
  draft: null,
  /* 作ったばかりで、まだ一度も使っていない同期キー（startNew）。サーバーは空だと分かっている */
  fresh: '' };

/* つなぎ先が変わった。前の先との通信は、返事を待たずに打ち切る（つながりにくいと最長 TIMEOUT_MS 待たされるため） */
export function nextEpoch() {
  S.epoch++;
  if (S.ctl) S.ctl.abort();
  S.ctl = null;
}

/* ほかの端末の変更を取り込んだら呼ぶ（画面を描き直すため） */
export function onRemoteChange(fn) { S.listeners.push(fn); }

/* 同期が終わるたびに呼ぶ（うまくいったかを、一覧のアイコンに出すため） */
export function onStatus(fn) { S.statusFns.push(fn); }
export function tellStatus() { S.statusFns.forEach((fn) => { try { fn(); } catch (x) { /* 何もしない */ } }); }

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
    /* カレンダーへの自動登録も止める。別のアカウントの会社で、前のアカウントの予定を入れ替えてしまわないように */
    ['sync_login', 'login_set', 'cal', 'cal_sent', 'cal_state'].forEach(storage.remove);
  }
  /* 別のアカウントにつないだら、途中で終わった登録の鍵は忘れる。あとでその鍵をまた使うと、サーバーに残っている前の会社が、
     端末から消したあとでも次の登録に入ってしまう */
  if (S.draft && S.draft.key !== key) S.draft = null;
  S.keys = null;
  nextEpoch();
  S.lastError = '';
}

/* 前の続きの目印を捨てて、次の同期で全部を取り直させる（「置き換え」でつなぎ直したときなど） */
export function restartCursor() { nextEpoch(); setMeta({ cursor: 0 }); }

/* 同期をやめる（この端末のデータは残す） */
export function clearSync() {
  ['sync_ep', 'sync_key', 'sync_meta', 'sync_login', 'login_set', 'cal', 'cal_sent', 'cal_state'].forEach(storage.remove);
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
export function stopRevoked() {
  clearSync();
  S.lastError = 'クラウド上のデータが消されたので、この端末の同期を止めました。この端末のデータは残っています。';
}

export function meta() { return storage.getJson('sync_meta', { cursor: 0, offset: 0 }); }
export function setMeta(patch) { storage.setJson('sync_meta', Object.assign(meta(), patch)); }

export function status() {
  const m = meta();
  /* 圏外でつながらないだけのときは alert にしない（よくあることで、つながれば自分で直る） */
  return { enabled: enabled(), pending: db.outbox().length, last: m.last || 0, error: S.lastError, alert: !!S.lastError && !S.offline };
}

/* 同期キーから作った鍵。同期キーが変わったときだけ作り直す */
export async function keys() {
  const { key } = syncConfig();
  if (S.keys && S.keyOf === key) return S.keys;
  S.keys = await deriveKeys(key);
  S.keyOf = key;
  return S.keys;
}
