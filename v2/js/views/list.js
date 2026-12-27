/*
 * 一覧画面。上から、管理用の帯、次の締切か予定の見出し、絞り込み、レーン。
 * 状態の判断は Domain.viewStatus に任せる（締切を過ぎた対応中は結果待ちに入る）。
 */
import { html, join, setHtml } from '../html.js';
import { ui, saveUi, reduced } from '../state.js';
import * as store from '../store.js';
import { isLocal } from '../prefs.js';
import { enabled as syncOn } from '../sync/engine.js';
import { logo, keepLogos, collectLogos } from '../logo.js';
import { rem, dueRem, dueInstant, since, fdate, ftime, instant, evActive, evOngoing, evEndAt, evTile, evShort, byStart } from '../format.js';

/* 終了・見送りの開け閉めの矢印（Accordion）。開くと下を向く */
const ACC_CH = html`<svg class="acc-ch" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5.5l6.5 6.5L9 18.5"/></svg>`;

/* レーンの並び。k は絞り込みのキー（端末に保存するので、旧版と同じ名前のまま） */
const LANES = [
  { k: 'event', lab: '予定', col: 'var(--text)' },
  { k: 'todo', lab: '対応中', col: 'var(--blue)' },
  { k: 'offer', lab: '内定', col: 'var(--go)' },
  { k: 'fixed', lab: '参加決定', col: 'var(--go)' },
  { k: 'wait', lab: '結果待ち', col: 'var(--wait)' },
  { k: 'end', lab: '終了', col: 'var(--dim)' },
  { k: 'skip', lab: '見送り', col: 'var(--dim)' }
];
/* 切り替えたときに浮き上がらせるタイルの数。スマホの1画面に見えるのはこのくらい */
const MOVE_ROWS = 10;
/* 画面外にある行の塊ごと描画を省く単位。行単体に content-visibility:auto を付けても箱の角丸（squircle）自体は描かれるため、数行ずつの塊に付ける */
const ROW_CHUNK = 6;
function chunkRows(items) {
  if (!items.length) return '';
  const out = [];
  for (let i = 0; i < items.length; i += ROW_CHUNK) {
    const part = items.slice(i, i + ROW_CHUNK);
    out.push(html`<div class="rblk" style="contain-intrinsic-size:auto ${part.length * 94}px">${join(part)}</div>`);
  }
  return join(out);
}
/* 終了・見送りの欄を閉じる動きの長さ（app.css の accRowsOut と同じ） */
const ACC_OUT_MS = 160;
const LANE_OF = { todo: 'todo', waiting: 'wait', offer: 'offer', joined: 'fixed', failed: 'end', skipped: 'skip' };

export function termCompanies() {
  return store.companies().filter((c) => Domain.termOf(c.term) === ui.term);
}

