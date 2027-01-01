/*
 * 会社の処理。
 * 状態の変わり方は Domain（shared/domain.js）だけを使い、ここには書かない。
 */
import * as db from './db.js';
import {
  newId, str, has, onlyOf, dropOthers, logoRecord, view, companies, eventsOf, mustFind, checkDuplicate,
  writeCompany, applyLinked, pwRecord, setPw, checkFresh, withEvents
} from './records.js';
import { wantFolder } from './folders.js';

export const companyOps = {
  mutate(args) {
    const c = mustFind(args.id);
    if (!has(args, 'updatedAt')) throw new Error('updatedAt がありません。');
    checkFresh(c, args.updatedAt);
    const op = {};
    const given = args.args && typeof args.args === 'object' ? args.args : {};
    for (const k in given) if (has(given, k)) op[k] = given[k];
    op.type = str(args.op);
    if (op.type === 'rename') checkDuplicate(op.name, c.term, c.id);
    const now = new Date();
    const next = Domain.apply(c, op, now);
    if (!Domain.touchesEvents(op.type)) {
      writeCompany(next, true);
      return { ok: true, company: view(next) };
    }
    applyLinked(Domain.syncLinked(c, next, eventsOf(c.id), newId, op, now));
    writeCompany(next, true);
    return withEvents(next);
  },

  /* ロゴは見た目だけの値なので、updatedAt を進めない（同じ端末の操作とぶつけないため）。
     会社とは別のレコードに書く。会社のレコードに書くと、ほかの端末での選考の変更と LWW で比べられ、どちらかが消える */
  saveLogo(args) {
    const c = view(mustFind(args.id));
    const next = Domain.apply(c, { type: 'setLogo', logo: args.logo, manual: args.manual }, new Date());
    const cur = logoRecord(c.id);
    dropOthers('l', c.id);
    const id = cur ? cur.id : newId();
    db.put('l', id, { id, companyId: c.id, logo: str(next.logo), logoManual: !!next.logoManual }, { quiet: true });
    c.logo = next.logo;
    c.logoManual = next.logoManual;
    return { ok: true, company: c };
  },

  addCompany(f) {
    f = f || {};
    const c = Domain.create(newId(), f);
    checkDuplicate(c.name, c.term, null);
    /* 同じ会社の別コースが書類フォルダを持っていれば、それを指す。無ければ、あとで作る */
    const fo = Domain.folderFor(companies(), c);
    c.folderUrl = fo.url || '';
    if (!fo.url) wantFolder(c.id);
    const now = new Date();
    const none = Object.assign({}, c, { dueAt: '', dueHasTime: false });
    applyLinked(Domain.syncLinked(none, c, [], newId, null, now));
    writeCompany(c, true);
    if (str(f.pw)) setPw(c.id, f.pw);
    return withEvents(c);
  },

  carryOver(args) {
    /* 引き継ぐ先にもロゴを写すので、重ねた形から作る */
    const src = view(mustFind(args.id));
    const c = Domain.carryOver(src, newId(), args.term);
    checkDuplicate(c.name, c.term, null);
    writeCompany(c, true);
    const pw = pwRecord(src.id);
    if (pw) setPw(c.id, pw.pw);
    return withEvents(c);
  },

  splitCompany(args) {
    const src = view(mustFind(args.id));
    const c = Domain.split(src, newId(), args.name);
    checkDuplicate(c.name, c.term, null);
    writeCompany(c, true);
    const pw = pwRecord(src.id);
    if (pw) setPw(c.id, pw.pw);
    return withEvents(c);
  },

  /* 会社と予定とパスワードとロゴをまとめて消す。どれも中身を捨てて、削除の印だけを同期で伝える */
  deleteCompany(args) {
    const c = mustFind(args.id);
    eventsOf(c.id).forEach((e) => db.remove(e.id, { quiet: true }));
    onlyOf('p', c.id).concat(onlyOf('l', c.id)).forEach((x) => db.remove(x.id, { quiet: true }));
    db.remove(c.id, { quiet: true });
    return { ok: true, id: c.id };
  },

  /* パスワードは押したときに1社分だけ返す。一覧（getData）には載せない */
  getPassword(args) {
    mustFind(args.id);
    const p = pwRecord(str(args.id));
    return { ok: true, pw: p ? str(p.pw) : '' };
  },

  setPassword(args) {
    mustFind(args.id);
    setPw(str(args.id), args.pw);
    return { ok: true };
  }
};
