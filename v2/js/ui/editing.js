/*
 * 入力中かどうか。起動のときから要るので、入力欄の部品（views/fields.js）から分けて軽く置く。
 */

/* 入力中か。裏の再取得で描き直すのを、ここで待たせる。選考ルートの行をつかんで動かしている間も同じ扱い。
   一覧（選ぶ欄・日時のリール）や確認を開いている間も待たせる。描き直すと、開いたボタンが消えて一覧が宙に浮くため */
export function isEditing() {
  if (document.body && document.body.classList.contains('route-dragging')) return true;
  if (document.querySelector('.gmenu:not(.closing),.dlgwrap:not(.out)')) return true;
  const a = document.activeElement;
  return !!(a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName));
}
