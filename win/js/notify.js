/*
 * 締切と予定の通知の係。いつ・何と出すかは plan.js が決め、出すのは窓の側（src/desk/toast.rs）。
 */
import { plan, wait } from './plan.js';
import * as store from './store.js';
import * as localDb from './local/db.js';
import { closeSheet } from './ui/sheet.js';
import { isWide } from './state.js';
import * as sync from './sync/engine.js';

const KEY = 'win_notify';
const MIN = 60000;
/* パソコンが眠っているあいだは時計の待ちも止まるので、長く待たずに見直す */
const LOOK = MIN;
/* 開いたまま置いてあっても、しまってあっても、スマホで変えた分に追いつくため */
const SYNC = MIN;
/* 見回りは、変わったときしかカレンダーを合わせない。日付が変わった分と、前に失敗した分のために、何回かに1回はふつうに同期する */
const FULL = 15;

/* その予定が最後に書き換わった時刻 */
function stamp(c, item) {
  const id = item.key === 'due' ? c.id : item.key.slice(3).split('#')[0];
  const r = localDb.record(id);
  return r ? r.updated_at : 0;
}

let timer = 0, busy = false, synced = 0;
const nap = (ms) => new Promise((r) => { setTimeout(r, ms); });
function read() {
  let old = null;
  try { old = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { /* 壊れていたら、はじめてと同じに扱う */ }
  return plan(store.companies(), store.events(), old, Date.now(), stamp);
}
export async function look() {
  if (busy) return;
  busy = true;
  try { await check(); } finally { busy = false; }
}
async function check() {
  clearTimeout(timer);
  if (store.loaded()) {
    let r = read();
    /* スマホでもう完了にしているかもしれない。出す前に1回だけ聞く（つながらなければ、手元の分で出す） */
    if (r.show.length && sync.enabled() && Date.now() - synced > MIN) {
      synced = Date.now();
      await Promise.race([sync.syncNow('通知の前'), nap(10000)]);
      await nap(300);
      if (!store.loaded()) r.show = []; else r = read();
    }
    /* 出す前に「済んだ」と書く。出した直後に落ちても、次に開いたとき2回目が出ないように */
    localStorage.setItem(KEY, JSON.stringify(r.saved));
    r.show.forEach((x) => __page.notify(x.key, x.id, x.title, x.body));
  }
  const next = wait(store.companies(), store.events(), Date.now());
  timer = setTimeout(look, next < 0 ? LOOK : Math.min(LOOK, next + 20));
}

export function start() {
  let soon = 0;
  /* 続けて変わったときは、落ち着いてから1回だけ見直す */
  store.onChange(() => { clearTimeout(soon); soon = setTimeout(look, 400); });
  look();
  let n = 0;
  setInterval(() => {
    if (!sync.enabled()) return;
    synced = Date.now();
    if (++n % FULL) sync.patrol(); else sync.syncNow('見回り');
  }, SYNC);
}

/* 通知を押したとき。検索の結果を押したのと同じ道で開く */
export async function open(id) {
  if (!store.company(id)) return;
  /* スマホ幅でほかの詳細が開いているときは、閉じ終わるのを待つ。途中で開くと、古い詳細の片付けと一緒に消える */
  const box = document.getElementById('sheet');
  if (!isWide() && box.firstChild) {
    closeSheet();
    for (let i = 0; i < 20 && box.firstChild; i++) await nap(50);
  }
  const close = document.querySelector('[data-act=d-close]');
  if (close) close.click();
  const b = document.createElement('button');
  b.type = 'button';
  b.dataset.act = 'pick';
  b.dataset.id = id;
  b.hidden = true;
  document.body.appendChild(b);
  b.click();
  b.remove();
}
