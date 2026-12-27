/*
 * 最新のデータを取り直す。
 */
import * as store from '../store.js';
import { note } from '../api.js';
import { syncEnabled } from '../prefs.js';
import { staleShow, staleHide } from '../ui/notice.js';
import { sync } from './mods.js';
import { showSetup } from './gate.js';

let lastFetch = 0;
/* 取りに行っている最中なら、もう1本は出さずに同じ結果を待つ（戻るたびに重ねて出すと、混んでいる GAS をさらに詰まらせる） */
let running = null;

export function resetRefresh() { running = null; }

/** 前に取ってから何ミリ秒たったか */
export function sinceFetch() { return Date.now() - lastFetch; }

/** データを読み直す。失敗したらそのまま投げる */
export async function loadStore() {
  await store.refresh();
  lastFetch = Date.now();
}

/** 前に「取り消す」の待ち時間中に閉じて、送れなかった操作があれば送り直す */
export function resend() {
  const n = store.replayOutbox();
  if (n) note('送り直し', n + '件');
}

/** 取り直す。quiet は、押されていない裏の取り直し（くるくるを出さず、失敗も騒がない）。取れたら true */
export function refresh(quiet) {
  if (!running) running = once(quiet).finally(() => { running = null; });
  else if (!quiet) staleShow();
  return running;
}

async function once(quiet) {
  if (!quiet) staleShow();
  try {
    /* 端末内モードで同期を使っていれば、先にクラウドと合わせる（失敗しても端末の分で描く） */
    if (syncEnabled()) {
      const m = await sync.load().catch(() => null);
      if (m) await m.syncNow(quiet ? '戻った' : '更新');
    }
    await loadStore();
    staleHide();
    resend();
    return true;
  } catch (e) {
    const shown = store.companies().length > 0;
    /* 鍵が違うと言われても、一覧が出ているなら消さない。接続設定へ移るのは、出すものが何も無いときだけ */
    if (e.unauthorized && !shown) { await showSetup(e.message); return false; }
    /* アプリに戻ったときの裏の取り直しは、一覧が出ていれば黙って次の機会に回す。
       スマホは戻った直後につながっていないことが多く、そのたびに赤い知らせを出すとうるさい */
    if (quiet && !e.unauthorized && shown) { lastFetch = 0; return false; }
    staleShow(e.unauthorized ? '鍵が違うと言われました。記録タブの下の「接続先を変える」から確かめてください。' : '最新を取得できませんでした。');
    return false;
  }
}