export function termEvents(list) {
  const ids = new Set((list || termCompanies()).map((c) => c.id));
  return store.events().filter((e) => ids.has(e.companyId)).sort(byStart);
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

const cmpAsc = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const cmpDesc = (a, b) => (b < a ? -1 : b > a ? 1 : 0);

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

/* 一覧枠ごとの描画控え（HTML 文字列・折りたたみレーン・直前の先頭行）を消す */
let expireTimer = 0;
let chipRaf = 0;
let chipTimer = 0;
export function resetListCache(targetView) {
  const clear = (v) => {
    if (!v) return;
    if (v._collapsible && v._collapsible.built) {
      const b = v._collapsible.built;
      if (b.end && !b.end.isConnected) collectLogos(b.end);
      if (b.skip && !b.skip.isConnected) collectLogos(b.skip);
    }
    v._lastHtml = '';
    v._collapsible = null;
    v._animRows = null;
  };
  if (targetView) { clear(targetView); return; }
  clearTimeout(filtTimer);
  clearTimeout(expireTimer);
  clearTimeout(chipTimer);
  if (chipRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(chipRaf);
  filtTimer = expireTimer = chipRaf = chipTimer = 0;
  if (typeof document === 'undefined') return;
  document.querySelectorAll('.view[data-pane^="list:"]').forEach(clear);
  clear(document.getElementById('view'));
}

/* 選択中の絞り込みチップが左端や右端のフェード（28px）で見切れていたら、前方へ滑らかに寄せる。
   1フレーム目の描画（Layout/Paint）が終わった直後に座標を読むため rAF → setTimeout(0) で実行し、
   絞り込み時の強制レイアウトと応答遅延（INP）を増やさない */
function ensureChipVisible(view, smooth) {
  if (!view || typeof requestAnimationFrame !== 'function') return;
  if (chipRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(chipRaf);
  clearTimeout(chipTimer);
  chipTimer = 0;
  chipRaf = requestAnimationFrame(() => {
    chipRaf = 0;
    chipTimer = setTimeout(() => {
      chipTimer = 0;
      const row = view.querySelector('.chiprow');
      if (!row || row.clientWidth <= 0 || row.scrollWidth <= row.clientWidth) return;
      const btn = row.querySelector('button.on');
      if (!btn) return;
      const rr = row.getBoundingClientRect();
      const br = btn.getBoundingClientRect();
      /* 左端の見切れも、右端のフェード幅（28px）＋余裕（8px）も無ければ動かさない */
      if (br.left >= rr.left && br.right <= rr.right - 36) return;
      const maxScroll = row.scrollWidth - row.clientWidth;
      const leftInRow = br.left - rr.left + row.scrollLeft;
      const target = Math.max(0, Math.min(maxScroll, Math.round(leftInRow - 4)));
      if (Math.abs(target - row.scrollLeft) < 1) return;
      if (typeof row.scrollTo === 'function') {
        try { row.scrollTo({ left: target, behavior: smooth ? 'smooth' : 'auto' }); return; } catch (e) { /* 古い環境は直接書く */ }
      }
      row.scrollLeft = target;
    }, 0);
  });
}

export function renderList(onEmptyReset) {
  const view = document.getElementById('view');
  if (!view) return;
  const now = Date.now();
  const nowDate = new Date(now);
  const all = termCompanies();
  const mgmt = [];
  const list = [];
  const byId = new Map();
  const statusOf = new Map();
  for (let i = 0; i < all.length; i++) {
    const c = all[i];
    byId.set(c.id, c);
    statusOf.set(c.id, Domain.viewStatus(c, nowDate));
    if (c.kind === 'mgmt') mgmt.push(c); else list.push(c);
  }
  const evs = termEvents(all);

  const groups = { event: [], todo: [], offer: [], fixed: [], wait: [], end: [], skip: [] };
  list.forEach((c) => groups[LANE_OF[statusOf.get(c.id)]].push(c));
  const agenda = [];
  const todoRem = new Map();
  groups.todo.forEach((c) => {
    const r = dueRem(c, now);
    todoRem.set(c.id, r);
    if (r) agenda.push({ kind: 'due', at: c.dueAt, c });
  });
  evs.forEach((ev) => {
    const c = byId.get(ev.companyId);
    /* カレンダーと同じく、落選・見送りの会社のこれからの予定は出さない */
    if (c && !Domain.isClosed(c) && evActive(ev, now)) {
      agenda.push({ kind: 'event', at: ev.startAt, ev, c });
      groups.event.push({ ev, c });
    }
  });
  agenda.sort((a, b) => instant(a.at) - instant(b.at));
  groups.event.sort((a, b) => byStart(a.ev, b.ev));
  const far = 9e15;
  groups.todo.sort((a, b) => (instant(a.dueAt) || far) - (instant(b.dueAt) || far));
  groups.wait.sort((a, b) => cmpAsc(Domain.waitingSince(a), Domain.waitingSince(b)));
  groups.offer.sort((a, b) => cmpDesc(String(a.resultAt || ''), String(b.resultAt || '')));
  groups.end.sort((a, b) => cmpDesc(String(a.resultAt || ''), String(b.resultAt || '')));

  const G = LANES.map((g) => Object.assign({ n: groups[g.k].length }, g)).filter((g) => g.n > 0);
  /* 保存していた絞り込みの行き先が空なら「すべて」に戻す（真っ白な一覧を出さない） */
  if (ui.filt !== 'all' && !G.some((g) => g.k === ui.filt)) { ui.filt = 'all'; saveUi(); }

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
    top = html`<div class="emptyNote">まだ会社が登録されていません。<br>下の＋から追加できます。${!isLocal() && html`<button class="gh" style="display:block;margin:14px auto 0" data-act="reset-cfg">接続設定をやり直す</button>`}${isLocal() && !syncOn() && html`<button class="gh" style="display:block;margin:14px auto 0" data-act="data-open">ログインしてほかの端末のデータを出す</button>`}</div>`;
  } else top = html`<div style="color:var(--dim);font-size:14px;padding:20px 0">予定も締切もありません。</div>`;

  const lanes = G.map((g) => {
    const h = hidden(g.k);
    if (g.k === 'end' || g.k === 'skip') {
      /* 絞り込んでいる間だけ開く。開いたことを覚えると、「すべて」に戻ったときに並ぶ社数が押した回数で変わる */
      const open = ui.filt === g.k || (g.k === 'end' ? ui.endOpen : ui.skipOpen);
      return html`<section class="lane${h ? ' is-filt-hidden' : ''}" data-lane="${g.k}"${h ? html` aria-hidden="true" inert` : ''}><button class="lab accord-btn" data-act="toggle-lane" data-v="${g.k}" aria-expanded="${open ? 'true' : 'false'}"><span class="acc-t">${g.lab} ${g.n}件</span>${ACC_CH}</button>${open && html`<div class="rows">${rows(g.k)}</div>`}</section>`;
    }
    return html`<section class="lane${h ? ' is-filt-hidden' : ''}" data-lane="${g.k}"${h ? html` aria-hidden="true" inert` : ''}><div class="lab" style="color:${g.col}">${g.lab}<span class="cnt">${g.n}</span></div><div class="rows">${rows(g.k)}</div></section>`;
  });

  const out = html`${stripHtml(mgmt, now)}${top}<div class="chips"><div class="chiprow"><div class="chiptrack"><button data-act="filt" data-v="all" class="${ui.filt === 'all' ? 'on' : ''}">すべて<b>${total}</b></button>${G.map((g) => html`<button data-act="filt" data-v="${g.k}" class="${ui.filt === g.k ? 'on' : ''}">${g.lab}<b>${g.n}</b></button>`)}</div></div></div><div class="lanes${ui.filt === 'all' ? '' : ' single'}">${lanes}</div>`;
  /* 前と同じ HTML なら DOM を作り直さない（引っ張って更新などで変化が無いときの全描き直しを省く） */
  if (!(out.s === view._lastHtml && view.querySelector('.lanes'))) {
    if (view._collapsible && view._collapsible.built) {
      const b = view._collapsible.built;
      if (b.end && !b.end.isConnected) collectLogos(b.end);
      if (b.skip && !b.skip.isConnected) collectLogos(b.skip);
    }
    keepLogos(view, () => setHtml(view, out));
    view._lastHtml = out.s;
    view._animRows = null;
    if (ui.filt !== 'all') ensureChipVisible(view, false);
  }
  /* 終了・見送りの折りたたみ展開で一覧全体を作り直さないよう、その2レーン分の並びと組み立て済み要素だけ枠ごとに控える */
  const built = Object.create(null);
  const openEnd = view.querySelector('.lane[data-lane="end"] > .rows');
  const openSkip = view.querySelector('.lane[data-lane="skip"] > .rows');
  if (openEnd) built.end = openEnd;
  if (openSkip) built.skip = openSkip;
  view._collapsible = {
    end: groups.end,
    skip: groups.skip,
    nowDate,
    built
  };
  /* 見出しに出ていない締切や予定も、時刻を過ぎればレーンやタイルが変わる。一番近い時刻を覚えておき、過ぎたら組み直す */
  const soon = [];
  all.forEach((c) => { if (c.dueAt && statusOf.get(c.id) === 'todo') soon.push(dueInstant(c)); });
  evs.forEach((ev) => soon.push(instant(ev.startAt), evEndAt(ev)));
  /* 日数は日本時間のカレンダーで数えるので、0時をまたいだら組み直す（明日の「1」を「TODAY」にする） */
  const JST = 9 * 3600000;
  soon.push(Math.floor((now + JST) / 86400000) * 86400000 - JST + 86400000);
  const next = Math.min(...soon.filter((t) => t != null && t > now));
  view.dataset.next = Number.isFinite(next) ? String(next) : '';
  tickHero(onEmptyReset);
}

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
  /* 見出しが「期限切れ」を見せている間は、そちらの組み直しを待つ */
  if (el && el._state === 'expired') return;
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

/* 絞り込みの入場の動きを流し直す印。同じクラスを付け直しても動きは最初からにならないので、
   中身が同じ2つの動き（filt-in と filt-in-b）を交互に付ける。付け直しのために見た目の計算を強制しなくて済む */
let filtTimer = 0;
let filtFlip = false;

/* 終了・見送りレーンの開閉だけを差し替える。一度組み立てた .rows 要素は枠が生きる間だけ控えて使い回す */
export function syncCollapsibleLane(k) {
  const view = document.getElementById('view');
  const col = view && view._collapsible;
  if ((k !== 'end' && k !== 'skip') || !col) return false;
  const lane = view.querySelector(`.lane[data-lane="${k}"]`);
  if (!lane) return false;
  const btn = lane.querySelector('.accord-btn');
  const list = col[k];
  const meta = LANES.find((g) => g.k === k);
  if (!btn || !list || !meta) return false;
  const open = ui.filt === k || (k === 'end' ? ui.endOpen : ui.skipOpen);
  /* 見出しの文字と矢印の向きだけを変える（矢印は CSS で回す） */
  const t = btn.querySelector('.acc-t');
  if (t) t.textContent = `${meta.lab} ${list.length}件`; else btn.textContent = `${meta.lab} ${list.length}件`;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  /* 閉じる動きの途中（acc-out）の行は、もう無いものとして扱う。途中で開き直したら、同じ行をそのまま使う */
  const existing = lane.querySelector('.rows:not(.acc-out)');
  if (open && !existing) {
    let wrap = col.built && col.built[k];
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.className = 'rows';
      const st = k === 'end' ? 'failed' : 'skipped';
      const rowsHtml = chunkRows(list.map((c, i) => rowHtml(c, null, col.nowDate, i, st, null)));
      keepLogos(wrap, () => setHtml(wrap, rowsHtml));
      if (col.built) col.built[k] = wrap;
    }
    /* 開いたときだけ、行が上から流れ込む（Accordion）。動きが終わったら印を外して、次に開いたときもまた流す */
    wrap.classList.remove('acc-out');
    wrap.classList.add('acc-in');
    wrap.addEventListener('animationend', () => wrap.classList.remove('acc-in'), { once: true });
    lane.appendChild(wrap);
  } else if (!open && existing) {
    if (col.built) col.built[k] = existing;
    else collectLogos(existing);
    /* 開くときと同じく、上へ引っ込みながら薄くなってから外す。1コマで消すと、下の欄だけが急に飛んで見える */
    const gone = () => existing.remove();
    if (reduced() || !existing.animate) gone();
    else {
      existing.classList.remove('acc-in');
      existing.classList.add('acc-out');
      setTimeout(() => { if (existing.classList.contains('acc-out')) { existing.classList.remove('acc-out'); gone(); } }, ACC_OUT_MS);
    }
  }
  view._lastHtml = '';
  view._animRows = null;
  return true;
}

/* 絞り込みを切り替える。描き直さずに、レーンの表示だけを変える。
   move に false を渡すと、入場の動きもチップの寄せもせず、レーンと行の印だけを今の並びに合わせる */
export function applyFilter(move = true) {
  const view = document.getElementById('view');
  if (!view) return;
  /* クラスだけを直接変えたので、次の renderList で古い HTML 文字列と取り違えないように消しておく */
  view._lastHtml = '';
  const chips = view.querySelectorAll('.chiprow button');
  for (let i = 0; i < chips.length; i++) chips[i].classList.toggle('on', chips[i].dataset.v === ui.filt);
  if (move) ensureChipVisible(view, true);
  const box = view.querySelector('.lanes');
  if (!box) return;
  box.classList.toggle('single', ui.filt !== 'all');
  const prevAnim = view._animRows || Array.from(box.querySelectorAll('.row:not([data-still])'));
  const nextAnim = [];
  const laneEls = box.children;
  for (let i = 0; i < laneEls.length; i++) {
    const l = laneEls[i];
    if (!l.classList || !l.classList.contains('lane')) continue;
    const hide = ui.filt !== 'all' && l.dataset.lane !== ui.filt;
    l.classList.toggle('is-filt-hidden', hide);
    l.inert = hide;
    if (hide) l.setAttribute('aria-hidden', 'true');
    else l.removeAttribute('aria-hidden');
    if (hide || nextAnim.length >= MOVE_ROWS) continue;
    const rowsBox = l.querySelector('.rows');
    if (!rowsBox) continue;
    const rs = rowsBox.children;
    for (let j = 0; j < rs.length && nextAnim.length < MOVE_ROWS; j++) {
      const ch = rs[j];
      if (!ch.classList) continue;
      if (ch.classList.contains('row')) nextAnim.push(ch);
      else if (ch.classList.contains('rblk')) {
        const sub = ch.children;
        for (let k = 0; k < sub.length && nextAnim.length < MOVE_ROWS; k++) {
          if (sub[k].classList && sub[k].classList.contains('row')) nextAnim.push(sub[k]);
        }
      }
    }
  }
  /* 画面に見えている先頭 MOVE_ROWS 行だけを動かす。前回の先頭行から外れた行だけ data-still に戻す */
  const nextSet = new Set(nextAnim);
  for (let i = 0; i < prevAnim.length; i++) {
    const r = prevAnim[i];
    if (!nextSet.has(r)) {
      if (r.style.animationDelay) r.style.animationDelay = '';
      if (!r.hasAttribute('data-still')) r.setAttribute('data-still', '');
    }
  }
  for (let i = 0; i < nextAnim.length; i++) {
    const r = nextAnim[i];
    const delay = (i * 18) + 'ms';
    if (r.style.animationDelay !== delay) r.style.animationDelay = delay;
    if (r.hasAttribute('data-still')) r.removeAttribute('data-still');
  }
  view._animRows = nextAnim;
  if (!move) return;
  clearTimeout(filtTimer);
  filtFlip = !filtFlip;
  box.classList.remove('filt-in', 'filt-in-b');
  box.classList.add(filtFlip ? 'filt-in' : 'filt-in-b');
  /* 動き終わったら外す。付けたままだと、あとで描き直したときにもう一度流れる */
  filtTimer = setTimeout(() => box.classList.remove('filt-in', 'filt-in-b'), 600);
}
