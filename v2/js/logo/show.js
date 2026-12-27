/*
 * ロゴを出す。どの画像を使うかを決めて HTML にし、読めたか・読めなかったかを受けて絵を替える。
 */
import { html, safeUrl, replaceHtml } from '../html.js';
import * as store from '../store.js';
import { externalOn } from '../prefs.js';
import { L, isManual } from './state.js';
import { logoDomains, ddgIcon, gIcon } from './domain.js';

/* 外部サービスが OFF のときに外へ出してよい画像か。端末の中にある画像（data:）だけを通す */
const isLocalImage = (u) => /^data:image\//i.test(String(u || ''));

/* 外部サービスを OFF にしたときに、外の画像を読ませない読み込みの制限を足す。
   ページの CSP（index.html）は ON のときのために https: の画像を通しているので、OFF の間はここで絞る。
   足した制限は外せないので、ON に戻したら読み込み直す */
export function lockExternalImages() {
  if (typeof document === 'undefined' || document.getElementById('cspNoExt')) return;
  const m = document.createElement('meta');
  m.id = 'cspNoExt';
  m.httpEquiv = 'Content-Security-Policy';
  /* 送り先も、ページの制限から Wikidata・Wikipedia を抜いたものに絞る（制限は重ねると狭い方が効く） */
  const base = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
  const cs = base ? (/connect-src([^;]*)/.exec(base.getAttribute('content') || '') || [])[1] : '';
  const connect = String(cs || " 'self'").split(/\s+/).filter((x) => x && !/wikidata\.org|wikipedia\.org/.test(x)).join(' ');
  m.content = "img-src 'self' data: blob:; connect-src " + connect;
  document.head.appendChild(m);
}

export function logoUrl(c) {
  if (L.files[c.id]) return L.files[c.id];
  /* 外部サービスが OFF なら、保存してある URL のロゴも読みに行かない（読むだけで会社のサイトに伝わるため）。頭文字にする */
  if (!externalOn()) return isLocalImage(c.logo) ? c.logo : null;
  /* 探して見つからなかった会社は頭文字。ドメインのアイコンは、無くても代わりの絵が出てしまうので使わない */
  if (c.logo === 'none') return null;
  if (c.logo) return c.logo;
  /* 開いている間に候補がすべて失敗した会社は、描き直しのたびに失敗を繰り返さない */
  if (L.dead && L.dead.has(c.id)) return null;
  /* 探し終わるまでのつなぎ */
  const doms = logoDomains(c);
  return doms.length ? ddgIcon(doms[0]) : null;
}

/* 手動で入れた値（設定欄に出す用）。画像ファイルは長いので出さない */
export function manualValue(c) {
  return c.logo && c.logo !== 'none' ? c.logo : '';
}

function mono(c, s) {
  return html`<div class="logo mono" style="width:${s}px;height:${s}px;border-radius:${s / 2}px" data-id="${c.id}" data-sz="${s}"><span style="font-size:${Math.round(s * 0.42)}px">${String(c.name || '').slice(0, 1)}</span></div>`;
}

/* 画像は描くのを止めずに読み解く（async）。sync にすると、切り替えのたびに最大60枚を読み解き終えるまで描けず、iPhone では重い。
   画面外の行は loading="lazy" にして起動直後の同時読み込み・画像展開を抑える。
   代替ドメイン一覧（logoDomains）は失敗したときだけ計算し、毎回の描画で全社分の文字列照合を走らせない */
function imgBox(c, s, u, lazy) {
  return html`<div class="logo${L.ok.has(u) ? ' rdy' : ''}" style="width:${s}px;height:${s}px;border-radius:${s / 2}px" data-id="${c.id}" data-sz="${s}"><img${lazy ? html` loading="lazy"` : ''} decoding="async" referrerpolicy="no-referrer" src="${safeUrl(u)}"></div>`;
}

export function logo(c, size, lazy) {
  const s = size || 28;
  const u = logoUrl(c);
  return u ? imgBox(c, s, u, lazy) : mono(c, s);
}

/* 読み終わったロゴの画像を取っておく数。2区分の一覧枠と詳細の3か所ぶんあれば足り、種類が増えすぎたら古いURLから手放す */
const POOL_PER_URL = 3;
const POOL_MAX_URLS = 240;

