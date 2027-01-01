/*
 * カレンダーを「あるべき予定」に合わせる。
 *
 * 書き込みのたびに Domain.desiredCalendar であるべき予定を出し、会社の cal 列にある
 * 対応表（キー → { id, sig }）と照らして、作る・直す・消すを行う。
 * 見送り・落選・削除・改名のどれでもこの手順だけで済むので、個別の後片付けは書かない。
 */

/*
 * 直し切れなかった印。cal の中に置き、次に保存したときにカレンダーを合わせ直す。
 * id を持たないので Domain.calendarDiff は消す予定とみなさず、合わせ直せたら次の cal から自然に落ちる。
 * 業種などの保存はふだんカレンダーを見ないので（Domain.touchesEvents）、この印があるときだけ見る
 */
var CAL_RETRY_KEY = '_retry';

function calendarPending_(company) {
  return !!(company && company.cal && company.cal[CAL_RETRY_KEY]);
}

/* ID から予定を開く。ほかのカレンダーの予定だったら触らない（本番の予定を守るため） */
function ownEvent_(cal, id) {
  var ev = null;
  try { ev = cal.getEventById(id); } catch (e) { return null; }
  if (!ev) return null;
  if (ev.getOriginalCalendarId() !== calendarId_()) {
    console.warn('別のカレンダーの予定なので触りません：' + id);
    return null;
  }
  return ev;
}

function setReminders_(ev, minutes) {
  ev.removeAllReminders();
  minutes.forEach(function (m) { ev.addPopupReminder(m); });
}

function createCalEvent_(cal, item) {
  var opt = { description: item.description || '' };
  var ev = item.allDay
    ? cal.createAllDayEvent(item.title, wallToDate_(item.start), wallToDate_(item.end), opt)
    : cal.createEvent(item.title, wallToDate_(item.start), wallToDate_(item.end), opt);
  setReminders_(ev, item.reminders);
  return ev;
}

/* 中身を書き換える。終日と時刻ありを行き来するときは、作り直した方が確実なので false を返す */
/* 書き換えは1つごとに Google への更新になるので、変わったところだけ書く。読むのは開いた予定の中身なので問い合わせは増えない */
function updateCalEvent_(ev, item) {
  if (ev.isAllDayEvent() !== !!item.allDay) return false;
  if (str_(ev.getTitle()) !== item.title) ev.setTitle(item.title);
  var desc = item.description || '';
  if (str_(ev.getDescription()) !== desc) ev.setDescription(desc);
  if (item.allDay) {
    /* 終日の日付は、読むとカレンダーの時差でずれて見えることがあるので、比べずに書く */
    ev.setAllDayDates(wallToDate_(item.start), wallToDate_(item.end));
  } else {
    var s = wallToDate_(item.start), e = wallToDate_(item.end);
    if (ev.getStartTime().getTime() !== s.getTime() || ev.getEndTime().getTime() !== e.getTime()) ev.setTime(s, e);
  }
  var had = (ev.getPopupReminders() || []).slice().sort(function (a, b) { return a - b; }).join(',');
  var want = item.reminders.slice().sort(function (a, b) { return a - b; }).join(',');
  if (had !== want) setReminders_(ev, item.reminders);
  return true;
}

/**
 * 1社分のカレンダーを合わせ、新しい対応表を返す。
 * 途中で失敗したものは、次に保存したときにもう一度試せるよう、元の対応を残す。
 * 戻り値：{ cal: 新しい対応表, failed: 失敗した数 }
 */
function syncCalendar_(company, events, now) {
  return applyCalendar_(Domain.desiredCalendar(company, events, now), company.cal || {});
}

/* あるべき予定と今の対応表から、カレンダーを合わせる。端末内保存の端末から届いた予定（calendar_push.js）もここを通す */
function applyCalendar_(desired, current) {
  var diff = Domain.calendarDiff(desired, current);
  var next = {};
  var failed = 0;

  diff.keep.forEach(function (k) { next[k.key] = current[k.key]; });

  /* 直すものが無ければカレンダーを開かない（業種を変えただけのときなど。開くだけで Google に問い合わせる） */
  if (!diff.update.length && !diff.create.length && !diff.remove.length) return { cal: next, failed: 0 };

  /* 入れ忘れは設定の間違いなので、ここで止める */
  prop_('CALENDAR_ID', true);
  var cal;
  try {
    cal = calendar_();
  } catch (e) {
    if (e && e.setup) throw e;
    /* Google 側の一時的な失敗で止めると、予定のシートだけ書き換わって会社の行が古いまま残る。
       会社の保存は続け、対応表は元のまま残して、次に保存したときにもう一度試す */
    console.warn('カレンダーを開けませんでした：' + e);
    diff.update.forEach(function (u) { next[u.key] = current[u.key]; });
    diff.remove.forEach(function (r) { next[r.key] = current[r.key]; });
    next[CAL_RETRY_KEY] = { retry: true };
    return { cal: next, failed: diff.update.length + diff.create.length + diff.remove.length };
  }

  diff.update.forEach(function (u) {
    try {
      var ev = ownEvent_(cal, u.id);
      if (ev && updateCalEvent_(ev, u.item)) {
        next[u.key] = { id: u.id, sig: Domain.calendarSig(u.item) };
        return;
      }
      if (ev) ev.deleteEvent();
      /* 手で消されていた予定は作り直す */
      next[u.key] = { id: createCalEvent_(cal, u.item).getId(), sig: Domain.calendarSig(u.item) };
    } catch (e) {
      console.warn('予定を直せませんでした（' + u.key + '）：' + e);
      next[u.key] = current[u.key];
      failed++;
    }
  });

  diff.create.forEach(function (item) {
    try {
      next[item.key] = { id: createCalEvent_(cal, item).getId(), sig: Domain.calendarSig(item) };
    } catch (e) {
      console.warn('予定を作れませんでした（' + item.key + '）：' + e);
      failed++;
    }
  });

  diff.remove.forEach(function (r) {
    try {
      var ev = ownEvent_(cal, r.id);
      if (ev) ev.deleteEvent();
    } catch (e) {
      console.warn('予定を消せませんでした（' + r.key + '）：' + e);
      next[r.key] = current[r.key];
      failed++;
    }
  });

  if (failed) next[CAL_RETRY_KEY] = { retry: true };
  return { cal: next, failed: failed };
}

