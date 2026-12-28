/*
 * 起動と停止。役割ごとの部品（js/app/）をつなぐだけで、処理はここに書かない。
 * start() で始め、戻り値の stop() で止める（テストで何度も起動し直すため）。
 *
 * js/app/ の読み込みは、下から上への一方向だけにする。
 *   run（後始末）→ mods（後から読む部品）→ cloud（同期）→ panes・shell（枠と外側）→ gate（一覧を出せないとき）
 *   → render（描く）→ refresh・startup・connect（取り直す・起動・つなぎ直し）→ actions（処理）→ events（受付）
 */
import { ui, resetUi, isWide, unbindMedia } from './state.js';
import * as store from './store.js';
import * as localDb from './local/db.js';
import { hasConfig } from './api.js';
import { initPrefs, externalOn } from './prefs.js';
import { resetLogos, onLogoChange, lockExternalImages } from './logo.js';
import { toast, clearNoticeTimers } from './ui/notice.js';
import { initSheet, closeSheet, dropSheet } from './ui/sheet.js';
import { afterPress, watchPress } from './ui/editing.js';
import { attachPressGlow } from './ui/glow.js';
import { resetListCache } from './views/list.js';
import { beginRun, endRun, cleanUp, onStop, listen } from './app/run.js';
import { detail, add, search, passport, account, sync, popover, dialog } from './app/mods.js';
import { startCloud, syncAfterBoot, takeSyncHash, openSyncLink } from './app/cloud.js';
import { resetSplash } from './app/splash.js';
import { stopTick } from './app/tick.js';
import { resetPanes, dropPanes, isListDirty } from './app/panes.js';
import { resetShell } from './app/shell.js';
import { resetRender, renderAll, catchUp } from './app/render.js';
import { watchDetailInput } from './app/detail-sync.js';
import { resetRefresh } from './app/refresh.js';
import { boot } from './app/startup.js';
import { restartData } from './app/connect.js';
import { addActions, focusBack } from './app/actions.js';
import { watchEvents } from './app/events.js';
import { watchPull } from './app/pull.js';
import { watchKeyboard } from './app/keyboard.js';
import { watchResume } from './app/resume.js';

export { setSlowWait } from './app/startup.js';

detail.whenLoaded((m) => {
  m.onDetailRerender((switched) => renderAll(!!switched));
  addActions(m.detailActions);
});
add.whenLoaded((m) => addActions(m.addActions));
account.whenLoaded((m) => {
  addActions(m.dataActions);
  m.setDataHooks({ restart: restartData, close: closeSheet, reload: () => window.location.reload() });
});

/* 保存の失敗は、理由をそのまま出す。何が起きたか分からないと直しようがないので */
function onStoreError(e) {
  if (e.good) toast(e.message, true);
  else if (e.conflict || e.warning) toast(e.message);
  else toast('保存できませんでした：' + e.message);
}

/* シートを閉じたあと。開いている間に一覧が変わっていなければ作り直さない（見るだけ・ID のコピーだけで閉じたとき、
   60社分を作り直すと戻った直後のスクロールが止まる） */
function onSheetClosed() {
  document.body.classList.remove('route-dragging');
  if (!isWide()) ui.openId = null;
  const redraw = isListDirty() || !document.getElementById('view');
  if (redraw) renderAll();
  focusBack();
  if (!redraw) catchUp();
}

function watchWidth() {
  let was = isWide();
  listen(window, 'resize', () => {
    if (isWide() === was) return;
    was = isWide();
    /* 最初の画面・接続設定を開いている間は一覧に戻さない（入力の途中が消えるため）。閉じたときに描き直す */
    if (!document.getElementById('view')) return;
    dropPanes();
    if (passport.now) passport.now.resetPassportCache();
    /* アカウントは、入力の途中が消えないよう開いたままにする */
    if (!document.querySelector('#sheet .dataView')) dropSheet();
    renderAll(true);
  });
}

/* 前の起動の続き（タイマー・控え・送り待ち）を残さない。始めるときと止めるときの両方で呼ぶ */
function resetAll() {
  resetSplash();
  stopTick();
  resetPanes();
  resetShell();
  resetRender();
  resetRefresh();
  resetListCache();
  if (passport.now) passport.now.resetPassportCache();
  if (add.now) add.now.resetAdd();
  if (search.now) search.now.resetSearch();
  if (sync.now) sync.now.resetSync();
  store.resetStore();
}

export function start() {
  beginRun();
  resetAll();
  /* 初めての端末は端末内保存で始める。前から GAS でつないでいた端末は GAS のまま（prefs.js） */
  initPrefs();
  /* 外部サービスが OFF の間は、外の画像を読ませない */
  if (!externalOn()) lockExternalImages();
  const syncHash = takeSyncHash();
  localDb.reset();
  resetUi();
  resetLogos();
  /* iPhone（Chrome も中身は WebKit）だけ、見た目の軽くし方を変える。iPad は Mac のふりをするので、指で触れる数で見分ける */
  const nav = window.navigator;
  const ios = /iPhone|iPad|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
  document.documentElement.classList.toggle('ios', ios);

  /* 最初の描画は boot が行う。それより後の変化だけをここで描き直す */
  const redraw = () => { if (hasConfig() && document.getElementById('view')) renderAll(); };
  store.onChange(() => afterPress(redraw));
  store.onError(onStoreError);
  const relogo = () => renderAll();
  onLogoChange(() => afterPress(relogo));
  startCloud();
  onStop(watchPress());
  onStop(initSheet(onSheetClosed));
  /* 一覧の行は平らな材質なので、押した所から光を広げて、押せたことを見せる */
  onStop(attachPressGlow(document.getElementById('app')));
  onStop(() => {
    if (popover.now) popover.now.closeMenu('gone');
    if (dialog.now) dialog.now.closeDialog();
  });

  watchEvents();
  watchDetailInput();
  watchResume();
  watchWidth();
  /* 開いたまま連携リンクを開いたとき（# の後ろだけ変わるので読み込み直さない）も、読んで URL から消す */
  listen(window, 'hashchange', () => {
    const h = takeSyncHash();
    if (h) openSyncLink(h);
  });
  watchPull();
  watchKeyboard();

  const ready = boot().then(async () => {
    if (syncHash && (await openSyncLink(syncHash))) return;
    await syncAfterBoot();
  });
  return {
    ready,
    stop() {
      endRun();
      document.body.classList.remove('route-dragging');
      unbindMedia();
      cleanUp();
      resetAll();
      clearNoticeTimers();
    }
  };
}
