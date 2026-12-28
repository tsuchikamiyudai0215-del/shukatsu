/*
 * 見出しのカウントダウンを進める。毎秒呼ばれるので、変わった数字だけを書く。
 */
import { html, setHtml } from '../../html.js';
import { instant, rem } from '../../format.js';

let expireTimer = 0;
export function stopCountdown() { clearTimeout(expireTimer); expireTimer = 0; }

/**
 * 見出しのカウントダウンを1秒ごとに進める。
 * 締切を過ぎたら「期限切れ」と出して、少し置いてから一覧ごと組み直す（その会社は結果待ちへ移る）。
 * 開催中の予定は、終わる時刻を過ぎたら組み直す。
 * 見出しに出ていない締切や予定の時刻を過ぎたときも組み直す。
 */
export function tickHero(rerender) {
  const now = Date.now();
  const view = document.getElementById('view');
  /* #heroCd は常に表示中の枠にだけ付くので getElementById で直接引き、毎秒一覧を探し回らない */
  const el = document.getElementById('heroCd');
  if (el && (!view || view.contains(el))) tickCountdown(el, now, rerender);
  /* 見出しが「期限切れ」を見せている間は、そちらの組み直しを待つ。
     入力中などで組み直せなかったときは、できるまで毎秒頼み直す */
  if (el && el._state === 'expired') { if (!expireTimer && rerender) rerender(); return; }
  const next = view ? parseInt(view.dataset.next || '0', 10) : 0;
  if (next && next <= now && rerender) rerender();
}

const pad2 = (v) => (v < 10 ? '0' + v : '' + v);

function tickCountdown(el, now, rerender) {
  /* 締切は切れる時刻（data-ms）まで数える。日付だけの締切は表示の 23:59 ではなく翌日 0:00 に切れる */
  const atAttr = el.dataset.at || '', msAttr = el.dataset.ms || '';
  if (el._atRaw !== atAttr + '|' + msAttr) {
    el._atRaw = atAttr + '|' + msAttr;
    el._atMs = msAttr ? parseInt(msAttr, 10) : instant(atAttr);
  }
  const t = el._atMs;
  const ms = t == null ? 0 : t - now;
  if (t == null || ms <= 0) {
    const until = parseInt(el.dataset.until || '0', 10);
    if (until) {
      if (until > now) {
        if (el._state !== 'live') {
          el._state = 'live';
          el._sec = -1;
          el._u = null;
          setHtml(el, html`<b style="font-size:42px;color:var(--go)">開催中</b>`);
        }
        return;
      }
      el.dataset.until = '';
      if (rerender) rerender();
      return;
    }
    if (el._state !== 'expired') {
      el._state = 'expired';
      el._sec = -1;
      el._u = null;
      setHtml(el, html`<b style="font-size:42px;color:var(--dim)">期限切れ</b>`);
      clearTimeout(expireTimer);
      if (rerender) expireTimer = setTimeout(() => { expireTimer = 0; rerender(); }, 1200);
    }
    return;
  }
  /* 毎秒 DOM 属性（data-*）や同じスタイルを書くとスタイル無効化が走るため、JS 側の控えと比べて変わった数字だけ書く */
  const x = Math.floor(ms / 1000);
  if (el._sec === x && el._u) return;
  el._sec = x;
  /* 赤くするのは、行と同じく日本時間のカレンダーで2日以内 */
  const r2 = rem(atAttr, now, t);
  const col = r2 && r2.days <= 2 ? 'var(--hot)' : 'var(--text)';
  if (el._col !== col) { el._col = col; el.style.color = col; }
  const d = Math.floor(x / 86400);
  const h = Math.floor((x % 86400) / 3600);
  const m = Math.floor((x % 3600) / 60);
  const s = x % 60;
  /* 組み立て直すのは、日の欄が出たり消えたりするときだけ。ふだんは変わった数字だけを書き換える */
  const shape = d > 0 ? 'd' : 'h';
  if (el._state !== shape || !el._u) {
    el._state = shape;
    setHtml(el, html`${d > 0 && html`<b data-u="d">${d}</b><s>d</s>`}<b data-u="h">${pad2(h)}</b><s>h</s><b data-u="m">${pad2(m)}</b><s>m</s><b data-u="s">${pad2(s)}</b><s>s</s>`);
    el._u = {
      d: el.querySelector('b[data-u="d"]'),
      h: el.querySelector('b[data-u="h"]'),
      m: el.querySelector('b[data-u="m"]'),
      s: el.querySelector('b[data-u="s"]'),
      vd: d, vh: h, vm: m, vs: s
    };
    return;
  }
  const u = el._u;
  if (u.d && u.vd !== d) { u.vd = d; u.d.textContent = '' + d; }
  if (u.vh !== h) { u.vh = h; u.h.textContent = pad2(h); }
  if (u.vm !== m) { u.vm = m; u.m.textContent = pad2(m); }
  if (u.vs !== s) { u.vs = s; u.s.textContent = pad2(s); }
}
