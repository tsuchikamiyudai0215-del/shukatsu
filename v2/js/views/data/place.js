/*
 * データの置き場所の処理。端末内と GAS の切り替え・GAS からの取り込み・JSON の書き出しと読み込み・外部サービスの ON / OFF。
 */
import { ask } from '../../ui/dialog.js';
import { toast, busy } from '../../ui/notice.js';
import { parseImport, importInto, exportData } from '../../local/transfer.js';
import { isLocal, setMode, externalOn, setExternal } from '../../prefs.js';
import { hasGasConfig, callGas } from '../../api.js';
import { copyFileLogosById, lockExternalImages } from '../../logo.js';
import { hooks, checked, dropModeCaches } from './common.js';
import { askHow } from './ask.js';
import { update, closeQr } from './paint.js';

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
  if (!isLocal()) {
    const ok = await ask({ title: '端末内保存に切り替えて読み込みますか？', message: '今は GAS の互換モードです。読み込んだデータは、この端末の中に保存します。', ok: '切り替えて読み込む' });
    if (!ok) return;
  }
  const how = await askHow('読み込むファイル');
  if (!how) return;
  const res = importInto(parsed, how);
  if (!isLocal()) setMode('local');
  dropModeCaches();
  await hooks.restart();
  toast(res.added + '社を読み込みました。' + (res.dup ? '同じ名前の' + res.dup + '社は足しませんでした。' : ''), true);
}

export const placeActions = {
  'd-to-gas': async () => {
    const ok = await ask({ title: 'GAS の互換モードに戻しますか？', message: '端末内のデータはこの端末に残ります。端末内で変えた分は、スプレッドシートには入っていません。', ok: '戻す' });
    if (!ok) return;
    closeQr();
    setMode('gas');
    dropModeCaches();
    await hooks.restart();
  },

  'd-to-local': async () => {
    const withPw = checked('dPwImport');
    if (!hasGasConfig()) { setMode('local'); dropModeCaches(); await hooks.restart(); return; }
    const ok = await ask({ title: '端末内に切り替えますか？', message: 'GAS のデータを取り込んで、この端末に保存します。GAS の接続設定は残すので、あとで戻せます（端末内で変えた分はシートには入りません）。', ok: '取り込んで切り替える' });
    if (!ok) return;
    busy(true);
    let parsed;
    /* パスワードを取れなかった会社。黙って飛ばすと、移したつもりで GAS を片付けたときに無くなる */
    const missed = [];
    try {
      const r = await callGas('getData', {}, { retry: 2, expect: 'companies', hedge: true });
      const passwords = [];
      if (withPw) {
        /* 1社ずつ。パスワードは一覧には載らないので、押したときと同じ口から取る */
        for (const c of r.companies || []) {
          try {
            const p = await callGas('getPassword', { id: c.id }, { retry: 1 });
            if (p && p.pw) passwords.push({ companyId: c.id, pw: p.pw });
          } catch (e) { missed.push(c.name); }
        }
      }
      parsed = parseImport({ companies: r.companies, events: r.events, passwords });
    } catch (e) {
      busy(false);
      toast('GAS から取り込めませんでした：' + e.message);
      return;
    }
    busy(false);
    if (missed.length && !(await ask({ title: 'パスワードを取れなかった会社があります', message: missed.length + '社（' + missed.slice(0, 5).join('、') + (missed.length > 5 ? ' ほか' : '') + '）のパスワードを取れませんでした。このまま切り替えると、その分は端末内に入りません（スプレッドシートには残っています）。', ok: 'このまま切り替える' }))) return;
    const how = await askHow('GAS のデータ');
    if (!how) return;
    const res = importInto(parsed, how);
    copyFileLogosById(parsed.idMap);
    setMode('local');
    dropModeCaches();
    await hooks.restart();
    toast(res.added + '社を取り込みました。' + (res.dup ? '同じ名前の' + res.dup + '社は足しませんでした。' : ''), true);
  },

  'd-ext': async () => {
    if (externalOn()) {
      setExternal(false);
      lockExternalImages();
      /* 前に読んだロゴの控えも捨てる（OFF の間に、控えから外の画像を出さないように） */
      try { const sw = navigator.serviceWorker && navigator.serviceWorker.controller; if (sw) sw.postMessage('clearLogoCache'); } catch (e) { /* 何もしない */ }
      update();
      toast('外部サービスを OFF にしました。', true);
      return;
    }
    const ok = await ask({ title: '外部サービスを使いますか？', message: 'ロゴを探すときと会社名の候補を出すときに、志望する会社の名前やドメインが Wikidata・Wikipedia・会社のサイトに伝わります。ON にすると読み込み直します。', ok: '使う' });
    if (!ok) return;
    setExternal(true);
    hooks.reload();
  },

  'd-export': async () => {
    const withPw = checked('dPwExport');
    if (withPw) {
      const ok = await ask({ title: 'パスワードも書き出しますか？', message: 'ファイルは暗号化されません。パスワードがそのまま入ります。', ok: '書き出す' });
      if (!ok) return;
    }
    const data = isLocal() ? exportData(withPw) : null;
    if (!data) { toast('GAS の互換モードでは、先に端末内に切り替えてから書き出してください。'); return; }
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

/* change で動くもの */
export const placeChanges = { 'd-file': (el) => importFile(el) };
