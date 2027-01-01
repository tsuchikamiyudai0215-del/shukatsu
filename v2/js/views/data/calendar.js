/*
 * Google カレンダーへの自動登録を、始める・今すぐ合わせる・やめる。
 */
import { ask } from '../../ui/dialog.js';
import { toast, busy } from '../../ui/notice.js';
import * as sync from '../../sync/engine.js';
import { startCalendar, stopCalendar, sendCalendar, calendarStatus } from '../../calendar.js';
import { val } from './common.js';
import { update } from './paint.js';

/* 送る前に同期する。手元が古いままだと GAS に断られて、押しても何も起きないため */
async function fresh() {
  await sync.syncNow('カレンダー');
  const s = sync.status();
  if (s.error) throw new Error('先に同期できるようにしてください：' + s.error);
}

export const calendarActions = {
  'd-cal-on': async () => {
    const ep = val('dCalEp'), key = val('dCalKey');
    busy(true);
    try { await fresh(); await startCalendar(ep, key); } catch (e) { toast(e.message); return; } finally { busy(false); }
    const s = calendarStatus();
    update();
    if (s.error) toast(s.error); else toast('カレンダーに自動で登録します。', true);
  },

  'd-cal-now': async () => {
    busy(true);
    try { await fresh(); await sendCalendar(true); } catch (e) { toast(e.message); return; } finally { busy(false); }
    const s = calendarStatus();
    update();
    if (s.error) toast(s.error); else toast('カレンダーを合わせました。', true);
  },

  'd-cal-off': async () => {
    const ok = await ask({ title: 'この端末からの自動登録をやめますか？', message: '作ってある予定はカレンダーに残ります。ほかの端末で使っていれば、そちらからの登録は続きます。', ok: 'やめる', tone: 'red' });
    if (!ok) return;
    stopCalendar();
    update();
  }
};
