/*
 * GAS 側で使い回す小さな道具。
 * 日時は Domain と同じく、日本時間の文字列（2026-10-03T23:59）でやり取りする。
 */

var JST_OFFSET_MS = 9 * 3600000;

function str_(v) { return v == null ? '' : String(v); }

function has_(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

/* 日本時間の文字列を、カレンダーに渡す Date に直す */
function wallToDate_(s) {
  var ms = Domain.parseWall(s);
  if (ms == null) throw new Error('日時の形式が正しくありません：' + s);
  return new Date(ms - JST_OFFSET_MS);
}
