/*
 * GAS（Apps Script のウェブアプリ）への通信。使うのはカレンダーの登録（js/calendar.js）と、書類フォルダ作り（js/folder.js）。
 * Content-Type を text/plain にすると、事前の確認（preflight）無しで送れる。
 */
import { note } from './api.js';

/* 本番は Apps Script の URL だけ。手元で試すときだけ localhost も通す */
export function validEndpoint(ep) {
  return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(ep) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[\w\/-]*$/.test(ep);
}

/* 応答をこれ以上待たない。GAS は初めの1回が遅いうえ、ロックを最長20秒待つので、混んでいると25秒では足りない */
const TIMEOUT_MS = 40000;
/* やり直すまでの間。スマホはアプリを切り替えた直後など、一瞬つながらないことが多い */
const RETRY_WAIT_MS = 1000;
/* GAS 側の一時的な失敗（混み合い・ロック待ちの時間切れなど）。少し置けば通ることが多い */
const TRANSIENT = /Lock|ロック|timed out|タイムアウト|Service|サービス|混み合|too many|多すぎ/i;

function transient(msg) {
  const e = new Error(msg);
  e.transient = true;
  return e;
}

async function once(to, action, args) {
  /* 控えてある送り先が書き換えられていても、よその URL へ鍵を送らない */
  if (!validEndpoint(to.ep) || !to.key) throw new Error('GAS の URL か鍵が正しくありません。');
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : 0;
  let text;
  try {
    const res = await window.fetch(to.ep, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ key: to.key, action, args }),
      redirect: 'follow',
      signal: ctl ? ctl.signal : undefined
    });
    if (!res.ok) throw transient('GAS との通信に失敗しました（' + res.status + '）。');
    text = await res.text();
  } catch (e) {
    throw e.transient ? e : transient('GAS と通信できませんでした。');
  } finally {
    clearTimeout(timer);
  }
  let j;
  try {
    j = JSON.parse(text);
  } catch (e) {
    /* Apps Script が止まったり混み合ったりすると、HTML のエラーページが返る */
    throw /<html/i.test(text) ? transient('GAS でエラーが起きました。少し待ってから試してください。') : new Error('応答の形が違います。');
  }
  /* "null" や数字だけの応答も読めてしまうので、形を確かめる */
  if (!j || typeof j !== 'object') throw new Error('応答の形が違います。');
  if (j.ok !== false) return j;
  if (j.error === 'unauthorized') {
    const e = new Error('鍵が違います。');
    e.unauthorized = true;
    throw e;
  }
  const msg = String(j.error || 'エラーが起きました。');
  throw TRANSIENT.test(msg) ? transient(msg) : new Error(msg);
}

/**
 * 1つ頼む。to は { ep, key }。通信が切れたときと、GAS の一時的な失敗のときは、少し置いて1回だけやり直す。
 * 失敗したら、画面にそのまま出せる文言の Error を投げる。鍵が違うときは err.unauthorized を付ける
 */
export async function callGas(to, action, args) {
  for (let n = 0; ; n++) {
    const t0 = Date.now();
    try {
      const j = await once(to, action, args);
      /* GAS の中でかかった時間も残す。合計よりずっと短ければ、遅いのは GAS のコードではなく Google の途中 */
      note(action, 'ok' + (typeof j.gasMs === 'number' ? '・GAS ' + (j.gasMs / 1000).toFixed(1) + '秒' : ''), Date.now() - t0);
      return j;
    } catch (e) {
      note(action, e.message, Date.now() - t0, true);
      if (!e.transient || n) throw e;
      await new Promise((r) => setTimeout(r, RETRY_WAIT_MS));
    }
  }
}
