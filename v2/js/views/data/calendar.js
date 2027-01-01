/*
 * 同期とカレンダーを今すぐ合わせる。Google カレンダーへの自動登録を、始める・やめる。
 */
import { ask } from '../../ui/dialog.js';
import { toast, busy } from '../../ui/notice.js';
import * as sync from '../../sync/engine.js';
import { startCalendar, stopCalendar, sendCalendar, calendarStatus } from '../../calendar.js';
import { val } from './common.js';
import { update } from './paint.js';

export const calendarActions = {
  'd-cal-on': async () => {
    const ep = val('dCalEp'), key = val('dCalKey');
    busy(true);
    try {
      /* 先に同期する。手元が古いままだと GAS に断られて、始めても何も登録されないため */
      await sync.syncNow('カレンダー');
      const err = sync.status().error;
      if (err) throw new Error('先に同期できるようにしてください：' + err);
      await startCalendar(ep, key);
    } catch (e) { toast(e.message); return; } finally { busy(false); }
    const s = calendarStatus();
    update();
    if (s.error) toast(s.error); else toast('カレンダーに自動で登録します。', true);
  },

  /* うまくいかなかった理由は、上の1行に赤く出る */
  'd-sync-now': async () => {
    busy(true);
    try {
      await sync.syncNow('手で');
      if (!sync.status().error) await sendCalendar(true);
    } finally { busy(false); }
    update();
    const cal = calendarStatus();
    if (!sync.status().error && !(cal.on && cal.error)) toast(cal.on ? '同期とカレンダーを合わせました。' : '同期しました。', true);
  },

  'd-cal-off': async () => {
    const ok = await ask({ title: '自動登録をやめますか？', message: 'つないであるどの端末からも登録しなくなります。作ってある予定はカレンダーに残ります。', ok: 'やめる', tone: 'red' });
    if (!ok) return;
    stopCalendar();
    update();
  }
};
