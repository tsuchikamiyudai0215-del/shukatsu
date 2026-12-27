/*
 * 画面の外側。上の区分のタブ・アカウントのボタン・下のタブ。
 */
import { html, setHtml } from '../html.js';
import { ui, TERMS } from '../state.js';
import * as store from '../store.js';
import { attachLiquid } from '../ui/liquid.js';
import { onStop } from './run.js';
import { syncAcct } from './cloud.js';
import { PANES, activeKey, adoptPanes, forgetPanes, currentView } from './panes.js';

let refs = null;
let countKey = '';
let counts = [0, 0];

export function resetShell() {
  refs = null;
  countKey = '';
  counts = [0, 0];
}

/** #app を別の画面に使うとき。次に一覧を描くときに、外側から並べ直す */
export function forgetShell() {
  refs = null;
  forgetPanes();
}

export function clearShell() {
  forgetShell();
  setHtml(document.getElementById('app'), html``);
}

/** 外側がまだ無ければ並べる */
export function ensureShell({ onTerm, onPage }) {
  if (currentView()) return;
  const cur = activeKey();
  setHtml(document.getElementById('app'), html`<div id="segHost"><div class="seg" id="seg"><span class="pill"></span>${TERMS.map((t, i) => html`<button id="sg${i}" data-act="term" data-v="${i}"><span>${t}</span><span class="sgn"></span></button>`)}</div><button type="button" id="acct" class="acct" data-act="data-open" aria-label="アカウント"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8.5" r="3.6"/><path d="M5 19.5c.8-3.6 3.5-5.3 7-5.3s6.2 1.7 7 5.3"/></svg></button></div>${PANES.map((k) => html`<div class="view${k === cur ? '' : ' view-stash'}" data-pane="${k}"${k === cur ? html` id="view"` : html` aria-hidden="true"`}></div>`)}`);
  adoptPanes();
  const dock = document.getElementById('tabbar');
  if (dock) dock.style.display = '';
  syncAcct();
  const seg = document.getElementById('seg');
  const sg = [document.getElementById('sg0'), document.getElementById('sg1')];
  refs = {
    dock,
    tbList: document.getElementById('tb-list'),
    tbPass: document.getElementById('tb-pass'),
    seg,
    sgBtns: sg,
    sgLabels: sg.map((b) => b && b.querySelector('span')),
    sgCounts: sg.map((b) => b && b.querySelector('.sgn'))
  };
  onStop(attachLiquid(seg, ['sg0', 'sg1'], onTerm, (i) => ui.term === TERMS[i]));
  onStop(attachLiquid(dock, ['tb-list', 'tb-pass'], (i) => onPage(i === 0 ? 'list' : 'pass'), (i) => (i === 0) === (ui.page === 'list')));
}

/* 控えた要素がまだ画面にあればそれを、無ければ探し直して使う */
const live = (el, find) => (el && el.isConnected ? el : find());
const byId = (id) => () => document.getElementById(id);

/** 区分ごとの社数。データが変わらない間は数え直さない */
function termCounts(companies) {
  const key = store.rev() + '|' + TERMS[0];
  if (key !== countKey) {
    const terms = (companies || store.companies()).map((c) => Domain.termOf(c.term));
    countKey = key;
    counts = TERMS.map((t) => terms.filter((x) => x === t).length);
  }
  return counts;
}

/** 選んでいるタブの印・区分の名前・社数を、今の状態に合わせる */
export function syncTabs(companies) {
  const R = refs || { sgBtns: [], sgLabels: [], sgCounts: [] };
  const dock = live(R.dock, byId('tabbar'));
  if (dock) {
    const isList = ui.page === 'list';
    dock.classList.toggle('p1', !isList);
    const a = live(R.tbList, byId('tb-list')), b = live(R.tbPass, byId('tb-pass'));
    if (a) a.classList.toggle('on', isList);
    if (b) b.classList.toggle('on', !isList);
  }
  const seg = live(R.seg, byId('seg'));
  if (!seg) return;
  const n = termCounts(companies);
  TERMS.forEach((t, i) => {
    const b = live(R.sgBtns[i], byId('sg' + i));
    if (!b) return;
    b.classList.toggle('on', ui.term === t);
    /* 並びを入れ替えたときも、ボタンを作り直さずに名前だけ差し替える（同じ値なら触らない） */
    const label = live(R.sgLabels[i], () => b.querySelector('span'));
    if (label && label.textContent !== t) label.textContent = t;
    const count = live(R.sgCounts[i], () => b.querySelector('.sgn')), text = String(n[i]);
    if (count && count.textContent !== text) count.textContent = text;
  });
  seg.classList.toggle('i1', ui.term === TERMS[1]);
}
