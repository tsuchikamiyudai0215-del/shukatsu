/*
 * 一覧を出せないときの画面。最初の画面・接続設定・読み込みの失敗。
 */
import { html, setHtml } from '../html.js';
import { isLocal, welcomed, setWelcomed, syncEnabled } from '../prefs.js';
import * as localDb from '../local/db.js';
import { setup, account } from './mods.js';
import { hideSplash } from './splash.js';
import { stopTick } from './tick.js';
import { forgetShell } from './shell.js';

/** はじめての端末（まだ何も選んでおらず、データも同期も無い）か */
export function needWelcome() { return !welcomed() && isLocal() && !syncEnabled() && !localDb.hasData(); }

/** 最初の画面を出す。もう出ていれば、入力の途中を消さないよう描き直さない */
export async function showWelcome() {
  stopTick();
  forgetShell();
  if (document.querySelector('.welcome')) return;
  setWelcomed(false);
  const m = await account.load();
  if (needWelcome()) m.renderWelcome();
}

export function showSetup(msg) { return setup.load().then((m) => m.renderSetup(msg)); }

export function showLoadError(e) {
  hideSplash();
  setHtml(document.getElementById('app'), html`<div style="color:var(--dim);font-size:13px;line-height:1.9;padding:40px 0">読み込めませんでした。<br>${e && e.message ? e.message : ''}<br><br><button class="gh" data-act="reload">再読み込み</button><button class="gh" style="margin-left:8px" data-act="setup-open">接続設定</button></div>`);
}
