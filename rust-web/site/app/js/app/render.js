/*
 * 画面全体を描く。一覧と記録のどちらを出すか、前の中身を使い回せるかを決めて、それぞれの画面に任せる。
 */
import { ui, saveUi, TERMS, isWide } from '../state.js';
import * as store from '../store.js';
import { hasConfig } from '../api.js';
import { hydrate, importLegacyManual } from '../logo.js';
import { toast } from '../ui/notice.js';
import { isSheetOpen } from '../ui/sheet.js';
import { isEditing, afterPress } from '../ui/editing.js';
import { renderList, tickHero } from '../views/list.js';
import { runId } from './run.js';
import { passport } from './mods.js';
import { splashCovers } from './splash.js';
import { stopTick, syncTick } from './tick.js';
import { currentView, keepLeaving, dropPanes, dropPassPane, settlePanes, showListPane, showPassPane } from './panes.js';
import { ensureShell, forgetShell, syncTabs } from './shell.js';
import { needWelcome, showWelcome, showSetup, showLoadError } from './gate.js';
import { syncDetail } from './detail-sync.js';

let enterTimer = 0;
let hydratedRev = -1;

export function resetRender() {
  clearTimeout(enterTimer);
  enterTimer = 0;
  hydratedRev = -1;
}

/* 切り替えたときの、下から入る動き。
   付け直しのために見た目の計算を強制しない（offsetWidth を読まない）。一覧は作り直したばかりの要素なので、
   クラスが付いたままでも動きは最初から流れる。前の切り替えのタイマーは止め、新しい動きの途中で外れないようにする */
function enter() {
  const el = document.getElementById('view');
  if (!el) return;
  clearTimeout(enterTimer);
  el.classList.add('enter');
  /* 動く最初の10枚は 9 × 18ms ＋ 280ms ≒ 0.45 秒で終わる。終わったらすぐ外して、動いている間だけ作った層を早く手放す */
  enterTimer = setTimeout(() => el.classList.remove('enter'), 600);
}

function stopEnter() {
  clearTimeout(enterTimer);
  const el = currentView();
  if (el) el.classList.remove('enter');
}

/* 先頭の締切を過ぎて、並べ直すとき */
const expire = () => { if (!isEditing()) renderAll(); };
const onExpire = () => afterPress(expire);

function showPass(switched) {
  if (showPassPane(switched, passport.now ? passport.now.passportUntil() : 0)) return;
  if (passport.now) { passport.now.renderPassport(switched); return; }
  const run = runId();
  passport.load().then((m) => {
    const view = document.getElementById('view');
    if (run === runId() && ui.page === 'pass' && view && view.dataset.pane === 'pass') m.renderPassport(true);
  }).catch(() => toast('記録を読み込めませんでした。もう一度開いてください。'));
}

function showList(switched) {
  if (showListPane(switched)) tickHero(onExpire);
  else renderList(onExpire);
}

/** 描き直す。switched は、ページや区分を替えたとき（入る動きを付け、裏に残した中身があれば使い回す） */
export function renderAll(switched) {
  if (!hasConfig()) { stopTick(); forgetShell(); showSetup(); return; }
  if (needWelcome()) { showWelcome().catch(showLoadError); return; }
  /* 切り替えの直後（0.6秒ほど）に保存などで描き直すと、入場の動きがもう一度流れる。切り替え以外では先に外す */
  if (!switched) stopEnter();
  /* スマホで詳細などを開いている間は、後ろの見えない一覧・裏枠・全社集計をその場で動かさない。
     保存のたびに全社分を計算して裏枠の DOM を壊すと手前の操作が引っかかるため、閉じたときに1回だけ追いつく */
  if (!switched && !isWide() && isSheetOpen() && currentView()) {
    dropPanes(true);
    syncDetail();
    return;
  }
  const all = store.companies();
  /* 自動のロゴ探しより先に、旧版で手で入れたロゴを写しておく（写すのは最初の1回だけ） */
  importLegacyManual(all);
  ensureShell({ onTerm: setTerm, onPage: setPage });
  settlePanes();
  syncTabs(all);
  if (switched) keepLeaving(); else dropPanes();
  if (ui.page === 'pass') showPass(switched); else showList(switched);
  if (switched && !splashCovers()) enter();
  syncDetail();
  if (hydratedRev !== store.rev()) {
    hydratedRev = store.rev();
    hydrate(all);
  }
  syncTick(onExpire);
}

/** シートを閉じたあとで一覧が変わっていなければ、止めていた秒読みと、その間に過ぎた締切の組み直しだけ追いつく */
export function catchUp() {
  syncTabs();
  if (ui.page === 'list') tickHero(onExpire);
  syncTick(onExpire);
}

export function resumeTick() { syncTick(onExpire); }

/* DOM を書き換えたあとに scrollTo を呼ぶと、その場で強制レイアウトが起きて2回計算になるため先に済ませる */
function toTop() { if (window.scrollY) window.scrollTo(0, 0); }

export function setTerm(i) {
  if (ui.term === TERMS[i]) return;
  toTop();
  ui.term = TERMS[i];
  dropPassPane();
  saveUi();
  renderAll(true);
}

export function setPage(p) {
  if (ui.page === p) return;
  toTop();
  ui.page = p;
  saveUi();
  renderAll(true);
}
