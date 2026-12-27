/*
 * 会社の詳細の入り口。ほかの画面とテストは、ここから読む。
 *
 * detail/parts.js    中身の HTML を組み立てる
 * detail/paint.js    画面に出す（開く・描き直す・タブを替える・閉じる）
 * detail/company.js  会社の処理（進み具合・締切・マイページ・設定・削除）
 * detail/events.js   予定の処理
 * detail/route.js    選考ルートの処理
 * detail/common.js   処理で共通に使うもの（開いている会社・欄の値・保存の送り方）
 */
import { showTab, closeDetail } from './detail/paint.js';
import { companyActions, companyChanges } from './detail/company.js';
import { eventActions, eventChanges } from './detail/events.js';
import { routeActions } from './detail/route.js';

export { renderDetail, openDetail, closeDetail, detailShown, sideEmpty, onDetailRerender } from './detail/paint.js';
export { setUndoWait } from './detail/common.js';
export { moveStage } from './detail/route.js';

export const detailActions = {
  'close-detail': () => closeDetail(),
  tab: (el) => showTab(el.dataset.v),
  ...companyActions,
  ...eventActions,
  ...routeActions
};

export const detailChanges = { ...companyChanges, ...eventChanges };
