/*
 * HTML を組み立てる道具。
 *
 * html`...` の中に ${} で入れた値は、自動でエスケープする。esc の付け忘れで
 * 会社名などに < や " が入っていても、画面が壊れたり、スクリプトが動いたりしない。
 * 画面へ入れるときは setHtml を使う。html`` で作ったもの以外は受け付けない。
 */

class SafeHtml {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const ESC_TEST = /[&<>"']/;
const ESC_ALL = /[&<>"']/g;

export function esc(v) {
  if (typeof v === 'number') return '' + v;
  const s = String(v == null ? '' : v);
  return ESC_TEST.test(s) ? s.replace(ESC_ALL, (c) => ESC[c]) : s;
}

function part(v) {
  /* ${条件 && html`…`} と書けるよう、false と空は何も出さない */
  if (v == null || v === false) return '';
  if (v instanceof SafeHtml) return v.s;
  if (typeof v === 'number') return '' + v;
  if (typeof v === 'string') return ESC_TEST.test(v) ? v.replace(ESC_ALL, (c) => ESC[c]) : v;
  if (Array.isArray(v)) {
    let out = '';
    for (let i = 0; i < v.length; i++) out += part(v[i]);
    return out;
  }
  return esc(v);
}

export function html(strings, ...vals) {
  let out = strings[0];
  for (let i = 0; i < vals.length; i++) out += part(vals[i]) + strings[i + 1];
  return new SafeHtml(out);
}

/* 組み立て済みの HTML を1つにまとめる */
export function join(list) {
  let out = '';
  for (let i = 0; i < list.length; i++) out += part(list[i]);
  return new SafeHtml(out);
}

export function setHtml(el, h) {
  if (!(h instanceof SafeHtml)) throw new Error('html`` で組み立てたものだけを入れる');
  el.innerHTML = h.s;
}

/* 要素ごと置き換える。これも html`` で作ったものだけ */
export function replaceHtml(el, h) {
  if (!(h instanceof SafeHtml)) throw new Error('html`` で組み立てたものだけを入れる');
  el.outerHTML = h.s;
}

/* href や src に入れてよい URL だけを通す。javascript: などは # にする */
export function safeUrl(u) {
  const s = String(u == null ? '' : u).trim();
  if (/^(https?:|googlechromes?:)/i.test(s)) return s;
  /* intent: は、Chrome で開くために views/detail/mypage.js が組む形だけ。ほかのアプリを開く指示が混ざったものは通さない */
  if (/^intent:\/\/(?:(?!#Intent;).)+#Intent;scheme=https?;package=com\.android\.chrome;end$/i.test(s)) return s;
  if (/^data:image\/(png|jpe?g|gif|webp);/i.test(s)) return s;
  return '#';
}
