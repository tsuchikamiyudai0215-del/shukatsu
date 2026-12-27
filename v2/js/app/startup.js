/*
 * 起動。手元にあるものを先に出し、裏で最新を取る。残りの部品は、一覧を描いたあとに読む。
 */
import { html, setHtml } from '../html.js';
import * as store from '../store.js';
import * as storage from '../storage.js';
import * as localDb from '../local/db.js';
import { hasConfig, note } from '../api.js';
import { isLocal, welcomeUnset, setWelcomed, syncEnabled } from '../prefs.js';
import { runId } from './run.js';
import { detail, add, search, setup, passport, sync, installInputs } from './mods.js';
import { loadGlass, glassFirst, hideSplash, splashLifted } from './splash.js';
import { needWelcome, showWelcome, showSetup, showLoadError } from './gate.js';
import { renderAll } from './render.js';
import { refresh, loadStore, resend } from './refresh.js';

/* 読み込みの画面に「再読み込み」を出すまでの間 */
let SLOW_MS = 6000;
/* テストで縮めるため */
export function setSlowWait(ms) { SLOW_MS = ms; }

/* 今のコマを描き終えてから動かす */
function afterPaint(fn) {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(fn, 0));
  else setTimeout(fn, 0);
}

/** ガラスが描けて、幕が消え始めてから、残りの画面部品を裏で読み込む。先に読むと、その分だけ幕が外れるのが遅れる。
    glassOnly は最初の画面のとき。ログインするかどうかを選ぶまで、詳細などの部品は使わない */
export function warmUp(glassOnly) {
  const run = runId();
  return new Promise((resolve) => {
    afterPaint(() => {
      const glass = loadGlass();
      if (glassOnly) {
        glass.finally(() => { installInputs(run).catch(() => {}); });
        resolve();
        return;
      }
      glass.finally(() => afterPaint(() => {
        Promise.all([detail, add, search, setup, passport, sync].map((m) => m.load()).concat(installInputs(run)))
          .then(() => resolve(), () => resolve());
      }));
    });
  });
}

async function setupInstead(msg) {
  await setup.load();
  hideSplash();
  return showSetup(msg);
}

export async function boot() {
  /* 待たない。用意には GPU の仕事も入るので、保存の中身を読むのと並べて進める */
  loadGlass();
  /* 前から使っている端末には、会社を全部消したあとでも最初の画面を出さない */
  if (isLocal() && (syncEnabled() || localDb.hasData() || (welcomeUnset() && localDb.used()))) setWelcomed(true);
  if (needWelcome()) {
    note('起動', 'はじめて');
    await showWelcome();
    hideSplash(true);
    /* 待たない。連携リンクで開いたときの確かめを、すぐ出せるように */
    warmUp(true);
    return;
  }
  if (!hasConfig()) {
    note('起動', '接続設定なし');
    await setupInstead();
    return;
  }
  if (isLocal()) await bootLocal(); else await bootGas();
}

/* 端末内モードの起動。手元のデータがそのまま最新なので、それを出してから、裏でほかの端末と合わせる */
async function bootLocal() {
  /* 前に GAS で使っていたときなどの控え。もう読まないので、場所を空ける */
  storage.remove('cache');
  try {
    await loadStore();
  } catch (e) { showLoadError(e); return; }
  note('起動', '端末内 ' + store.companies().length + '社');
  await glassFirst();
  hideSplash(true);
  renderAll(true);
  /* 送れなかった操作の送り直しは、ほかの端末の変更を取り込んだあとで（refresh の中）。先に送ると、古い画面での操作が勝ってしまう */
  if (syncEnabled()) { await Promise.all([refresh(false), warmUp()]); return; }
  resend();
  await warmUp();
}

/* GAS の互換モードの起動。端末に残っている分を先に出し、裏で最新を取る */
async function bootGas() {
  const cached = store.loadCache();
  note('起動', cached ? '控え ' + store.companies().length + '社' : '控えなし');
  if (cached) {
    /* 控えの描画を待たずに裏の取得を先に出し、描画と通信を並べて進める */
    const syncing = refresh(false);
    await glassFirst();
    hideSplash(true);
    renderAll(true);
    await Promise.all([syncing, warmUp()]);
    return;
  }
  /* 控えが無いと、返事が来るまで読み込みの画面のまま。遅いときは、待っていることと「再読み込み」を出す */
  const slow = setTimeout(() => {
    const more = document.getElementById('splashMore');
    if (more && !splashLifted()) setHtml(more, html`<div>サーバーの返事を待っています。</div><button class="gh" data-act="reload">再読み込み</button>`);
  }, SLOW_MS);
  try {
    await loadStore();
    hideSplash(true);
    renderAll(true);
    resend();
    await warmUp();
  } catch (e) {
    if (e.unauthorized) { await setupInstead(e.message); return; }
    showLoadError(e);
  } finally {
    clearTimeout(slow);
  }
}
