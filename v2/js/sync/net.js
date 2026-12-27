/*
 * 同期サーバーとのやり取り。送るのも受けるのも、ここだけを通す。
 */
import { S, syncConfig } from './state.js';
import { validSyncEndpoint } from './endpoint.js';

/* 1回の同期で往復する上限（取り切れなくても、次の機会に続きを取る） */
export const MAX_ROUNDS = 30;
const TIMEOUT_MS = 30000;

/* テストで fetch を差し替えるため */
export function setFetch(fn) { S.fetch = fn; }

/* token が空なら付けない（ログインのときは、まだ持っていない）。at は、まだつないでいない同期先へ送るとき */
export async function post(path, token, body, method, at) {
  const ep = at || syncConfig().ep;
  if (!validSyncEndpoint(ep)) throw new Error('同期先の URL が正しくありません。');
  const f = S.fetch || window.fetch;
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : 0;
  /* つなぎ先が変わったら打ち切るのは、今つないでいる先との同期だけ（peek は、まだつないでいない先を見るもの） */
  if (path === '/v1/sync' && !at) S.ctl = ctl;
  let res, text;
  try {
    res = await f(ep + path, {
      method: method || 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
      body: body == null ? undefined : JSON.stringify(body),
      /* 同期先へは利用者の情報（Cookie など）を一切付けない */
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: ctl ? ctl.signal : undefined
    });
    text = await res.text();
  } catch (e) {
    const err = new Error('同期先につながりませんでした。');
    err.offline = true;
    throw err;
  } finally {
    clearTimeout(timer);
    if (S.ctl === ctl) S.ctl = null;
  }
  let j = null;
  try { j = JSON.parse(text); } catch (e) { j = null; }
  if (!res.ok || !j || j.ok !== true) {
    const err = new Error(j && j.message ? String(j.message) : '同期できませんでした（' + res.status + '）。');
    err.status = res.status;
    err.code = j && j.error;
    throw err;
  }
  return j;
}
