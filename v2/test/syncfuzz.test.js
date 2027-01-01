/*
 * 同期の、でたらめ操作のテスト。
 *
 * sync.test.js は、思いついた場面を1つずつ確かめる。ここは、思いつかなかった順番の不具合を探す。
 * 3台の端末で、追加・変更・削除・同期・通信切れ・同期の途中の書き換え・時計のずれを乱数で混ぜ、
 * 最後につながった状態で同期し合ったあと、いつでも成り立つはずのこと（settledProblem）を確かめる。
 *
 * 同じ番号（seed）なら、いつでも同じ順番になる。時計も id も、乱数から作った物に差し替えてあるため。
 * ふだんは決まった番号だけを回す。毎回違う番号にすると、関係のない変更のときに急に落ちて、push が止まってしまう。
 *
 *   番号を増やして探す        npm run fuzz                （SYNC_RUNS=回数、SYNC_FROM=始めの番号）
 *   落ちた番号をもう一度      SYNC_FROM=番号 SYNC_RUNS=1 node --test test/syncfuzz.test.js
 *
 * 落ちたときは、落ちるままで減らせるだけ減らした手順が出る。直したら、その手順を sync.test.js に1件足す。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
global.Domain = require('../shared/domain.js');

const RUNS = Number(process.env.SYNC_RUNS) || 120;
const FROM = Number(process.env.SYNC_FROM) || 1;
const DEVICES = ['A', 'B', 'C'];
const EP = 'http://localhost:8787';
const MIN = 60000;
const DAY = 86400000;
const START = Date.UTC(2027, 0, 10);

/* 時計。t は本当の時刻（サーバーの時計）、skew は今さわっている端末のずれ */
const clock = { t: START, skew: 0 };
const RealDate = Date;
global.Date = class extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(clock.t + clock.skew); }
  static now() { return clock.t + clock.skew; }
};

/* 番号から決まる乱数（mulberry32）。0 以上 1 未満 */
function randomOf(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (list, r) => list[Math.floor(r * list.length)];

/* id も番号から決める。同じ時刻に書いたときの勝ち負けは id の大小で決まるので、違うと同じ結果にならない */
let idRandom = randomOf(1);
Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: () => 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(idRandom() * 16).toString(16))
});

class LS {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}

const imp = (p) => import(pathToFileURL(path.join(__dirname, p)).href);
let db, backend, sync, settings, W, D1, KEY;
let ENV, disks, skews, world;
const net = { before: null, after: null };

test.before(async () => {
  db = await imp('../js/local/db.js');
  backend = await imp('../js/local/backend.js');
  sync = await imp('../js/sync/engine.js');
  settings = await imp('../js/local/settings.js');
  sync.SYNC_ENDPOINTS.splice(0);
  W = await imp('../../worker/src/index.js');
  D1 = await imp('../../worker/test/d1.js');
  KEY = (await imp('../js/e2ee.js')).newSyncKey();
  sync.setFetch(async (url, o) => {
    if (net.before) net.before();
    const req = new Request(url, { method: o.method, headers: Object.assign({ Origin: 'http://localhost:8788' }, o.headers), body: o.body });
    const res = await W.handle(req, D1.invocation(ENV), clock.t);
    if (net.after) net.after();
    return res;
  });
});

function use(d) {
  global.window = { localStorage: disks.get(d), location: { hostname: 'localhost' } };
  clock.skew = skews[d];
  db.reset();
  sync.resetSync();
}

const api = (a, args) => backend.route(a, args || {});
const saved = () => window.localStorage.getItem('sk2_db') || '';
const recsOf = (d) => JSON.parse(disks.get(d).getItem('sk2_db') || '{"recs":[]}').recs;

/* 成り立つはずのことが崩れた。手順を減らすときに、ほかの間違い（テストの書き間違いなど）と分ける */
class Broken extends Error {}
const need = (ok, message) => { if (!ok) throw new Broken(message); };

// ============================================================
// 手順
// ============================================================

/*
 * 手順は、先に全部を「何をするか」と乱数の組で作っておく。どの会社に何をするかは、動かすときにその端末の中身から選ぶ。
 * こうしておくと、途中の手順を抜いても残りがそのまま動くので、落ちた手順を短くできる。
 *   near … 時計のずれは50秒まで。どの変更が勝つかまで確かめる
 *   far  … 何時間も何日もずれる。未来の時刻は書き直されるので、そろうことだけを確かめる
 *   idle … 削除の印を残す日数（30日）より長く、使わない端末がある。サーバーは古い印を片付ける。
 *          休む前に送り残した変更も、休んだあとにつながる前の変更も、そのまま混ぜる
 */
