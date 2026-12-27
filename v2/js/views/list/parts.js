/*
 * 一覧の HTML を組み立てる。帯・見出し・絞り込み・レーンと、行のタイル。画面には触らない。
 */
import { html, join } from '../../html.js';
import { ui } from '../../state.js';
import * as store from '../../store.js';
import { isLocal, syncEnabled } from '../../prefs.js';
import { logo } from '../../logo.js';
import { rem, dueRem, dueInstant, since, fdate, ftime, evActive, evOngoing, evEndAt, evTile, evShort } from '../../format.js';
import { laneOpen } from './lanes.js';

/* 終了・見送りの開け閉めの矢印（Accordion）。開くと下を向く */
const ACC_CH = html`<svg class="acc-ch" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5.5l6.5 6.5L9 18.5"/></svg>`;

/* 切り替えたときに浮き上がらせるタイルの数。スマホの1画面に見えるのはこのくらい */
export const MOVE_ROWS = 10;
/* 画面外にある行の塊ごと描画を省く単位。行単体に content-visibility:auto を付けても箱の角丸（squircle）自体は描かれるため、数行ずつの塊に付ける */
const ROW_CHUNK = 6;
export function chunkRows(items) {
  if (!items.length) return '';
  const out = [];
  for (let i = 0; i < items.length; i += ROW_CHUNK) {
    const part = items.slice(i, i + ROW_CHUNK);
    out.push(html`<div class="rblk" style="contain-intrinsic-size:auto ${part.length * 94}px">${join(part)}</div>`);
  }
  return join(out);
}
function dayCell(n, color, unit) {
  if (n === 'TODAY') return html`<span class="today" style="color:${color}">TODAY</span>`;
  return html`<b style="color:${color}">${n}</b><s>${unit || 'DAYS'}</s>`;
}

function tag(text, color) {
  return html`<span class="tag" style="color:${color}">${text}</span>`;
}

/* 入場の動きの順番。浮き上がるのは画面に見えている最初の数枚だけ（60社分を1枚ずつ動かすと、スマホでは切り替えのたびに重い）。
   描いたあとに全行を探して書き込むと、そのぶん見た目の計算がやり直しになるので、組み立てるときに入れておく。
   CSS 変数ではなく animation-delay を直接書くのは、変数が子要素まで継承して Style の計算が広がるのを防ぐため */
function animAttrs(idx) {
  if (idx == null) return '';
  return idx < MOVE_ROWS ? html` style="animation-delay:${idx * 18}ms"` : html` data-still`;
}

const shortNameCache = new Map();
function shortNameCached(name) {
  const k = String(name == null ? '' : name);
  if (shortNameCache.has(k)) return shortNameCache.get(k);
  const v = Domain.shortName(k);
  if (shortNameCache.size > 512) shortNameCache.clear();
  shortNameCache.set(k, v);
  return v;
}

