/*
 * ログイン（ID とパスワードで、包んだ同期キーを受け取る）の受付。形を確かめて、処理（data.js）へ渡す。
 */
import { HttpError, readJson } from '../http.js';
import { TOKEN_RE, B64U_RE, IV_LEN, WRAPPED_LEN, MAX_LOGIN_BODY } from '../limits.js';
import { firstRow } from '../hits/data.js';
import { gateTry, gateUser } from '../gate.js';
import { login, loginOf, setLogin, removeLogin } from './data.js';

const isStr = (v, re, len) => typeof v === 'string' && re.test(v) && (!len || v.length === len);

/* GET /v1/login：決めてあるか。返す name は ID のハッシュ */
export async function getLogin(request, env, now) {
  const { asked } = await gateUser(request, env, now, { ask: (userId) => loginOf(env, userId) });
  const row = firstRow(asked);
  return { ok: true, name: row ? row.name : null };
}

/* PUT /v1/login：決める（変える） */
export async function putLogin(request, env, now) {
  const { userId } = await gateUser(request, env, now);
  const b = await readJson(request, MAX_LOGIN_BODY);
  if (!b || !isStr(b.name, TOKEN_RE) || !isStr(b.auth, TOKEN_RE) || !isStr(b.iv, B64U_RE, IV_LEN) || !isStr(b.ct, B64U_RE, WRAPPED_LEN)) {
    throw new HttpError(400, 'bad_request', '送る形が違います。');
  }
  return setLogin(env, userId, b, now);
}

/* DELETE /v1/login：やめる */
export async function deleteLogin(request, env, now) {
  const { userId } = await gateUser(request, env, now, { evenRevoked: true });
  return removeLogin(env, userId);
}

/* POST /v1/login：ログインする。これだけはトークンが要らない */
export async function postLogin(request, env, now) {
  await gateTry(request, env, now);
  const b = await readJson(request, MAX_LOGIN_BODY);
  if (!b || !isStr(b.name, TOKEN_RE) || !isStr(b.auth, TOKEN_RE)) throw new HttpError(400, 'bad_request', '送る形が違います。');
  return login(env, b, now);
}
