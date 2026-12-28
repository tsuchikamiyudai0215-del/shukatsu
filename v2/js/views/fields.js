/*
 * 日時の欄（ボタンを押すと日時のリールが開く。js/ui/reel.js）と、入力中の値を描き直しの前後で保つ道具。
 * 日付・時・分の値は隠した欄（#〇〇D・#〇〇H・#〇〇M）に持つ。保存のコード（dtValue）とテストは、ここを読み書きする。
 * datetime-local や時刻のプルダウンは、ホイールやタッチパッドで値が飛びやすかったので使わない。
 */
import { html } from '../html.js';
import { dayText, syncDts } from '../ui/reel.js';
import { syncSelects } from '../ui/select.js';

const CAL = html`<svg class="dtf-ic" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="4.5" y="6" width="15" height="13.5" rx="2.5"/><path d="M4.5 10.5h15M9 4v3.5M15 4v3.5"/></svg>`;
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

/*
 * def は未入力のときに選んでおく時刻。締切は 23:59、予定は 10:00 が現実的。
 * opt.quick はリールの下のすぐ選べるボタンの組（'due'・'event'・'end:開始の欄の id'）。省くと def から決める。
 * opt.optional は空のままでよい欄（「日付を消す」を出す）
 */
export function dtField(id, iso, def, noTime, opt = {}) {
  const s = String(iso || '');
  const has = s.length >= 16;
  const m = YMD.exec(s.slice(0, 10));
  const d = m ? s.slice(0, 10) : '';
  const dv = String(def || '00:00');
  const hh = has ? s.slice(11, 13) : dv.slice(0, 2);
  const mm = has ? s.slice(14, 16) : dv.slice(3, 5);
  const quick = opt.quick || (dv === '23:59' ? 'due' : 'event');
  const dayNum = m ? Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000) : null;
  /* data-was は描いたときの値。隠した欄は書き換えると元の値が残らないので、本人が選び直したかをこれで見分ける */
  return html`<div class="dtf${noTime ? ' no-time' : ''}" id="${id}Wrap" data-id="${id}" data-was="${[d, hh, mm].join('|')}" data-def="${dv}" data-quick="${quick}"${opt.optional ? html` data-optional="1"` : ''}><input type="hidden" id="${id}D" value="${d}"><input type="hidden" id="${id}H" value="${hh}"><input type="hidden" id="${id}M" value="${mm}"><button type="button" class="f dtf-btn" aria-haspopup="dialog" aria-expanded="false">${CAL}<span class="dtf-dv${d ? '' : ' ph'}">${d ? dayText(dayNum) : '日付を選ぶ'}</span><span class="dtf-tv">${hh}:${mm}</span></button></div>`;
}

/* 入力を 2026-09-23T23:59 の形で取り出す。日付が空なら空文字。時・分が数字でなければ、理由を投げる */
export function dtValue(id, root = document) {
  const d = root.querySelector('#' + id + 'D');
  if (!d || !d.value) return '';
  const h = root.querySelector('#' + id + 'H'), m = root.querySelector('#' + id + 'M');
  const hh = String(h ? h.value : '00').trim();
  const mm = String(m ? m.value : '00').trim();
  if (!/^\d{1,2}$/.test(mm) || Number(mm) > 59) throw new Error('分は 0〜59 の数字で入れてください。');
  if (!/^\d{1,2}$/.test(hh) || Number(hh) > 23) throw new Error('時は 0〜23 の数字で入れてください。');
  return d.value + 'T' + ('0' + Number(hh)).slice(-2) + ':' + ('0' + Number(mm)).slice(-2);
}

/* 描いたあとに、本人が書き換えた欄か。日時の3つの欄は、どれか1つでも違えばまとめて書きかけとみなす */
function touched(el) {
  const box = el.type === 'hidden' ? el.closest('.dtf') : null;
  if (box) return ['D', 'H', 'M'].map((k) => (box.querySelector('#' + box.dataset.id + k) || { value: '' }).value).join('|') !== box.dataset.was;
  if (el.type === 'checkbox') return el.checked !== el.defaultChecked;
  if (el.tagName === 'SELECT') return el.selectedIndex !== Math.max(0, Array.from(el.options).findIndex((o) => o.defaultSelected));
  return el.value.trim() !== el.defaultValue.trim();
}

/* 描き直しの前後で、書きかけの値・カーソル位置を保つ。
   裏の再取得で描き直しても、書きかけが消えないようにする。触っていない欄は控えない。
   控えると、ほかの端末で変わった値の上に古い値が戻り、そのまま保存したときに新しい値を消してしまう */
export function snapFields(root) {
  if (!root) return null;
  const m = { vals: {}, focus: null, sel: null };
  root.querySelectorAll('input,select,textarea').forEach((el) => {
    /* data-nokeep の欄は書きかけではなく今の値を表すので、描き直した値のままにする */
    if (!el.id || el.type === 'file' || el.hasAttribute('data-nokeep')) return;
    if (touched(el)) m.vals[el.id] = el.type === 'checkbox' ? el.checked : el.value;
    if (el === document.activeElement) {
      m.focus = el.id;
      try { m.sel = [el.selectionStart, el.selectionEnd]; } catch (e) { m.sel = null; }
    }
  });
  return m;
}

export function restoreFields(root, m) {
  if (!root || !m) return;
  let focusEl = null;
  const fields = root.querySelectorAll('input,select,textarea');
  for (let i = 0; i < fields.length; i++) {
    const el = fields[i];
    const id = el.id;
    if (id && Object.prototype.hasOwnProperty.call(m.vals, id)) {
      if (el.type === 'checkbox') el.checked = m.vals[id]; else el.value = m.vals[id];
      if (id === m.focus) focusEl = el;
    }
  }
  /* 日時の欄と選ぶ欄は、ボタンの文字を戻した値にそろえる */
  syncDts(root);
  syncSelects(root);
  if (focusEl) {
    try {
      focusEl.focus({ preventScroll: true });
      if (m.sel && focusEl.setSelectionRange) focusEl.setSelectionRange(m.sel[0], m.sel[1]);
    } catch (e) { /* 選択範囲を持てない欄もある */ }
  }
}