export function rowHtml(c, evs, now, idx, stHint, remHint) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = now instanceof Date ? now.getTime() : now;
  const st = stHint || Domain.viewStatus(c, nowDate);
  const r = remHint !== undefined ? remHint : dueRem(c, nowMs);
  let left = '', right = '', sub = '';

  if (st === 'waiting') {
    const d = since(Domain.waitingSince(c), nowMs);
    left = html`<b style="font-size:32px;color:${d >= 14 ? 'var(--hot)' : 'var(--wait)'}">${d == null ? '—' : d}</b><s>DAYS 経過</s>`;
    right = c.submittedAt ? fdate(c.submittedAt) + ' 提出' : '';
    if (c.status !== 'waiting') sub = html`<div class="sub" style="color:var(--wait)">締切を過ぎたので結果待ちにしました。</div>`;
  } else if (st === 'joined') {
    /* 詳細の「実施日まで」と同じ予定を出す（つないだ予定 → これからのインターン → これからの予定） */
    const ev = Domain.dayEvent(c, evs, new Date(nowMs));
    const rr = ev ? rem(ev.startAt, nowMs) : null;
    /* 日数の欄は狭いので、2行に折れない短い語にする */
    left = rr ? dayCell(rr.days === 0 ? 'TODAY' : rr.days, 'var(--go)') : tag(ev ? '開催中' : '参加', 'var(--go)');
    right = ev ? evShort(ev) : c.resultAt ? fdate(c.resultAt) + ' 確定' : '';
  } else if (st === 'offer') {
    left = tag('内定', 'var(--go)');
    right = c.resultAt ? fdate(c.resultAt) : '';
  } else if (st === 'failed') {
    left = tag('終了', 'var(--dim)');
    right = c.resultAt ? fdate(c.resultAt) : '';
  } else if (st === 'skipped') {
    left = tag('見送り', 'var(--dim)');
  } else if (r) {
    /* 日数は日本時間のカレンダーで数える（今日なら TODAY）。2日以内は赤く */
    left = dayCell(r.days === 0 ? 'TODAY' : r.days, r.days <= 2 ? 'var(--hot)' : 'var(--text)');
    right = fdate(c.dueAt);
    if (c.dueHasTime) sub = html`<div class="sub">締切 ${ftime(c.dueAt)}</div>`;
  } else {
    left = tag('未定', 'var(--dim)');
  }

  const cls = ['row'];
  if (st === 'joined') cls.push('is-fixed');
  if (st === 'offer') cls.push('is-offer');
  if (st === 'todo' && r && r.days <= 2) cls.push('is-hot');
  if (st === 'failed' || st === 'skipped') cls.push('is-muted');
  /* タイルの中にはボタンを置かない。指には小さく、高さもそろわなくなる。操作は詳細にまとめる。
     中身を .main で包まず .row 自体を横並びにして、行ごとの要素数と入れ子のレイアウトを減らす */
  return html`<div class="${cls.join(' ')}" data-act="open" data-id="${c.id}"${animAttrs(idx)}>${logo(c, 44, idx != null && idx >= MOVE_ROWS)}<div class="body1"><div class="name" title="${c.name}">${shortNameCached(c.name)}</div><div class="meta"><span class="stage">${Domain.position(c)}</span>${c.kind === 'mgmt' && html`<span class="stage mgmt">管理用</span>`}<i>${right}</i></div>${sub}</div><div class="day">${left}</div></div>`;
}

function eventRowHtml(ev, c, now, idx) {
  const r = rem(ev.startAt, now);
  const left = r ? dayCell(r.days === 0 ? 'TODAY' : r.days, r.days <= 2 ? 'var(--hot)' : 'var(--text)')
    : evActive(ev, now) ? tag('開催中', 'var(--go)') : tag('終了', 'var(--dim)');
  return html`<div class="row" data-act="open" data-id="${c.id}"${animAttrs(idx)}>${logo(c, 44, idx != null && idx >= MOVE_ROWS)}<div class="body1"><div class="name" title="${c.name}">${shortNameCached(c.name)}</div><div class="meta"><span class="stage" style="color:var(--text)">${ev.kind}</span><i>${evTile(ev)}</i></div>${ev.place && html`<div class="sub" style="font-family:var(--body)">${ev.place}</div>`}</div><div class="day">${left}</div></div>`;
}

function stripHtml(mgmt, now) {
  if (!mgmt.length) return '';
  return html`<div class="strip">${mgmt.map((c) => {
    const r = dueRem(c, now);
    const lab = r ? (r.days === 0 ? '今日' : r.days + '日後') : c.dueAt ? '期限切れ' : '日程未定';
    return html`<button class="stripitem" data-act="open" data-id="${c.id}"><span class="k">受験予定</span><span class="n">${c.name}</span><span class="d" style="color:${r && r.days <= 2 ? 'var(--hot)' : 'var(--text)'}">${lab}</span>${c.dueAt && html`<span class="w">${fdate(c.dueAt)}${c.dueHasTime ? ' ' + ftime(c.dueAt) : ''}</span>`}</button>`;
  })}</div>`;
}

