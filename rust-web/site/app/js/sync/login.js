/*
 * ログイン（ID とパスワード）。パスワードから作った鍵で包んだ同期キーを、サーバーに預けて受け取る。
 */
import * as db from '../local/db.js';
import * as records from './records.js';
import * as storage from '../storage.js';
import { newSyncKey, checkLoginPassword, deriveLogin, loginName, parseLoginId, wrapSyncKey, unwrapSyncKey } from '../e2ee.js';
import { validSyncEndpoint } from './endpoint.js';
import { S, syncConfig, enabled, setSync, clearSync, stopRevoked, meta, keys, tellStatus } from './state.js';
import { post } from './net.js';
import { syncNow } from './run.js';

/* この端末で決めた・ログインした ID。画面に出すだけで、パスワードはどこにも残さない */
export function loginId() { return storage.get('sync_login', ''); }

/* ID とパスワードで、つなぎ先（連携リンクと同じ形）を受け取る。ここではまだつながない */
export async function login(ep, id, password) {
  if (!validSyncEndpoint(ep)) throw new Error('同期先の URL は https://〜.workers.dev の形です。');
  const me = await deriveLogin(id, password);
  const box = await post('/v1/login', '', { name: me.name, auth: me.auth }, 'POST', ep);
  return { ep, key: await unwrapSyncKey(me, box), id: me.id };
}

/* ログインを決めてあるか。'1'：決めてある ／ '0'：まだ ／ ''：まだ聞いていない */
export function loginSet() { return storage.get('login_set', ''); }

/* つないだあとに、ログインした ID を控える */
export function keepLoginId(id) {
  S.loginRev++;
  storage.set('sync_login', id);
  storage.set('login_set', '1');
}

/* ログインを決めてあるかをサーバーに聞く。ほかの端末で ID が変わっていたら、控えた ID は捨てる。変わったら true */
export async function checkLogin() {
  if (!enabled()) return false;
  const epoch = S.epoch, rev = S.loginRev;
  const id = loginId(), set = loginSet();
  /* 待っている間につなぎ先が変わった・同期をやめた・この端末で決め直したなら、古い返事なので使わない */
  const stale = () => S.epoch !== epoch || S.loginRev !== rev || !enabled();
  const { token } = await keys();
  const mine = id ? await loginName(id) : null;
  if (stale()) return false;
  let r;
  try {
    r = await post('/v1/login', token, null, 'GET');
  } catch (e) {
    if (stale()) return false;
    if (e.code !== 'revoked') throw e;
    stopRevoked();
    tellStatus();
    return true;
  }
  if (stale()) return false;
  if (id && r.name !== mine) storage.remove('sync_login');
  storage.set('login_set', r.name ? '1' : '0');
  return loginId() !== id || loginSet() !== set;
}

/*
 * この端末のデータを消しても、ログインすれば全部戻せるか。前に聞いた答え（login_set）は、ほかの端末でログインやクラウドの
 * データが消されていても変わらないので使わず、今サーバーに送り切れて、ログインがあると答えたときだけ true にする。
 * 圏外なら投げる（分からないときに消させないため）
 */
export async function canRestore() {
  const epoch = S.epoch;
  await syncNow('ログアウト');
  /* 読めないデータがあったとき（lastError）も、この端末の分だけが無事かもしれないので消させない */
  if (!enabled() || S.lastError) return false;
  await checkLogin();
  return S.epoch === epoch && enabled() && loginSet() === '1' && !db.outbox().length;
}

/*
 * 新しく登録する。同期キーを作って1回同期し（サーバーにこの人を覚えさせる）、受け取るための ID とパスワードを決める。
 * 最後まで行けなかったら、同期は始めなかったことにする。残すと、「登録せずに使う」を選んでも裏で同期が動いてしまう。
 * 作った鍵は開いている間だけ控えて、「この ID は使われています」のあとの出し直しで使う（サーバーに使わない人を増やさない）
 */
export async function signUp(ep, id, password) {
  checkLoginPassword(parseLoginId(id), password);
  if (enabled()) throw new Error('この端末はもうつながっています。');
  const key = S.draft && S.draft.ep === ep ? S.draft.key : newSyncKey();
  records.markAllDirty();
  setSync(ep, key);
  S.draft = { ep, key };
  try {
    await syncNow('登録');
    /* 待っている間に連携リンクなどで別のアカウントにつながっていたら、続けるとそのアカウントのログインを書き換えてしまう */
    if (syncConfig().key !== key) throw new Error('つなぎ先が変わったので、登録をやめました。');
    if (!meta().last) throw new Error(S.lastError || '登録できませんでした。');
    await setLogin(id, password);
  } catch (e) {
    if (syncConfig().key === key) clearSync();
    throw e;
  }
  S.draft = null;
}

/* 今の同期キーを受け取るための ID とパスワードを決める（前に決めた分は使えなくなる） */
export async function setLogin(id, password) {
  checkLoginPassword(parseLoginId(id), password);
  const { ep, key } = syncConfig();
  const { token } = await keys();
  const me = await deriveLogin(id, password);
  const box = await wrapSyncKey(me, key);
  await post('/v1/login', token, { name: me.name, auth: me.auth, iv: box.iv, ct: box.ct }, 'PUT', ep);
  /* 待っている間につなぎ先が変わったら、前の先の ID なので控えない */
  if (syncConfig().key === key) keepLoginId(me.id);
}

export async function removeLogin() {
  const { token } = await keys();
  await post('/v1/login', token, null, 'DELETE');
  S.loginRev++;
  storage.remove('sync_login');
  storage.set('login_set', '0');
}