/* 会社を消すときに、その会社の予定を全部消す */
function removeAllCalendar_(company) {
  var cal = calendar_();
  var failed = 0;
  /* あるべき予定が1つも無いときの差分。消すものの決め方を syncCalendar_ と同じにする */
  Domain.calendarDiff([], company.cal || {}).remove.forEach(function (r) {
    try {
      var ev = ownEvent_(cal, r.id);
      if (ev) ev.deleteEvent();
    } catch (e) {
      console.warn('予定を消せませんでした（' + r.key + '）：' + e);
      failed++;
    }
  });
  return failed;
}

/* 対応表が同じか。キーの並び順の違いは同じとみなす（並びが違うだけで書き直さないように） */
function sameCal_(a, b) {
  var ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
  if (ka.join('\n') !== kb.join('\n')) return false;
  return ka.every(function (k) { return JSON.stringify(a[k]) === JSON.stringify(b[k]); });
}

/**
 * 何も書き換えずに、各社のカレンダーの見込みを実行ログに出す。予定が作られないときの調べ物用。
 * 締切の値は、見えない文字も分かるよう JSON の形で出す。パスワードは出さない。
 */
function inspectCalendar() {
  resetRun_();
  var now = new Date();
  var allEvents = events_().all();
  var cal = calendar_();
  companies_().all().forEach(function (c) {
    if (c.status !== 'todo' && !c.dueAt) return;
    var evs = allEvents.filter(function (e) { return e.companyId === c.id; });
    var desired = Domain.desiredCalendar(c, evs, now);
    console.log([
      c.name, 'status=' + JSON.stringify(c.status), 'dueAt=' + JSON.stringify(c.dueAt),
      '読めるか=' + (Domain.parseWall(c.dueAt) != null), 'あるべき=' + desired.map(function (d) { return d.key; }).join(','),
      '対応表=' + Object.keys(c.cal || {}).join(',')
    ].join(' / '));
  });
  /* 対応表の予定が、このカレンダーで本当に見つかるか。本番で移したあと、syncAllCalendars の前に見る。
     見つからない予定は、合わせるときに作り直すので、多ければ止めて確かめる */
  var found = 0, missing = 0;
  companies_().all().forEach(function (c) {
    Object.keys(c.cal || {}).forEach(function (k) {
      var cur = c.cal[k];
      var id = cur && typeof cur === 'object' ? cur.id : cur;
      if (!id) return;
      if (ownEvent_(cal, id)) found++;
      else { missing++; console.log('  見つからない予定：' + c.name + ' / ' + k); }
    });
  });
  console.log('対応表の予定のうち、このカレンダーで見つかった ' + found + ' 件、見つからない ' + missing + ' 件');
  if (allowProduction_()) return;   // 本番のカレンダーの予定を全部並べると長いので、開発中だけ出す
  var list = cal.getEvents(new Date(2020, 0, 1), new Date(2035, 0, 1));
  console.log('開発用カレンダーの予定：' + list.length + ' 件');
  list.forEach(function (e) { console.log('  ' + e.getTitle()); });
}

/**
 * 全社のカレンダーをまとめて合わせる。移行のあとにエディタから実行する。
 * 時間切れ（6分）にならないよう、4分半で止める。もう合っている会社はカレンダーに問い合わせないので、
 * 止まったらもう一度実行すれば続きから進む。
 */
function syncAllCalendars() {
  resetRun_();
  var lock = LockService.getScriptLock();
  lock.waitLock(LOCK_WAIT_MS);
  try {
    var started = Date.now();
    var now = new Date();
    var table = companies_();
    var allEvents = events_().all();
    var done = 0, changed = 0, failed = 0, left = 0;
    table.all().forEach(function (c) {
      if (Date.now() - started > 270000) { left++; return; }
      var evs = allEvents.filter(function (e) { return e.companyId === c.id; });
      var res = syncCalendar_(c, evs, now);
      failed += res.failed;
      done++;
      if (!sameCal_(res.cal, c.cal || {})) {
        c.cal = res.cal;
        table.write(c);
        changed++;
      }
    });
    bustCache_();
    var msg = done + ' 社を確かめ、' + changed + ' 社の予定を直しました。' +
      (failed ? '失敗 ' + failed + ' 件。' : '') +
      (left ? 'まだ ' + left + ' 社残っています。もう一度実行してください。' : 'すべて終わりました。');
    console.log(msg);
    return { done: done, changed: changed, failed: failed, left: left };
  } finally {
    lock.releaseLock();
  }
}
