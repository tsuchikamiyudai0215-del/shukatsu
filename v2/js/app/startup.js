/*
 * 起動。手元にあるものを先に出し、裏で最新を取る。残りの部品は、一覧を描いたあとに読む。
 */
import { html, setHtml } from '../html.js';
import * as store from '../store.js';
import * as storage from '../storage.js';
import * as localDb from '../local/db.js';
import { note } from '../api.js';
import { welcomeUnset, setWelcomed, syncEnabled } from '../prefs.js';
import { runId } from './run.js';
import { detail, add, search, passport, sync, installInputs } from './mods.js';
import { loadGlass, glassFirst, hideSplash } from './splash.js';
import { needWelcome, showWelcome, showLoadError } from './gate.js';
import { renderAll } from './render.js';
import { refresh, loadStore, resend } from './refresh.js';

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
        Promise.all([detail, add, search, passport, sync].map((m) => m.load()).concat(installInputs(run)))
          .then(() => resolve(), () => resolve());
      }));
    });
  });
}

export async function boot() {
  /* 待たない。用意には GPU の仕事も入るので、保存の中身を読むのと並べて進める */
  loadGlass();
  /* 前から使っている端末には、会社を全部消したあとでも最初の画面を出さない */
  if (syncEnabled() || localDb.hasData() || (welcomeUnset() && localDb.used())) setWelcomed(true);
  if (needWelcome()) {
    note('起動', 'はじめて');
    await showWelcome();
    hideSplash(true);
    /* 待たない。連携リンクで開いたときの確かめを、すぐ出せるように */
    warmUp(true);
    return;
  }
  /* もう読まない一覧の控えが残っている端末がある。会社の中身なので残さない */
  storage.remove('cache');
  /* 手元のデータがそのまま最新なので、それを出してから、裏でほかの端末と合わせる */
  try {
    await loadStore();
  } catch (e) { showLoadError(e); return; }
  note('起動', store.companies().length + '社');
  await glassFirst();
  hideSplash(true);
  renderAll(true);
  /* 送れなかった操作の送り直しは、ほかの端末の変更を取り込んだあとで（refresh の中）。先に送ると、古い画面での操作が勝ってしまう */
  if (syncEnabled()) { await Promise.all([refresh(false), warmUp()]); return; }
  resend();
  await warmUp();
}
