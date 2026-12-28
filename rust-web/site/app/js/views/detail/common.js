/*
 * 詳細の処理で共通に使うもの。開いている会社と欄の探し方、保存の送り方。
 *
 * 状態を変える操作は store.mutate を通す（Domain.apply で先に画面を変え、裏で送る）。
 * 会社の追加・削除や予定の追加など、先に画面を変えないものは store.run で待つ。
 */
import { ui, isWide } from '../../state.js';
import * as store from '../../store.js';
import { toast, toastUndo, busy } from '../../ui/notice.js';

export function current() { return ui.openId ? store.company(ui.openId) : null; }
export function root() { return isWide() ? document.getElementById('side') : document.querySelector('#sheet .card.detail'); }
export function field(id) { const r = root(); return r ? r.querySelector('#' + id) : null; }
export function val(id) { const el = field(id); return el ? el.value.trim() : ''; }

/** 予定を足す欄を、終日（時刻を使わない）かどうかに合わせる。スイッチを押したときと、描き直しで書きかけを戻したとき */
export function showAllDay(r, on) {
  ['evAt', 'evEnd'].forEach((id) => { const w = r.querySelector('#' + id + 'Wrap'); if (w) w.className = on ? 'dtf no-time' : 'dtf'; });
  const dw = r.querySelector('#evDailyWrap');
  if (dw) dw.style.display = on ? 'none' : 'flex';
  if (on) { const d = r.querySelector('#evDaily'); if (d) d.checked = false; }
  const a = r.querySelector('#evAtLab'), b = r.querySelector('#evEndLab');
  if (a) a.textContent = on ? '開始日' : '開始日時';
  if (b) b.textContent = on ? '終了日（任意）' : '終了日時（任意）';
}

/* 状態を変える操作。できない操作ならここで理由を出す。
   確認を挟む操作は、確認を出す前の会社（id）を渡す。確認の間に別の会社を開いていたら、その会社にかけないため */
export function act(op, args, label, id = ui.openId) {
  if (!id) return;
  try {
    store.mutate(id, op, args || {});
    if (label) toast(label, true);
  } catch (e) {
    toast(e.message);
  }
}

/* 「取り消す」を出す間。この間は送らずに待たせ、取り消されたら送らずに捨てる */
let UNDO_MS = 5000;
/* テストで待ち時間を縮めるため */
export function setUndoWait(ms) { UNDO_MS = ms; }

/* 完了・通過・落選・見送りなど、状態が大きく変わる操作。押し間違いは直後の「取り消す」で直す */
export function actUndo(op, label, id = ui.openId) {
  if (!id) return;
  let item;
  try {
    item = store.mutate(id, op, {}, { delay: UNDO_MS, alone: true, durable: true });
  } catch (e) {
    toast(e.message);
    return;
  }
  toastUndo(label, () => {
    if (store.cancel(id, item)) toast('取り消しました。', true);
    else toast('もう保存していたので、取り消せませんでした。選考ルートのタブで段階を直せます。');
  }, Math.max(UNDO_MS, 2500));
}

export async function runBusy(action, args, okMsg) {
  busy(true);
  try {
    const r = await store.run(action, args);
    if (okMsg) toast(okMsg, true);
    return r;
  } catch (e) {
    toast('保存できませんでした：' + e.message);
    return null;
  } finally {
    busy(false);
  }
}
