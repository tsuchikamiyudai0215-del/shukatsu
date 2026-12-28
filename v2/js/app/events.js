/*
 * 押した・入れた・送ったの受付。document で1か所にまとめて受け、属性の名前で処理を選ぶ。
 *
 * data-act＝押したとき、data-submit＝フォームの送信、data-input＝入力のたび、data-change＝選び終えたとき、data-enter＝Enter。
 * HTML に onclick を書かないので、画面の文字列から処理が動くことはない。処理そのものは actions.js と各画面にある。
 */
import { ui, reduced, isWide, setSetOpen } from '../state.js';
import { logoLoaded, logoFailed } from '../logo.js';
import { toast, busy, isBusy } from '../ui/notice.js';
import { closeSheet, isSheetOpen } from '../ui/sheet.js';
import { listen } from './run.js';
import { detail, add, search, account } from './mods.js';
import { actions } from './actions.js';

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

const report = (err) => toast(err.message || 'うまくいきませんでした。');
const failed = (err) => { busy(false); report(err); };

/* id は、押したときに開いていた会社。少し待ってから動かす操作は、その間に別の会社へ移っていても、この会社にかける */
function run(name, el, e, id = ui.openId) {
  try {
    const r = actions[name](el, e, id);
    if (r && r.catch) r.catch(failed);
  } catch (err) {
    report(err);
  }
}

/* 進むボタン（Action Button）は、矢印のしずくが本体に溶け込むのを見せてから進める。
   進むとすぐ詳細が描き直されてボタンが消えるので、待たないと溶ける所が見えない */
const MELT_MS = 240;
const melts = (el) => el.classList.contains('actbtn') && typeof el.animate === 'function' && !reduced();

function onClick(e) {
  const el = e.target.closest ? e.target.closest('[data-act]') : null;
  if (!el) return;
  const name = el.dataset.act;
  if (!has(actions, name)) return;
  /* 待っている間の幕は指やマウスを止めるが、キーボードは素通りする。同じ操作が2つ走らないよう、ここでも止める */
  if (isBusy()) { e.preventDefault(); return; }
  if (name !== 'open') e.stopPropagation();
  e.preventDefault();
  if (!melts(el)) { run(name, el, e); return; }
  /* 続けて押しても1回だけ進む */
  if (el.classList.contains('merging')) return;
  el.classList.add('merging');
  /* 待つ間にタブを替える・閉じる・裏で描き直すなどでボタンが消えても、押したことは取り消さない */
  const id = ui.openId;
  setTimeout(() => run(name, el, e, id), MELT_MS);
}

/* ID とパスワードの欄はフォームにして、送信で受ける。ボタンの押下で受けると、
   iPhone や Chrome の「パスワードを保存」が出ず、キーボードの「開く」でも進めない */
function onSubmit(e) {
  const form = e.target, name = form.dataset && form.dataset.submit;
  if (!name) return;
  e.preventDefault();
  if (!has(actions, name)) return;
  /* Enter を続けて押しても、前の返事が来るまでは送らない（登録や「ID を決める」が2つ並んで走るため） */
  if (form.dataset.sending) return;
  form.dataset.sending = '1';
  Promise.resolve(actions[name](form, e)).catch(failed).finally(() => { delete form.dataset.sending; });
}

function onInput(e) {
  const k = e.target.dataset && e.target.dataset.input, v = e.target.value;
  if (k === 'suggest') add.use((m) => m.suggest(v));
  if (k === 'search') search.use((m) => m.searchRun(v));
}

function onChange(e) {
  const el = e.target, k = el.dataset && el.dataset.change;
  if (!k) return;
  /* d- で始まるものはアカウント、ほかは詳細の欄 */
  if (k.startsWith('d-')) {
    account.load().then((m) => (has(m.dataChanges, k) ? m.dataChanges[k](el) : undefined)).catch(report);
    return;
  }
  detail.use((m) => { if (has(m.detailChanges, k)) m.detailChanges[k](el); });
}

function onKey(e) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    /* 最初の画面・接続設定では、探すものが後ろに無い。アカウントは入力の途中かもしれないので、検索に替えない */
    if (!document.getElementById('view') || document.querySelector('#sheet .dataView')) return;
    search.use((m) => m.openSearch());
    return;
  }
  if (e.key === 'Escape') {
    if (isSheetOpen()) closeSheet();
    else if (isWide() && ui.openId && detail.now) detail.now.closeDetail();
    return;
  }
  const k = e.target.dataset && e.target.dataset.enter;
  if (e.key !== 'Enter' || !k || e.isComposing) return;
  e.preventDefault();
  if (k === 'search-first') {
    const first = document.querySelector('#qres button');
    if (first) first.click();
  } else if (has(actions, k)) {
    actions[k](e.target, e);
  }
}

/* 会社の設定欄の開閉を覚える */
function onToggle(e) {
  if (e.target && e.target.id === 'setwrap') setSetOpen(e.target.open);
}

/* ロゴの画像だけを拾う */
const onLogo = (fn) => (e) => { if (e.target.tagName === 'IMG' && e.target.closest('.logo')) fn(e.target); };

/*
 * 最後の操作が指かマウスなら、<html> に印（data-by-hand）を付ける。印があるあいだは、選んだ所の光の輪を出さない（app.css。Windows 版も同じ決まり）。
 * iPhone はボタンを押しても選択がそこへ移らない。そのあと小窓や一覧が中の部品を選ぶと、ブラウザは「キーで選んだ」と見なして輪を出してしまう
 */
const byHand = (on) => () => document.documentElement.toggleAttribute('data-by-hand', on);

export function watchEvents() {
  listen(document, 'pointerdown', byHand(true), true);
  listen(document, 'keydown', byHand(false), true);
  listen(document, 'click', onClick);
  listen(document, 'input', onInput);
  listen(document, 'change', onChange);
  listen(document, 'submit', onSubmit);
  listen(document, 'keydown', onKey);
  listen(document, 'toggle', onToggle, true);
  /* img の load と error は泡立たないので、捕まえる側で受ける */
  listen(document, 'load', onLogo(logoLoaded), true);
  listen(document, 'error', onLogo(logoFailed), true);
}
