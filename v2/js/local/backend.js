/*
 * 端末内モードの「サーバー」。GAS の api.js と同じ操作名・同じ返事の形で、端末の中だけで処理する。
 * 画面（store.js）から見ると GAS と区別が付かないので、先に画面を変える仕組みや食い違いのかけ直しをそのまま使える。
 * オフラインでも、ここはその場で終わる。クラウドへ送るのは同期（js/sync/engine.js）の仕事。
 *
 * 状態の変わり方は Domain（shared/domain.js）だけを使い、ここには書かない。
 * GAS と違うところ：Google カレンダーへの登録と Drive のフォルダ作りはしない（どちらも GAS の機能）。
 */
import * as db from './db.js';
import { nextStamp } from '../sync/merge.js';

/* ランダムな UUID。サーバーに渡る id から、何も読み取れないようにする */
export function newId() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => ('0' + x.toString(16)).slice(-2)).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}

const str = (v) => (v == null ? '' : String(v));
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/* 保存する会社。カレンダーの対応表は持たない。パスワードは別のレコードなので最初から入っていない */
function pub(c) {
  const o = Object.assign({}, c);
  delete o.pw;
  delete o.cal;
  return o;
}

/*
 * 会社1つにつき1件のはずのレコード（パスワード・ロゴ）を選ぶ。2台がオフラインでそれぞれ作ると、id の違うものが
 * 2件そろうことがある。どの端末でも同じものを選ぶよう、新しい方（同じなら id の大きい方）にする
 */
function onlyOf(kind, companyId) {
  const all = db.list(kind).filter((x) => x.companyId === companyId);
  return all.sort((a, b) => db.record(b.id).updated_at - db.record(a.id).updated_at || (a.id < b.id ? 1 : -1));
}
/* 選ばなかった方は消す（残すと、選んだ方を消したときに古い値が出てくる） */
function dropOthers(kind, companyId) {
  onlyOf(kind, companyId).slice(1).forEach((x) => db.remove(x.id, { quiet: true }));
}

function logoRecord(companyId) {
  return onlyOf('l', companyId)[0] || null;
}

/* 画面へ返す会社。ロゴは別のレコードにあるので重ねる（無ければ会社に入っている値。読み込んだ分など） */
function view(c) {
  const o = pub(c);
  const l = logoRecord(o.id);
  if (l) { o.logo = str(l.logo); o.logoManual = !!l.logoManual; }
  return o;
}

function companies() { return db.list('c'); }
/* 画面と書き出しに出す会社の一覧（ロゴを重ねたもの） */
export function viewCompanies() { return companies().map(view); }
function eventsOf(id) { return db.list('e').filter((e) => e.companyId === id); }

function mustFind(id) {
  const c = db.get(str(id));
  if (!c || c.id !== str(id)) throw new Error('会社が見つかりません。');
  return Object.assign({}, c);
}

function checkDuplicate(name, term, exceptId) {
  if (Domain.duplicateOf(companies(), name, term, exceptId)) throw new Error('その名前はすでに登録されています。');
}

/* 会社を書く。touch なら updatedAt（ほかの端末とのぶつかりを見る印）も進める */
function writeCompany(c, touch) {
  const t = nextStamp(db.record(c.id), db.now());
  if (touch) c.updatedAt = new Date(t).toISOString();
  db.put('c', c.id, pub(c), { at: t, quiet: true });
  return c;
}

function writeEvent(e) { db.put('e', e.id, Object.assign({}, e), { quiet: true }); }

/* 締切とつないだ予定の直し（Domain.syncLinked・linkExisting の結果）を書く */
function applyLinked(plan) {
  plan.write.forEach(writeEvent);
  plan.remove.forEach((id) => db.remove(id, { quiet: true }));
}

function pwRecord(companyId) {
  return onlyOf('p', companyId)[0] || null;
}

function setPw(companyId, pw) {
  const cur = pwRecord(companyId);
  dropOthers('p', companyId);
  if (!str(pw)) { if (cur) db.remove(cur.id, { quiet: true }); return; }
  const id = cur ? cur.id : newId();
  db.put('p', id, { id, companyId, pw: str(pw) }, { quiet: true });
}

function conflict(c) {
  const err = new Error('ほかの端末で先に書き換えられました。最新の内容を読み込みました。');
  err.conflict = true;
  err.company = view(c);
  err.events = eventsOf(c.id);
  return err;
}

function checkFresh(c, updatedAt) {
  if (str(updatedAt) !== str(c.updatedAt)) throw conflict(c);
}
function checkFreshIfGiven(c, args) {
  if (args && has(args, 'updatedAt') && str(args.updatedAt)) checkFresh(c, args.updatedAt);
}

function withEvents(c) { return { ok: true, company: view(c), events: eventsOf(c.id) }; }

const A = {
  getData() {
    return { ok: true, companies: viewCompanies(), events: db.list('e') };
  },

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

  /* ロゴは見た目だけの値なので、updatedAt を進めない（同じ端末の操作とぶつけないため。GAS と同じ）。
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
    /* 同じ会社の別コースが GAS から移した書類フォルダを持っていれば、それを指す。新しく作りはしない */
    const fo = Domain.folderFor(companies(), c);
    c.folderUrl = fo.url || '';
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

/**
 * GAS の route_ と同じく、成功も失敗も { ok, … } の形で返す。書いた分は最後に1回だけ保存する
 * （途中で失敗したら、書きかけを保存しない）
 */
export function route(action, args) {
  if (!has(A, action)) return { ok: false, error: '知らない操作です：' + action };
  db.reset();
  try {
    const out = A[action](args && typeof args === 'object' ? args : {});
    if (action !== 'getData' && action !== 'getPassword') db.commit();
    return out;
  } catch (err) {
    db.reset();
    if (err && err.conflict) return { ok: false, conflict: true, error: err.message, company: err.company, events: err.events };
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}
