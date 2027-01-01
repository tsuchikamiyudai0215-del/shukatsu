/*
 * クラウド（Cloudflare Workers + D1）との同期。端末内モードで、同期キーを作ったときだけ動く。
 *
 * 送るのは、端末内の保存（js/local/db.js）で dirty の付いたレコード（未送信キュー）だけ。
 * どれも1件ずつ暗号化し（js/e2ee.js）、サーバーには id・時刻・IV・暗号文しか渡さない。
 * 1往復で「送る」と「差分を取る」をまとめて行う。差分の目印（cursor）はサーバーの受付時刻（server_updated_at）。
 *
 * いつ動くか：起動したとき・オンラインに戻ったとき・アプリに戻ったとき・書き換えてから少し後（まとめて送る）。
 * Windows 版は、開いたままでもしまってあっても、1分ごとに見回る（win/js/notify.js）。
 * 送れなかった分は dirty のまま残るので、次の機会に送る。
 *
 * ここは入り口。中身は役割ごとに分けてある。
 *   run.js      動かす（送る・取る・合わせる）    records.js  手元のレコードの書き換え
 *   net.js      サーバーとのやり取り              merge.js    つき合わせの決まり（純粋な関数）
 *   wire.js     暗号化して包む・開く              state.js    設定と、動いている間の様子
 *   login.js    ログイン                          account.js  始める・消す・のぞく
 *   link.js     連携リンク                        endpoint.js つないでよい同期先
 */
import { S, nextEpoch } from './state.js';

export { SYNC_ENDPOINTS, SIGNUP, defaultEndpoint, signupOpen, validSyncEndpoint } from './endpoint.js';
export { onRemoteChange, onStatus, syncConfig, enabled, setSync, restartCursor, clearSync, meta, status } from './state.js';
export { setFetch } from './net.js';
export { syncNow, patrol, whenIdle, schedule } from './run.js';
export { markAllDirty } from './records.js';
export { startNew, userId, deleteCloud, peek } from './account.js';
export { loginId, login, loginSet, keepLoginId, checkLogin, canRestore, signUp, setLogin, removeLogin } from './login.js';
export { linkFor, linkOf, parseLink } from './link.js';

export function resetSync() {
  clearTimeout(S.timer);
  S.timer = 0;
  S.running = null;
  S.owner = null;
  nextEpoch();
  S.again = false;
  S.quiet = false;
  S.listeners = [];
  S.statusFns = [];
  S.offline = false;
  S.keys = null;
  S.keyOf = '';
  S.lastError = '';
  S.draft = null;
}
