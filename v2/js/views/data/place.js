/*
 * 端末の中のデータの書き出しと読み込み（JSON）と、外部サービスの ON / OFF。
 */
import { ask } from '../../ui/dialog.js';
import { toast } from '../../ui/notice.js';
import { parseImport, importInto, exportData } from '../../local/transfer.js';
import { externalOn, setExternal } from '../../prefs.js';
import { lockExternalImages } from '../../logo.js';
import { hooks, checked, dropWaiting } from './common.js';
import { askHow } from './ask.js';
import { update } from './paint.js';

/* ファイルを選んだら読む */
async function importFile(input) {
  const file = input && input.files && input.files[0];
  if (input) input.value = '';
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) { toast('ファイルが大きすぎます（5MBまで）。'); return; }
  let parsed;
  try {
    const text = await file.text();
    parsed = parseImport(JSON.parse(text));
  } catch (e) {
    toast('読み込めませんでした：' + (e instanceof SyntaxError ? 'JSON の形が違います。' : e.message));
    return;
  }
  const how = await askHow('読み込むファイル');
  if (!how) return;
  const res = importInto(parsed, how);
  dropWaiting();
  await hooks.restart();
  toast(res.added + '社を読み込みました。' + (res.dup ? '同じ名前の' + res.dup + '社は足しませんでした。' : ''), true);
}

export const placeActions = {
  'd-export': async () => {
    const withPw = checked('dPwExport');
    if (withPw) {
      const ok = await ask({ title: 'パスワードも書き出しますか？', message: 'ファイルは暗号化されません。パスワードがそのまま入ります。', ok: '書き出す' });
      if (!ok) return;
    }
    const data = exportData(withPw);
    const text = JSON.stringify(data, null, 2);
    const d = new Date();
    const p = (v) => ('0' + v).slice(-2);
    const name = 'shukatsu-backup-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '.json';
    if (typeof Blob !== 'function' || !window.URL || typeof window.URL.createObjectURL !== 'function') { toast('この端末では書き出せませんでした。'); return; }
    const U = window.URL;
    const url = U.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    /* 保存が始まる前に消すと落とせない端末があるので、少し待ってから片付ける */
    setTimeout(() => { if (typeof U.revokeObjectURL === 'function') U.revokeObjectURL(url); }, 1000);
    toast(data.companies.length + '社を書き出しました。', true);
  },

  'd-import': () => {
    const el = document.getElementById('dFile');
    if (el) el.click();
  }
};

async function setExt(on) {
  if (!on) {
    setExternal(false);
    lockExternalImages();
    /* 前に読んだロゴの控えも捨てる（OFF の間に、控えから外の画像を出さないように） */
    try { const sw = navigator.serviceWorker && navigator.serviceWorker.controller; if (sw) sw.postMessage('clearLogoCache'); } catch (e) { /* 何もしない */ }
    toast('これからは外で探しません。頭文字のアイコンを出します。', true);
    return;
  }
  const ok = await ask({ title: 'ロゴと会社名を外で探しますか？', message: 'ロゴを探すときと会社名の候補を出すときに、志望する会社の名前やドメインが Wikidata・Wikipedia・会社のサイトに伝わります。ON にすると読み込み直します。', ok: '使う' });
  /* やめたら、動いたスイッチを戻す */
  if (!ok) { update(); return; }
  setExternal(true);
  hooks.reload();
}

/* change で動くもの */
export const placeChanges = { 'd-file': (el) => importFile(el), 'd-ext': (el) => setExt(el.checked) };
