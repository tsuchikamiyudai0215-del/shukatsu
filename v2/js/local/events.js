/*
 * 端末内保存の、予定の処理。締切とのつながり方は Domain が決め、ここは結果を書くだけにする。
 */
import * as db from './db.js';
import { newId, str, eventsOf, mustFind, writeCompany, writeEvent, checkFreshIfGiven, withEvents } from './records.js';

export const eventOps = {
  addEvent(f) {
    f = f || {};
    let c = mustFind(f.companyId);
    const now = new Date();
    const plan = Domain.linkOnAdd(c, Domain.createEvent(newId(), c.id, f), eventsOf(c.id), { replaceDue: !!f.replaceDue });
    if (plan.due) checkFreshIfGiven(c, f);
    writeEvent(plan.event);
    if (plan.due) {
      c = Domain.apply(c, { type: 'setDue', dueAt: plan.due.dueAt, hasTime: plan.due.hasTime }, now);
      writeCompany(c, true);
    }
    return withEvents(c);
  },

  moveEvent(args) {
    args = args || {};
    const e = db.get(str(args.id));
    if (!e || !e.companyId) throw new Error('予定が見つかりません。');
    let c = mustFind(e.companyId);
    const now = new Date();
    const plan = Domain.moveEvent(c, e, args, eventsOf(c.id));
    if (plan.due) checkFreshIfGiven(c, args);
    writeEvent(plan.event);
    if (plan.due) {
      c = Domain.apply(c, { type: 'setDue', dueAt: plan.due.dueAt, hasTime: plan.due.hasTime }, now);
      writeCompany(c, true);
    }
    return withEvents(c);
  },

  deleteEvent(args) {
    const e = db.get(str(args && args.id));
    if (!e || !e.companyId) throw new Error('予定が見つかりません。');
    let c = mustFind(e.companyId);
    const linked = str(e.link) === 'due' && c.status === 'todo' && str(c.dueAt);
    if (linked) checkFreshIfGiven(c, args);
    db.remove(e.id, { quiet: true });
    if (linked) {
      c = Domain.apply(c, { type: 'setDue', dueAt: '' }, new Date());
      writeCompany(c, true);
    }
    return withEvents(c);
  }
};
