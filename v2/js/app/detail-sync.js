/*
 * 開いている詳細を、今のデータに合わせる。入力中なら待たせ、入力が終わってから描く。
 */
import { ui, isWide } from '../state.js';
import * as store from '../store.js';
import { closeSheet, isSheetOpen } from '../ui/sheet.js';
import { isEditing } from '../ui/editing.js';
import { listen, onStop } from './run.js';
import { detail } from './mods.js';

let waiting = false;

function editingInDetail() {
  /* 選考ルートの行をつかんでいる間は、詳細を描き直すと行が消えて指から外れる */
  if (document.body.classList.contains('route-dragging')) return true;
  const a = document.activeElement;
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

/** 入力が終わったら、待たせていた描き直しをする */
export function watchDetailInput() {
  let timer = 0;
  waiting = false;
  listen(document, 'focusout', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!waiting || isEditing()) return;
      waiting = false;
      if (ui.openId && detail.now) detail.now.renderDetail(true);
    }, 0);
  });
  onStop(() => clearTimeout(timer));
}
