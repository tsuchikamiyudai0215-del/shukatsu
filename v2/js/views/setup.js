/*
 * 接続設定（GAS の互換モード）。ウェブアプリの URL と鍵は、この端末にだけ保存する。
 * 端末内保存で使うときは、この画面は出ない。ここから端末内保存へ移ることもできる。
 */
import { html, setHtml } from '../html.js';
import { config, saveConfig, validEndpoint, hasConfig } from '../api.js';
import * as storage from '../storage.js';

/* msg があれば赤枠で出す。つながっている状態から開いたときは「やめる」も出す */
export function renderSetup(msg, canCancel) {
  const app = document.getElementById('app');
  const dock = document.getElementById('tabbar');
  if (dock) dock.style.display = 'none';
  const side = document.getElementById('side');
  if (side) setHtml(side, html``);
  const c = config();
  setHtml(app, html`<div class="setup"><div class="setupBox"><div class="setupMark">就活</div><div class="setupLead">Apps Script のウェブアプリの URL と鍵を入れてください。<br>この端末にだけ保存され、ページのソースには残りません。</div>${msg && html`<div class="setupErr" role="alert">${msg}</div>`}<div class="lab">ウェブアプリの URL</div><input class="f" id="cfgEp" placeholder="https://script.google.com/macros/s/.../exec" value="${c.ep}"><div class="lab">鍵</div><input class="f" id="cfgKey" type="password" autocomplete="off" placeholder="${c.key ? '保存済み（変えるときだけ入力）' : 'スクリプトのプロパティの API_KEY'}" data-enter="setup"><button class="big" style="background:#fff;color:#000" data-act="setup">接続する</button>${canCancel && hasConfig() && html`<button class="big" style="background:rgba(255,255,255,.1);color:var(--text);font-weight:500" data-act="setup-cancel">やめる</button>`}<button class="gh setupLocal" data-act="use-local">GAS を使わずに、この端末だけで使う</button></div></div>`);
}

export function renderConnecting() {
  setHtml(document.getElementById('app'), html`<div class="setup"><div class="setupBox"><div class="setupMark">就活</div><div class="setupLead">接続しています…</div></div></div>`);
}

/**
 * 入力を確かめて保存する。戻り値は { err: だめな理由, changed: 接続先が変わったか }。
 * 接続先（シート）が変わると会社の id も変わるので、id で覚えている端末の保存を捨てる。
 * 一覧の控え・画像ファイルのロゴ・旧版の手動ロゴを写した印・送れていない操作の控え。印を消すので、旧版の手動ロゴは
 * 新しい接続先の id で写し直される。「接続設定をやり直す」のあとでも、前の接続先（prev_ep）と比べて見分ける。
 */
export function readSetup() {
  const ep = (document.getElementById('cfgEp') || { value: '' }).value.trim();
  const key = (document.getElementById('cfgKey') || { value: '' }).value.trim();
  if (!validEndpoint(ep)) return { err: 'URL は https://script.google.com/macros/s/.../exec の形です。' };
  const prev = config().ep || storage.get('prev_ep', '');
  /* 鍵は画面に書き戻していないので、空のままなら保存済みの鍵を使う。接続先を変えたときは入れ直してもらう */
  const saved = config().key;
  if (!key && !(saved && prev === ep)) return { err: '鍵を入れてください。' };
  const changed = !!prev && prev !== ep;
  /* 送れていない操作の控えも捨てる。コピーしたシートは id が同じなので、残すと別のシートへ送ってしまう */
  if (changed) ['cache', 'file_logos', 'legacy_logos_done', 'outbox'].forEach(storage.remove);
  storage.remove('prev_ep');
  saveConfig(ep, key || saved);
  return { err: '', changed };
}