/**
 * root の中を render で描き直すとき、読み終わっているロゴの画像は作り直さずに使い回す。
 * 作り直すと、長く開いたあとなどはブラウザが画像を捨てていて読み直しになり、その間は白い丸だけが見える（白飛び）。
 * 記録タブのようにロゴの無い画面を挟んでも使い回せるよう、画面から外れた画像も取っておく
 */
/* root の中で読み込み終わったロゴ画像を控えておく。一覧を退避したあと作り直すときも白飛びさせない */
/* すでに読み込み終わっているのに rdy が付いていないロゴだけ印を付ける（キャッシュ即時ヒット対策） */
export function markReadyLogos(root) {
  if (!root || !root.firstChild) return;
  const imgs = root.querySelectorAll('.logo:not(.rdy) img');
  for (let i = 0; i < imgs.length; i++) {
    const img = imgs[i];
    if (img.complete && img.naturalWidth && img.parentNode && img.parentNode.classList) {
      img.parentNode.classList.add('rdy');
    }
  }
}

export function collectLogos(root) {
  if (!root || !root.firstChild) return;
  const imgs = root.querySelectorAll('.logo img');
  for (let i = 0; i < imgs.length; i++) {
    const img = imgs[i];
    if (!img.complete || !img.naturalWidth) continue;
    if (img.parentNode && img.parentNode.classList) img.parentNode.classList.add('rdy');
    const k = img.getAttribute('src');
    let list = L.pool.get(k);
    if (!list) {
      if (L.pool.size >= POOL_MAX_URLS) {
        const oldest = L.pool.keys().next().value;
        if (oldest !== undefined) L.pool.delete(oldest);
      }
      list = [];
      L.pool.set(k, list);
    }
    if (!list.includes(img)) {
      list.push(img);
      if (list.length > POOL_PER_URL) list.shift();
    }
  }
}

export function keepLogos(root, render) {
  collectLogos(root);
  render();
  if (!root) return;
  root.querySelectorAll('.logo img').forEach((img) => {
    const list = L.pool.get(img.getAttribute('src'));
    const spare = list && list.find((x) => !x.isConnected);
    if (!spare) return;
    const box = img.parentNode;
    img.replaceWith(spare);
    if (box && box.classList) box.classList.add('rdy');
  });
}

/* 画像が読めたら白い下地にする。app/events.js が load を拾って呼ぶ */
export function logoLoaded(img) {
  if (img.src) L.ok.add(img.getAttribute('src'));
  const b = img.parentNode;
  if (b && b.classList) b.classList.add('rdy');
}

/* 読めなかったら、その場で次の候補へ差し替える。同じ URL は繰り返さない */
export function logoFailed(img) {
  const b = img.parentNode;
  if (!b || !b.dataset) return;
  const c = store.company(b.dataset.id) || { id: b.dataset.id, name: '' };
  const s = parseFloat(b.dataset.sz) || 28;
  const toMono = () => replaceHtml(b, mono(c, s));
  /* 手動で指定した画像が壊れているときは、勝手に別の画像にしない。外部サービスが OFF なら、ほかの候補も探さない */
  if (isManual(c) || !externalOn()) return toMono();

  const doms = logoDomains(c);
  const chain = doms.map(ddgIcon).concat(doms.map(gIcon));
  let step = parseInt(b.dataset.step || '0', 10);
  const failed = img.getAttribute('src');
  while (step < chain.length && chain[step] === failed) step++;
  if (step < chain.length) {
    b.dataset.step = String(step + 1);
    b.classList.remove('rdy');
    img.src = chain[step];
    return;
  }
  if (!c.logo && L.dead) L.dead.add(b.dataset.id);
  toMono();
}

/* この会社のロゴを、出ている所ぜんぶで塗り直す */
export function paint(c) {
  const u = logoUrl(c);
  document.querySelectorAll('.logo[data-id]').forEach((b) => {
    if (b.dataset.id !== c.id) return;
    const s = parseFloat(b.dataset.sz) || 28;
    replaceHtml(b, u ? imgBox(c, s, u) : mono(c, s));
  });
}
