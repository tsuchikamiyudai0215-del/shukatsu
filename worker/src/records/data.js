/*
 * レコードの処理。D1 への書き込み・取り出し・古い削除の印の片付け。
 */
import { num } from '../limits.js';
import { firstRow } from '../hits/data.js';
import { addUser } from '../users/data.js';

const ROW_COLS = 'id, updated_at, deleted_at, iv, ct, server_updated_at';

function rowOut(r) {
  return { id: r.id, updated_at: Number(r.updated_at), deleted_at: r.deleted_at == null ? null : Number(r.deleted_at),
    iv: r.iv, ct: r.ct, server_updated_at: Number(r.server_updated_at) };
}

/* 古い削除の印を片付ける。片付けた所までを pruned_sut に控え、それより前の目印の端末には全件を取り直させる */
async function pruneTombstones(env, userId, before) {
  const top = await env.DB.prepare(
    'SELECT MAX(server_updated_at) AS m FROM records WHERE user_id = ?1 AND deleted_at IS NOT NULL AND deleted_at < ?2'
  ).bind(userId, before).first();
  if (!top || top.m == null) return 0;
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pruned_sut = MAX(pruned_sut, ?2) WHERE user_id = ?1').bind(userId, Number(top.m)),
    env.DB.prepare('DELETE FROM records WHERE user_id = ?1 AND deleted_at IS NOT NULL AND deleted_at < ?2').bind(userId, before)
  ]);
  return 1;
}

/* 行が上限を超えそうなら、古い削除の印から片付ける（日数に満たなくても） */
async function makeRoom(env, userId, nowMs) {
  const cnt = await env.DB.prepare('SELECT COUNT(*) AS n FROM records WHERE user_id = ?1').bind(userId).first();
  if (Number(cnt.n) < num(env, 'MAX_ROWS')) return;
  const keepDays = num(env, 'TOMBSTONE_DAYS');
  await pruneTombstones(env, userId, nowMs - keepDays * 86400000);
  const again = await env.DB.prepare('SELECT COUNT(*) AS n FROM records WHERE user_id = ?1').bind(userId).first();
  if (Number(again.n) < num(env, 'MAX_ROWS')) return;
  /* まだ多ければ、いちばん古い削除の印の半分を片付ける */
  const mid = await env.DB.prepare(
    'SELECT deleted_at FROM records WHERE user_id = ?1 AND deleted_at IS NOT NULL ORDER BY deleted_at LIMIT 1 OFFSET ?2'
  ).bind(userId, Math.floor(num(env, 'MAX_ROWS') / 4)).first();
  if (mid) await pruneTombstones(env, userId, Number(mid.deleted_at) + 1);
}

/* 受付の値。今までの最大（片付けた分も含む）＋1 と今の時刻の大きい方。
   片付けで最大の行が消えても後ろに戻らないよう、users.pruned_sut も最大に入れる（戻ると、配った目印と同じ値を2度付けてしまう） */
const NEXT_SUT = '(SELECT MAX(MAX(COALESCE((SELECT MAX(server_updated_at) FROM records WHERE user_id = ?1), 0), ' +
  'COALESCE((SELECT pruned_sut FROM users WHERE user_id = ?1), 0)) + 1, ?7))';

/* 1件を書く。新しいときだけ書き（DO UPDATE の WHERE）、生きているレコードを増やすときは同じ文の中で数を確かめる。
   数えるのと書くのを別の文にすると、同じ人の同時の送信で上限をすり抜けられるため。
   「増やすかどうか」も前に読んだ値ではなく、この文の中で決める（消す ／ 今生きている行の書き換え ／ それ以外は数を見る） */
const UPSERT =
  'INSERT INTO records (user_id, id, updated_at, deleted_at, server_updated_at, iv, ct) ' +
  'SELECT ?1, ?2, ?3, ?4, ' + NEXT_SUT + ', ?5, ?6 ' +
  'WHERE CASE WHEN ?4 IS NOT NULL THEN 1 ' +
  'WHEN EXISTS (SELECT 1 FROM records WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL) THEN 1 ' +
  'ELSE (SELECT COUNT(*) FROM records WHERE user_id = ?1 AND deleted_at IS NULL) < ?8 END ' +
  'ON CONFLICT (user_id, id) DO UPDATE SET updated_at = excluded.updated_at, deleted_at = excluded.deleted_at, ' +
  'server_updated_at = excluded.server_updated_at, iv = excluded.iv, ct = excluded.ct ' +
  'WHERE excluded.updated_at > records.updated_at RETURNING server_updated_at';

/**
 * 送られてきた分を書き、目印から先の分を返す。
 * good は形を確かめた分、invalid は形で断った分、pushed は送ってきた物があったか（全部断ったときも、場所は空けておく）
 */