const MODES = ['near', 'far', 'idle'];
const ACTIONS = ['add', 'add', 'change', 'change', 'change', 'change', 'change', 'addEvent', 'moveEvent', 'dropEvent',
  'drop', 'pw', 'pw', 'logo', 'copy', 'cal', 'sync', 'sync', 'sync', 'sync', 'syncEdit', 'syncDown', 'syncLost'];

function planOf(seed) {
  const r = randomOf(seed);
  const mode = MODES[seed % MODES.length];
  const reach = { near: 50000, far: 3 * DAY, idle: 50000 }[mode];
  const steps = [];
  const n = 12 + Math.floor(r() * 40);
  for (let i = 0; i < n; i++) {
    const act = mode === 'idle' && r() < 0.06 ? 'month' : pick(ACTIONS, r());
    /* 同じミリ秒に重なることも、続けざまのことも、間があくこともある */
    const wait = pick([0, 0, 1, 40, 5 * MIN, 180 * MIN], r());
    steps.push({ d: pick(DEVICES, r()), act, wait, r: Array.from({ length: 6 }, r) });
  }
  const skew = {};
  DEVICES.forEach((d) => { skew[d] = Math.floor((r() * 2 - 1) * reach); });
  return { seed, mode, skew, steps };
}

const DUES = ['', '2027-02-01', '2027-02-03T10:00', '2027-03-05T15:30'];
const STAGES = ['ES', 'テスト', 'GD', '一次面接', '面接', '最終面接'];
const KINDS = ['面接', '説明会', 'GD', '面談'];

/* 会社の変更を1つ選ぶ。できない操作（結果待ちでないのに「対応中に戻す」など）は断られるだけなので、そのまま混ぜる */
function changeOf(c, r, r2) {
  const route = c.route && c.route.length ? c.route : ['ES'];
  return pick([
    ['done'], ['pass'], ['pass'], ['fail'], ['skip'], ['join'], ['reopen'], ['prev'], ['advance'],
    ['setDue', { dueAt: pick(DUES, r2), hasTime: r2 > 0.5 }],
    ['setDue', { dueAt: pick(DUES.slice(1), r2), hasTime: true }],
    ['setIndustry', { industry: '業種' + Math.floor(r2 * 9) }],
    ['setFolder', { url: r2 < 0.3 ? '' : 'https://drive.example/' + Math.floor(r2 * 9) }],
    ['setInfo', { url: 'https://example.com/' + Math.floor(r2 * 9), loginId: 'id' + Math.floor(r2 * 9) }],
    ['setLink', { stage: pick(route, r2), on: r2 > 0.3 }],
    ['removeStage', { stage: pick(route, r2) }],
    ['setRoute', { route: route.slice().reverse(), stage: pick(route, r2) }],
    ['rename', { name: '改名' + Math.floor(r2 * 1e6) }]
  ], r);
}

/* 端末の中だけの操作を1つする。何をしたかを返す */
function edit(act, r) {
  const all = api('getData');
  const c = all.companies.length ? pick(all.companies, r[0]) : null;
  const e = all.events.length ? pick(all.events, r[0]) : null;
  const newPw = () => { const pw = 'pw-' + world.pws.length + '-end'; world.pws.push(pw); return pw; };
  const before = saved();
  /* カレンダーの登録先。会社に付かない、1件だけのレコード */
  if (act === 'cal') {
    if (r[1] > 0.7) { settings.clearCalendarLink(); return 'カレンダーの登録をやめる'; }
    const key = 'cal-' + world.cals.length + '-end';
    world.cals.push(key);
    settings.setCalendarLink('https://script.google.com/macros/s/A/exec', key);
    return 'カレンダーの登録先を ' + key + ' にする';
  }
  let call;
  if (act === 'add' || (!c && act !== 'drop')) {
    call = ['addCompany', { name: '会社' + Math.floor(r[1] * 1e6), stage: pick(STAGES, r[2]), dueAt: pick(DUES, r[3]), hasTime: r[3] > 0.5, pw: r[4] > 0.5 ? newPw() : '' }];
  } else if (!c) {
    return '（会社が無い）';
  } else if (act === 'change') {
    const [op, args] = changeOf(c, r[1], r[2]);
    call = ['mutate', { id: c.id, op, args: args || {}, updatedAt: c.updatedAt }];
  } else if (act === 'addEvent' || ((act === 'moveEvent' || act === 'dropEvent') && !e)) {
    call = ['addEvent', { companyId: c.id, kind: pick(KINDS, r[1]), startAt: pick(DUES.slice(2), r[2]), replaceDue: r[3] > 0.7 }];
  } else if (act === 'moveEvent') {
    call = ['moveEvent', { id: e.id, startAt: pick(DUES.slice(2), r[2]) }];
  } else if (act === 'dropEvent') {
    call = ['deleteEvent', { id: e.id }];
  } else if (act === 'drop') {
    call = ['deleteCompany', { id: c.id }];
  } else if (act === 'pw') {
    call = ['setPassword', { id: c.id, pw: r[1] > 0.25 ? newPw() : '' }];
  } else if (act === 'logo') {
    call = ['saveLogo', { id: c.id, logo: 'https://example.com/' + Math.floor(r[1] * 9) + '.png', manual: r[2] > 0.5 }];
  } else {
    call = r[1] > 0.5 ? ['carryOver', { id: c.id, term: '本選考' }] : ['splitCompany', { id: c.id, name: '別の選考' + Math.floor(r[2] * 1e6) }];
  }
  const res = api(call[0], call[1]);
  if (res.ok) {
    api('getData').companies.forEach((x) => world.made.add(x.id));
    if (act === 'drop') world.dropped.add(c.id);
  }
  if (!res.ok) {
    /* 断るときの文言は日本語。英語なら、断ったのではなくコードが落ちている */
    need(/[ぁ-ん]/.test(res.error), call[0] + ' が落ちた：' + res.error);
    need(saved() === before, call[0] + ' を断ったのに、保存した中身が変わった');
  }
  /* 同期を待たずに、消したその場で中身が無くなるか。あとの同期でも片付くので、最後に見るだけでは分からない */
  if (res.ok && act === 'drop') {
    const left = JSON.parse(saved()).recs.filter((x) => !x.deleted_at && (x.id === c.id || x.data.companyId === c.id));
    need(!left.length, '会社を消したのに、その場で残っている（' + left.map((x) => x.kind).join() + '）');
  }
  return call[0] + ' ' + JSON.stringify(call[1]) + (res.ok ? '' : ' → 断られた：' + res.error);
}

