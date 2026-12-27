/*
 * 操作の前に必ず通る所。回数の制限・本人の確かめ・消された人かの確かめ。
 * 要る問い合わせを D1 との往復1回にまとめるため、ここで一緒に送る。
 */
import { HttpError } from './http.js';
import { num } from './limits.js';
import { sha256Hex, authenticate } from './auth.js';
import { hit, checkHit, firstRow, ipBlock } from './hits/data.js';
import { revokedOf, knownOf } from './users/data.js';

/* IP はそのまま残さず、ハッシュにして数えるだけに使う。分からないときは空 */
async function ipKeyOf(request) {
  const ip = ipBlock(request.headers.get('CF-Connecting-IP'));
  return ip ? (await sha256Hex('ip:' + ip)).slice(0, 32) : '';
}
const ipHit = (env, ipKey, now) => (ipKey ? [hit(env, 'ip:' + ipKey, now)] : []);
const checkIp = (env, res) => checkHit(res, num(env, 'IP_RATE_PER_MIN'));

/* ログインを試す前。まだだれか分からないので、IP だけで数える */
export async function gateTry(request, env, now) {
  /* ログインはこのアプリの画面からしか試さない。ブラウザは必ず Origin を付けるので、無いもの（簡単な道具での総当たり）は数える前に断る */
  if (!request.headers.get('Origin')) throw new HttpError(403, 'origin', 'このページからは使えません。');
  const ipKey = await ipKeyOf(request);
  if (!ipKey) return;
  const res = await env.DB.batch(ipHit(env, ipKey, now).concat(hit(env, 'li:' + ipKey, now)));
  checkIp(env, res[0]);
  checkHit(res[1], num(env, 'LOGIN_IP_PER_MIN'));
}

/**
 * 同期キーを持つ人の操作の前。{ userId, known, asked } を返す。
 * ask は、一緒に問い合わせておきたい文を作る関数（userId を渡す）。結果は asked に入る。
 * 消された人は断る。消す操作だけは、もう一度押しても困らないよう evenRevoked で通す
 */
export async function gateUser(request, env, now, { ask, evenRevoked } = {}) {
  const ipKey = await ipKeyOf(request);
  const gate = ipHit(env, ipKey, now);
  let userId;
  try {
    userId = await authenticate(request, env);
  } catch (e) {
    /* 使えない鍵を試し続けるのも、IP ごとに数える */
    if (ipKey) checkIp(env, (await env.DB.batch(gate))[0]);
    throw e;
  }
  const res = await env.DB.batch(gate.concat(hit(env, 'u:' + userId, now), revokedOf(env, userId), knownOf(env, userId), ask ? ask(userId) : []));
  if (ipKey) checkIp(env, res[0]);
  const [counted, revoked, known, asked] = res.slice(gate.length);
  checkHit(counted, num(env, 'RATE_PER_MIN'));
  if (!evenRevoked && firstRow(revoked)) throw new HttpError(410, 'revoked', 'この同期キーのデータは消されています。');
  return { userId, known: !!firstRow(known), asked };
}
