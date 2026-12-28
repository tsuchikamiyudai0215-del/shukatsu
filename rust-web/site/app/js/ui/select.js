/*
 * 選ぶ欄（Liquid Glass UI の Select）。業種・段階・予定の種別で使う。
 *
 * ・本物の <select> は隠して残し、値はそこに持つ。保存のコード（val('nS') など）・data-change・テストはその <select> を読む
 *   <select> を読む。見せるのはボタン（.gsel-btn）で、押すと一覧（js/ui/popover.js、4段目）が液体の首でつながって開く
 * ・一覧で選ぶと <select> の値を変えて change を流す（ふつうの select を選んだときと同じ）
 * ・キーボード：ボタンで ↓↑・Enter・スペースで開く。一覧の中は ↓↑・Home・End で動き、Enter かスペースで選ぶ。
 *   文字を打つと、その文字で始まる選択肢へ飛ぶ。Esc で閉じてボタンへ戻る
 */
import { html } from '../html.js';
import { openMenu, closeMenu, menuAnchor, menuEl } from './popover.js';

const CHEV = html`<svg class="gsel-ch" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 9.5l5 5 5-5"/></svg>`;
const CHECK = html`<svg class="gopt-ck" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 12.5l4.5 4.5 8.5-10"/></svg>`;

/**
 * 選ぶ欄の HTML。
 *   id：<select> の id（今までと同じ）
 *   opts：<option> を並べた html``
 *   label：今選ばれている選択肢の文字（ボタンに出す）
 *   name：読み上げる名前（「段階」など）
 *   change：<select> に付ける data-change。nokeep：data-nokeep（描き直しで書きかけを残さない）
 *   style：外の箱に付ける style（並べ方）
 */
export function selectBox({ id, opts, label, name, change, nokeep, style }) {
  return html`<div class="gsel"${style ? html` style="${style}"` : ''}><select class="gsel-native" id="${id}" tabindex="-1" aria-hidden="true"${change ? html` data-change="${change}"` : ''}${nokeep ? html` data-nokeep` : ''}>${opts}</select><button type="button" class="f gsel-btn" aria-haspopup="listbox" aria-expanded="false" aria-label="${(name ? name + '：' : '') + (label || '')}" data-name="${name || ''}"><span class="gsel-v">${label || ''}</span>${CHEV}</button></div>`;
}

function nativeOf(btn) {
  const box = btn.closest('.gsel');
  return box ? box.querySelector('select.gsel-native') : null;
}

/* <select> の今の値をボタンの文字に写す */
function syncOne(sel) {
  const box = sel.closest('.gsel');
  const btn = box && box.querySelector('.gsel-btn');
  if (!btn) return;
  const o = sel.options[sel.selectedIndex];
  const t = o ? o.textContent : '';
  const v = btn.querySelector('.gsel-v');
  if (v && v.textContent !== t) v.textContent = t;
  const name = btn.dataset.name;
  btn.setAttribute('aria-label', (name ? name + '：' : '') + t);
}

/** root の中の選ぶ欄の文字を、<select> の値にそろえる（描き直しで書きかけを戻したあとに呼ぶ） */
export function syncSelects(root) {
  if (!root || !root.querySelectorAll) return;
  root.querySelectorAll('select.gsel-native').forEach(syncOne);
}

let typed = '';
let typedAt = 0;

function open(btn) {
  const sel = nativeOf(btn);
  if (!sel) return;
  const opts = Array.from(sel.options);
  const cur = sel.selectedIndex;
  const lid = (sel.id || 'gsel') + 'List';
  const el = openMenu(btn, html`<div class="selist" role="listbox" id="${lid}" aria-label="${btn.dataset.name || ''}">${opts.map((o, i) => html`<button type="button" class="gopt" role="option" data-i="${i}" aria-selected="${i === cur ? 'true' : 'false'}" style="--i:${Math.min(i, 12)}"${o.disabled ? html` disabled` : ''}><span>${o.textContent}</span>${CHECK}</button>`)}</div>`, {
    cls: 'selmenu', minWidth: 200
  });
  btn.setAttribute('aria-controls', lid);
  const on = el.querySelector('[aria-selected="true"]') || el.querySelector('.gopt');
  if (on) {
    try { on.focus({ preventScroll: true }); } catch (e) { /* 何もしない */ }
    /* 選んでいるものが見える所までだけ送る（scrollIntoView はシートまで動かすので使わない） */
    const list = el.querySelector('.gmenu-in') || el;
    if (list.scrollHeight > list.clientHeight) list.scrollTop = Math.max(0, on.offsetTop - list.clientHeight / 2 + on.offsetHeight / 2);
  }
}

function pick(btn, i) {
  const sel = nativeOf(btn);
  if (!sel) return;
  const changed = sel.selectedIndex !== i;
  sel.selectedIndex = i;
  syncOne(sel);
  closeMenu('pick');
  /* ふつうの select と同じく、変わったときだけ change を流す（data-change の保存はこれで動く） */
  if (changed) sel.dispatchEvent(new window.Event('change', { bubbles: true }));
}

function onClick(e) {
  const t = e.target;
  if (!t.closest) return;
  const opt = t.closest('.selmenu .gopt');
  if (opt) {
    const btn = menuAnchor();
    if (btn && !opt.disabled) { e.preventDefault(); pick(btn, +opt.dataset.i); }
    return;
  }
  const btn = t.closest('.gsel-btn');
  if (!btn) return;
  e.preventDefault();
  if (menuAnchor() === btn) closeMenu('escape');
  else open(btn);
}

function move(list, from, d) {
  const items = Array.from(list.querySelectorAll('.gopt:not([disabled])'));
  if (!items.length) return;
  let i = items.indexOf(from);
  if (d === 'first') i = 0;
  else if (d === 'last') i = items.length - 1;
  else i = Math.max(0, Math.min(items.length - 1, (i < 0 ? 0 : i) + d));
  items[i].focus();
}

function onKey(e) {
  const t = e.target;
  if (!t.closest) return;
  if (t.classList.contains('gsel-btn') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault();
    if (menuAnchor() !== t) open(t);
    return;
  }
  const opt = t.closest('.selmenu .gopt');
  if (!opt) return;
  const list = menuEl();
  if (!list) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); move(list, opt, 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); move(list, opt, -1); }
  else if (e.key === 'Home') { e.preventDefault(); move(list, opt, 'first'); }
  else if (e.key === 'End') { e.preventDefault(); move(list, opt, 'last'); }
  else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing) {
    /* 打った文字で始まる選択肢へ。続けて打てば、つないだ文字で探す */
    const now = Date.now();
    typed = (now - typedAt < 700 ? typed : '') + e.key.toLowerCase();
    typedAt = now;
    const hit = Array.from(list.querySelectorAll('.gopt:not([disabled])')).find((o) => o.textContent.trim().toLowerCase().startsWith(typed));
    if (hit) { e.preventDefault(); hit.focus(); }
  }
}

function onChange(e) {
  const t = e.target;
  if (t && t.classList && t.classList.contains('gsel-native')) syncOne(t);
}

/** 選ぶ欄を動かす。返す関数で外す */
export function installSelect() {
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey);
  document.addEventListener('change', onChange, true);
  return () => {
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('change', onChange, true);
  };
}

