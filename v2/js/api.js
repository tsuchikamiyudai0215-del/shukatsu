/*
 * データの読み書きの窓口と、通信の記録。
 * 画面（store.js）からの操作は、端末の中（js/local/backend.js）がその場で答える。通信はしない。
 * ほかの端末と合わせるのは同期（js/sync/engine.js）、カレンダーへ送るのは js/calendar.js の仕事。
 */
import * as storage from './storage.js';
import { route as localRoute } from './local/backend.js';

/* 通信の記録。「たまに切れる」を後から確かめるため、直近の分だけ端末に残す。
   鍵・送った中身・返ってきた中身は残さない（パスワードが混ざりうるので） */
const LOG_MAX = 40;

/* ng はうまくいかなかった記録。記録タブで赤くする。送り直しや起動のお知らせは赤くしない */
export function note(what, result, ms, ng) {
  const d = new Date();
  const p = (v) => ('0' + v).slice(-2);
  const t = (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  const log = storage.getJson('netlog', []);
  log.push({ t, what, result: String(result), ms: ms == null ? null : ms, bg: typeof document !== 'undefined' && document.hidden ? 1 : 0, ng: ng ? 1 : 0 });
  storage.setJson('netlog', log.slice(-LOG_MAX));
}

export function netlog() {
  return storage.getJson('netlog', []);
}

/* タブ切替で記録の変化だけを見るときは、JSON.parse を省いて生の保存文字列をそのまま比べる */
export function netlogRaw() {
  return storage.get('netlog', '');
}

let backend = localRoute;
/* テストで受け手を差し替えるため（返事を遅らせる・失敗させる）。渡さなければ元に戻す */
export function setBackend(fn) { backend = fn || localRoute; }

/**
 * 操作を1つ頼む。できなかったら、画面にそのまま出せる文言の Error を投げる。
 * ほかの端末の変更とぶつかったときは、err.conflict と、最新の err.company・err.events を付ける
 */
export async function call(action, args) {
  /* 呼んだ側が画面を変え終えてから動かす */
  await Promise.resolve();
  const j = await backend(action, args || {});
  if (j.ok !== false) return j;
  const err = new Error(String(j.error || 'エラーが起きました。'));
  if (j.conflict) { err.conflict = true; err.company = j.company; err.events = j.events; }
  throw err;
}
