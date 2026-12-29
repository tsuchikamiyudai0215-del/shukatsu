/*
 * 同期のつき合わせ。DOM にも保存領域にも触らず、入力から結果を返すだけ（テストしやすくするため）。
 *
 * レコードは { id, kind, data, updated_at, deleted_at, sut, dirty }。
 *   updated_at … 書いた端末の時刻（ミリ秒）。どちらが新しいかを決める（LWW）
 *   sut        … サーバーが受け付けた時刻（server_updated_at）。差分を取るときの目印にだけ使う
 *   dirty      … まだサーバーへ送れていない（未送信キュー）
 * 2つを分けるのは、オフラインで書いた古い updated_at の変更が遅れて届いても、
 * サーバーが新しい sut を付けるので、ほかの端末が「もう取った後の時刻」として見落とさないため。
 */

/* 書いた順の比べ方。同じ時刻ならサーバーにある方を正とする（サーバーは新しいときしか受けないので、どの端末も同じ答えになる） */
export function newer(a, b) {
  return Number(a.updated_at) > Number(b.updated_at);
}

/**
 * 手元の1件と、サーバーから来た1件を合わせる。
 * 返すのは、手元に置くべき1件と、手元が変わったか
 */
export function mergeOne(local, remote) {
  const r = Object.assign({}, remote, { dirty: false });
  if (!local) return { rec: r, changed: true };
  if (newer(local, remote)) {
    /* 手元の方が新しい。まだ送っていなければ送る。送ったあとなら、サーバーから古い版が戻ってきただけ */
    return { rec: local, changed: false };
  }
  if (Number(local.updated_at) === Number(remote.updated_at) && !local.dirty) {
    /* 同じ版。サーバーの受付時刻だけを写す */
    return { rec: Object.assign({}, local, { sut: remote.sut || local.sut }), changed: false };
  }
  return { rec: r, changed: true };
}

/**
 * サーバーから来た何件かを手元に合わせる。map は id → レコード（書き換えずに新しい Map を返す）
 */
export function mergeAll(map, remotes) {
  const out = new Map(map);
  const changed = [];
  for (const rm of remotes || []) {
    if (!rm || !rm.id) continue;
    const { rec, changed: ch } = mergeOne(out.get(rm.id), rm);
    out.set(rm.id, rec);
    if (ch) changed.push(rm.id);
  }
  return { map: out, changed };
}

/**
 * 全件を取り直したあと（初めての同期や、サーバーで古い削除の印を片付けたあと）。
 * 前にサーバーにあった（sut がある）のに無くなったものは、ほかの端末で消されて印も片付いたものなので、手元からも外す。
 * 送っていない変更があっても外す。消したのとどちらが後かはもう分からず、送ると、消したものが戻ってしまうため。
 * 一度も受け付けられていないもの（この端末で作った分）は、これから送るので残す
 */
export function dropMissing(map, seen) {
  const out = new Map();
  const dropped = [];
  for (const [id, rec] of map) {
    if (seen.has(id) || (rec.dirty && !rec.sut)) out.set(id, rec);
    else dropped.push(id);
  }
  return { map: out, dropped };
}

/**
 * 送った分の返事を写す。送ったあとに手元でまた書き換えていたら（updated_at が違う）、まだ送る必要があるので dirty のまま
 */
export function markAccepted(map, accepted) {
  const out = new Map(map);
  for (const a of accepted || []) {
    const cur = out.get(a.id);
    if (!cur) continue;
    if (Number(cur.updated_at) === Number(a.updated_at)) out.set(a.id, Object.assign({}, cur, { dirty: false, sut: a.server_updated_at }));
  }
  return out;
}

/* 未送信キュー。古い順に送る */
export function outbox(map) {
  /* 削除の印を先に送る。上限に達して新しいレコードが断られ続けていても、消した分は先に届いて場所が空く */
  return Array.from(map.values()).filter((r) => r.dirty)
    .sort((a, b) => (a.deleted_at ? 0 : 1) - (b.deleted_at ? 0 : 1) || a.updated_at - b.updated_at);
}

/* 次に付ける updated_at。サーバーとの時計のずれを足し、同じレコードでは必ず前より大きくする */
export function nextStamp(prev, now) {
  const p = prev ? Number(prev.updated_at) || 0 : 0;
  return Math.max(Math.floor(now), p + 1);
}

/* 削除の印をいつまで手元に残すか。送り終えた印だけを片付ける */
export const TOMBSTONE_KEEP_MS = 30 * 86400000;

export function pruneTombstones(map, now) {
  const out = new Map();
  for (const [id, r] of map) {
    if (r.deleted_at && !r.dirty && now - Number(r.deleted_at) > TOMBSTONE_KEEP_MS) continue;
    out.set(id, r);
  }
  return out;
}
