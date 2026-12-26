/*
 * 締切と予定の通知を、いつ・何と出すかの決め方。画面にも時計にも触らず、受け取ったものから答えを返すだけにする（test/notify.test.mjs で確かめる）。
 * どの予定をいつ知らせるかは Domain.desiredCalendar の答えをそのまま使う（完了や見送りにした会社の締切は、そこで外れる）。
 */
const MIN = 60000;

/* 保存してある日時は日本時間の文字。パソコンの地域の設定に関係なく、日本時間として読む */
const jst = 9 * 60 * MIN;

const DAY = '日月火水木金土';

/* 「あさって 12/28(月) 10:00」 */
function when(item, now) {
  const at = Domain.parseWall(item.start), d = new Date(at);
  const left = Math.round((Domain.parseWall(item.start.slice(0, 10)) - Domain.parseWall(Domain.today(now))) / (1440 * MIN));
  const near = ['今日', '明日', 'あさって'][left] || (left > 0 ? 'あと' + left + '日' : '開催中');
  const day = near + ' ' + (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + '(' + DAY[d.getUTCDay()] + ')';
  return item.allDay ? day : day + ' ' + item.start.slice(11, 16);
}

/**
 * 今出すものと、覚えておくこと。
 * saved = { since, items: { 'キー@始まり': [初めて見た時刻, 済んだ分] } }
 * ・時刻を過ぎていて、まだ済んでいないものを出す。パソコンを切っていたあいだの分は、開いたときに出る
 * ・予定が終わっていたら出さない。いくつも過ぎていたら、いちばん新しい1つだけ出す
 * ・足したときに、もう過ぎていた分は出さない（明日の締切を足した瞬間に「2日前」の通知が出ないように）
 */
export function plan(companies, events, saved, now, stamp) {
  const first = !saved || !saved.items;
  const since = first ? now : saved.since;
  const items = {}, show = [];
  for (const c of companies) {
    for (const item of Domain.desiredCalendar(c, events, now)) {
      if (Domain.parseWall(item.end) <= now + jst) continue;
      const start = Domain.parseWall(item.start) - jst;
      const k = c.id + '/' + item.key + '@' + item.start;
      const [seen, done] = (saved && saved.items && saved.items[k]) || [now, 0];
      const past = item.reminders.map((m) => start - m * MIN).filter((t) => t <= now);
      const last = past.length ? Math.max(...past) : 0;
      items[k] = [seen, Math.max(done, last)];
      if (last <= done || last <= since) continue;
      /* 時刻より前から知っていたものか、時刻より前に決まっていてあとから届いたもの */
      if (seen > last && stamp(c, item) > last) continue;
      show.push({ key: k, id: c.id, title: item.title.replace(/^【就活】/, ''), body: when(item, now) + (item.key === 'due' ? ' まで' : ''), at: start });
    }
  }
  /* 完了にしてすぐ取り消したときに、もう出した分をまた出さないよう、始まるまでは覚えておく */
  for (const [k, v] of Object.entries((saved && saved.items) || {})) if (!items[k] && Domain.parseWall(k.split('@').pop()) - jst > now) items[k] = v;
  show.sort((a, b) => a.at - b.at);
  return { show, saved: { since, items } };
}

/* 次に出す時刻までのミリ秒。無ければ -1 */
export function wait(companies, events, now) {
  let best = -1;
  for (const c of companies) for (const item of Domain.desiredCalendar(c, events, now)) for (const m of item.reminders) {
    const d = Domain.parseWall(item.start) - jst - m * MIN - now;
    if (d > 0 && (best < 0 || d < best)) best = d;
  }
  return best;
}
