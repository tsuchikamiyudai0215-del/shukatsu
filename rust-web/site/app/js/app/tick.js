/*
 * 一覧の秒読み。一覧が表に見えている間だけ1秒ごとに動かし、
 * 記録タブ・裏画面・スマホのシート表示中は止めて CPU の起床をなくす。
 */
import { ui, isWide } from '../state.js';
import { hasConfig } from '../api.js';
import { isSheetOpen } from '../ui/sheet.js';
import { tickHero } from '../views/list.js';

let timer = 0;

const visible = () => !document.hidden && ui.page === 'list' && !(isSheetOpen() && !isWide());

export function stopTick() {
  clearInterval(timer);
  timer = 0;
}

/** 今の画面に合わせて、秒読みを始めるか止める。onExpire は、先頭の締切を過ぎて並べ直すとき */
export function syncTick(onExpire) {
  if (!visible() || !hasConfig()) { stopTick(); return; }
  if (timer) return;
  timer = setInterval(() => {
    if (!visible()) { stopTick(); return; }
    tickHero(onExpire);
  }, 1000);
}
