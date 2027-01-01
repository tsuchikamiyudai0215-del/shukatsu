/*
 * 同期を動かす。送って、差分を取って、手元に合わせる。いつ動かすか（すぐ・少し待って）もここで決める。
 */
import * as db from '../local/db.js';
import * as records from './records.js';
import { note } from '../api.js';
import { S, syncConfig, enabled, keys, meta, setMeta, stopRevoked, tellStatus } from './state.js';
import { post, MAX_ROUNDS } from './net.js';
import { unwrap, nextBatch, READABLE } from './wire.js';

/* 書き換えてから送るまでの間。続けて操作したときに1回にまとめる */
const DEBOUNCE_MS = 1500;
/* 前の同期からこれより空いていたら、送る前に受け取る */
const ASK_FIRST_MS = 10 * 60000;
/* サーバーの上限（worker の MAX_RECORDS と同じ）。知らせの文言にだけ使う */
const LIMIT_TEXT = '500件';

/* 届いた分を開く。読めた分と、読めなかった件数を返す。サーバーにあった id は seen に、読めないままの id は lost に入れる */
async function openAll(encKey, list, seen, lost) {
  const incoming = [];
  let unread = 0;
  for (const w of list) {
    try {
      const r = await unwrap(encKey, w);
      incoming.push(r);
      seen.add(r.id);
      lost.delete(r.id);
    } catch (e) {
      /* 鍵の違うものや書き換えられたものは取り込まない。消しもしない（手元の分を守る） */
      unread++;
      seen.add(String(w && w.id));
      lost.add(String(w && w.id));
    }
  }
  return { incoming, unread };
}

/* サーバーが受け付けなかった分の知らせ。時計のずれは直して送り直すので、知らせない */
function invalidText(invalid) {
  if (invalid.some((x) => x.error === 'limit')) return 'クラウドの上限（1人' + LIMIT_TEXT + '）に達したので、送れていない変更があります。';
  const x = invalid.find((v) => v.error !== 'clock');
  return x ? 'サーバーが受け付けなかった変更があります（' + x.error + '）。' : '';
}

/**
 * 1回の同期。送って、差分を取って、合わせる。ほかの端末の変更を取り込んだら true
 *
 * 目印（cursor）が 0 のときと、サーバーに「取り直して」（reset）と言われたときは、全件を取り直す。
 * 取り直しは何ページにも分かれるので、full（始めたときの floor）を付けて送り、途中で巻き戻されないようにする。
 * 全部のページを取り終えるまでは、「サーバーに無いものを手元から消す」をしない（途中でやると、まだ取っていない分を消す）。
 * 途中で止まったときは目印を 0 のままにして、次の同期で始めから取り直す。
 *
 * 取り直しの間と、前の同期から間が空いたときは、受け取り終えるまで送らない（hold）。サーバーは古い削除の印を片付けるので、
 * 先に送ると、ほかの端末で消した会社への古い変更が「新しい会社」として受け付けられ、消したはずのものが戻ってしまう。
 */
