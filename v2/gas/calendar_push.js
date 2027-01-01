/*
 * 端末内保存で使っている端末からの、カレンダーの登録だけを受ける。
 *
 * 会社と予定の本体は端末の中にあり、ここには無い。端末は「あるべき予定」（Domain.desiredCalendar の答え）を全社分送り、
 * ここは calendar シートの対応表と照らして、差分だけを直す。companies と events のシートは読むだけで、書き換えない。
 *
 * rev は、端末が同期サーバーからどこまで受け取ったかの番号。どの端末でも同じ順に進むので、前に受けたものより小さければ
 * 古い内容とみなして断る。しばらく開いていなかった端末が、新しい予定を昔の日時に戻さないように。
 */
var CAL_COLS = ['id', 'name', 'term', 'cal'];
/* 会社ではない行。cal に { rev, done } を置く。done は、前の対応表からの引き継ぎが終わった印 */
var CAL_META_ID = '_meta';
/* 1回で直すのはここまで。画面は40秒で待つのをやめるので、残りは続けて呼んでもらう */
var CAL_BUDGET_MS = 15000;
var CAL_MAX_COMPANIES = 1000;

function calendarRows_() { return tables_.k || (tables_.k = new Table_('calendar', CAL_COLS).open()); }

/* 届いた予定を、知っている項目だけにそろえる */
function cleanItem_(x) {
  if (!x || typeof x !== 'object' || !/^(due|ev:[\w-]+(#\d+)?)$/.test(str_(x.key))) throw new Error('予定の形が違います。');
  return {
    key: str_(x.key), title: str_(x.title).slice(0, 500), description: str_(x.description).slice(0, 4000),
    allDay: x.allDay === true, start: str_(x.start), end: str_(x.end),
    reminders: (Array.isArray(x.reminders) ? x.reminders : []).map(Number)
      .filter(function (m) { return m >= 0 && m <= 40320 && m % 1 === 0; }).slice(0, 5)
  };
}

function cleanPush_(args) {
  if (typeof args.rev !== 'number' || !(args.rev > 0) || args.rev % 1) throw new Error('rev の形が違います。');
  var list = args.companies;
  /* 0社は受けない。端末の読み違いで、カレンダーの予定を全部消さないため */
  if (!Array.isArray(list) || !list.length || list.length > CAL_MAX_COMPANIES) throw new Error('会社の一覧の形が違います。');
  var seen = {};
  return list.map(function (c) {
    var id = c && str_(c.id);
    if (!id || !/^[\w-]+$/.test(id) || id === CAL_META_ID || has_(seen, id)) throw new Error('会社の id の形が違います。');
    seen[id] = true;
    return { id: id, name: str_(c.name), term: Domain.termOf(c.term), closed: c.closed === true,
      items: (Array.isArray(c.items) ? c.items : []).map(cleanItem_) };
  });
}

/* 指紋（Domain.calendarSig）から、件名と終わりを読む。無ければ null */
function readSig_(entry) {
  try {
    var a = JSON.parse(entry.sig);
    return { title: a[0], ended: Domain.parseWall(a[4]) <= Date.now() + JST_OFFSET_MS };
  } catch (e) { return null; }
}

/* スプレッドシートで使っていたころの対応表のうち、まだどの会社にも引き継いでいないもの */
function oldCalendars_(rows) {
  var used = {};
  rows.forEach(function (r) { Object.keys(r.cal).forEach(function (k) { if (r.cal[k] && r.cal[k].id) used[r.cal[k].id] = true; }); });
  return companies_().all().map(function (c) {
    var cal = {};
    Object.keys(c.cal || {}).forEach(function (k) {
      var cur = c.cal[k];
      if (typeof cur === 'string') cur = { id: cur };
      if (cur && cur.id && !has_(used, cur.id)) cal[k] = cur;
    });
    return { name: c.name, term: Domain.termOf(c.term), cal: cal };
  }).filter(function (c) { return Object.keys(c.cal).length; });
}

/**
 * 前の対応表を、今の予定のキーに付け替える。端末へ移したときに予定の id を振り直しているので、キーのままでは合わない。
 * 中身がまったく同じもの → 件名が同じもの の順に合わせる。合わなかった先の予定は、もう要らないので差分で消えるようにし、
 * 終わった予定と中身の分からないものは、記録としてカレンダーに残して手を離す
 */
function adoptCalendar_(old, items) {
  var left = Object.keys(old), next = {};
  var take = function (item, same) {
    if (has_(next, item.key)) return;
    for (var i = 0; i < left.length; i++) {
      if (!same(left[i], item)) continue;
      next[item.key] = old[left[i]];
      left.splice(i, 1);
      return;
    }
  };
  items.forEach(function (x) { take(x, function (k, item) { return k === 'due' ? item.key === 'due' : old[k].sig === Domain.calendarSig(item); }); });
  items.forEach(function (x) {
    take(x, function (k, item) {
      var s = k !== 'due' && readSig_(old[k]);
      return !!s && !s.ended && s.title === item.title;
    });
  });
  left.forEach(function (k) {
    var s = readSig_(old[k]);
    if (k === 'due' || (s && !s.ended)) next['old:' + k] = old[k];
  });
  return next;
}

/**
 * 全社のカレンダーを合わせる。args は { rev, companies: [{ id, name, term, closed, items }] }。
 * 戻り値：stale（古い内容なので何もしなかった）／ more（時間切れ。同じ内容でもう一度呼ぶ）／ failed（直せなかった数）
 *        ／ left（前に作った予定のうち、今のアプリに会社が無くて残したもの。引き継ぎが終わった回だけ）
 */
function pushCalendar_(args) {
  var list = cleanPush_(args);
  var started = Date.now();
  /* 何か1つは直してから時間を見る。見直しただけで時間を使い切って、呼ばれるたびに同じ所で止まらないように */
  var worked = false;
  var late = function () { return worked && Date.now() - started > CAL_BUDGET_MS; };
  var table = calendarRows_();
  var meta = table.find(CAL_META_ID) || { id: CAL_META_ID, cal: {} };
  if (args.rev < (meta.cal.rev || 0)) return { ok: true, stale: true };
  /* 直し始める前に書く。時間切れや失敗で途中まで直したあとに、古い内容が割り込まないように */
  if (args.rev !== meta.cal.rev) { meta.cal.rev = args.rev; table.write(meta); }

  var old = meta.cal.done ? [] : oldCalendars_(table.all());
  var failed = 0, sent = {};
  for (var i = 0; i < list.length; i++) {
    if (late()) return { ok: true, more: true, failed: failed };
    var c = list[i];
    sent[c.id] = true;
    var row = table.find(c.id);
    var cur = row ? row.cal : {};
    if (!row) {
      var at = old.map(function (o) { return o.name === c.name && o.term === c.term; }).indexOf(true);
      if (at >= 0) cur = adoptCalendar_(old.splice(at, 1)[0].cal, c.items);
    }
    /* 落選・見送りの会社の予定は、日が過ぎると「終わった予定」としてまた入ってくる。消したものを、後から作り直さない */
    var items = c.closed ? c.items.filter(function (x) { return has_(cur, x.key); }) : c.items;
    if (!row && !items.length && !Object.keys(cur).length) continue;
    var res = applyCalendar_(items, cur);
    failed += res.failed;
    if (!row || !sameCal_(res.cal, row.cal)) {
      table.write({ id: c.id, name: c.name, term: c.term, cal: res.cal });
      worked = true;
    }
  }

  /* 送られてこなかった会社は、アプリで消したもの */
  var gone = [], more = false;
  table.all().forEach(function (r) {
    if (r.id === CAL_META_ID || has_(sent, r.id)) return;
    if (late()) { more = true; return; }
    var res = applyCalendar_([], r.cal);
    worked = true;
    if (res.failed) { failed += res.failed; r.cal = res.cal; table.write(r); } else gone.push(r.id);
  });
  if (gone.length) table.removeMany(gone);
  if (more) return { ok: true, more: true, failed: failed };

  var out = { ok: true, failed: failed };
  if (!meta.cal.done && !failed) {
    /* 会社が見つからない分は、名前を変えただけかもしれない。勝手に消さず、名前を返して本人に決めてもらう。
       前の回で引き継いだ会社にも、もう消した予定の控えが残っているので、会社がある分は除く */
    out.left = old.filter(function (o) {
      return !list.some(function (c) { return c.name === o.name && c.term === o.term; }) && Object.keys(o.cal).some(function (k) { var s = readSig_(o.cal[k]); return !s || !s.ended; });
    }).map(function (o) { return o.name; });
    meta.cal.done = true;
    table.write(meta);
  }
  return out;
}
