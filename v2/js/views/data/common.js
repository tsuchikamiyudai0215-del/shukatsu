/*
 * 「アカウント」の処理で共通に使うもの。入力の欄の読み方と、main.js から受け取る口。
 */
import * as sync from '../../sync/engine.js';
import * as storage from '../../storage.js';

/* main.js から受け取る。画面を作り直す・閉じる・読み込み直す。入れ物は変えずに中身だけ替え、使う側はいつもここから呼ぶ */
export const hooks = { restart: async () => {}, close: () => {}, reload: () => {} };
export function setDataHooks(h) { Object.assign(hooks, h); }

export function val(id) {
  const el = document.getElementById(id);
  return el ? String(el.value || '').trim() : '';
}
export function checked(id) {
  const el = document.getElementById(id);
  return !!(el && el.checked);
}

/* 同期先の URL。決まった同期先があるときは、欄が無いのでそれを使う */
export const epValue = () => (val('dEp') || sync.defaultEndpoint()).replace(/\/+$/, '');

/* iPhone・iPad のブラウザのタブで開いているか。ホーム画面のアプリとは保存領域が別なので、つなぐ場所を聞く */
export function iosTab() {
  try {
    const nav = window.navigator;
    const ios = /iPhone|iPad|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
    const app = nav.standalone === true || !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    return ios && !app;
  } catch (e) { return false; }
}

/* ID とパスワードを決めてあるか（この端末が知っている限りで） */
export const hasLogin = () => !!sync.loginId() || sync.loginSet() === '1';

/* 前のモードの控え（一覧の控え・待たせた操作）は、id の形が違うので持ち越さない */
export function dropModeCaches() {
  ['cache', 'outbox'].forEach(storage.remove);
}