function heroHtml(hero, now) {
  const c = hero.c;
  const live = hero.kind === 'event' && evOngoing(hero.ev, now);
  const head = hero.kind === 'due' ? '次の締切' : (live ? '開催中の' : '次の') + hero.ev.kind;
  const stage = hero.kind === 'due' ? c.stage : hero.ev.kind;
  const showTime = !(hero.kind === 'due' && !c.dueHasTime) && !(hero.kind === 'event' && hero.ev.allDay);
  /* 開催中の予定は、終わるまで「開催中」と出す */
  const until = hero.kind === 'event' ? evEndAt(hero.ev) : '';
  return html`<div class="hero" data-act="open" data-id="${c.id}"><div class="lab" style="margin:0">${head}</div><div style="display:flex;align-items:center;gap:10px;margin-top:10px">${logo(c, 46)}<h1>${c.name}</h1></div><div style="font-family:var(--mono);font-size:11px;color:var(--muted);margin-top:6px;letter-spacing:.06em">${stage} ${fdate(hero.at)}${showTime ? ' ' + ftime(hero.at) : ''}</div><div class="cd" id="heroCd" data-hero="1" data-at="${hero.at}" data-ms="${hero.kind === 'due' ? dueInstant(c) : ''}" data-until="${until}"></div></div>`;
}

/* 一覧の全部。G は中身のあるレーンだけを、並ぶ順に */
export function listHtml({ nowDate, mgmt, evs, statusOf, todoRem, groups, agenda }, G, now) {
  /* 画面に並ぶ順に番号を振る（レーンは G の順に組み立てるので、そのまま上からの順になる） */
  let ri = 0;
  const rows = (k) => chunkRows(k === 'event'
    ? groups.event.map((a) => eventRowHtml(a.ev, a.c, now, ri++))
    : groups[k].map((c) => rowHtml(c, evs, nowDate, ri++, statusOf.get(c.id), k === 'todo' ? todoRem.get(c.id) : null)));
  const total = groups.event.length + groups.todo.length + groups.offer.length + groups.fixed.length + groups.wait.length;
  const hidden = (k) => ui.filt !== 'all' && ui.filt !== k;

  let top;
  if (agenda[0]) top = heroHtml(agenda[0], now);
  else if (!store.companies().length) {
    /* 端末内保存には接続設定が無い。GAS の互換モードのときだけ、つなぎ先の間違いを疑えるようにする */
    top = html`<div class="emptyNote">まだ会社が登録されていません。<br>下の＋から追加できます。${!isLocal() && html`<button class="gh" style="display:block;margin:14px auto 0" data-act="reset-cfg">接続設定をやり直す</button>`}${isLocal() && !syncEnabled() && html`<button class="gh" style="display:block;margin:14px auto 0" data-act="data-open">ログインしてほかの端末のデータを出す</button>`}</div>`;
  } else top = html`<div style="color:var(--dim);font-size:14px;padding:20px 0">予定も締切もありません。</div>`;

  const lanes = G.map((g) => {
    const h = hidden(g.k);
    if (g.k === 'end' || g.k === 'skip') {
      const open = laneOpen(g.k);
      return html`<section class="lane${h ? ' is-filt-hidden' : ''}" data-lane="${g.k}"${h ? html` aria-hidden="true" inert` : ''}><button class="lab accord-btn" data-act="toggle-lane" data-v="${g.k}" aria-expanded="${open ? 'true' : 'false'}"><span class="acc-t">${g.lab} ${g.n}件</span>${ACC_CH}</button>${open && html`<div class="rows">${rows(g.k)}</div>`}</section>`;
    }
    return html`<section class="lane${h ? ' is-filt-hidden' : ''}" data-lane="${g.k}"${h ? html` aria-hidden="true" inert` : ''}><div class="lab" style="color:${g.col}">${g.lab}<span class="cnt">${g.n}</span></div><div class="rows">${rows(g.k)}</div></section>`;
  });

  return html`${stripHtml(mgmt, now)}${top}<div class="chips"><div class="chiprow"><div class="chiptrack"><button data-act="filt" data-v="all" class="${ui.filt === 'all' ? 'on' : ''}">すべて<b>${total}</b></button>${G.map((g) => html`<button data-act="filt" data-v="${g.k}" class="${ui.filt === g.k ? 'on' : ''}">${g.lab}<b>${g.n}</b></button>`)}</div></div></div><div class="lanes${ui.filt === 'all' ? '' : ' single'}">${lanes}</div>`;
}
