/*
 * 画面の枠（pane）。一覧の2区分と記録の3枚を並べて置き、見せる1枚だけを表に出す。
 *
 * 切り替えるときは DOM から抜かずに隠す。DocumentFragment へ抜くと、戻るときに全行のスタイルとレイアウトを
 * 作り直す羽目になるため。データが変わったら、裏の枠は空にして作り直す。
 */
import { ui } from '../state.js';
import { netlogRaw } from '../api.js';
import { collectLogos, markReadyLogos } from '../logo.js';
import { resetListCache } from '../views/list.js';

const PASS = 'pass';
const LIST = 'list:';
export const PANES = [LIST + 'インターン', LIST + '本選考', PASS];

let els = null;                     // 枠の名前 → 要素
let active = null;                  // 今、表に出ている枠
let listDirty = false;              // 一覧の中身が古いか
let listMeta = Object.create(null); // 区分 → 離れたときの様子 { next, filt, endOpen, skipOpen }
let passDirty = false;
let passMeta = null;                // 記録を離れたときの様子 { term, day, logSig }
let clearLater = false;             // 裏の枠を、このあと空にする
let clearTimer = 0;

const jstDay = () => Math.floor((Date.now() + 9 * 3600000) / 86400000);

export function resetPanes() {
  clearTimeout(clearTimer);
  clearTimer = 0;
  clearLater = listDirty = passDirty = false;
  listMeta = Object.create(null);
  passMeta = null;
  forgetPanes();
}

/** #app を書き換えたとき。枠の要素はもう無い */
export function forgetPanes() {
  els = null;
  active = null;
}

/** 並べた枠を覚える。裏の枠は、キーボードでも読み上げでも入れないようにする */
export function adoptPanes() {
  els = Object.create(null);
  active = null;
  document.querySelectorAll('.view[data-pane]').forEach((el) => {
    els[el.dataset.pane] = el;
    if (el.classList.contains('view-stash')) el.inert = true;
    else active = el;
  });
}

export function activeKey() { return ui.page === PASS ? PASS : LIST + ui.term; }

export function currentView() { return active && active.isConnected ? active : document.getElementById('view'); }

function paneEl(key) {
  return (els && els[key]) || document.querySelector(`.view[data-pane="${key}"]`);
}

// ============================================================
// 裏の枠を捨てる
// ============================================================

function clearPane(key) {
  const el = paneEl(key);
  if (!el) return;
  if (key.startsWith(LIST)) {
    collectLogos(el);
    resetListCache(el);
    delete listMeta[key.slice(LIST.length)];
  }
  if (el.firstChild) el.textContent = '';
}

function clearInactive() {
  clearTimeout(clearTimer);
  clearTimer = 0;
  clearLater = false;
  const cur = activeKey();
  const keys = els ? Object.keys(els) : [...document.querySelectorAll('.view[data-pane]')].map((el) => el.dataset.pane);
  keys.forEach((k) => { if (k !== cur) clearPane(k); });
}

/** 中身が変わったので、裏の枠を捨てる。
    later を渡すと、ボタンを押したそのコマからは外し、シートを閉じるコマに重ならないよう直後の空き時間で片付ける */
export function dropPanes(later) {
  if (later) {
    clearLater = true;
    if (!clearTimer) {
      clearTimer = setTimeout(() => {
        clearTimer = 0;
        if (clearLater) clearInactive();
      }, 0);
    }
  } else {
    clearInactive();
  }
  listDirty = true;
  listMeta = Object.create(null);
  dropPassMeta();
}

function dropPassMeta() {
  passDirty = true;
  passMeta = null;
}

/** 記録だけを捨てる。区分ごとに集計が違うので、区分を替えたら使い回せない（一覧の枠は2区分ぶんを保つ） */
export function dropPassPane() {
  clearPane(PASS);
  dropPassMeta();
}

/** 後回しにした片付けが残っていれば、ここで済ませる */
export function settlePanes() { if (clearLater) clearInactive(); }

/** 今出ている一覧も、次に描くときは作り直す */
export function markListDirty() { listDirty = true; }

export function isListDirty() { return listDirty; }

// ============================================================
// 切り替える
// ============================================================

/** 表に出す枠へ id="view" と id="heroCd" を移し、裏側の枠は DOM に残したまま隠す。
    すでに出ている枠と隠す枠の2つだけを触り、関係ない3つ目の裏枠は見に行かない */
function activate(key) {
  const target = paneEl(key);
  if (!target) return null;
  if (active && active !== target && active.isConnected) {
    const prevHero = active.querySelector('#heroCd, .cd[data-hero]');
    active.classList.remove('enter');
    if (active.id === 'view') active.removeAttribute('id');
    if (prevHero && prevHero.id === 'heroCd') prevHero.removeAttribute('id');
    active.classList.add('view-stash');
    active.setAttribute('aria-hidden', 'true');
    active.inert = true;
  }
  active = target;
  if (target.classList.contains('view-stash')) {
    target.classList.remove('view-stash');
    target.removeAttribute('aria-hidden');
    target.inert = false;
  }
  if (target.id !== 'view') target.id = 'view';
  const hero = target.querySelector('.cd[data-hero]');
  if (hero && hero.id !== 'heroCd') hero.id = 'heroCd';
  return target;
}

/** 別の枠へ移る前に、離れる枠の様子を控える。戻ってきたときに、作り直さず使えるかをこれで見分ける */
export function keepLeaving() {
  const el = currentView();
  const from = el && el.dataset.pane;
  if (!from || from === activeKey()) return;
  if (from === PASS) {
    if (!passDirty && el.querySelector('.pwrap') && !el.dataset.passPending) passMeta = { term: ui.term, day: jstDay(), logSig: netlogRaw() };
    return;
  }
  const lanes = el.querySelector('.lanes');
  if (listDirty || !lanes) return;
  markReadyLogos(el);
  lanes.classList.remove('filt-in', 'filt-in-b');
  listMeta[from.slice(LIST.length)] = { next: el.dataset.next || '', filt: ui.filt, endOpen: ui.endOpen, skipOpen: ui.skipOpen };
}

/** 記録の枠を表に出す。前の中身がそのまま使えれば true。until は、今の集計が正しい時刻の終わり */
export function showPassPane(switched, until) {
  const el = activate(PASS);
  const m = passMeta;
  const reuse = !!(switched && !passDirty && m && m.term === ui.term && m.day === jstDay() && m.logSig === netlogRaw()
    && Date.now() < until && el && el.querySelector('.pwrap') && !el.dataset.passPending);
  passDirty = false;
  if (!reuse) passMeta = null;
  return reuse;
}

/** 今の区分の一覧の枠を表に出す。前の中身がそのまま使えれば true */
export function showListPane(switched) {
  const el = activate(LIST + ui.term);
  const m = listMeta[ui.term];
  const nextAt = m && m.next ? parseInt(m.next, 10) : 0;
  const expired = !!(nextAt && nextAt <= Date.now());
  const same = m && m.filt === ui.filt && m.endOpen === ui.endOpen && m.skipOpen === ui.skipOpen;
  const reuse = !!(switched && !listDirty && same && !expired && el && el.querySelector('.lanes'));
  listDirty = false;
  if (!reuse) {
    if (expired) resetListCache(el);
    delete listMeta[ui.term];
  }
  return reuse;
}
