/*
 * 使う人の覚え書き（users）と、もう使えない人の控え（revoked）の SQL。
 */
import { HttpError } from '../http.js';
import { num } from '../limits.js';
import { openRegistration } from '../auth.js';

/* この人のデータは消されているか・覚えている人か。送るのは呼んだ側（往復を減らすため、ほかの文と一緒に batch で送る） */
export const revokedOf = (env, userId) => env.DB.prepare('SELECT 1 AS x FROM revoked WHERE user_id = ?1').bind(userId);
export const knownOf = (env, userId) => env.DB.prepare('SELECT 1 AS x FROM users WHERE user_id = ?1').bind(userId);

/* 初めての人を覚える。誰でも使える設定のときは、1日に増やせる人数を絞る。
   数えるのと足すのを1つの文でやる（分けると、同時に来たときに上限を超える）。
   今日消した人も数える。始めてすぐ消すのを繰り返して、人数の上限をすり抜けられないように */
export async function addUser(env, userId, nowMs) {
  const open = openRegistration(env) && !String(env.ALLOWED_USER_IDS || '').trim();
  const day = Math.floor(nowMs / 86400000) * 86400000;
  const row = await env.DB.prepare(
    'INSERT INTO users (user_id, created_at, last_seen, pruned_sut) SELECT ?1, ?2, ?2, 0 ' +
    'WHERE ?3 = 0 OR EXISTS (SELECT 1 FROM users WHERE user_id = ?1) OR ' +
    '(SELECT COUNT(*) FROM users WHERE created_at >= ?4) + (SELECT COUNT(*) FROM revoked WHERE at >= ?4) < ?5 ' +
    'ON CONFLICT (user_id) DO UPDATE SET last_seen = ?2 RETURNING user_id'
  ).bind(userId, nowMs, open ? 1 : 0, day, num(env, 'NEW_USERS_PER_DAY')).first();
  if (!row) throw new HttpError(429, 'busy', '今日はこれ以上、新しく同期を始められません。明日また試してください。');
}

/* 全部を消し、その user_id をもう使えなくする。消したあと、同期をやめていないほかの端末から
   また送られてきて、知らないうちにデータが戻るのを防ぐため。残すのはトークンの SHA-256 だけ */
export async function deleteAll(env, userId, nowMs) {
  /* 使っていた人（users にいる人）だけを控える。知らないトークンで消すのを繰り返して、表をふくらませられないように */
  const res = await env.DB.batch([
    env.DB.prepare('INSERT INTO revoked (user_id, at) SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM users WHERE user_id = ?1) ' +
      'ON CONFLICT (user_id) DO NOTHING').bind(userId, nowMs),
    env.DB.prepare('DELETE FROM records WHERE user_id = ?1').bind(userId),
    env.DB.prepare('DELETE FROM users WHERE user_id = ?1').bind(userId),
    /* 残すと、もう使えない同期キーを受け取るログインになってしまう */
    env.DB.prepare('DELETE FROM logins WHERE user_id = ?1').bind(userId)
  ]);
  const r = res[1] || {};
  return { ok: true, deleted: Number((r.meta && r.meta.changes) || 0) };
}
