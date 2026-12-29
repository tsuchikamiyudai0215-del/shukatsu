/*
 * つなぎ先そのものへの操作。新しく始める・自分の id を出す・クラウドの分を消す・つなぐ前に中をのぞく。
 */
import * as records from './records.js';
import * as storage from '../storage.js';
import { deriveKeys, newSyncKey } from '../e2ee.js';
import { S, syncConfig, enabled, setSync, meta, setMeta, keys } from './state.js';
import { post, MAX_ROUNDS } from './net.js';
import { unwrap } from './wire.js';
import { syncNow } from './run.js';

/* 新しい同期キーを作り、この端末のデータを送って始める。
   作ったばかりの鍵なのでログインはまだ無いと分かっている。サーバーには聞かない */
export async function startNew(ep) {
  records.markAllDirty();
  const key = newSyncKey();
  setSync(ep, key);
  S.fresh = key;
  await syncNow('始める');
  /* 待っている間につなぎ替えていたら、今つながっているのは別のアカウント。ログインがあるかもしれない */
  if (enabled() && syncConfig().key === key && meta().last) storage.set('login_set', '0');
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
