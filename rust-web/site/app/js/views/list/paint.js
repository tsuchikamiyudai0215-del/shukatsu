/*
 * 一覧を出す。前と同じ中身なら、描き直さない。
 */
import { setHtml } from '../../html.js';
import { ui, saveUi } from '../../state.js';
import { keepLogos, collectLogos } from '../../logo.js';
import { LANES, sortLanes, nextChange } from './lanes.js';
import { listHtml } from './parts.js';
import { ensureChipVisible, stopChips } from './chips.js';
import { tickHero, stopCountdown } from './countdown.js';
import { stopFilter } from './filter.js';

/* 畳んだまま外してある行のロゴを、使い回しへ戻す */
function freeHiddenRows(view) {
  const b = view._collapsible && view._collapsible.built;
  if (!b) return;
  if (b.end && !b.end.isConnected) collectLogos(b.end);
  if (b.skip && !b.skip.isConnected) collectLogos(b.skip);
}

/* 一覧枠ごとの描画控え（HTML 文字列・折りたたみレーン・直前の先頭行）を消す */
export function resetListCache(targetView) {
  const clear = (v) => {
    if (!v) return;
    freeHiddenRows(v);
    v._lastHtml = '';
    v._collapsible = null;
    v._animRows = null;
  };
  if (targetView) { clear(targetView); return; }
  stopFilter();
  stopCountdown();
  stopChips();
  if (typeof document === 'undefined') return;
  document.querySelectorAll('.view[data-pane^="list:"]').forEach(clear);
  clear(document.getElementById('view'));
}

export function renderList(onEmptyReset) {
  const view = document.getElementById('view');
  if (!view) return;
  const now = Date.now();
  const sorted = sortLanes(now);
  const { groups, nowDate } = sorted;
  const G = LANES.map((g) => Object.assign({ n: groups[g.k].length }, g)).filter((g) => g.n > 0);
  /* 保存していた絞り込みの行き先が空なら「すべて」に戻す（真っ白な一覧を出さない） */
  if (ui.filt !== 'all' && !G.some((g) => g.k === ui.filt)) { ui.filt = 'all'; saveUi(); }

  const out = listHtml(sorted, G, now);
  /* 前と同じ HTML なら DOM を作り直さない（引っ張って更新などで変化が無いときの全描き直しを省く） */
  if (!(out.s === view._lastHtml && view.querySelector('.lanes'))) {
    freeHiddenRows(view);
    keepLogos(view, () => setHtml(view, out));
    view._lastHtml = out.s;
    view._animRows = null;
    if (ui.filt !== 'all') ensureChipVisible(view, false);
  }
  /* 終了・見送りの折りたたみ展開で一覧全体を作り直さないよう、その2レーン分の並びと組み立て済み要素だけ枠ごとに控える */
  const built = Object.create(null);
  const openEnd = view.querySelector('.lane[data-lane="end"] > .rows');
  const openSkip = view.querySelector('.lane[data-lane="skip"] > .rows');
  if (openEnd) built.end = openEnd;
  if (openSkip) built.skip = openSkip;
  view._collapsible = {
    end: groups.end,
    skip: groups.skip,
    nowDate,
    built
  };
  view.dataset.next = nextChange(sorted, now);
  tickHero(onEmptyReset);
}
