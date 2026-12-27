/*
 * だれが使えるか。トークンから user_id を出し、許した人かを見る。D1 には触らない。
 */
import { HttpError } from './http.js';
import { TOKEN_RE } from './limits.js';

/* 長さが同じなら、最後まで全部比べてから答える（途中で抜けると、合っている所までの長さが時間で分かってしまう） */
export function timingSafeEqual(a, b) {
  const x = String(a), y = String(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  /* 長さが違っても、長い方の終わりまで回す（NaN | 0 は 0） */
  for (let i = 0; i < n; i++) diff |= (x.charCodeAt(i) | 0) ^ (y.charCodeAt(i) | 0);
  return diff === 0;
}

export async function sha256Hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

export const openRegistration = (env) => String((env && env.OPEN_REGISTRATION) || '') === '1';

/* 誰が使えるか。ALLOWED_USER_IDS（user_id の16進をカンマで並べる）に入っている人だけ。
   空のときは、OPEN_REGISTRATION = "1" を明示したときだけ誰でも（上限とレート制限つき）。うっかり開けっぱなしで置かないように */
export function userAllowed(env, userId) {
  const list = String((env && env.ALLOWED_USER_IDS) || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!list.length) return openRegistration(env);
  let ok = false;
  for (const x of list) if (timingSafeEqual(x, userId)) ok = true;   // 見つかっても最後まで比べる
  return ok;
}

export async function authenticate(request, env) {
  const h = request.headers.get('Authorization') || '';
  const m = /^Bearer ([A-Za-z0-9_-]+)$/.exec(h);
  if (!m || !TOKEN_RE.test(m[1])) throw new HttpError(401, 'unauthorized', '同期キーが正しくありません。');
  const userId = await sha256Hex(m[1]);
  if (!userAllowed(env, userId)) throw new HttpError(403, 'forbidden', 'この同期先は使えません。');
  return userId;
}