export async function sync(env, userId, { since: asked, full, good, invalid, pushed }, nowMs, known) {
  if (!known) await addUser(env, userId, nowMs);
  if (pushed) await makeRoom(env, userId, nowMs);

  const accepted = [];
  const rejected = [];
  const mine = new Set();
  const max = num(env, 'MAX_RECORDS');
  /* 何件あっても batch で1回にまとめる。Free プランの D1 は1回の呼び出しで 50 回までしか問い合わせられず、
     1件ずつ書くと、件数の多い同期（最初の同期など）が途中で落ちる。batch は1回と数えられ、全体が1つのトランザクションになる */
  const lost = [];
  const limit = num(env, 'PULL_LIMIT');
  const pull = (from) => env.DB.prepare(
    'SELECT ' + ROW_COLS + ' FROM records WHERE user_id = ?1 AND server_updated_at > ?2 ORDER BY server_updated_at LIMIT ?3'
  ).bind(userId, from, limit + 1);
  /* 生きているレコードを新しく増やすときだけ、上限を見る（消す・書き換えるのは上限に関係なく受ける。判定は UPSERT の中） */
  const up = env.DB.prepare(UPSERT);
  /* 書いたあとの分をそのまま取れるよう、取る文も同じ batch の後ろに並べる（D1 との往復が1回で済む）。
     片付けた所（pruned_sut）も同じトランザクションの中で読む。別に読むと、間に入った片付けを知らずに目印を進めさせてしまう */
  const done = await env.DB.batch([
    env.DB.prepare('UPDATE users SET last_seen = ?2 WHERE user_id = ?1 RETURNING pruned_sut').bind(userId, nowMs),
    ...good.map((r) => up.bind(userId, r.id, r.updated_at, r.deleted_at == null ? null : r.deleted_at, r.iv, r.ct, nowMs, max)),
    pull(asked)
  ]);
  const user = firstRow(done[0]);
  const floor = user ? Number(user.pruned_sut) : 0;
  good.forEach((r, i) => {
    const row = firstRow(done[i + 1]);
    if (!row) { lost.push(r); return; }
    accepted.push({ id: r.id, updated_at: r.updated_at, server_updated_at: Number(row.server_updated_at) });
    mine.add(r.id);
  });
  /* 書けなかった分だけ、サーバーにある方を読む。そちらが新しいか同じなら返し、そうでなければ上限で断った */
  if (lost.length) {
    const sel = env.DB.prepare('SELECT ' + ROW_COLS + ' FROM records WHERE user_id = ?1 AND id = ?2');
    const cur = await env.DB.batch(lost.map((r) => sel.bind(userId, r.id)));
    lost.forEach((r, i) => {
      const row = cur[i].results && cur[i].results[0];
      if (row && Number(row.updated_at) >= r.updated_at) rejected.push(rowOut(row));
      else invalid.push({ id: r.id, error: 'limit' });
    });
  }

  /* 目印が、片付けた削除の印より前なら、全部を取り直させる。
     取り直しの途中（full）なら、目印が floor より前なのは当たり前なので戻さない。途中で新しく片付けたときだけ、始めからやり直させる */
  let since = asked;
  let reset = false;
  if (full != null) {
    if (floor > full) { since = 0; reset = true; }
  } else if (since > 0 && since < floor) { since = 0; reset = true; }
  /* 先に取った分は、頼まれた目印からのもの。始めからになったときだけ取り直す */
  const rows = (since === asked ? done[done.length - 1] : await pull(since).all()).results || [];
  const more = rows.length > limit;
  const page = more ? rows.slice(0, limit) : rows;
  let cursor = page.length ? Number(page[page.length - 1].server_updated_at) : since;
  /* 最後まで渡し終えたら、目印を片付けた所まで進める。残っている行は全部渡したので、飛ばすものは無い。
     進めないと、片付けた所より前で止まった端末が、毎回全件を取り直すことになる */
  if (!more) cursor = Math.max(cursor, floor);
  /* この往復で自分が送った分は返さない（もう手元にある）。目印はその分も越えて進める */
  const records = page.filter((r) => !mine.has(r.id)).map(rowOut);
  return { ok: true, now: nowMs, accepted, rejected, invalid, records, cursor, more, reset, floor };
}

/* 全員分の、日数を過ぎた削除の印を片付ける（毎日の片付け）。片付けた人数を返す */
export async function pruneAll(env, now) {
  const before = now - num(env, 'TOMBSTONE_DAYS') * 86400000;
  /* 1人ずつ片付けると、人数が増えたときに1回の呼び出しで打てる回数（Free プランは 50）を超えるので、全員分を1つの batch で */
  const old = 'deleted_at IS NOT NULL AND deleted_at < ?1';
  const res = await env.DB.batch([
    env.DB.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM records WHERE ' + old).bind(before),
    env.DB.prepare('UPDATE users SET pruned_sut = MAX(pruned_sut, (SELECT MAX(server_updated_at) FROM records ' +
      'WHERE records.user_id = users.user_id AND ' + old + ')) ' +
      'WHERE user_id IN (SELECT user_id FROM records WHERE ' + old + ')').bind(before),
    env.DB.prepare('DELETE FROM records WHERE ' + old).bind(before)
  ]);
  return Number(res[0].results[0].n);
}
