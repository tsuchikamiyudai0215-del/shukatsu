/*
 * データの読み書きの窓口。
 * 端末内モード（初めての端末）は js/local/backend.js がその場で答え、GAS の互換モードはウェブアプリへ送る。
 * どちらも同じ操作名・同じ返事の形なので、画面（store.js）は違いを気にしない。
 * ウェブアプリの URL と鍵は、この端末の保存領域にだけ置く（ページのソースには残さない）。
 * Content-Type を text/plain にすると、事前の確認（preflight）無しで送れる。
 */
import * as storage from './storage.js';
import { isLocal } from './prefs.js';
import { route as localRoute } from './local/backend.js';

export function config() {
  return { ep: storage.get('ep', ''), key: storage.get('key', '') };
}

/* 端末内モードは設定が要らない。GAS の互換モードだけ URL と鍵を見る */
export function hasConfig() {
  if (isLocal()) return true;
  return hasGasConfig();
}

export function hasGasConfig() {
  const c = config();
  return !!(c.ep && c.key);
}

export function saveConfig(ep, key) {
  storage.set('ep', ep);
  storage.set('key', key);
}

export function clearConfig() {
  /* やり直したあとに別の URL を入れたかを見分けられるよう、前の接続先だけ控えておく（setup.js） */
  const ep = storage.get('ep', '');
  if (ep) storage.set('prev_ep', ep);
  ['ep', 'key', 'cache', 'ui'].forEach(storage.remove);
}

/* 本番は Apps Script の URL だけ。手元で試すときだけ localhost も通す */
export function validEndpoint(ep) {
  return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(ep) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[\w\/-]*$/.test(ep);
}

/* 応答をこれ以上待たない。GAS は初めの1回が遅いうえ、読むときもロックを最長20秒待つので、混んでいると25秒では足りない */
const TIMEOUT_MS = 40000;

/* 出している最中の通信。スマホではアプリが裏に回ると時計ごと止まり、打ち切りの時計も進まない。
   戻ってきたときに、もう打ち切っているはずの時間がたったものを打ち切る（abortStale） */
const active = new Set();

export function abortStale() {
  const now = Date.now();
  for (const a of active) if (now - a.t0 > TIMEOUT_MS) a.ctl.abort();
}
/* やり直すまでの間。スマホはアプリを切り替えた直後など、一瞬つながらないことが多い */
const RETRY_WAIT_MS = [1000, 3000];
/* GAS 側の一時的な失敗（混み合い・ロック待ちの時間切れなど）。少し置けば通ることが多い */
const TRANSIENT = /Lock|ロック|timed out|タイムアウト|Service|サービス|混み合|too many|多すぎ/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 通信の記録。「たまに切れる」を後から確かめるため、直近の分だけ端末に残す。
   鍵・送った中身・返ってきた中身は残さない（パスワードが混ざりうるので） */
const LOG_MAX = 40;

/* ng はうまくいかなかった記録。記録タブで赤くする。送り直しや起動のお知らせは赤くしない */
export function note(what, result, ms, ng) {
  const d = new Date();
  const p = (v) => ('0' + v).slice(-2);
  const t = (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  const log = storage.getJson('netlog', []);
  log.push({ t, what, result: String(result), ms: ms == null ? null : ms, bg: typeof document !== 'undefined' && document.hidden ? 1 : 0, ng: ng ? 1 : 0 });
  storage.setJson('netlog', log.slice(-LOG_MAX));
}

export function netlog() {
  return storage.getJson('netlog', []);
}

/* タブ切替で記録の変化だけを見るときは、JSON.parse を省いて生の保存文字列をそのまま比べる */
export function netlogRaw() {
  return storage.get('netlog', '');
}

function transient(msg) {
  const e = new Error(msg);
  e.transient = true;
  return e;
}

/* 1回だけ送る。失敗は、やり直してよいもの（transient）と、そうでないものに分けて投げる */
async function once(action, args, opts, cancel) {
  const { ep, key } = config();
  if (!ep || !key) throw new Error('接続設定がありません。');
  /* 保存領域の接続先が書き換えられていても、よその URL へ鍵を送らない */
  if (!validEndpoint(ep)) throw new Error('接続先の URL が正しくありません。接続設定を確かめてください。');
  const ctl = !opts.keepalive && typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : 0;
  /* 並べて出したもう1本が先に返ってきたら、こちらは取り下げる。終わった後に見張りが残らないよう finally で外す */
  const onCancel = ctl && cancel ? () => ctl.abort() : null;
  if (onCancel) cancel.addEventListener('abort', onCancel, { once: true });
  const mine = ctl ? { ctl, t0: Date.now() } : null;
  if (mine) active.add(mine);
  let res, text;
  try {
    res = await window.fetch(ep, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ key, action, args: args || {} }),
      redirect: 'follow',
      keepalive: !!opts.keepalive,
      signal: ctl ? ctl.signal : undefined
    });
    if (!res.ok) throw transient('通信に失敗しました（' + res.status + '）。');
    text = await res.text();
  } catch (e) {
    if (cancel && cancel.aborted) { const c = transient('取り下げ'); c.cancelled = true; throw c; }
    if (e.transient) throw e;
    throw transient('通信できませんでした。');
  } finally {
    clearTimeout(timer);
    if (onCancel) cancel.removeEventListener('abort', onCancel);
    if (mine) active.delete(mine);
  }
  let j;
  try {
    j = JSON.parse(text);
  } catch (e) {
    /* Apps Script が止まったり混み合ったりすると、HTML のエラーページが返る */
    throw /<html/i.test(text) ? transient('GAS でエラーが起きました。少し待ってから試してください。') : new Error('応答の形が違います。');
  }
  return interpret(j, opts);
}