/* 今の端末にある版を控える。どの変更が勝つはずかは、いちばん新しい updated_at で決まる */
function remember(d) {
  for (const r of recsOf(d)) {
    const top = world.top.get(r.id);
    const body = JSON.stringify(r.deleted_at ? null : r.data);
    if (!top || r.updated_at > top.at) world.top.set(r.id, { at: r.updated_at, bodies: new Set([body]) });
    else if (r.updated_at === top.at) top.bodies.add(body);
  }
}

async function step(s) {
  clock.t += s.wait;
  use(s.d);
  let did = '';
  if (s.act === 'month') {
    clock.t += 31 * DAY;
    await W.cleanup(D1.invocation(ENV), clock.t);
    did = '31日たって、サーバーが古い削除の印を片付けた';
  } else if (!s.act.startsWith('sync')) {
    did = edit(s.act, s.r);
  } else {
    /* 何回目の往復で起きるかも変える */
    let n = 1 + Math.floor(s.r[5] * 2);
    const now = () => --n === 0;
    if (s.act === 'syncDown') net.before = () => { if (now()) throw new TypeError('offline'); };
    /* サーバーは受け付けたのに、返事だけが届かなかった */
    if (s.act === 'syncLost') net.after = () => { if (now()) throw new TypeError('offline'); };
    /* 返事を待つ間に、同じ端末でまた書き換えた */
    if (s.act === 'syncEdit') net.after = () => { if (now()) { did = '（返事を待つ間に ' + edit(pick(['add', 'change', 'pw', 'drop', 'logo'], s.r[4]), s.r) + '）'; remember(s.d); } };
    try { await sync.syncNow('test'); } finally { net.before = net.after = null; }
    did = s.act + did + (sync.status().error ? ' → ' + sync.status().error : '');
  }
  remember(s.d);
  return s.d + '：' + did;
}

// ============================================================
// いつでも成り立つはずのこと
// ============================================================

/* みんなつながって、書き換えをやめたら、何回かの同期で落ち着くはず */
async function settle() {
  for (let i = 0; i < 6; i++) {
    let quiet = true;
    for (const d of DEVICES) {
      clock.t += MIN;
      use(d);
      const before = saved();
      await sync.syncNow('test');
      need(!sync.status().error, d + ' の同期が失敗したまま：' + sync.status().error);
      if (saved() !== before) quiet = false;
      remember(d);
    }
    if (quiet) return;
  }
  throw new Broken('何度同期しても、中身が変わり続けて落ち着かない');
}

