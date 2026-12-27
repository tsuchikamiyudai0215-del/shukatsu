/*
 * 就活ボードの同期サーバー（Cloudflare Workers + D1）。npm のパッケージは使わない。
 *
 * ゼロ知識：サーバーに来るのは、ランダムな id・時刻・IV・暗号文だけ。暗号化鍵は端末の外に出ないので、
 * ここではどの会社を受けているかも、予定か会社かも分からない。
 * ログインを使う人だけ、ID のハッシュ・ログインの印・パスワードから作った鍵で包んだ同期キーも預かる。
 *
 *   POST   /v1/sync   送る（push）と差分を取る（since 以降）を1往復で
 *   DELETE /v1/data   自分のデータを全部、物理的に消す
 *   GET    /v1/login  ログインを決めてあるか
 *   PUT    /v1/login  ログインの ID とパスワードを決める（変える）
 *   DELETE /v1/login  ログインをやめる
 *   POST   /v1/login  ログインする。包んだ同期キーを返す（これだけはトークンが要らない）
 *   GET    /v1/health 生きているか
 *
 * 認証：Authorization: Bearer <トークン>。トークンは端末が同期キーから HKDF で作った 256bit の値。
 *       user_id はトークンの SHA-256。トークンそのものはどこにも残さない。
 * 使える人：ALLOWED_USER_IDS に並べた人だけ。誰でも使えるようにするのは OPEN_REGISTRATION = "1" のときだけで、
 *       そのときも1日に増やせる人数を絞る（ランダムなトークンを作り続けて D1 の枠を使い切られないように）。
 * ログ：ヘッダー・トークン・本文は一切出さない。出すのは何が起きたかの短い印だけ。
 *
 * 置き場所：機能ごとのフォルダーに、受付（api.js）と処理（data.js。SQL はここだけ）を分けて置く。
 *   records/  レコード（同期・全部消す）   logins/    ログイン
 *   users/    使う人の覚え書き             hits/      回数の制限
 *   gate.js   操作の前に必ず通る所         auth.js    だれが使えるか
 *   http.js   受け取り方と返し方           limits.js  上限と値の形
 */

import { HttpError, json, corsHeaders, originAllowed } from './http.js';
import { postSync, deleteData } from './records/api.js';
import { getLogin, putLogin, deleteLogin, postLogin } from './logins/api.js';
import { pruneAll } from './records/data.js';
import { pruneHits } from './hits/data.js';

/* テストと手元の道具が読む */
export { originAllowed } from './http.js';
export { timingSafeEqual, sha256Hex } from './auth.js';
export { ipBlock } from './hits/data.js';
export { checkRecord, checkSyncBody } from './records/api.js';

/* 受付の表。「方法 道」で選ぶ */
const ROUTES = {
  'POST /v1/sync': postSync,
  'DELETE /v1/data': deleteData,
  'GET /v1/login': getLogin,
  'PUT /v1/login': putLogin,
  'DELETE /v1/login': deleteLogin,
  'POST /v1/login': postLogin
};
const routeOf = (key) => (Object.prototype.hasOwnProperty.call(ROUTES, key) ? ROUTES[key] : null);

export async function handle(request, env, nowMs) {
  const now = nowMs || Date.now();
  const url = new URL(request.url);
  const origin = request.headers.get('Origin') || '';
  const cors = corsHeaders(origin, env);
  /* ブラウザからで、許していないオリジンなら何もしない（よそのページから同期キーを使わせない） */
  if (origin && !originAllowed(origin, env)) return json({ ok: false, error: 'origin', message: 'このページからは使えません。' }, 403);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  try {
    if (url.pathname === '/v1/health' && request.method === 'GET') return json({ ok: true, service: 'shukatsu-sync' }, 200, cors);
    const run = routeOf(request.method + ' ' + url.pathname);
    if (!run) throw new HttpError(404, 'not_found', '見つかりません。');
    return json(await run(request, env, now), 200, cors);
  } catch (e) {
    if (e instanceof HttpError) return json({ ok: false, error: e.code, message: e.message }, e.status, cors);
    /* 中身（SQL の値など）が混ざりうるので、メッセージは出さない */
    console.error('internal_error', e && e.name);
    return json({ ok: false, error: 'internal', message: 'サーバーで問題が起きました。' }, 500, cors);
  }
}

/* 毎日の片付け：古いレート制限の数えと、古い削除の印 */
export async function cleanup(env, nowMs) {
  const now = nowMs || Date.now();
  await pruneHits(env, now);
  return pruneAll(env, now);
}

export default {
  fetch(request, env) { return handle(request, env); },
  scheduled(event, env, ctx) { ctx.waitUntil(cleanup(env)); }
};
