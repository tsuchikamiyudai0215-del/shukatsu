/*
 * 同期のための、手元のレコードの書き換え。
 * つき合わせの決まりは merge.js、保存は local/db.js。ここは、何をいつ書き換えるかだけを決める。
 */
import * as db from '../local/db.js';
import * as merge from './merge.js';

/* 中身を捨てて、削除の印だけにしたレコード */
const tombstone = (r, t) => ({ id: r.id, kind: r.kind, data: null, updated_at: t, deleted_at: t, sut: r.sut || 0, dirty: true });

/* 時刻を t に直した写し。会社の updatedAt（画面と食い違いの印）も一緒に直す。外側だけ直すと、画面の方が「未来の版」を
   持ち続け、そのあとの変更を古いとみなして出さなくなる */
function restamped(r, t) {
  const next = Object.assign({}, r, { updated_at: t, deleted_at: r.deleted_at ? t : null });
  if (r.kind === 'c' && r.data && !r.deleted_at) next.data = Object.assign({}, r.data, { updatedAt: new Date(t).toISOString() });
  return next;
}

/*
 * 端末の時計が進みすぎていた間に書いた、まだ送っていないレコードの時刻を今に直す。
 * サーバーは未来の時刻を受けないので、直さないと送れないまま残る。自分の未送信の変更なので、直してよい
 */
export function restampFuture(slackMs) {
  const limit = db.now() + slackMs;
  let n = 0;
  db.rewrite((m) => {
    for (const [id, r] of m) {
      if (!r.dirty || Number(r.updated_at) <= limit) continue;
      m.set(id, restamped(r, Math.floor(db.now())));
      n++;
    }
    return n ? m : null;
  });
  return n;
}

/* 送った分の返事を写す */
export function accepted(list) {
  if (!list || !list.length) return;
  db.rewrite((m) => merge.markAccepted(m, list));
}

/* サーバーから来た（復号済みの）レコードを合わせる。手元が変わった id を返す */
export function mergeRemote(recs) {
  let changed = [];
  db.rewrite((m) => {
    const r = merge.mergeAll(m, recs);
    changed = r.changed;
    return changed.length ? r.map : null;
  });
  return changed;
}

/*
 * 全件を取り直したあと、サーバーに無かったものを外す。外した id を返す。
 * 外した会社の予定・パスワード・ロゴも、一緒に片付ける。残すと、画面から見えず消せないパスワードが端末に残る。
 * サーバーにもあるものは、外すだけでは次にまた届くので、削除の印にして伝える
 */
export function dropMissing(seen) {
  let dropped = [];
  db.rewrite((m) => {
    const r = merge.dropMissing(m, seen);
    dropped = r.dropped;
    const gone = new Set(dropped);
    for (const [id, x] of r.map) {
      if (x.deleted_at || !x.data || !gone.has(String(x.data.companyId))) continue;
      if (seen.has(id)) r.map.set(id, tombstone(x, merge.nextStamp(x, db.now())));
      else r.map.delete(id);
      dropped.push(id);
    }
    return dropped.length ? r.map : null;
  });
  return dropped;
}

/*
 * 全件を取り直してもサーバーに無かった、まだ受け付けの返事をもらっていない古い変更の時刻を、今に直す。直した数を返す。
 * 前に送った分が、届いていたのに返事だけ来なかったのかもしれない。そのあとほかの端末で消されていると、
 * 古い時刻のまま送っても、削除の印をまだ持っている端末だけが受け取らず、端末どうしで中身が食い違う。
 * 届いていたかは分からないので、捨てずに、どの端末にも新しい変更として届くようにする
 */
export function restampLate(seen) {
  let n = 0;
  db.rewrite((m) => {
    const now = Math.floor(db.now());
    for (const [id, r] of m) {
      if (!r.dirty || r.deleted_at || seen.has(id) || now - Number(r.updated_at) <= merge.TOMBSTONE_KEEP_MS) continue;
      m.set(id, restamped(r, now));
      n++;
    }
    return n ? m : null;
  });
  return n;
}

/* 送り終えた古い削除の印を片付ける */
export function prune() {
  db.rewrite((m) => {
    const next = merge.pruneTombstones(m, db.now());
    return next.size !== m.size ? next : null;
  });
}

/*
 * 親の会社が消えたのに残った予定・パスワード・ロゴを消す。
 * ある端末で会社を消し、オフラインの別の端末がその会社のパスワードを直すと、レコードごとの LWW では
 * パスワードだけが生き残る。画面からは見えず消せないまま、上限を使い、パスワードも残り続けるため。
 * 親が見当たらないだけのもの（まだ取っていないだけかもしれない）には触らない。
 * あわせて、重なったパスワードとロゴも片付ける。消した数を返す
 */
export function sweepOrphans() {
  let n = 0;
  db.rewrite((m) => {
    for (const [id, r] of m) {
      if (r.deleted_at || (r.kind !== 'e' && r.kind !== 'p' && r.kind !== 'l')) continue;
      const parent = r.data && m.get(String(r.data.companyId));
      if (!parent || !parent.deleted_at) continue;
      m.set(id, tombstone(r, merge.nextStamp(r, Math.max(db.now(), Number(parent.deleted_at)))));
      n++;
    }
    n += dropDuplicates(m);
    return n ? m : null;
  }, true);
  return n;
}

/*
 * 会社1つにつき1件のはずのパスワードとロゴ、名前1つにつき1件のはずの設定が2件以上あれば、新しい方（同じなら id の大きい方）だけ残す。
 * 2台がオフラインでそれぞれ作ると、id の違うものが並ぶため。どの端末でも同じものを残すので、同期で落ち着く
 */
function dropDuplicates(m) {
  const best = new Map();
  const extra = [];
  for (const r of m.values()) {
    if (r.deleted_at || (r.kind !== 'p' && r.kind !== 'l' && r.kind !== 's') || !r.data) continue;
    const k = r.kind + ':' + String(r.kind === 's' ? r.data.name : r.data.companyId);
    const cur = best.get(k);
    if (!cur) { best.set(k, r); continue; }
    const win = r.updated_at > cur.updated_at || (r.updated_at === cur.updated_at && r.id > cur.id);
    extra.push(win ? cur : r);
    if (win) best.set(k, r);
  }
  for (const r of extra) {
    m.set(r.id, tombstone(r, merge.nextStamp(r, db.now())));
  }
  return extra.length;
}

/* 全部を未送信にする（別の端末の同期キーに「統合」でつなぐとき。手元の分も向こうへ送るため） */
export function markAllDirty() {
  db.rewrite((m) => {
    for (const [id, r] of m) m.set(id, Object.assign({}, r, { dirty: true, sut: 0 }));
    return m;
  });
}
