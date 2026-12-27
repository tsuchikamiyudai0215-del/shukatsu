/*
 * ログインの処理。預かるのは、ID のハッシュ・ログインの印のハッシュ・パスワードから作った鍵で包んだ同期キーだけ。
 */
import { HttpError } from '../http.js';
import { num } from '../limits.js';
import { hit, checkHit, firstRow } from '../hits/data.js';
import { sha256Hex, timingSafeEqual, userAllowed } from '../auth.js';
import { knownOf } from '../users/data.js';

/* ID とパスワードを決める。前に決めた分は置き換える。
   ほかの人の ID は奪えない（ON CONFLICT の WHERE）。取れなかったときは、前の自分の分も消さない。
   users にいることも同じ文の中で見る。別に見ると、同時に「完全に消す」を押したときに、消した人のログインが残る */
export async function setLogin(env, userId, b, nowMs) {
  const res = await env.DB.batch([
    env.DB.prepare('INSERT INTO logins (name, user_id, verifier, iv, ct, updated_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6 ' +
      'WHERE EXISTS (SELECT 1 FROM users WHERE user_id = ?2) ' +
      'ON CONFLICT (name) DO UPDATE SET verifier = excluded.verifier, iv = excluded.iv, ct = excluded.ct, updated_at = excluded.updated_at ' +
      'WHERE logins.user_id = excluded.user_id RETURNING name').bind(b.name, userId, await sha256Hex(b.auth), b.iv, b.ct, nowMs),
    env.DB.prepare('DELETE FROM logins WHERE user_id = ?1 AND name <> ?2 AND EXISTS (SELECT 1 FROM logins WHERE name = ?2 AND user_id = ?1)').bind(userId, b.name),
    knownOf(env, userId)
  ]);
  if (res[0].results && res[0].results.length) return { ok: true };
  if (!(res[2].results && res[2].results.length)) throw new HttpError(409, 'sync_first', '先に1回同期してから決めてください。');
  throw new HttpError(409, 'taken', 'この ID は使われています。別の ID にしてください。');
}

/* 決めてあるか。リンクでつないだ端末や、ほかの端末で決め直したあとに、画面の出し分けに使う。返す name は ID のハッシュ */
export const loginOf = (env, userId) => env.DB.prepare('SELECT name FROM logins WHERE user_id = ?1').bind(userId);

export async function removeLogin(env, userId) {
  await env.DB.prepare('DELETE FROM logins WHERE user_id = ?1').bind(userId).run();
  return { ok: true };
}

/* ログインする。ID が無いのかパスワードが違うのかは答えない（ID を探し当てる手がかりにさせない）。
   回数は、合っているかを見る前に数える（同時にたくさん送って、数える前に試されるのを防ぐ） */
export async function login(env, b, nowMs) {
  const r = await env.DB.batch([
    hit(env, 'ln:' + b.name, nowMs, true),
    env.DB.prepare('SELECT user_id, verifier, iv, ct FROM logins WHERE name = ?1').bind(b.name)
  ]);
  checkHit(r[0], num(env, 'LOGIN_PER_DAY'), true);
  const row = firstRow(r[1]);
  const same = timingSafeEqual(row ? row.verifier : '0'.repeat(64), await sha256Hex(b.auth));
  if (!row || !same) throw new HttpError(401, 'login_failed', 'ID かパスワードが違います。');
  if (!userAllowed(env, row.user_id)) throw new HttpError(403, 'forbidden', 'この同期先は使えません。');
  return { ok: true, iv: row.iv, ct: row.ct };
}
