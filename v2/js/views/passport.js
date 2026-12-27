/*
 * 記録タブ。数字はすべて Domain.tally で出し、ここでは並べるだけにする。
 */
import { html, setHtml } from '../html.js';
import { ui, TERMS, isTwoCol } from '../state.js';
import * as store from '../store.js';
import { termCompanies } from './list.js';
import { netlog } from '../api.js';
import { isLocal } from '../prefs.js';
import { dueInstant } from '../format.js';

/* ng を持たない記録（前に残した分）は、結果の書き出しで見分ける */
const isNg = (x) => ('ng' in x ? !!x.ng : !/^ok|^控え/.test(x.result));

const rateColor = (pc) => (pc === null ? 'var(--dim)' : pc >= 50 ? 'var(--go)' : 'var(--hot)');

/* 最後に #view へ入れた記録タブの HTML と集計結果。データが変わっていなければ集計をやり直さない */
let lastPassView = null;
let lastPassHtml = '';
let lastStatsKey = '';
let lastStats = null;
/* 集計が変わる次の時刻。締切を過ぎた対応中は結果待ちに数えるので、一番近い締切までしか使い回さない */
let statsUntil = Infinity;
/* 1列幅で画面外のカードを1枚ずつ後ろのフレームへ分けて差し込むタイマー */
let chunkRaf = 0;
let chunkTimer = 0;

