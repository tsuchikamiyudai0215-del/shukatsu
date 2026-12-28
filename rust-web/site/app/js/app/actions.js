/*
 * 押したときの処理。data-act の名前 → 動かすもの。
 * 詳細・追加・アカウントの分は、それぞれの画面を読み込んだときに main.js が足す。受付は events.js。
 */
import { ui, saveUi, TERMS, swapTerms, isWide } from '../state.js';
import * as store from '../store.js';
import { toast } from '../ui/notice.js';
import { closeThen, afterClosing } from '../ui/sheet.js';
import { applyFilter, syncCollapsibleLane } from '../views/list.js';
import { detail, add, search, account } from './mods.js';
import { dropPanes } from './panes.js';
import { renderAll, setTerm, setPage } from './render.js';
import { connectActions } from './connect.js';

const show = (el) => detail.use((m) => m.openDetail(el.dataset.id));
/* スマホで、前の会社の板が閉じている途中に押したときは、抜けきってから次の会社を出す */
const open = (el) => (isWide() ? show(el) : afterClosing(() => show(el)));

function filter(el) {
  const k = el.dataset.v;
  const prev = ui.filt;
  /* 選んである「すべて」をもう一度押しても、並びは変わらない。入場の動きだけが流れて、全部が出直したように見えるので何もしない */
  if (k === 'all' && prev === 'all') return;
  ui.filt = prev === k ? 'all' : k;
  saveUi();
  /* 終了・見送りの欄は絞り込みで開け閉めが変わるので、変わったレーンだけを差し替える */
  const shut = (f) => (f === 'end' && !ui.endOpen) || (f === 'skip' && !ui.skipOpen);
  const done = [prev, ui.filt].filter(shut).map((f) => syncCollapsibleLane(f, false));
  if (!done.every(Boolean)) renderAll();
  applyFilter();
}

function toggleLane(el) {
  const k = el.dataset.v;
  /* 絞り込み中はその欄しか無いので、閉じさせない */
  if (ui.filt === k) return;
  if (k === 'end') ui.endOpen = !ui.endOpen; else ui.skipOpen = !ui.skipOpen;
  if (!syncCollapsibleLane(k)) renderAll();
  /* 開け閉めした欄だけを動かす。上に並ぶほかの欄のタイルまで出し直すと、押していない所が消えて見える */
  applyFilter(false);
}

/* 検索や追加の候補から会社を選んだとき。シートを閉じてから、その会社の区分へ移って開く */
function pick(el) {
  const id = el.dataset.id;
  closeThen(() => {
    const c = store.company(id);
    if (!c) return undefined;
    const term = Domain.termOf(c.term);
    /* 区分が変わらなければ一覧は同じなので、一覧から開いたときと同じく詳細だけを出す（後ろの一覧を出し直さない） */
    if (ui.term === term) return show(el);
    ui.term = term;
    saveUi();
    ui.openId = id;
    ui.tab = 'info';
    renderAll(true);
    /* 広い画面では renderAll が詳細も描くので、もう一度は描かない */
    return isWide() ? undefined : detail.use((m) => m.renderDetail());
  });
}

/* 「アカウント」を開くときに押したボタン。閉じると中の × ごと消えるので、キーボードと読み上げの位置をここへ戻す */
let accountFrom = null;
export function focusBack() {
  if (!accountFrom) return;
  const el = accountFrom.isConnected ? accountFrom : document.getElementById('acct');
  accountFrom = null;
  const at = document.activeElement;
  if (el && (!at || at === document.body)) el.focus({ preventScroll: true });
}

export const actions = {
  open,
  pick,
  filt: filter,
  'toggle-lane': toggleLane,
  term: (el) => setTerm(+el.dataset.v),
  page: (el) => setPage(el.dataset.v),
  'swap-terms': () => { swapTerms(); dropPanes(); renderAll(); toast(TERMS[0] + 'を先に並べました。', true); },
  search: () => search.use((m) => m.openSearch()),
  add: () => { if (!isWide()) ui.openId = null; return add.use((m) => m.openAdd()); },
  'data-open': (el) => { accountFrom = el; return account.use((m) => m.openAccount()); },
  reload: () => window.location.reload(),
  ...connectActions
};

export function addActions(more) { Object.assign(actions, more); }
