/*
 * 一覧に何をどの順で並べるか。会社と予定を読んで組み分けするだけで、画面には触らない。
 * 状態の判断は Domain.viewStatus に任せる（締切を過ぎた対応中は結果待ちに入る）。
 */
import { ui } from '../../state.js';
import * as store from '../../store.js';
import { dueRem, dueInstant, instant, evActive, evEndAt, byStart } from '../../format.js';

/* レーンの並び。k は絞り込みのキー（端末に保存するので、旧版と同じ名前のまま） */
export const LANES = [
  { k: 'event', lab: '予定', col: 'var(--text)' },
  { k: 'todo', lab: '対応中', col: 'var(--blue)' },
  { k: 'offer', lab: '内定', col: 'var(--go)' },
  { k: 'fixed', lab: '参加決定', col: 'var(--go)' },
  { k: 'wait', lab: '結果待ち', col: 'var(--wait)' },
  { k: 'end', lab: '終了', col: 'var(--dim)' },
  { k: 'skip', lab: '見送り', col: 'var(--dim)' }
];
const LANE_OF = { todo: 'todo', waiting: 'wait', offer: 'offer', joined: 'fixed', failed: 'end', skipped: 'skip' };

export function termCompanies() {
  return store.companies().filter((c) => Domain.termOf(c.term) === ui.term);
}

export function termEvents(list) {
  const ids = new Set((list || termCompanies()).map((c) => c.id));
  return store.events().filter((e) => ids.has(e.companyId)).sort(byStart);
}

const cmpAsc = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const cmpDesc = (a, b) => (b < a ? -1 : b > a ? 1 : 0);

/* 今の区分の会社と予定を、レーンごとに並べる。agenda は見出しに出す候補（早い順） */
export function sortLanes(now) {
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

  return { nowDate, all, mgmt, evs, statusOf, todoRem, groups, agenda };
}

/* 見出しに出ていない締切や予定も、時刻を過ぎればレーンやタイルが変わる。組み直しの要る、一番近い時刻を返す（無ければ空） */
export function nextChange({ all, evs, statusOf }, now) {
  const soon = [];
  all.forEach((c) => { if (c.dueAt && statusOf.get(c.id) === 'todo') soon.push(dueInstant(c)); });
  evs.forEach((ev) => soon.push(instant(ev.startAt), evEndAt(ev)));
  /* 日数は日本時間のカレンダーで数えるので、0時をまたいだら組み直す（明日の「1」を「TODAY」にする） */
  const JST = 9 * 3600000;
  soon.push(Math.floor((now + JST) / 86400000) * 86400000 - JST + 86400000);
  const next = Math.min(...soon.filter((t) => t != null && t > now));
  return Number.isFinite(next) ? String(next) : '';
}

/* 終了・見送りの欄が開いているか。絞り込んでいる間だけ開く。開いたことを覚えると、「すべて」に戻ったときに並ぶ社数が押した回数で変わる */
export const laneOpen = (k) => ui.filt === k || (k === 'end' ? ui.endOpen : ui.skipOpen);