function settled(mode) {
  const views = DEVICES.map((d) => {
    use(d);
    need(db.outbox().length === 0, d + ' に、送れていない変更が残っている');
    const all = api('getData');
    const sort = (l) => l.slice().sort((a, b) => (a.id < b.id ? -1 : 1));
    const pws = all.companies.map((c) => [c.id, api('getPassword', { id: c.id }).pw]).sort();
    return { d, companies: sort(all.companies), events: sort(all.events), pws, cal: settings.calendarLink() };
  });
  for (const v of views.slice(1)) {
    for (const k of ['companies', 'events', 'pws', 'cal']) {
      need(JSON.stringify(v[k]) === JSON.stringify(views[0][k]), '端末 A と ' + v.d + ' で中身が違う（' + k + '）\n  A：' + JSON.stringify(views[0][k]) + '\n  ' + v.d + '：' + JSON.stringify(v[k]));
    }
  }
  const alive = new Set(views[0].companies.map((c) => c.id));
  /* 古い変更を片付けるついでに、だれも消していない会社まで失っていないか */
  for (const id of world.made) need(world.dropped.has(id) || alive.has(id), 'だれも消していない会社が無くなった（' + id + '）');
  const shown = new Set(views[0].pws.map((x) => x[1]).filter(Boolean));
  const rows = ENV.DB.raw.prepare('SELECT * FROM records').all();
  for (const d of DEVICES) {
    const live = recsOf(d).filter((r) => !r.deleted_at);
    need(live.filter((r) => r.kind === 's').length === (views[0].cal ? 1 : 0), d + '：カレンダーの登録先が1つになっていない');
    for (const r of live) if (r.kind !== 'c' && r.kind !== 's') need(alive.has(r.data.companyId), d + '：会社が消えたのに残っている（' + r.kind + '）');
    const disk = Array.from(disks.get(d).m.values()).join('\n');
    for (const k of world.cals) need((views[0].cal && views[0].cal.key === k) || !disk.includes(k), d + '：使っていないカレンダーの鍵が、端末に残っている');
    for (const pw of world.pws) need(shown.has(pw) || !disk.includes(pw), d + '：画面から見えないパスワードが、端末に残っている');
    need(live.map((r) => r.id).sort().join() === rows.filter((r) => r.deleted_at == null).map((r) => r.id).sort().join(), d + ' とサーバーで、生きているレコードが違う');
  }
  if (mode !== 'near') return;
  /* 後に書いた変更が、だれにも知られずに消えていないか */
  const last = new Map(recsOf('A').map((r) => [r.id, r]));
  for (const [id, top] of world.top) {
    const r = last.get(id);
    need(r && r.updated_at === top.at, 'いちばん新しい変更が残っていない（' + id + '）');
    need(top.bodies.has(JSON.stringify(r.deleted_at ? null : r.data)), 'いちばん新しい変更と中身が違う（' + id + '）');
  }
}

/* 1回分を始めから動かす。だめだったら、その理由と、したことの一覧を返す */
async function play(plan) {
  clock.t = START;
  skews = plan.skew;
  idRandom = randomOf(plan.seed);
  world = { pws: [], cals: [], top: new Map(), made: new Set(), dropped: new Set() };
  disks = new Map(DEVICES.map((d) => [d, new LS()]));
  /* 1回に返す件数を減らして、何ページにも分かれる取り方も通す */
  ENV = { DB: D1.makeD1(), OPEN_REGISTRATION: '1', ALLOWED_ORIGINS: 'http://localhost:*', PULL_LIMIT: '7', RATE_PER_MIN: '9999' };
  const log = [];
  try {
    for (const d of DEVICES) { use(d); sync.setSync(EP, KEY); }
    for (const s of plan.steps) log.push(await step(s));
    await settle();
    settled(plan.mode);
    return null;
  } catch (e) {
    if (!(e instanceof Broken)) throw e;
    return { why: e.message, log };
  } finally {
    ENV.DB.raw.close();
  }
}

/* 落ちるままで、減らせるだけ手順を減らす。長いままだと、どれが効いているのか読めない */
async function shrink(plan, bad) {
  let best = plan;
  for (let size = Math.ceil(plan.steps.length / 2); size >= 1; size = size === 1 ? 0 : Math.ceil(size / 2)) {
    for (let i = 0; i < best.steps.length;) {
      const next = Object.assign({}, best, { steps: best.steps.slice(0, i).concat(best.steps.slice(i + size)) });
      const r = await play(next);
      if (r) { best = next; bad = r; } else i += size;
    }
  }
  return bad;
}

test('でたらめ操作：3台でどんな順番に使っても、同期し合えば同じ中身にそろい、消した会社のパスワードは残らない', async () => {
  for (let seed = FROM; seed < FROM + RUNS; seed++) {
    const plan = planOf(seed);
    const bad = await play(plan);
    if (!bad) continue;
    const small = await shrink(plan, bad);
    assert.fail('番号 ' + seed + '（' + plan.mode + '、時計のずれ ' + JSON.stringify(plan.skew) + '）で崩れた。\n' + small.why + '\n手順：\n  ' + small.log.join('\n  '));
  }
});

test('でたらめ操作：同じ番号なら、いつでも同じ結果になる（落ちた順番を、あとで再現できるように）', async () => {
  const end = async () => {
    const bad = await play(planOf(4));
    return JSON.stringify([bad, DEVICES.map((d) => recsOf(d).map(({ sut, ...r }) => r))]);
  };
  assert.equal(await end(), await end());
});