/* 返事の中身を読む。GAS でも端末内でも同じ形（{ ok, error, conflict, company, events }）なので、ここで1つにまとめる */
function interpret(j, opts) {
  /* "null" や数字だけの応答も読めてしまうので、形を確かめる。そのまま進むと、あとで中身を読むところで止まる */
  if (!j || typeof j !== 'object') throw new Error('応答の形が違います。');
  /* 「ok」なのに、あるはずの中身（一覧なら companies、保存なら company）が無いことがある。届いたとはみなさず、やり直す */
  if (j && j.ok !== false && opts.expect && j[opts.expect] == null) throw transient('応答の中身が足りませんでした。');
  if (j && j.ok === false) {
    const msg = j.error === 'unauthorized' ? '鍵が違います。' : String(j.error || 'エラーが起きました。');
    const err = j.error !== 'unauthorized' && !j.conflict && TRANSIENT.test(msg) ? transient(msg) : new Error(msg);
    if (j.error === 'unauthorized') err.unauthorized = true;
    if (j.conflict) { err.conflict = true; err.company = j.company; err.events = j.events; }
    throw err;
  }
  return j;
}

/* 1本送って、結果を記録に残す。もう1本が先に返って取り下げた分は残さない */
async function attempt(action, args, opts, cancel) {
  const t0 = Date.now();
  try {
    const j = await once(action, args, opts, cancel);
    /* GAS の中でかかった時間も残す。合計よりずっと短ければ、遅いのは GAS のコードではなく Google の途中 */
    const gas = typeof j.gasMs === 'number' ? '・GAS ' + (j.gasMs / 1000).toFixed(1) + '秒' : '';
    note(action, (Array.isArray(j.companies) ? 'ok ' + j.companies.length + '社' : 'ok') + gas, Date.now() - t0);
    return j;
  } catch (e) {
    if (!e.cancelled) note(action, e.message, Date.now() - t0, true);
    throw e;
  }
}

/* 返事が来ないまま HEDGE_MS たったら、待っている1本はそのままに、もう1本を並べて出す。先に返ったほうを使う。
   本番の GAS は時々30〜40秒止まるが、すぐ出し直すと数秒で返ることが多いため。読むだけの通信にだけ使う */
let HEDGE_MS = 8000;
/* テストで縮めるため */
export function setHedgeWait(ms) { HEDGE_MS = ms; }

function hedged(action, args, opts) {
  if (!opts.hedge || opts.keepalive || typeof AbortController !== 'function') return attempt(action, args, opts);
  return new Promise((resolve, reject) => {
    const ctls = [];
    let settled = false, live = 0, fired = false;
    const finish = (fn, v) => { settled = true; clearTimeout(timer); fn(v); };
    const go = () => {
      const c = new AbortController();
      ctls.push(c);
      live++;
      attempt(action, args, opts, c.signal).then((j) => {
        if (settled) return;
        ctls.forEach((x) => { if (x !== c) x.abort(); });
        finish(resolve, j);
      }, (e) => {
        live--;
        if (settled || e.cancelled) return;
        /* 並べて出す前に失敗したら、そのまま返す（やり直しは call が受け持つ）。出したあとは両方とも失敗したときだけ */
        if (live === 0 || !fired) { ctls.forEach((x) => x.abort()); finish(reject, e); }
      });
    };
    const timer = setTimeout(() => {
      if (settled) return;
      fired = true;
      note(action, '返事が遅いので、もう1本出した', null);
      go();
    }, HEDGE_MS);
    go();
  });
}

/**
 * 呼び出す。失敗したら、画面にそのまま出せる文言の Error を投げる。
 * ・鍵が違うときは err.unauthorized、ほかの端末とぶつかったときは err.conflict と err.company を付ける
 * ・通信が切れた・GAS が一時的に失敗したときは、opts.retry の回数まで少し置いてやり直す。
 *   やり直したあとの失敗には err.retried を付ける（1回目が実は届いていたかもしれないので）
 * ・keepalive は、画面を閉じる間際に送り切るときに使う。やり直さない
 * ・expect に名前を渡すと、応答にその中身が無いときは一時的な失敗として扱う
 * ・hedge を付けると、返事が遅いときにもう1本並べて出す（読むだけの通信に）
 */
export async function call(action, args, opts = {}) {
  /* 端末内モード：その場で処理する。通信が無いので、やり直しも打ち切りも要らない */
  if (isLocal()) {
    await Promise.resolve();
    return interpret(localRoute(action, args || {}), opts);
  }
  return callGas(action, args, opts);
}

/* GAS へ送る。端末内モードのときも、GAS から取り込むときにだけ使う */
export async function callGas(action, args, opts = {}) {
  const times = opts.keepalive ? 0 : Math.max(0, opts.retry || 0);
  for (let n = 0; ; n++) {
    try {
      return await hedged(action, args, opts);
    } catch (e) {
      if (n > 0) e.retried = true;
      if (!e.transient || n >= times) throw e;
      await sleep(RETRY_WAIT_MS[Math.min(n, RETRY_WAIT_MS.length - 1)]);
    }
  }
}
