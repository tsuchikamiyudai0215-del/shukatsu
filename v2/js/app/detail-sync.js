/*
 * 開いている詳細を、今のデータに合わせる。入力中なら待たせ、入力が終わってから描く。
 */
import { ui, isWide } from '../state.js';
import * as store from '../store.js';
import { closeSheet, isSheetOpen } from '../ui/sheet.js';
import { isEditing, afterPress } from '../ui/editing.js';
import { listen, onStop } from './run.js';
import { detail, popover } from './mods.js';

let waiting = false;

function editingInDetail() {
  /* 選考ルートの行をつかんでいる間は、詳細を描き直すと行が消えて指から外れる */
  if (document.body.classList.contains('route-dragging')) return true;
  /* 選ぶ欄の一覧や日時のリールは詳細の外（body）に出るので、フォーカスではなく、開いたボタンの場所で見分ける。
     描き直すとそのボタンごと欄が入れ替わり、選んだ値の行き先が無くなる */
  const a = (popover.now && popover.now.menuAnchor()) || document.activeElement;
  return !!(a && a.closest && a.closest('#side, #sheet .card.detail'));
}

function showSideEmpty() {
  if (detail.now) detail.now.sideEmpty();
  else detail.load().then((m) => { if (!ui.openId && isWide()) m.sideEmpty(); });
}

export function syncDetail() {
  if (!ui.openId) { if (isWide()) showSideEmpty(); return; }
  if (!store.company(ui.openId)) {
    ui.openId = null;
    if (isWide()) showSideEmpty(); else if (isSheetOpen()) closeSheet();
    return;
  }
  if (!isWide() && !(detail.now && detail.now.detailShown())) return;
  if (isEditing() && editingInDetail()) waiting = true;
  else if (detail.now) detail.now.renderDetail();
  else detail.load().then((m) => { if (ui.openId) m.renderDetail(); });
}

/** 入力が終わったら、待たせていた描き直しをする。段階の行を離したときや、リールを閉じたときも同じ */
export function watchDetailInput() {
  let timer = 0;
  waiting = false;
  const draw = () => {
    if (!waiting || isEditing()) return;
    waiting = false;
    if (ui.openId && detail.now) detail.now.renderDetail(true);
  };
  const later = () => {
    if (!waiting) return;
    clearTimeout(timer);
    timer = setTimeout(() => afterPress(draw), 0);
  };
  /* 一覧やリールは、閉じてもフォーカスが動かないことがある（動きを減らす設定では、その場で消えるため）。
     段階の行は、離したときにフォーカスが動かない */
  ['focusout', 'click', 'keyup', 'pointerup', 'pointercancel'].forEach((type) => listen(document, type, later, true));
  onStop(() => clearTimeout(timer));
}
