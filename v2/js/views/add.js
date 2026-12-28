/*
 * 選考の追加。会社名を2文字入れると Wikidata から候補を出し、選ぶと正式名称とロゴ用ドメインが入る。
 * 候補は会社名の欄から開く一覧（js/ui/popover.js、4段目）に出す。シートの中に並べると、キーボードが出たときに
 * 下の欄に押されて候補が見えなくなっていたため
 */
import { html, setHtml } from '../html.js';
import { ui, stagePalette } from '../state.js';
import * as store from '../store.js';
import { wdSuggest, wdClaims } from '../logo.js';
import { toast, busy } from '../ui/notice.js';
import { showSheet, closeSheet } from '../ui/sheet.js';
import { dtField, dtValue } from './fields.js';
import { selectBox } from '../ui/select.js';
import { openMenu, closeMenu, menuAnchor, placeMenu } from '../ui/popover.js';
import { section } from './ig.js';

let sugTimer = 0;
let focusTimer = 0;
let sugSeq = 0;
/* 選んだ候補のドメインを調べている途中なら、その約束 */
let looking = null;
/* 「追加する」を押したとき、ドメインが分かるのを待つ長さの上限 */
const LOOK_MS = 4000;

/* 段階の選び肢。その区分の初期のルートを先に並べ、あとに「よくある段階」を続ける。
   初期のルートに無い段階を選んだら、Domain.create がよくある順でルートに差し込む。ふだんは最初の段階（ES）のまま */
function stageChoices() {
  const list = Domain.defaultRoute(ui.term);
  stagePalette().forEach((s) => { if (!list.includes(s)) list.push(s); });
  return list;
}

export function openAdd() {
  looking = null;
  const first = Domain.defaultRoute(ui.term)[0];
  /* 詳細と同じ「探す」の形のまとまりに分ける：会社／マイページ（任意）／選考 */
  const company = section('building', 'var(--blue)', '会社', html`<div class="ig-body"><input class="f" id="nC" placeholder="例：三菱商事" autocomplete="off" data-input="suggest" aria-autocomplete="list" style="margin:0"></div>`);
  const mypage = section('key', 'var(--n-8)', 'マイページ（任意）', html`<div class="ig-body"><div class="ilab">マイページURL</div><input class="f" id="nU" style="margin:0"><div class="ilab" style="margin-top:14px">ログインID</div><input class="f" id="nI" style="margin:0"><div class="ilab" style="margin-top:14px">ロゴ用ドメイン</div><input class="f" id="nD" placeholder="例：mitsubishicorp.com" style="margin:0"></div>`);
  const sel = section('flag', 'var(--go)', '選考', html`<div class="ig-body"><div class="ilab">段階</div>${selectBox({ id: 'nS', opts: html`${stageChoices().map((p) => html`<option${p === first ? html` selected` : ''}>${p}</option>`)}`, label: first, name: '段階' })}<div class="ilab" style="margin-top:14px">締切（任意）</div>${dtField('nDue', '', '23:59', false, { quick: 'due', optional: true })}</div>`);
  /* 中身は .add-in に入れて、スクロールはこの箱でする（板をスクロールさせると、ガラスが中身と一緒に動いて枠がずれる。app.css） */
  showSheet(html`<div class="sheet"><div class="card" id="addCard"><div class="grab"></div><div class="dhead" role="heading" aria-level="1">選考を追加</div><div class="add-in">${company}${mypage}${sel}<button class="big" style="background:var(--blue);color:#fff" data-act="add-company">追加する</button></div></div></div>`);
  clearTimeout(focusTimer);
  focusTimer = setTimeout(() => { focusTimer = 0; const el = document.getElementById('nC'); if (el) el.focus(); }, 80);
}

/* 候補の一覧を閉じる（会社名の欄から開いているときだけ） */
function closeSug() {
  const nc = document.getElementById('nC');
  if (nc && menuAnchor() === nc) closeMenu('close');
}

/* 打っている途中で毎回問い合わせないよう、手が止まってから引く */
export function suggest(v) {
  const nc = document.getElementById('nC');
  if (!nc) return;
  const q = String(v || '').trim();
  clearTimeout(sugTimer);
  if (q.length < 2) { sugSeq++; closeSug(); return; }
  const seq = ++sugSeq;
  sugTimer = setTimeout(async () => {
    const list = await wdSuggest(q);
    if (seq !== sugSeq) return;              // 古い問い合わせの結果は捨てる
    const el = document.getElementById('nC');
    if (!el) return;
    if (!list.length) { closeSug(); return; }
    const body = html`${list.map((x, i) => html`<button type="button" class="gopt sugopt" role="option" aria-selected="false" style="--i:${Math.min(i, 12)}" data-act="pick-suggest" data-label="${x.label}" data-v="${x.id}"><span class="sl">${x.label}</span>${x.desc && html`<span class="sd">${x.desc}</span>`}</button>`)}`;
    /* すでに開いていれば中身だけ入れ替える（開き直すと首の動きが毎回流れてうるさい） */
    const open = menuAnchor() === el ? document.getElementById('nCSug') : null;
    if (open) { setHtml(open, body); placeMenu(); return; }
    /* 一覧を開いても、文字は欄に打ち続けられるように、フォーカスは欄に置いたまま */
    openMenu(el, body, { cls: 'sugmenu', role: 'listbox', label: '会社名の候補', id: 'nCSug' });
  }, 320);
}

/* 候補を選んだら、名前を正式名称にし、空いていればドメインも補う */
async function pickSuggest(el) {
  const nc = document.getElementById('nC'), nd = document.getElementById('nD');
  const name = el.dataset.label;
  if (nc) nc.value = name;
  sugSeq++;
  closeSug();
  const look = looking = wdClaims(el.dataset.v, true).then((c) => {
    /* 調べている間に板を開き直したり、別の名前に替えたりしていたら、その会社のドメインではないので入れない */
    if (!c || !c.domain || !nc || !nc.isConnected || nc.value.trim() !== name.trim()) return;
    if (nd && !nd.value.trim()) nd.value = c.domain;
  });
  try { await look; } finally { if (looking === look) looking = null; }
}

async function addCompany() {
  const v = (id) => (document.getElementById(id) || { value: '' }).value.trim();
  const name = v('nC');
  if (!name) { toast('会社名を入れてください。'); return; }
  if (Domain.duplicateOf(store.companies(), name, ui.term)) { toast('その会社はすでに登録されています。'); return; }
  const fields = { name, term: ui.term, url: v('nU'), loginId: v('nI'), domain: v('nD'), stage: v('nS'), dueAt: dtValue('nDue') };
  try { Domain.create('check', fields); } catch (e) { toast(e.message); return; }
  busy(true);
  try {
    /* 候補を選んですぐ押したときは、ドメインが分かるのを少しだけ待つ。分からなければ、空のまま足す */
    if (looking && !fields.domain) {
      await Promise.race([looking.catch(() => {}), new Promise((ok) => setTimeout(ok, LOOK_MS))]);
      fields.domain = v('nD');
    }
    await store.run('addCompany', fields);
    closeSheet();
    toast('追加しました。', true);
  } catch (e) {
    toast('保存できませんでした：' + e.message);
  } finally {
    busy(false);
  }
}

export function resetAdd() {
  clearTimeout(sugTimer);
  clearTimeout(focusTimer);
  sugTimer = focusTimer = 0;
  sugSeq = 0;
  looking = null;
}

export const addActions = {
  'add-company': () => addCompany(),
  'pick-suggest': (el) => pickSuggest(el)
};