function cancelChunks() {
  if (chunkRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(chunkRaf);
  clearTimeout(chunkTimer);
  chunkRaf = 0;
  chunkTimer = 0;
}

export function resetPassportCache() {
  cancelChunks();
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

/* fresh は、ほかの画面から移ってきたとき（一番上から見せるとき）だけ true */
export function renderPassport(fresh) {
  const view = document.getElementById('view');
  if (!view) return;
  const day = Math.floor((Date.now() + 9 * 3600000) / 86400000);
  const statsKey = store.rev() + '|' + ui.term + '|' + day;
  if (statsKey !== lastStatsKey || !lastStats || Date.now() >= statsUntil) {
    const list = termCompanies();
    const now = Date.now();
    lastStatsKey = statsKey;
    lastStats = { t: Domain.tally(list, new Date(now)), sp: Domain.resultSpeed(list) };
    statsUntil = nextDueAt(list, now);
  }
  const { t, sp } = lastStats;
  const intern = Domain.goalOf(ui.term) === 'joined';
  const max = Math.max(1, ...t.stages.map((s) => s.pass + s.fail + s.wait));
  const A = [], B = [];
  /* スマホでは1画面に入る先頭のカードだけを浮かせる（画面外の大きなカードまで動かすと全面の塗り直しが増える）。
     CSS 変数でなく animation-delay を直接書いて、カード内の多数のセルへ Style 計算が広がるのを防ぐ */
  const two = isTwoCol();
  /* 色付きのカードの色は CSS（app.css の --stat）にだけ書く。ガラスの色も同じ値から取るので、ガラスが付く瞬間に色が跳ばない */
  const cardAttr = (visOrd) => {
    const still = !two && visOrd >= 4;
    const delay = still ? '' : 'animation-delay:' + (Math.min(visOrd, 12) * 18) + 'ms';
    return html`${delay ? html` style="${delay}"` : ''}${still ? html` data-still` : ''}`;
  };
  let ord = 0;
  const o1 = ord++;
  const o2 = t.worst ? ord++ : -1;
  const o3 = ord++;
  const o4w = t.waiting.count ? ord++ : -1;
  const o4s = ord++;
  const o5 = ord++;
  const o6 = t.industries.length ? ord++ : -1;
  const o7 = t.industryStages.length ? ord++ : -1;

  const card1 = html`<div class="pcard po1"${cardAttr(o1)}><div class="ttl">${ui.term} パスポート</div><div class="pgrid"><div><b>${t.entered}</b><span>エントリー社数</span></div><div><b>${t.passes}</b><span>通過した選考</span></div></div><div class="pmini"><span>進行中 <b>${t.live}</b></span><span>終了 <b>${t.failed}</b></span><span>見送り <b>${t.skipped}</b></span></div><div class="pfoot">最も進んだ段階 ${t.deepest ? t.deepest.stage + '（進み具合 ' + t.deepest.rate + '％）' : '—'}</div></div>`;
  A.push(card1);

  const card2 = t.worst ? html`<div class="pcard po2"${cardAttr(o2)}><div style="display:flex;align-items:baseline;gap:12px"><div class="num">${t.worst.count}</div><div style="font-size:15px;font-weight:600">社が${t.worst.stage}で終了</div></div><div class="pfoot">終了${t.failed}社のうち${t.worst.share}％がこの段階です。</div></div>` : null;
  if (card2) A.push(card2);

  const card3 = html`<div class="pcard po3 flat"${cardAttr(o3)}><div class="ttl">段階別の通過率</div><div style="margin-top:14px">${t.stages.map((s) => html`<div class="rateRow"><div class="rateHead"><span>${s.stage}</span><span class="rateNum" style="color:${rateColor(s.rate)}">${s.rate === null ? '—' : s.rate + '%'}<i>${s.pass}/${s.pass + s.fail}</i></span></div><div class="bar" style="width:${Math.max(18, (s.pass + s.fail + s.wait) / max * 100)}%">${s.pass > 0 && html`<div style="flex:${s.pass};background:var(--go)"></div>`}${s.fail > 0 && html`<div style="flex:${s.fail};background:var(--fail)"></div>`}${s.wait > 0 && html`<div style="flex:${s.wait};background:var(--line)"></div>`}</div></div>`)}</div><div class="legend"><span><i style="background:var(--go)"></i>通過</span><span><i style="background:var(--fail)"></i>終了</span><span><i style="background:var(--line)"></i>進行中</span></div></div>`;
  B.push(card3);

  const card4w = t.waiting.count ? html`<div class="pcard po4"${cardAttr(o4w)}><div class="ttl">結果待ち</div><div class="pgrid"><div><b>${t.waiting.count}</b><span>社</span></div><div><b>${t.waiting.avg}</b><span>平均経過日数</span></div><div><b>${t.waiting.longest.days}</b><span>最長</span></div></div><div class="pfoot">最も長いのは${t.waiting.longest.name}です。</div></div>` : null;
  if (card4w) B.push(card4w);

  /* 締切（無ければ提出）から結果までの日数。結果の履歴から数える */
  const dayRow = (name, x) => html`<div class="brkRow"><span>${name}<span class="cnt" style="margin-left:6px">${x.n}件</span></span><span style="font-family:var(--disp);font-size:19px;font-weight:600">${x.median}<span style="font-size:11px;color:var(--muted);margin-left:2px">日</span></span></div>`;
  /* 会社ごとは数が多いので、ふだんは閉じておく。裏の取り直しで描き直しても開いたままにする */
  const coWas = view.querySelector('.spdco');
  /* 1件1行で「結果日　段階　結果　日数」。日付が無いと、夏と冬の同じ段階が見分けられない */
  const md = (d) => (d ? Number(d.slice(5, 7)) + '/' + Number(d.slice(8, 10)) : '');
  const OUT = { pass: '通過', fail: '落選', offer: '内定', joined: '参加決定' };
  const coItem = (it) => html`<div class="coIt"><span class="cdt">${md(it.resultAt)}</span><span class="cs">${it.course ? it.course + '・' + it.stage : it.stage}</span><span class="co ${it.outcome}">${OUT[it.outcome] || it.outcome}</span><span class="cn">${it.days == null ? '—' : it.days + '日'}</span></div>`;
  const coRow = (x) => html`<div class="coRow" data-act="open" data-id="${x.id}"><div class="coHd"><span class="coName">${Domain.shortName(x.name)}<span class="cnt" style="margin-left:6px">${x.items.length}件</span></span><span style="font-family:var(--disp);font-size:19px;font-weight:600">${x.median}<span style="font-size:11px;color:var(--muted);margin-left:2px">日</span></span></div>${x.items.map(coItem)}</div>`;
  const coHtml = sp.companies.length ? html`<details class="spdco acc"${coWas && coWas.open ? html` open` : ''}><summary>会社ごと（早い順・${sp.companies.length}社）</summary><div class="coNote">右の数字は、その会社の日数の真ん中の値です。</div><div style="margin-top:6px">${sp.companies.map(coRow)}</div></details>` : '';
  const card4s = html`<div class="pcard po4 flat"${cardAttr(o4s)}><div class="ttl">結果が出るまでの日数</div>${sp.all.n
    ? html`<div class="pgrid" style="margin-top:12px"><div><b>${sp.all.median}</b><span>日（真ん中の値）</span></div><div><b>${sp.all.avg}</b><span>日（平均）</span></div></div><div style="margin-top:12px">${sp.stages.map((x) => dayRow(x.stage, x))}</div>${sp.pass.n && sp.fail.n ? html`<div class="pfoot">通過は${sp.pass.median}日、落選は${sp.fail.median}日（真ん中の値）。</div>` : ''}${sp.industries.length > 1 ? html`<div class="ttl" style="margin-top:16px">業界ごと</div><div style="margin-top:6px">${sp.industries.map((x) => dayRow(x.name, x))}</div>` : ''}${coHtml}`
    : html`<div class="pfoot">まだ記録がありません。結果が出るたびにたまります。</div>`}</div>`;
  B.push(card4s);

  const card6 = t.industries.length ? (() => {
    const indMax = Math.max(1, ...t.industries.map((x) => x.count));
    return html`<div class="pcard po6 flat"${cardAttr(o6)}><div class="ttl">業界別の進み方</div><div style="margin-top:14px">${t.industries.map((x) => html`<div class="rateRow"><div class="rateHead"><span>${x.name}<span class="cnt" style="margin-left:6px">${x.count}社</span></span><span class="rateNum" style="color:${rateColor(x.rate)}">${x.rate === null ? '—' : x.rate + '%'}<i>${x.got}/${x.got + x.fail} 決着</i></span></div><div class="bar" style="width:${Math.max(18, x.count / indMax * 100)}%">${x.got > 0 && html`<div style="flex:${x.got};background:var(--go)"></div>`}${x.live > 0 && html`<div style="flex:${x.live};background:var(--line)"></div>`}${x.fail > 0 && html`<div style="flex:${x.fail};background:var(--fail)"></div>`}</div><div style="font-family:var(--mono);font-size:10px;color:var(--dim);margin-top:5px">平均到達 ${x.reach}％</div></div>`)}</div><div class="legend"><span><i style="background:var(--go)"></i>決定</span><span><i style="background:var(--line)"></i>進行中</span><span><i style="background:var(--fail)"></i>終了</span></div><div style="font-size:10.5px;color:var(--dim);margin-top:8px;line-height:1.6">％は、決着した社のうち内定・参加決定まで行った割合です。平均到達は、選考ルートのどこまで進めたかの平均です。業種は詳細で入れた値を使い、空欄なら社名から推定します。</div></div>`;
  })() : null;
  if (card6) B.push(card6);

  const card7 = t.industryStages.length ? html`<div class="pcard po7 flat"${cardAttr(o7)}><div class="ttl">業界 × 段階の通過率</div><div style="margin-top:12px">${t.industryStages.map((x) => html`<div class="xBlk"><div class="xHd">${x.name}<span class="cnt">${x.count}社</span></div><div class="xGrid">${x.stages.map((s) => html`<div class="xCell"><span>${s.stage}</span><b style="color:${s.rate >= 67 ? 'var(--go)' : s.rate >= 34 ? 'var(--wait)' : 'var(--hot)'}">${s.rate}%</b><i>${s.pass}/${s.pass + s.fail}</i></div>`)}</div></div>`)}</div><div style="font-size:10.5px;color:var(--dim);margin-top:10px;line-height:1.6">通った回数 ÷ 結果が出た回数です。結果待ちは分母に入りません。詳細の業種欄を「NTT系」のようなグループ名で埋めると、その単位でも見られます。</div></div>` : null;
  if (card7) A.push(card7);

  const keys = intern ? ['todo', 'waiting', 'joined'] : ['todo', 'waiting', 'joined', 'offer'];
  const LAB = { todo: '対応中', waiting: '結果待ち', joined: '参加決定', offer: '内定' };
  const COL = { todo: 'var(--blue)', waiting: 'var(--wait)', joined: 'var(--go)', offer: 'var(--go)' };
  const card5 = html`<div class="pcard po5 flat"${cardAttr(o5)}><div class="ttl">進行中の内訳</div><div style="margin-top:10px">${keys.map((k) => html`<div class="brkRow"><span>${LAB[k]}</span><span style="font-family:var(--disp);font-size:21px;font-weight:600;color:${t.breakdown[k] ? COL[k] : 'var(--dim)'}">${t.breakdown[k]}</span></div>`)}</div></div>`;
  A.push(card5);

  /* 通信の記録は、切れたときに画面を撮って見せてもらうためのもの。ふだんは閉じておく */
  const log = netlog().slice().reverse();
  /* 裏の取り直しで描き直しても、開いたままにする */
  const was = view.querySelector('.netlog');
  const logHtml = html`<details class="netlog acc"${was && was.open ? html` open` : ''}><summary>通信の記録（直近${log.length}件）</summary>${log.length ? html`<div class="netrows">${log.map((x) => html`<div class="${isNg(x) ? 'ng' : ''}"><span>${x.t}</span><span>${x.what}${x.bg ? '（裏）' : ''}</span><span>${x.result}</span><span>${x.ms == null ? '' : (x.ms / 1000).toFixed(1) + '秒'}</span></div>`)}</div>` : html`<div class="netrows">まだありません。</div>`}</details>`;

  /* 接続先を変えるのは、本番へ切り替える日くらいなので、目立たない下の方に置く。
     データの置き場所・同期・書き出しなどは「アカウント」にまとめる。GAS の互換モードでは、接続先の隣に別の列で置く */
  const dataBtn = html`<button type="button" data-act="data-open">アカウント</button>`;
  const acts = isLocal()
    ? html`<div class="pacts"><div class="btngroup" role="group" aria-label="記録の操作"><button type="button" data-act="swap-terms">${TERMS[1]}を先に並べる</button><span class="gsep" aria-hidden="true"></span>${dataBtn}</div></div>`
    : html`<div class="pacts"><div class="btngroup" role="group" aria-label="記録の操作"><button type="button" data-act="swap-terms">${TERMS[1]}を先に並べる</button><span class="gsep" aria-hidden="true"></span><button type="button" data-act="setup-open">接続先を変える</button></div></div><div class="pacts"><div class="btngroup" role="group" aria-label="データの操作">${dataBtn}</div></div>`;
  const out = html`<div class="ptitle">${ui.term} 記録</div><div class="pwrap"><div class="pcol">${A}</div><div class="pcol">${B}</div></div>${acts}${logHtml}`;
  if (!(view === lastPassView && out.s === lastPassHtml && view.querySelector('.pwrap'))) {
    cancelChunks();
    /* 1列（スマホ）では先頭2枚（po1・po2）だけ先に描き、入場遅延（36ms〜）のある po3 や画面外のカードは
       続くコマへ1枚ずつ分けて足す。初回に全270要素のレイアウトが1コマへ重なるのを防ぐ。
       見ている途中に中身が変わったときは分けない。いったん短くなると、送っていた位置が上に飛ぶため */
    const canChunk = fresh && !two && (!view.querySelector('.pwrap') || !window.scrollY) && typeof view.animate === 'function' && typeof requestAnimationFrame === 'function' && (card3 || card4w || card4s || card6 || card7);
    if (!canChunk) {
      delete view.dataset.passPending;
      setHtml(view, out);
      lastPassView = view;
      lastPassHtml = out.s;
      balance(view);
      return;
    }
    view.dataset.passPending = '1';
    const headA = [card1];
    if (card2) headA.push(card2);
    setHtml(view, html`<div class="ptitle">${ui.term} 記録</div><div class="pwrap"><div class="pcol">${headA}</div><div class="pcol"></div></div>`);
    lastPassView = view;
    lastPassHtml = '';
    const cols = view.querySelectorAll('.pwrap > .pcol');
    const colA = cols[0], colB = cols[1];
    const queue = [];
    if (card3 && colB) queue.push([colB, card3]);
    if (card4w && colB) queue.push([colB, card4w]);
    if (card4s && colB) queue.push([colB, card4s]);
    if (colA) queue.push([colA, card5]);
    if (card6 && colB) queue.push([colB, card6]);
    if (card7 && colA) queue.push([colA, card7]);
    queue.push([view, html`${acts}${logHtml}`]);
    const fullHtml = out.s;
    const appendSafe = (parent, h) => {
      const box = view.ownerDocument.createElement('div');
      setHtml(box, h);
      while (box.firstChild) parent.appendChild(box.firstChild);
    };
    const pump = () => {
      chunkTimer = 0;
      if (!view.isConnected || view.classList.contains('view-stash')) {
        /* 途中で別の画面へ移ったら止め、次に来たときにそろえ直す */
        lastPassHtml = '';
        return;
      }
      const next = queue.shift();
      if (next) appendSafe(next[0], next[1]);
      if (queue.length) {
        chunkRaf = requestAnimationFrame(() => { chunkRaf = 0; chunkTimer = setTimeout(pump, 0); });
      } else {
        delete view.dataset.passPending;
        lastPassHtml = fullHtml;
      }
    };
    chunkRaf = requestAnimationFrame(() => { chunkRaf = 0; chunkTimer = setTimeout(pump, 0); });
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
