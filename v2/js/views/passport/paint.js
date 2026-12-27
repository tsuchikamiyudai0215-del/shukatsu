/*
 * 記録タブを出す。集計を使い回し、カードを数コマに分けて足し、2列のときは高さをそろえる。
 */
import { html, setHtml } from '../../html.js';
import { ui, isTwoCol } from '../../state.js';
import * as store from '../../store.js';
import { dueInstant } from '../../format.js';
import { canStage, appendHtml, createStage } from '../../ui/stage.js';
import { termCompanies } from '../list.js';
import { passportCards, titleHtml, footHtml } from './parts.js';

/* 最後に #view へ入れた記録タブの HTML と集計結果。データが変わっていなければ集計をやり直さない */
let lastPassView = null;
let lastPassHtml = '';
let lastStatsKey = '';
let lastStats = null;
/* 集計が変わる次の時刻。締切を過ぎた対応中は結果待ちに数えるので、一番近い締切までしか使い回さない */
let statsUntil = Infinity;
/* 1列のとき、画面の外のカードを後のコマで足す順番 */
const stage = createStage();

export function resetPassportCache() {
  stage.cancel();
  lastPassView = null;
  lastPassHtml = '';
  lastStatsKey = '';
  lastStats = null;
  statsUntil = Infinity;
}

/** 今の記録タブを、いつまで描き直さずに使えるか（ミリ秒の時刻） */
export function passportUntil() {
  return statsUntil;
}

function nextDueAt(list, now) {
  let next = Infinity;
  list.forEach((c) => {
    if (c.status !== 'todo' || !c.dueAt) return;
    const at = dueInstant(c);
    if (at != null && at > now && at < next) next = at;
  });
  return next;
}

/* 今の区分の集計。データも日付も変わっていなければ、前の分を使う */
function stats() {
  const day = Math.floor((Date.now() + 9 * 3600000) / 86400000);
  const statsKey = store.rev() + '|' + ui.term + '|' + day;
  if (statsKey !== lastStatsKey || !lastStats || Date.now() >= statsUntil) {
    const list = termCompanies();
    const now = Date.now();
    lastStatsKey = statsKey;
    lastStats = { t: Domain.tally(list, new Date(now)), sp: Domain.resultSpeed(list) };
    statsUntil = nextDueAt(list, now);
  }
  return lastStats;
}

/* fresh は、ほかの画面から移ってきたとき（一番上から見せるとき）だけ true */
export function renderPassport(fresh) {
  const view = document.getElementById('view');
  if (!view) return;
  const two = isTwoCol();
  /* 裏の取り直しで描き直しても、開いた欄（会社ごと・通信の記録）は開いたままにする */
  const isOpen = (sel) => { const d = view.querySelector(sel); return !!(d && d.open); };
  const c = passportCards(stats(), two, isOpen('.spdco'));
  const foot = footHtml(isOpen('.netlog'));
  const A = [c.head, c.worst, c.cross, c.live].filter(Boolean);
  const B = [c.rates, c.waiting, c.speed, c.industry].filter(Boolean);
  const out = html`${titleHtml()}<div class="pwrap"><div class="pcol">${A}</div><div class="pcol">${B}</div></div>${foot}`;
  if (!(view === lastPassView && out.s === lastPassHtml && view.querySelector('.pwrap'))) {
    stage.cancel();
    /* 1列（スマホ）では先頭2枚（po1・po2）だけ先に描き、入場遅延（36ms〜）のある po3 や画面外のカードは
       続くコマへ1枚ずつ分けて足す。初回に全270要素のレイアウトが1コマへ重なるのを防ぐ。
       見ている途中に中身が変わったときは分けない。いったん短くなると、送っていた位置が上に飛ぶため */
    const canChunk = fresh && !two && (!view.querySelector('.pwrap') || !window.scrollY) && canStage(view);
    if (!canChunk) {
      delete view.dataset.passPending;
      setHtml(view, out);
      lastPassView = view;
      lastPassHtml = out.s;
      balance(view);
      return;
    }
    view.dataset.passPending = '1';
    setHtml(view, html`${titleHtml()}<div class="pwrap"><div class="pcol">${[c.head, c.worst].filter(Boolean)}</div><div class="pcol"></div></div>`);
    lastPassView = view;
    lastPassHtml = '';
    const cols = view.querySelectorAll('.pwrap > .pcol');
    const colA = cols[0], colB = cols[1];
    const steps = [];
    const later = (parent, h) => { if (parent && h) steps.push(() => appendHtml(parent, h)); };
    later(colB, c.rates);
    later(colB, c.waiting);
    later(colB, c.speed);
    later(colA, c.live);
    later(colB, c.industry);
    later(colA, c.cross);
    later(view, foot);
    stage.run(steps, {
      /* 途中で別の画面へ移ったら止める。lastPassHtml が空のままなので、次に来たときにそろえ直す */
      alive: () => view.isConnected && !view.classList.contains('view-stash'),
      done: () => {
        delete view.dataset.passPending;
        lastPassHtml = out.s;
      }
    });
  }
}

/* 2列のときは、カードを左右交互の順に並べたうえで、左右どちらに置くかを全部試し、
   高いほうの列がいちばん低くなる分け方を選ぶ。1枚ずつ低いほうへ入れるやり方だと、
   最後に大きなカードが来たときに片方だけ長くなる。カードは10枚もないので全部試せる。
   1列（スマホ）のときは列が見えないので触らない */
function balance(view) {
  /* 1列の幅では getComputedStyle を読まずに抜ける（setHtml の直後に読むと強制リフローになるため） */
  if (!isTwoCol()) return;
  const cols = view.querySelectorAll('.pwrap > .pcol');
  const win = view.ownerDocument.defaultView;
  if (cols.length !== 2 || !win || win.getComputedStyle(cols[0]).display === 'contents') return;
  const [a, b] = [...cols].map((c) => [...c.children]);
  const order = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i]) order.push(a[i]);
    if (b[i]) order.push(b[i]);
  }
  const n = order.length;
  if (n < 2 || n > 16) return;
  const gap = parseFloat(win.getComputedStyle(cols[0]).rowGap) || 0;
  const hs = order.map((el) => el.offsetHeight + gap);
  /* 先頭（パスポート）は左に固定する。ビット1が右の列 */
  let best = 0, bestMax = Infinity, bestDiff = Infinity;
  for (let m = 0; m < 1 << n; m += 2) {
    let l = 0, r = 0;
    for (let i = 0; i < n; i++) if (m >> i & 1) r += hs[i]; else l += hs[i];
    const mx = Math.max(l, r), df = Math.abs(l - r);
    if (mx < bestMax - 0.5 || (Math.abs(mx - bestMax) <= 0.5 && df < bestDiff)) { best = m; bestMax = mx; bestDiff = df; }
  }
  order.forEach((el, i) => cols[best >> i & 1].appendChild(el));
}
