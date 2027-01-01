/*
 * データを丸ごと入れ替えたあと（ログイン・読み込み・ログアウト）の描き直し。
 */
import { ui } from '../state.js';
import * as store from '../store.js';
import { resetLogos } from '../logo.js';
import { setWelcomed } from '../prefs.js';
import { dropSheet } from '../ui/sheet.js';
import { dropPanes } from './panes.js';
import { clearShell } from './shell.js';
import { showWelcome, showLoadError } from './gate.js';
import { renderAll } from './render.js';
import { loadStore } from './refresh.js';
import { warmUp } from './startup.js';
import { syncSoon } from './cloud.js';

/* 前の会社は id が違うので、手元から捨てる */
function dropCompanies() {
  store.clearData();
  resetLogos();
  ui.openId = null;
  dropPanes();
}

/** 読み込んだ・同期でつないだあとに、データを読み直して一覧から描き直す。
    fresh はデータを消してログアウトしたとき。最初の画面に戻す。synced は、今同期したばかりのとき（もう1回は送らない） */
export async function restartData({ fresh, synced } = {}) {
  setWelcomed(!fresh);
  dropCompanies();
  dropSheet();
  clearShell();
  if (fresh) { await showWelcome(); return; }
  try {
    await loadStore();
  } catch (e) {
    showLoadError(e);
    return;
  }
  renderAll(true);
  if (!synced) syncSoon('切り替え');
  /* 最初の画面から来たときは、詳細などの部品をまだ読んでいない */
  warmUp();
}