async function syncOnce() {
  /* 待っている間につなぎ先が変わったら、そこで捨てる。続けると、前の先の返事を手元に混ぜ、前の先で受け付けられた分を
     「送った」とみなして新しい先へ送らず、新しい先の目印も前の先の値で上書きしてしまう */
  const epoch = S.epoch;
  const check = () => {
    if (epoch === S.epoch) return;
    const err = new Error('つなぎ先が変わりました。');
    err.stale = true;
    throw err;
  };
  const { token, encKey } = await keys();
  check();
  const t0 = Date.now();
  /* 読めなかった分は、もう届かない。読める種類が増えた版に変わったら、1回だけ全部を取り直す */
  const retry = (meta().unread || []).length > 0 && meta().kinds !== READABLE;
  let cursor = retry ? 0 : Number(meta().cursor) || 0;
  let fullFloor = cursor === 0 ? 0 : null;
  /* 時計を戻したときは、間が空いたかが分からないので、空いたとみなす */
  const gap = t0 - (Number(meta().last) || 0);
  /* 作ったばかりの鍵なら、サーバーは空で、消された会社も無い。先に受け取っても通信が1回増えるだけなので、すぐ送る。
     使うのは1回だけ。返事が来なかったら、届いたかが分からないので、次は受け取ってから送る */
  const fresh = !!S.fresh && S.fresh === syncConfig().key;
  S.fresh = '';
  let hold = !fresh && (fullFloor != null || gap < 0 || gap > ASK_FIRST_MS);
  const seen = new Set();
  /* 読めないレコードは次の同期ではもう届かないので、id を控えておく。あるうちは手元が全部そろっていないと分かるように
     （カレンダーの登録は、手元に無い会社の予定を消すので、そろっていないと送れない） */
  const lost = new Set(fullFloor != null ? [] : meta().unread || []);
  const keep = () => setMeta({ cursor, unread: lost.size ? [...lost] : undefined, kinds: lost.size ? READABLE : undefined });
  const skip = new Set();
  let changed = false, sent = 0, got = 0, bad = 0, warn = '', clockRetried = false;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    /* 最初の往復でサーバーの時刻が分かったら、進みすぎた時計で書いた分を直してから送る */
    if (round > 0) records.restampFuture(60000);
    const push = hold ? [] : await nextBatch(encKey, skip);
    check();
    const skipped = skip.size;
    const body = { since: cursor, push };
    if (fullFloor != null) body.full = fullFloor;
    const sentAt = Date.now();
    let res;
    try { res = await post('/v1/sync', token, body); } catch (e) { check(); throw e; }
    check();
    /* 返事の時刻から、サーバーとの時計のずれを出す（行きと帰りの真ん中で受けたとみなす） */
    const serverNow = Number(res.now) || 0;
    if (serverNow) db.setOffset(Math.round(serverNow - (sentAt + Date.now()) / 2));
    if (res.reset) {
      /* サーバーで古い削除の印を片付けたあとで、この端末の目印はそれより前。全部を取り直す */
      fullFloor = Number(res.floor) || 0;
      hold = true;
      setMeta({ cursor: 0 });
      /* 取り直しの途中でもう一度言われたら、それまでに見た分は数えない。その間に消されて片付けられた分を、
         「サーバーにある」と思って残してしまうため（このあと受け付けられた分と、取り直した分だけで数え直す） */
      seen.clear();
      lost.clear();
    }
    const acc = res.accepted || [];
    records.accepted(acc);
    sent += acc.length;
    /* 受け付けられた分はサーバーにある。返事の records には入らない（自分が送った分は返さない）ので、ここで数える。
       数えないと、全件を取り直す同期で「サーバーに無い」とみなして手元から消してしまう */
    acc.forEach((a) => seen.add(a.id));
    /* サーバーの方が新しかった分は、取り込んで手元を合わせる。読めなかったときも、この同期ではもう送らない */
    (res.rejected || []).forEach((w) => skip.add(String(w && w.id)));
    const { incoming, unread } = await openAll(encKey, (res.records || []).concat(res.rejected || []), seen, lost);
    bad += unread;
    check();
    if (incoming.length) {
      const ch = records.mergeRemote(incoming);
      got += incoming.length;
      if (ch.length) changed = true;
    }
    if (Number.isSafeInteger(res.cursor)) cursor = res.cursor;
    /* 取り直しの途中は目印を残さない（途中で止まったら、次は 0 から） */
    if (fullFloor == null) keep();
    const invalid = res.invalid || [];
    invalid.forEach((x) => skip.add(String(x.id)));
    warn = invalidText(invalid) || warn;
    /* 時計が進みすぎて断られた分は、時刻を直してもう1回だけ送る */
    if (!clockRetried && invalid.some((x) => x.error === 'clock')) {
      clockRetried = true;
      invalid.filter((x) => x.error === 'clock').forEach((x) => skip.delete(String(x.id)));
    }
    if (res.more) continue;
    if (fullFloor != null) {
      /* 全部のページを取り終えた。ここで初めて、サーバーに無い（片付けられた）ものを手元から消す */
      const dropped = records.dropMissing(seen);
      if (dropped.length) changed = true;
      if (!fresh && records.restampLate(seen)) changed = true;
      fullFloor = null;
      keep();
    }
    hold = false;
    if (!db.outbox().some((r) => !skip.has(r.id))) break;
    /* 送っても1件も受け付けられず、断られた分も増えなければ、続けても進まない。
       断られた分が増えたなら、それを外した次の分（上限に関係ない書き換えなど）はまだ送れる */
    if (push.length && !acc.length && skip.size === skipped && !clockRetried) break;
  }
  if (records.sweepOrphans()) changed = true;
  records.prune();
  setMeta({ last: Date.now() });
  if (bad) warn = warn || '読めないデータが ' + bad + ' 件ありました（鍵が違うか、書き換えられています）。取り込まずに残しました。';
  /* 前の同期から何も動いていない */
  const same = !sent && !got && !bad && !changed && warn === S.lastError;
  if (!(S.quiet && same)) note('同期', '送' + sent + '・受' + got + (bad ? '・読めない' + bad : ''), Date.now() - t0, bad > 0 || !!warn);
  return { changed, warn, same };
}

