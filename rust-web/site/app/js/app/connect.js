/*
 * データの置き場所を変える処理。接続設定・端末内保存への切り替え・置き場所を変えたあとの描き直し。
 */
import { ui } from '../state.js';
import * as store from '../store.js';
import * as storage from '../storage.js';
import { hasConfig, clearConfig } from '../api.js';
import { resetLogos } from '../logo.js';
import { setMode, setWelcomed } from '../prefs.js';
import { dropSheet } from '../ui/sheet.js';
import { setup, dialog } from './mods.js';
import { stopTick } from './tick.js';
import { dropPanes } from './panes.js';
import { forgetShell, clearShell } from './shell.js';
import { showWelcome, showSetup, showLoadError } from './gate.js';
import { renderAll } from './render.js';
import { loadStore } from './refresh.js';
import { warmUp } from './startup.js';
import { syncSoon } from './cloud.js';

/* 前の置き場所の会社は id が違うので、手元から捨てる */
function dropCompanies() {
  store.clearData();
  resetLogos();
  ui.openId = null;
  dropPanes();
}

/** 置き場所を変えた・読み込んだ・同期でつないだあとに、データを読み直して一覧から描き直す。
    fresh はデータを消してログアウトしたとき。最初の画面に戻す。synced は、今同期したばかりのとき（もう1回は送らない） */
export async function restartData({ fresh, synced } = {}) {
  setWelcomed(!fresh);
  dropCompanies();
  dropSheet();
  clearShell();
  if (!hasConfig()) { stopTick(); await showSetup(); return; }
  if (fresh) { await showWelcome(); return; }
  try {
    await loadStore();
  } catch (e) {
    if (e.unauthorized) { await showSetup(e.message); return; }
    showLoadError(e);
    return;
  }
  renderAll(true);
  if (!synced) syncSoon('切り替え');
  /* 最初の画面から来たときは、詳細などの部品をまだ読んでいない */
  warmUp();
}

async function connect(m) {
  const { err, changed } = m.readSetup();
  if (err) { m.renderSetup(err, true); return; }
  if (changed) dropCompanies();
  m.renderConnecting();
  try {
    await loadStore();
    clearShell();
    renderAll(true);
    await warmUp();
  } catch (e) {
    m.renderSetup(e.message || '接続できませんでした。');
  }
}

export const connectActions = {
  setup: () => setup.use(connect),
  /* 接続設定の画面から、GAS を使わずに端末内保存で始める */
  'use-local': () => {
    setMode('local');
    ['cache', 'outbox'].forEach(storage.remove);
    return restartData();
  },
  'setup-open': () => setup.use((m) => {
    ui.openId = null;
    dropPanes();
    dropSheet();
    forgetShell();
    m.renderSetup('', true);
  }),
  'setup-cancel': () => { clearShell(); renderAll(true); },
  'reset-cfg': async () => {
    const { ask } = await dialog.load();
    if (!(await ask({ title: '接続設定をやり直しますか？', message: 'この端末に保存した URL と鍵を消して、設定の画面に戻ります。', ok: 'やり直す', tone: 'red' }))) return;
    await setup.use((m) => {
      clearConfig();
      stopTick();
      store.clearData();
      ui.openId = null;
      dropPanes();
      forgetShell();
      m.renderSetup();
    });
  }
};
