/*
 * 検索（Cmd/Ctrl+K）。両方の区分から探し、Enter で先頭を開く。
 *
 * 欄は Liquid Glass UI の Search の形：空のまま少し待つと、区分（インターン・本選考）が欄の端から「しずく」として芽吹く。
 * しずくを押すと、その区分だけを探す（もう一度押すと両方に戻す）。打ち始めると、選んでいないしずくは溶けて戻る。
 * 打った文字を消すボタンも、ほかの入力欄と同じしずく（js/ui/fieldfx.js）
 */
import { html, setHtml } from '../html.js';
import * as store from '../store.js';
import { TERMS } from '../state.js';
import { logo } from '../logo.js';
import { showSheet } from '../ui/sheet.js';

const LABEL = { todo: '対応中', waiting: '結果待ち', offer: '内定', joined: '参加決定', failed: '終了', skipped: '見送り' };
/** 空のまま、しずくが芽吹くまで待つ時間 */
const BUD_WAIT_MS = 650;

const SEARCH_IC = html`<svg class="qic" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l4.5 4.5"/></svg>`;

let focusTimer = 0;
let budTimer = 0;
/** しずくで絞っている区分（空なら両方） */
let qTerm = '';

function field() { return document.querySelector('.spotbox .qfield'); }

/* しずくを芽吹かせる・溶かす。見えていないしずくは Tab で選べないようにする */
function setBuds(on) {
  const f = field();
  if (!f) return;
  f.classList.toggle('budding', on);
  f.querySelectorAll('.qbud').forEach((b) => {
    const shown = on || b.getAttribute('aria-pressed') === 'true';
    b.tabIndex = shown ? 0 : -1;
  });
}

function budLater(v) {
  clearTimeout(budTimer);
  budTimer = 0;
  if (String(v || '').trim()) { setBuds(false); return; }
  budTimer = setTimeout(() => { budTimer = 0; setBuds(true); }, BUD_WAIT_MS);
}

export function openSearch() {
  qTerm = '';
  showSheet(html`<div class="sheet spot"><div class="spotbox"><div class="qfield">${SEARCH_IC}<input id="q" placeholder="会社名を入力" autocomplete="off" aria-controls="qres" data-input="search" data-enter="search-first"><div class="qbuds" role="group" aria-label="区分で絞る">${TERMS.map((t, k) => html`<button type="button" class="qbud" data-qterm="${t}" aria-pressed="false" tabindex="-1" style="--k:${k}">${t}</button>`)}</div></div><div id="qres"></div></div></div>`);
  const f = field();
  if (f) {
    f.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('.qbud');
      if (!b) return;
      e.preventDefault();
      qTerm = qTerm === b.dataset.qterm ? '' : b.dataset.qterm;
      f.querySelectorAll('.qbud').forEach((x) => x.setAttribute('aria-pressed', x.dataset.qterm === qTerm ? 'true' : 'false'));
      const q = document.getElementById('q');
      searchRun(q ? q.value : '');
      if (q) { try { q.focus({ preventScroll: true }); } catch (err) { /* 何もしない */ } }
    });
  }
  searchRun('');
  clearTimeout(focusTimer);
  focusTimer = setTimeout(() => { focusTimer = 0; const q = document.getElementById('q'); if (q) q.focus(); }, 80);
}

export function resetSearch() {
  clearTimeout(focusTimer);
  clearTimeout(budTimer);
  focusTimer = budTimer = 0;
  qTerm = '';
}

export function searchRun(v) {
  const box = document.getElementById('qres');
  if (!box) return;
  budLater(v);
  const t = String(v || '').trim().toLowerCase();
  const now = new Date();
  const list = store.companies().filter((c) => (!qTerm || Domain.termOf(c.term) === qTerm) && (!t || c.name.toLowerCase().includes(t) ||
    Domain.shortName(c.name).toLowerCase().includes(t))).slice(0, 8);
  setHtml(box, list.length
    ? html`${list.map((c) => html`<button data-act="pick" data-id="${c.id}">${logo(c, 32)}<span class="qn">${Domain.shortName(c.name)}</span><span class="qs">${c.term} ${LABEL[Domain.viewStatus(c, now)]} ${Domain.position(c)}</span></button>`)}`
    : html`<div class="qempty">見つかりません。</div>`);
}