/**
 * 今すぐ同期する。動いている最中なら、終わったあとにもう1回だけ動かす（その間の書き換えを取りこぼさない）
 */
export function syncNow(reason) {
  /* 見回りの最中に頼まれたら、ふつうの同期として終わらせる */
  S.quiet = false;
  return start(reason);
}

/**
 * 短い間隔で見回る。前と何も変わらなければ、記録も知らせもしない。
 * 毎回残すと、直近だけの記録がすぐ流れる。毎回知らせると、つながらない GAS にもカレンダーを送り直し続け、鍵の間違いの上限に届く
 */
export function patrol() {
  if (S.running) return S.running;
  S.quiet = true;
  return start('見回り');
}

function start(reason) {
  clearTimeout(S.timer);
  S.timer = 0;
  if (!enabled()) return Promise.resolve(false);
  if (S.running) { S.again = true; return S.running; }
  const me = S.owner = {};
  S.running = (async () => {
    let changed = false, stopped = false, same = true;
    try {
      let warn = '';
      do {
        S.again = false;
        try {
          const r = await syncOnce();
          if (r.changed) changed = true;
          warn = r.warn;
          same = same && r.same;
        } catch (e) {
          if (!e.stale) throw e;
          /* 起動し直したあとの、前の起動の同期なら何もしない */
          if (S.owner !== me) return false;
          /* つなぎ替えたなら、新しい先で始めからやり直す。やめたなら、そこで終わる */
          S.again = enabled();
          stopped = !S.again;
        }
      } while (S.again);
      /* やめたあとの知らせ（クラウドが消された、など）は、やめた側が決めてある。やめる前の結果で上書きしない */
      if (!stopped) {
        S.lastError = warn;
        S.offline = false;
      }
    } catch (e) {
      const msg = e.message || '同期できませんでした。';
      same = same && msg === S.lastError;
      S.offline = !!e.offline;
      S.lastError = msg;
      if (e.code === 'revoked') { stopRevoked(); changed = true; }
      /* つながらないのはよくあること（圏外など）。記録には残すが赤くしない */
      if (!(S.quiet && same)) note('同期', S.lastError + (reason ? '（' + reason + '）' : ''), null, !e.offline);
    } finally {
      if (S.owner === me) S.running = null;
    }
    if (!(S.quiet && same)) tellStatus();
    if (changed) S.listeners.forEach((fn) => { try { fn(); } catch (x) { /* 何もしない */ } });
    return changed;
  })();
  return S.running;
}

/* 動いている同期が終わるのを待つ（動いていなければすぐ）。続けてもう1回は動かさない */
export function whenIdle() { return S.running || Promise.resolve(false); }

/* 書き換えたあと、少し待ってから送る */
export function schedule(ms) {
  if (!enabled()) return;
  clearTimeout(S.timer);
  S.timer = setTimeout(() => { S.timer = 0; syncNow('変更'); }, ms == null ? DEBOUNCE_MS : ms);
}
