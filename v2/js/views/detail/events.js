/*
 * 予定の処理。予定の追加・削除と、参加決定の実施日。
 */
import { ui, rememberEventKind } from '../../state.js';
import * as store from '../../store.js';
import { isLocal } from '../../prefs.js';
import { toast } from '../../ui/notice.js';
import { ask } from '../../ui/dialog.js';
import { syncSelects } from '../../ui/select.js';
import { syncDts } from '../../ui/reel.js';
import { dtValue } from '../fields.js';
import { fdate, ftime } from '../../format.js';
import { current, root, field, val, runBusy } from './common.js';
import { KIND_OWN } from './parts.js';
import { renderDetail } from './paint.js';

function toggleAllDay(on) {
  const r = root();
  if (!r) return;
  ['evAt', 'evEnd'].forEach((id) => { const w = r.querySelector('#' + id + 'Wrap'); if (w) w.className = on ? 'dtf no-time' : 'dtf'; });
  const dw = r.querySelector('#evDailyWrap');
  if (dw) dw.style.display = on ? 'none' : 'flex';
  if (on) { const d = r.querySelector('#evDaily'); if (d) d.checked = false; }
  const a = r.querySelector('#evAtLab'), b = r.querySelector('#evEndLab');
  if (a) a.textContent = on ? '開始日' : '開始日時';
  if (b) b.textContent = on ? '終了日（任意）' : '終了日時（任意）';
}

/* 終日は時刻を使わないので、その日の 0:00 にそろえる */
const dayStart = (at) => at && at.slice(0, 10) + 'T00:00';

/* 終わりが始まりより前なら、理由を出して true を返す。終日は同じ日でもよい */
function endsTooEarly(at, end, allDay) {
  const endMs = end ? Domain.parseWall(end) : null, startMs = Domain.parseWall(at);
  if (!end || endMs == null || (allDay ? endMs >= startMs : endMs > startMs)) return false;
  toast(allDay ? '終了日は開始日より後にしてください。' : '終了は開始より後にしてください。');
  return true;
}

async function addEvent() {
  const r = root();
  const all = !!(r.querySelector('#evAll') || {}).checked;
  let at = dtValue('evAt', r);
  let end = dtValue('evEnd', r);
  if (all) { at = dayStart(at); end = dayStart(end); }
  if (!at) { toast(all ? '開始日を入れてください。' : '開始日時を入れてください。'); return; }
  const own = val('evKind') === KIND_OWN;
  const kind = own ? val('evKindOwn') : val('evKind');
  if (!kind) { toast('種別の名前を入れてください。'); return; }
  if (endsTooEarly(at, end, all)) return;
  const id = ui.openId;
  const fields = {
    companyId: id, kind, startAt: at, endAt: all && end === at ? '' : end,
    allDay: all, daily: !all && !!(r.querySelector('#evDaily') || {}).checked, place: val('evPlace')
  };
  let plan;
  try { plan = Domain.linkOnAdd(current(), Domain.createEvent('check', id, fields), store.eventsOf(id), {}); } catch (e) { toast(e.message); return; }
  /* 今の段階の締切がもう別の日時で入っているときは、勝手に上書きせず聞く */
  if (plan.conflict) {
    const c = current();
    /* Esc や外側で閉じただけのときは、足すのをやめる（「予定だけ足す」と同じにしない） */
    const ans = await ask({ message: '今の締切（' + fdate(c.dueAt) + (c.dueHasTime ? ' ' + ftime(c.dueAt) : '') + '）も、この予定の日時に変えますか？\n「予定だけ足す」なら、締切はそのままで予定だけを足します。', ok: '締切も変える', cancel: '予定だけ足す', dismiss: null });
    if (ans === null || ui.openId !== id) return;
    fields.replaceDue = ans;
  }
  const linked = plan.event.link === 'due' || fields.replaceDue;
  /* 参加決定のインターンでつながるのは、締切ではなく実施日 */
  const into = current() && current().status === 'joined' ? '実施日' : '締切';
  const msg = linked ? '予定を追加して、' + into + 'にも入れました。' : fields.daily && fields.endAt ? '連日の予定を追加しました。' : '予定を追加しました。';
  const res = await runBusy('addEvent', fields, msg);
  if (!res) return;
  if (own) rememberEventKind(kind);
  /* 描き直しは書きかけを残すので、追加できた分は先に空にしておく */
  ['evAtD', 'evEndD', 'evPlace', 'evKindOwn'].forEach((id) => { const el = r.querySelector('#' + id); if (el) el.value = ''; });
  ['evAll', 'evDaily'].forEach((id) => { const el = r.querySelector('#' + id); if (el) el.checked = false; });
  /* 種別は最初の候補に戻し、「自分で入力…」の欄を閉じる */
  const kindSel = r.querySelector('#evKind');
  if (kindSel && kindSel.options.length) kindSel.value = kindSel.options[0].value;
  const kindBox = r.querySelector('#evKindOwnWrap');
  if (kindBox) kindBox.style.display = 'none';
  /* 描き直しは変わった所しか書き換えないので、日付のボタンや終日の見た目は、ここで空の欄に合わせる */
  toggleAllDay(false);
  syncDts(r);
  syncSelects(r);
  renderDetail();
}

async function setDay(evId) {
  const ev = store.events().find((e) => e.id === evId);
  const r = root();
  if (!ev || !r) return;
  let at, end;
  try { at = dtValue('dayAt', r); end = dtValue('dayEnd', r); } catch (e) { toast(e.message); return; }
  if (ev.allDay) { at = dayStart(at); end = dayStart(end); }
  if (!at) { toast(ev.allDay ? '開始日を入れてください。' : '開始日時を入れてください。'); return; }
  if (endsTooEarly(at, end, ev.allDay)) return;
  const res = await runBusy('moveEvent', { id: ev.id, startAt: at, endAt: ev.allDay && end === at ? '' : end, allDay: ev.allDay }, '実施日を保存しました。');
  if (res) renderDetail();
}

export const eventActions = {
  'add-event': () => addEvent(),
  'set-day': (el) => setDay(el.dataset.v),
  'delete-event': async (el) => {
    const ev = store.events().find((e) => e.id === el.dataset.v);
    const c = current();
    const linked = ev && ev.link === 'due' && c && c.status === 'todo';
    /* 端末内保存では、カレンダーに予定を入れていない */
    const gone = (linked ? 'つながっている締切も未定になります。' : '') + (isLocal() ? '元には戻せません。' : 'カレンダーからも消えます。');
    if (!(await ask({ title: 'この予定を削除しますか？', message: gone, ok: '削除', tone: 'red' }))) return;
    const r = await runBusy('deleteEvent', { id: el.dataset.v }, '予定を削除しました。');
    if (r) renderDetail();
  }
};

/* change で動くもの */
export const eventChanges = {
  allday: (el) => toggleAllDay(el.checked),
  'evkind-pick': (el) => {
    const box = field('evKindOwnWrap');
    if (!box) return;
    box.style.display = el.value === KIND_OWN ? 'block' : 'none';
    if (el.value === KIND_OWN) { const input = field('evKindOwn'); if (input) input.focus(); }
  }
};
