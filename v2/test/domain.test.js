/*
 * domain.js のテスト。状態の変わり方・締切と予定のつながり・カレンダーのあるべき予定・集計を、画面やシートを通さずに確かめる。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const D = require('../shared/domain.js');

/* 日本時間の壁時計の値から、その瞬間の Date を作る */
const jst = (s) => new Date(Date.parse(s + ':00+09:00'));
const NOW = jst('2026-09-24T12:00');

function co(over) {
  /* 前の初期のルート（エントリー → … → 内定）の会社として試す */
  return Object.assign(D.create('c_1', { name: 'A株式会社', term: '本選考', route: D.LEGACY_ROUTE }), over || {});
}

// ============================================================
// 読み込み方
// ============================================================

test('GAS と同じく、module が無い環境ではグローバルに Domain が1つだけ置かれる', () => {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../shared/domain.js'), 'utf8'), ctx);
  assert.equal(typeof ctx.Domain.apply, 'function');
  assert.deepEqual(Object.keys(ctx).filter((k) => k !== 'Domain'), []);
});

// ============================================================
// 通過・落選・結果待ちなど
// ============================================================

test('通過で次の段階へ進み、締切と提出日を消す', () => {
  const c = co({ stage: 'ES', status: 'waiting', dueAt: '2026-09-30T23:59', dueHasTime: true, submittedAt: '2026-09-20' });
  const n = D.apply(c, { type: 'pass' }, NOW);
  assert.equal(n.stage, '適性検査');
  assert.equal(n.status, 'todo');
  assert.equal(n.dueAt, '');
  assert.equal(n.dueHasTime, false);
  assert.equal(n.submittedAt, '');
  assert.equal(n.resultAt, '');
});

test('最後の手前で通過すると、本選考は内定・段階はルートの最後・結果日は今日', () => {
  const n = D.apply(co({ stage: '最終面接' }), { type: 'pass' }, NOW);
  assert.equal(n.status, 'offer');
  assert.equal(n.stage, '内定');
  assert.equal(n.resultAt, '2026-09-24');
});

test('インターンの区分は、最後まで通ると参加決定', () => {
  assert.equal(D.apply(co({ term: 'インターン', stage: '最終面接' }), { type: 'pass' }, NOW).status, 'joined');
  assert.equal(D.apply(co({ term: '秋冬インターン', stage: '最終面接' }), { type: 'pass' }, NOW).status, 'joined');
  assert.equal(D.goalOf('本選考'), 'offer');
  assert.equal(D.goalOf(''), 'joined');
});

test('自分で組んだルートでも、最後の手前の判定はルートに合わせる', () => {
  const c = co({ route: ['エントリー', '面談', 'インターン参加'], stage: '面談' });
  assert.equal(D.isFinalStep(c), true);
  assert.equal(D.isFinalStep(co({ stage: 'ES' })), false);
  const n = D.apply(c, { type: 'pass' }, NOW);
  assert.equal(n.stage, 'インターン参加');
});

test('ルートに無い段階からは通過できない', () => {
  assert.throws(() => D.apply(co({ stage: 'メール自動検出' }), { type: 'pass' }, NOW), /ルートに今の段階がありません/);
});

test('落選は落ちた段階と結果日を記録し、締切を外す', () => {
  const n = D.apply(co({ stage: '面接', dueAt: '2026-10-01T10:00', dueHasTime: true }), { type: 'fail' }, NOW);
  assert.equal(n.status, 'failed');
  assert.equal(n.lostStage, '面接');
  assert.equal(n.resultAt, '2026-09-24');
  assert.equal(n.dueAt, '');
});

test('落選から対応中に戻すと、落ちた段階と結果日が残らない', () => {
  const failed = D.apply(co({ stage: '面接' }), { type: 'fail' }, NOW);
  const n = D.apply(failed, { type: 'reopen' }, NOW);
  assert.equal(n.status, 'todo');
  assert.equal(n.lostStage, '');
  assert.equal(n.resultAt, '');
  assert.equal(n.stage, '面接');
});

test('完了にすると結果待ちへ。提出日は今日、締切は残す', () => {
  const n = D.apply(co({ dueAt: '2026-09-30T23:59', dueHasTime: true }), { type: 'done' }, NOW);
  assert.equal(n.status, 'waiting');
  assert.equal(n.submittedAt, '2026-09-24');
  assert.equal(n.dueAt, '2026-09-30T23:59');
});

test('見送りは締切を外す。対応中に戻せる', () => {
  const n = D.apply(co({ dueAt: '2026-09-30T23:59', dueHasTime: true }), { type: 'skip' }, NOW);
  assert.equal(n.status, 'skipped');
  assert.equal(n.dueAt, '');
  assert.equal(D.apply(n, { type: 'reopen' }, NOW).status, 'todo');
});

test('参加決定にする：段階はそのまま、結果日は今日', () => {
  const n = D.apply(co({ stage: 'GD', status: 'waiting', submittedAt: '2026-09-10' }), { type: 'join' }, NOW);
  assert.equal(n.status, 'joined');
  assert.equal(n.stage, 'GD');
  assert.equal(n.resultAt, '2026-09-24');
});

test('1段階戻すと、状態・結果の記録・締切をまとめて巻き戻す', () => {
  const failed = D.apply(co({ stage: '面接' }), { type: 'fail' }, NOW);
  const n = D.apply(failed, { type: 'prev' }, NOW);
  assert.equal(n.stage, 'GD');
  assert.equal(n.status, 'todo');
  assert.equal(n.lostStage, '');
  assert.equal(n.resultAt, '');
  assert.equal(n.submittedAt, '');
  assert.throws(() => D.apply(co({ stage: 'エントリー' }), { type: 'prev' }, NOW), /これ以上前/);
});

test('内定から1段階戻すと、最後の手前に戻って対応中になる', () => {
  const offer = D.apply(co({ stage: '最終面接' }), { type: 'pass' }, NOW);
  const n = D.apply(offer, { type: 'prev' }, NOW);
  assert.equal(n.stage, '最終面接');
  assert.equal(n.status, 'todo');
  assert.equal(n.resultAt, '');
});

test('今の状態でできない操作は、画面に出せる文言で止める', () => {
  const failed = D.apply(co(), { type: 'fail' }, NOW);
  assert.throws(() => D.apply(failed, { type: 'pass' }, NOW), /通過にできません。$/);
  assert.throws(() => D.apply(failed, { type: 'done' }, NOW), /結果待ちにできません。$/);
  assert.throws(() => D.apply(co(), { type: 'reopen' }, NOW), /もう対応中です。$/);
  assert.throws(() => D.apply(co(), { type: 'toString' }, NOW), /知らない操作/);
  assert.throws(() => D.apply(co(), { type: 'nope' }, NOW), /知らない操作/);
});

test('元の会社データは書き換えない（画面で巻き戻せるように）', () => {
  const c = co({ stage: 'ES', route: ['エントリー', 'ES', '内定'], cal: { due: 'x' } });
  const before = JSON.stringify(c);
  const n = D.apply(c, { type: 'setRoute', route: ['ES', 'エントリー', '内定'] }, NOW);
  D.apply(c, { type: 'pass' }, NOW);
  assert.equal(JSON.stringify(c), before);
  n.cal.due = 'y';
  assert.equal(c.cal.due, 'x');
});

test('知らない列（updatedAt など）はそのまま残す', () => {
  const n = D.apply(co({ updatedAt: '2026-09-20T10:00', folderUrl: 'https://drive/a' }), { type: 'done' }, NOW);
  assert.equal(n.updatedAt, '2026-09-20T10:00');
  assert.equal(n.folderUrl, 'https://drive/a');
});

test('時刻を渡さないと、結果日を決める操作は止まる', () => {
  assert.throws(() => D.apply(co(), { type: 'done' }), /今の時刻/);
});

// ============================================================
// 締切
// ============================================================

test('締切を入れる・時刻なしはその日いっぱい・空で外す', () => {
  let n = D.apply(co(), { type: 'setDue', dueAt: '2026-10-03T15:30' }, NOW);
  assert.equal(n.dueAt, '2026-10-03T15:30');
  assert.equal(n.dueHasTime, true);
  n = D.apply(n, { type: 'setDue', dueAt: '2026-10-05' }, NOW);
  assert.equal(n.dueAt, '2026-10-05T23:59');
  assert.equal(n.dueHasTime, false);
  n = D.apply(n, { type: 'setDue', dueAt: '' }, NOW);
  assert.equal(n.dueAt, '');
});

test('ありえない日時は弾く', () => {
  for (const v of ['2026-02-30T10:00', '2026-10-03T24:00', '2026/10/03', 'あした']) {
    assert.throws(() => D.apply(co(), { type: 'setDue', dueAt: v }, NOW), /形式/, v);
  }
});

test('締切を過ぎた対応中は結果待ちに見せる（保存はそのまま）', () => {
  const c = co({ dueAt: '2026-10-03T23:59', dueHasTime: true });
  assert.equal(D.viewStatus(c, jst('2026-10-03T23:58')), 'todo');
  assert.equal(D.viewStatus(c, jst('2026-10-03T23:59')), 'waiting');
  assert.equal(D.isAutoSent(c, jst('2026-10-04T00:00')), true);
  assert.equal(c.status, 'todo');
  // 見送りや結果待ちは締切に関係なくそのまま
  assert.equal(D.viewStatus(co({ status: 'skipped', dueAt: '2026-01-01T00:00' }), NOW), 'skipped');
  assert.equal(D.isAutoSent(co({ status: 'waiting', dueAt: '2026-01-01T00:00' }), NOW), false);
  // 状態が空の行は対応中として扱う
  assert.equal(D.viewStatus(co({ status: '' }), NOW), 'todo');
});

test('締切の判定は日本時間で行い、端末の時計の地域に左右されない', () => {
  const c = co({ dueAt: '2026-10-03T09:00', dueHasTime: true });
  // 2026-10-03 00:00 UTC は日本時間の 09:00
  assert.equal(D.viewStatus(c, new Date('2026-10-02T23:59:59Z')), 'todo');
  assert.equal(D.viewStatus(c, new Date('2026-10-03T00:00:00Z')), 'waiting');
  assert.equal(D.today(new Date('2026-09-24T15:00:00Z')), '2026-09-25');
});

test('結果の履歴：通過・落選・参加決定で、その段階の締切・提出日・結果日を1件ずつ積む', () => {
  let c = D.create('c_h', { name: 'H社', term: '本選考' });              // ES → テスト → 面接 → 内定
  c = D.apply(c, { type: 'setDue', dueAt: '2026-09-10T23:59', hasTime: true }, NOW);
  c = D.apply(c, { type: 'done' }, jst('2026-09-10T20:00'));
  c = D.apply(c, { type: 'pass' }, jst('2026-09-18T12:00'));
  assert.deepEqual(c.history, [{ stage: 'ES', dueAt: '2026-09-10T23:59', submittedAt: '2026-09-10', resultAt: '2026-09-18', outcome: 'pass' }]);
  assert.equal(D.resultDays(c.history[0]), 8);
  /* 提出日が無い（締切経過で自動送り）なら締切日から数える */
  c = D.apply(c, { type: 'setDue', dueAt: '2026-09-20T23:59', hasTime: true }, NOW);
  c = D.apply(c, { type: 'pass' }, jst('2026-09-25T12:00'));
  assert.equal(D.resultDays(c.history[1]), 5);
  /* 早めに出しても締切から数える。締切より前に結果が来たら提出日から。締切が無ければ提出日から */
  const ev = (dueAt, submittedAt, resultAt) => ({ stage: 'ES', dueAt, submittedAt, resultAt, outcome: 'pass' });
  assert.equal(D.resultDays(ev('2026-10-15T23:59', '2026-10-01', '2026-10-27')), 12);
  assert.deepEqual(D.resultFrom(ev('2026-10-15T23:59', '2026-10-01', '2026-10-27')), { date: '2026-10-15', by: 'due' });
  assert.equal(D.resultDays(ev('2026-10-30', '2026-10-01', '2026-10-20')), 19);
  assert.equal(D.resultDays(ev('', '2026-10-01', '2026-10-20')), 19);
  /* 締切より後に出せたときは提出日から（締切から数えると、出す前の日数まで入ってしまう） */
  assert.deepEqual(D.resultFrom(ev('2026-10-11T23:59', '2026-10-13', '2026-10-23')), { date: '2026-10-13', by: 'submit' });
  assert.equal(D.resultDays(ev('2026-10-11T23:59', '2026-10-13', '2026-10-23')), 10);
  assert.equal(D.resultDays(ev('2026-10-11T23:59', '2026-10-11', '2026-10-23')), 12);   // 締切当日に出したら締切から
  /* 最後の手前で通過すると、内定として残す */
  c = D.apply(c, { type: 'pass' }, jst('2026-10-01T12:00'));
  assert.equal(c.status, 'offer');
  assert.equal(c.history[2].outcome, 'offer');
  assert.equal(c.history[2].stage, '面接');
  /* 内定を取り消すと、その結果も外す */
  c = D.apply(c, { type: 'reopen' }, NOW);
  assert.deepEqual(c.history.map((e) => e.outcome), ['pass', 'pass']);
  c = D.apply(c, { type: 'fail' }, jst('2026-10-03T12:00'));
  assert.equal(c.history[2].outcome, 'fail');
  c = D.apply(c, { type: 'reopen' }, NOW);
  assert.equal(c.history.length, 2);
  /* 1段階戻すと、戻る先の段階の通過も外す（内定を取り消した行は「内定」の段階にいるので、面接 → テストの順に戻る） */
  assert.equal(c.stage, '内定');
  c = D.apply(c, { type: 'prev' }, NOW);
  assert.deepEqual(c.history.map((e) => e.stage), ['ES', 'テスト']);   // 面接には通過の記録が無い
  c = D.apply(c, { type: 'prev' }, NOW);
  assert.deepEqual(c.history.map((e) => e.stage), ['ES']);
});

test('結果の履歴：履歴が無い前からの会社は、今の結果を1件として起こす。新しい行は空', () => {
  const old = co({ status: 'failed', stage: '面接', lostStage: '面接', submittedAt: '2026-09-01', resultAt: '2026-09-09' });
  assert.deepEqual(D.historyOf(old), [{ stage: '面接', dueAt: '', submittedAt: '2026-09-01', resultAt: '2026-09-09', outcome: 'fail' }]);
  assert.deepEqual(D.historyOf(co()), []);
  assert.deepEqual(D.create('c_n', { name: 'N社' }).history, []);
  /* 起こした1件の上に積んでいく */
  const back = D.apply(old, { type: 'reopen' }, NOW);
  assert.deepEqual(back.history, []);
});

test('結果の履歴：ルートで行き着いた段階を現在地にしたときも結果として残し、戻したら外す', () => {
  let c = D.create('c_r', { name: 'R社', term: 'インターン' });
  const route = D.routeOf(c);
  c = D.apply(c, { type: 'setRoute', route, stage: 'インターン' }, NOW);
  assert.equal(c.status, 'joined');
  assert.equal(c.history[0].outcome, 'joined');
  assert.equal(D.resultDays(c.history[0]), null);                     // 提出日が無いので日数には入らない
  c = D.apply(c, { type: 'setRoute', route, stage: 'ES' }, NOW);
  assert.deepEqual(c.history, []);
});

test('結果までの日数の集計：段階ごと・通過と落選・業界ごと。結果待ちの目安', () => {
  const mk = (id, industry, hist) => Object.assign(D.create(id, { name: id + '社', term: '本選考' }), { industry, history: hist });
  const e = (stage, sub, res, outcome) => ({ stage, dueAt: '', submittedAt: sub, resultAt: res, outcome });
  const list = [
    mk('a', '金融', [e('ES', '2026-09-01', '2026-09-08', 'pass'), e('テスト', '2026-09-10', '2026-09-20', 'fail')]),
    mk('b', '金融', [e('ES', '2026-09-01', '2026-09-04', 'pass')]),
    mk('c', '商社', [e('ES', '2026-09-01', '2026-09-06', 'pass'), e('テスト', '', '', 'fail')]),
    Object.assign(mk('m', '', [e('ES', '2026-09-01', '2026-10-01', 'pass')]), { kind: 'mgmt' })   // 管理用の行は数えない
  ];
  const sp = D.resultSpeed(list);
  assert.deepEqual(sp.all, { n: 4, avg: 6.3, median: 6 });              // 7・10・3・5 日
  assert.deepEqual(sp.pass, { n: 3, avg: 5, median: 5 });
  assert.deepEqual(sp.fail, { n: 1, avg: 10, median: 10 });
  assert.deepEqual(sp.stages.map((x) => [x.stage, x.n, x.median]), [['ES', 3, 5], ['テスト', 1, 10]]);
  assert.deepEqual(sp.industries.map((x) => [x.name, x.n]), [['金融', 3], ['商社', 1]]);
  /* 会社ごとは早い順。日数の出ない結果も items には入る（日数の集計には入らない） */
  assert.deepEqual(sp.companies.map((x) => [x.id, x.n, x.median, x.items.length]), [['b', 1, 3, 1], ['c', 1, 5, 2], ['a', 2, 8.5, 2]]);
  assert.deepEqual(sp.companies[2].items, [
    { stage: 'ES', resultAt: '2026-09-08', days: 7, outcome: 'pass', course: '' },
    { stage: 'テスト', resultAt: '2026-09-20', days: 10, outcome: 'fail', course: '' }
  ]);
  /* 書類フォルダ：同じ会社の行のフォルダを使い、無ければカッコを外した名前 */
  const fl = [Object.assign(mk('x', '', []), { name: '三菱UFJ銀行（GM）', folderUrl: 'https://drive/u' })];
  assert.deepEqual(D.folderFor(fl, { id: 'y', name: '三菱UFJ銀行(CS)' }), { url: 'https://drive/u' });
  assert.deepEqual(D.folderFor(fl, { id: 'z', name: '日立製作所（冬季インターン）' }), { name: '日立製作所' });
  assert.deepEqual(D.folderFor([], { id: 'z', name: '本田技研工業株式会社' }), { name: '本田技研工業株式会社' });
  /* 同じ会社の別コースは1社にまとめ、件ごとにコースを付ける。日数の無い行も同じ会社に入る */
  const grp = D.resultSpeed([
    Object.assign(mk('gm', '', [e('ES', '2026-09-01', '2026-09-05', 'pass')]), { name: '三菱UFJ銀行（GM）' }),
    Object.assign(mk('cs', '', [e('ES', '2026-08-01', '2026-08-11', 'fail')]), { name: '株式会社三菱UFJ銀行(CS)' }),
    Object.assign(mk('it', '', [e('ES', '', '', 'fail')]), { name: '三菱UFJ銀行（IT）' }),
    Object.assign(mk('o', '', [e('ES', '2026-09-01', '2026-09-03', 'pass')]), { name: '三井住友銀行（GM）' })
  ]);
  assert.deepEqual(grp.companies.map((x) => [x.name, x.n, x.items.length]), [['三井住友銀行（GM）', 1, 1], ['三菱UFJ銀行', 2, 3]]);
  assert.deepEqual(grp.companies[1].items.map((x) => x.course + '・' + x.resultAt), ['CS・2026-08-11', 'GM・2026-09-05', 'IT・']);
  assert.equal(grp.companies[0].items[0].course, '');
  assert.equal(sp.companies[1].items[1].days, null);
  /* 夏と冬で同じ段階があっても、結果日の順に並ぶ */
  const two = D.resultSpeed([mk('n', '', [e('ES', '2026-10-12', '2026-10-22', 'pass'), e('ES', '2026-06-30', '2026-07-03', 'pass')])]);
  assert.deepEqual(two.companies[0].items.map((x) => x.resultAt), ['2026-07-03', '2026-10-22']);
  /* 目安：その会社の結果があればその平均、無ければ全体の平均 */
  assert.deepEqual(D.expectedDays(list, list[0]), { days: 8.5, n: 2, cut: 0, scope: 'company' });      // a社は 7・10 日
  assert.deepEqual(D.expectedDays(list, mk('z', '', [])), { days: 6.3, n: 4, cut: 0, scope: 'all' });   // 7・10・3・5 日
  assert.equal(D.expectedDays(list.slice(1, 2), mk('z', '', [])), null);                            // 全体で3件未満
  /* 来そうな日：締切に日数を足す。早めに出していても締切から。締切が無ければ提出日から */
  assert.equal(D.expectedDays(list, Object.assign(mk('a', '', []), { dueAt: '2026-11-10T23:59', submittedAt: '2026-11-01' })).at, '2026-11-19');   // 8.5 日 → 9 日
  assert.equal(D.expectedDays(list, Object.assign(mk('a', '', []), { submittedAt: '2026-11-01' })).at, '2026-11-10');
  assert.equal(D.expectedDays(list, Object.assign(mk('a', '', []), { dueAt: '2026-11-10T23:59', submittedAt: '2026-11-12' })).at, '2026-11-21');   // 締切より後に出したら提出日から
  /* 同じ会社の別の選考の行も合わせて数える（ドメインか、かっこを除いた名前が同じ） */
  const ufj = Object.assign(mk('u1', '', [e('ES', '2026-09-01', '2026-09-11', 'pass')]), { name: '三菱UFJ銀行', domain: 'bk.mufg.jp' });
  const ufj2 = Object.assign(mk('u2', '', []), { name: '三菱UFJ銀行（GM）', domain: 'bk.mufg.jp' });
  const hit = Object.assign(mk('h1', '', [e('ES', '2026-09-01', '2026-09-05', 'pass')]), { name: '日立製作所' });
  const hit2 = Object.assign(mk('h2', '', []), { name: '日立製作所（3days）' });
  assert.equal(D.expectedDays(list.concat([ufj]), ufj2).days, 10);
  assert.equal(D.expectedDays(list.concat([hit]), hit2).days, 4);
  assert.equal(D.sameCompany(ufj, hit), false);
});

test('同じ会社の判定：頭がカッコの社名は別の会社、ドメインは大文字や www の違いを見ない', () => {
  const n = (id, name, domain) => ({ id, name, domain: domain || '' });
  assert.equal(D.sameCompany(n('a', '（仮）A社'), n('b', '（仮）B社')), false);
  assert.equal(D.sameCompany(n('a', '（仮）A社'), n('b', '（仮）A社（技術職）')), true);
  assert.equal(D.sameCompany(n('a', 'A社（技術職）（2次）'), n('b', 'A社')), true);
  assert.equal(D.sameCompany(n('a', 'X', 'Example.com'), n('b', 'Y', 'example.com')), true);
  assert.equal(D.sameCompany(n('a', 'X', 'https://www.example.com/'), n('b', 'Y', 'example.com')), true);
  assert.equal(D.sameCompany(n('a', 'X', 'a.example.com'), n('b', 'X', 'b.example.com')), false);
});

test('飛び抜けて長い日数は平均から抜く（真ん中の値の2倍より上）', () => {
  assert.deepEqual(D.trimmedAvg([10, 12, 13, 14, 15, 45]), { days: 12.8, n: 5, cut: 1 });   // 真ん中 13.5 → 27 より上を抜く
  assert.deepEqual(D.trimmedAvg([10, 12, 13, 25]), { days: 15, n: 4, cut: 0 });           // 真ん中 12.5 → ちょうど2倍の 25 は残す
  assert.deepEqual(D.trimmedAvg([10, 12, 13, 26]), { days: 11.7, n: 3, cut: 1 });
  assert.deepEqual(D.trimmedAvg([5, 40, 45]), { days: 30, n: 3, cut: 0 });   // 4件未満は抜かない
});

test('結果待ちの経過日数は、提出日が無ければ締切日から数える', () => {
  assert.equal(D.waitingSince(co({ submittedAt: '2026-09-20', dueAt: '2026-09-01T23:59' })), '2026-09-20');
  assert.equal(D.waitingSince(co({ dueAt: '2026-09-01T23:59' })), '2026-09-01');
  assert.equal(D.daysSince('2026-09-20', NOW), 4);
  assert.equal(D.daysSince('2026-09-30', NOW), 0);
  assert.equal(D.daysSince('', NOW), null);
});

// ============================================================
// 選考ルート
// ============================================================

test('ルートの並べ替え・現在地の付け替え', () => {
  let n = D.apply(co({ stage: 'ES' }), { type: 'setRoute', route: ['エントリー', 'ES', '独自面談', '内定'] }, NOW);
  assert.deepEqual(n.route, ['エントリー', 'ES', '独自面談', '内定']);
  n = D.apply(n, { type: 'setRoute', route: n.route, stage: '独自面談' }, NOW);
  assert.equal(n.stage, '独自面談');
});

test('ルートで現在地を移すと、前の段階の締切は外す（つないだ面接と締切がカレンダーに2つ並ばない）', () => {
  const r = ['ES', '一次面接', '最終面接', '内定'];
  const c = co({ stage: '一次面接', route: r, dueAt: '2026-10-10T10:00', dueHasTime: true });
  const ev = D.createEvent('e1', c.id, { kind: '一次面接', startAt: '2026-10-10T10:00', endAt: '2026-10-10T11:00' });
  ev.link = 'due';
  const moved = D.apply(c, { type: 'setRoute', route: r, stage: '最終面接' }, NOW);
  assert.equal(moved.dueAt, '');
  const p = D.syncLinked(c, moved, [ev], () => 'e_new', { type: 'setRoute' }, NOW);
  assert.deepEqual(p.remove, []);
  assert.equal(p.write[0].link, '');
  assert.deepEqual(D.desiredCalendar(moved, p.write, NOW).map((x) => x.key), ['ev:e1']);
  /* 並べ替えだけ（現在地はそのまま）なら締切は残す */
  assert.equal(D.apply(c, { type: 'setRoute', route: ['ES', '一次面接', '内定', '最終面接'] }, NOW).dueAt, '2026-10-10T10:00');
  assert.equal(D.apply(c, { type: 'setRoute', route: r, stage: '一次面接' }, NOW).dueAt, '2026-10-10T10:00');
});

test('現在地を行き着いた段階にすると参加決定・内定になり、前へ戻すと対応中に戻る', () => {
  /* インターン：前の初期のルートで、途中の「インターン」を現在地にする（適性検査から） */
  const intern = co({ term: 'インターン', stage: '適性検査', dueAt: '2030-01-10T12:00', dueHasTime: true });
  let n = D.apply(intern, { type: 'setRoute', route: ['エントリー', 'ES', '適性検査', 'GD', '面接', 'インターン', '内定'], stage: 'インターン' }, NOW);
  assert.equal(n.status, 'joined');
  assert.equal(n.dueAt, '');
  assert.equal(n.resultAt, '2026-09-24');
  /* 最後の段階（内定）を現在地にしても参加決定 */
  n = D.apply(co({ term: 'インターン', stage: '面接' }), { type: 'setRoute', route: D.LEGACY_ROUTE, stage: '内定' }, NOW);
  assert.equal(n.status, 'joined');
  /* 本選考は内定。途中の「インターン」は行き着いた段階ではない */
  n = D.apply(co({ stage: 'ES' }), { type: 'setRoute', route: D.LEGACY_ROUTE, stage: '内定' }, NOW);
  assert.equal(n.status, 'offer');
  const main = D.apply(co({ stage: 'ES' }), { type: 'setRoute', route: ['ES', 'インターン', '内定'], stage: 'インターン' }, NOW);
  assert.equal(main.status, 'todo');
  /* 前の段階へ戻すと対応中。結果日も消える */
  const back = D.apply(n, { type: 'setRoute', route: D.LEGACY_ROUTE, stage: '面接' }, NOW);
  assert.equal(back.status, 'todo');
  assert.equal(back.resultAt, '');
  /* 並べ替えだけ（現在地を渡さない）では状態は変えない */
  assert.equal(D.apply(co({ stage: '内定' }), { type: 'setRoute', route: D.LEGACY_ROUTE }, NOW).status, 'todo');
  /* 見送りは現在地を動かしても見送りのまま */
  const skipped = D.apply(co({ stage: 'ES' }), { type: 'skip' }, NOW);
  assert.equal(D.apply(skipped, { type: 'setRoute', route: D.LEGACY_ROUTE, stage: '内定' }, NOW).status, 'skipped');
});

test('落選中に現在地を付け替えると、落ちた段階も合わせて動く', () => {
  const failed = D.apply(co({ stage: '面接' }), { type: 'fail' }, NOW);
  const n = D.apply(failed, { type: 'setRoute', route: D.routeOf(failed), stage: 'GD' }, NOW);
  assert.equal(n.stage, 'GD');
  assert.equal(n.lostStage, 'GD');
});

test('ルートは2段階以上・現在地は消せない・空や重複は弾く', () => {
  const c = co({ stage: 'ES' });
  assert.throws(() => D.apply(c, { type: 'setRoute', route: ['ES'] }, NOW), /2つ以上/);
  assert.throws(() => D.apply(c, { type: 'setRoute', route: ['エントリー', '内定'] }, NOW), /外せません/);
  assert.throws(() => D.apply(c, { type: 'setRoute', route: ['ES', ' ', '内定'] }, NOW), /空/);
  assert.throws(() => D.apply(c, { type: 'setRoute', route: ['ES', 'ES', '内定'] }, NOW), /同じ段階/);
  assert.throws(() => D.apply(c, { type: 'setRoute', route: ['ES', '内定'], stage: '面接' }, NOW), /ルートに無い/);
});

test('今の段階がもともとルートに無い行は、ルートを直しても止めない', () => {
  const n = D.apply(co({ stage: 'メール自動検出' }), { type: 'setRoute', route: ['ES', '内定'] }, NOW);
  assert.deepEqual(n.route, ['ES', '内定']);
});

test('初期のルート：インターンは ES → テスト → 面接 → インターン、本選考は … → 内定', () => {
  assert.deepEqual(D.defaultRoute('インターン'), ['ES', 'テスト', '面接', 'インターン']);
  assert.deepEqual(D.defaultRoute('本選考'), ['ES', 'テスト', '面接', '内定']);
  assert.deepEqual(D.routeOf({ route: [], term: '本選考' }), ['ES', 'テスト', '面接', '内定']);
  assert.deepEqual(D.routeOf({}), ['ES', 'テスト', '面接', 'インターン']);
  D.routeOf({}).push('x');
  assert.equal(D.DEFAULT_ROUTES.intern.includes('x'), false);
  /* 「よくある段階から選ぶ」の候補は今までのまま */
  assert.deepEqual(D.STAGE_CANDIDATES.slice(0, 3), ['エントリー', 'ES', '適性検査']);
});

test('新しい会社は初期のルートの ES から。最後まで通ると、インターンはインターン参加決定・本選考は内定', () => {
  const s = D.create('s', { name: 'S社', term: 'インターン' });
  assert.deepEqual([s.stage, s.route, s.routeLinks], ['ES', ['ES', 'テスト', '面接', 'インターン'], []]);
  let n = D.apply(Object.assign({}, s, { stage: '面接' }), { type: 'pass' }, NOW);
  assert.deepEqual([n.stage, n.status], ['インターン', 'joined']);
  const m = D.create('m', { name: 'M社', term: '本選考' });
  n = D.apply(Object.assign({}, m, { stage: '面接' }), { type: 'pass' }, NOW);
  assert.deepEqual([n.stage, n.status], ['内定', 'offer']);
});

// ============================================================
// そのほかの書き換え
// ============================================================

test('書類フォルダのリンク：http(s) だけを入れられ、空にすると外れる。予定には触らない', () => {
  const n = D.apply(co(), { type: 'setFolder', url: ' https://drive.google.com/drive/folders/x ' }, NOW);
  assert.equal(n.folderUrl, 'https://drive.google.com/drive/folders/x');
  assert.equal(D.apply(n, { type: 'setFolder', url: '' }, NOW).folderUrl, '');
  assert.throws(() => D.apply(co(), { type: 'setFolder', url: 'javascript:alert(1)' }, NOW), /https:\/\//);
  assert.equal(D.touchesEvents('setFolder'), false);
});

test('マイページ・業種・ドメイン・ロゴ・改名', () => {
  let n = D.apply(co(), { type: 'setInfo', url: ' https://a.example/ ', loginId: ' id1 ' }, NOW);
  assert.equal(n.url, 'https://a.example/');
  assert.equal(n.loginId, 'id1');
  assert.throws(() => D.apply(co(), { type: 'setInfo', url: 'javascript:alert(1)' }, NOW), /https:\/\//);
  n = D.apply(n, { type: 'setIndustry', industry: ' NTT系 ' }, NOW);
  assert.equal(n.industry, 'NTT系');
  n = D.apply(n, { type: 'setDomain', domain: 'a.co.jp' }, NOW);
  assert.equal(n.domain, 'a.co.jp');
  n = D.apply(n, { type: 'setLogo', logo: 'https://logo', manual: true }, NOW);
  assert.equal(n.logoManual, true);
  n = D.apply(n, { type: 'setLogo', logo: '', manual: true }, NOW);
  assert.equal(n.logoManual, false);
  n = D.apply(n, { type: 'rename', name: ' A社（新） ' }, NOW);
  assert.equal(n.name, 'A社（新）');
  assert.throws(() => D.apply(n, { type: 'rename', name: '  ' }, NOW), /空/);
});

// ============================================================
// 会社を作る
// ============================================================

test('追加：既定の値と、URL・ID・ドメイン・段階・締切', () => {
  const c = D.create('c_9', { name: ' D社 ', term: '本選考', url: 'https://d', loginId: 'x', domain: 'd.jp', stage: 'ES', dueAt: '2030-01-01T09:30' });
  assert.equal(c.name, 'D社');
  assert.equal(c.kind, 'company');
  assert.equal(c.status, 'todo');
  assert.equal(c.stage, 'ES');
  assert.deepEqual(c.route, D.DEFAULT_ROUTES.main);
  assert.equal(D.create('c_5', { name: 'G社', term: '本選考' }).stage, 'ES');   // 段階を選ばなければ ES
  assert.equal(c.dueAt, '2030-01-01T09:30');
  assert.equal(c.dueHasTime, true);
  assert.equal(D.create('c_8', { name: 'E社' }).term, 'インターン');
  assert.equal(D.create('c_7', { name: 'テストセンター', kind: 'mgmt' }).kind, 'mgmt');
  assert.throws(() => D.create('c_6', { name: '' }), /空/);
  assert.throws(() => D.create('', { name: 'F社' }), /ID/);
});

test('追加：ルートに無い段階で足したら、よくある順でルートに差し込み、通過で次へ進める', () => {
  const at = (stage, term = '本選考') => D.create('c_1', { name: 'A社', term, stage });
  assert.deepEqual(at('一次面接').route, ['ES', 'テスト', '一次面接', '面接', '内定']);
  assert.equal(D.apply(at('一次面接'), { type: 'pass' }, NOW).stage, '面接');
  assert.deepEqual(at('GD').route, ['ES', 'テスト', 'GD', '面接', '内定']);
  assert.deepEqual(at('エントリー').route, ['エントリー', 'ES', 'テスト', '面接', '内定']);
  assert.deepEqual(at('内定', 'インターン').route, ['ES', 'テスト', '面接', 'インターン', '内定']);
  /* 順の分からない自分で付けた名前は、行き着く段階の手前 */
  assert.deepEqual(at('リクルーター面談').route, ['ES', 'テスト', '面接', 'リクルーター面談', '内定']);
  /* ルートにある段階なら、ルートはそのまま */
  assert.deepEqual(at('面接').route, D.DEFAULT_ROUTES.main);
});

test('状態に合わない値を片付ける（旧版の名残）', () => {
  const junk = { submittedAt: '2026-09-01', resultAt: '2026-07-23', lostStage: 'ES', dueAt: '2026-10-01T10:00', dueHasTime: true };
  const n = (status) => D.normalize(co(Object.assign({ status, stage: '面接' }, junk)));
  assert.deepEqual(pick(n('todo')), ['todo', '', '', '', '2026-10-01T10:00', true]);
  assert.deepEqual(pick(n('waiting')), ['waiting', '2026-09-01', '', '', '2026-10-01T10:00', true]);
  assert.deepEqual(pick(n('joined')), ['joined', '2026-09-01', '2026-07-23', '', '', false]);
  assert.deepEqual(pick(n('offer')), ['offer', '2026-09-01', '2026-07-23', '', '', false]);
  assert.deepEqual(pick(n('failed')), ['failed', '2026-09-01', '2026-07-23', 'ES', '', false]);
  assert.deepEqual(pick(n('skipped')), ['skipped', '2026-09-01', '', '', '', false]);
  assert.equal(D.normalize(co({ status: 'failed', stage: 'GD', lostStage: '' })).lostStage, 'GD');
  assert.equal(D.normalize(co({ status: '' })).status, 'todo');
  assert.equal(D.normalize(co({ dueAt: '', dueHasTime: true })).dueHasTime, false);
  function pick(c) { return [c.status, c.submittedAt, c.resultAt, c.lostStage, c.dueAt, c.dueHasTime]; }
});

test('片付けたあとの値は、操作で作る値と食い違わない', () => {
  const base = co({ stage: 'ES', dueAt: '2026-10-01T10:00', dueHasTime: true });
  for (const type of ['pass', 'fail', 'done', 'skip', 'join']) {
    const after = D.apply(base, { type }, NOW);
    assert.deepEqual(D.normalize(after), after, type);
  }
  const failed = D.apply(base, { type: 'fail' }, NOW);
  assert.deepEqual(D.normalize(D.apply(failed, { type: 'reopen' }, NOW)), D.apply(failed, { type: 'reopen' }, NOW));
});

test('同じ区分の重複を見つける。改名中の本人は除く', () => {
  const list = [co({ id: 'a', name: 'A社', term: '本選考' }), co({ id: 'b', name: 'B社', term: 'インターン' })];
  assert.equal(D.duplicateOf(list, ' A社 ', '本選考').id, 'a');
  assert.equal(D.duplicateOf(list, 'A社', 'インターン'), null);
  assert.equal(D.duplicateOf(list, 'A社', '本選考', 'a'), null);
  assert.equal(D.duplicateOf(list, 'B社', '').id, 'b');
});

test('Wikipedia の画像は、ファイル名がロゴらしくなければ写真とみなす', () => {
  const up = (f) => 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/' + f + '/200px-' + f;
  assert.equal(D.isWikipediaPhoto(up('NTT_Head_Office.jpg')), true);
  assert.equal(D.isWikipediaPhoto(up('NTT_logo.svg') + '.png'), false);
  assert.equal(D.isWikipediaPhoto(up(encodeURIComponent('スカイマークのロゴ.png'))), false);
  assert.equal(D.isWikipediaPhoto('https://commons.wikimedia.org/wiki/Special:FilePath/HQ.jpg?width=240'), false);   // Wikidata の公式ロゴ
  assert.equal(D.isWikipediaPhoto('none'), false);
  assert.equal(D.isWikipediaPhoto(''), false);
});

test('区分の名前：前の名前「夏インターン」と空は「インターン」として読む', () => {
  assert.equal(D.DEFAULT_TERM, 'インターン');
  assert.equal(D.termOf('夏インターン'), 'インターン');
  assert.equal(D.termOf(' '), 'インターン');
  assert.equal(D.termOf(undefined), 'インターン');
  assert.equal(D.termOf('本選考'), '本選考');
  assert.equal(D.goalOf('夏インターン'), 'joined');
  assert.equal(D.goalOf('本選考'), 'offer');
  assert.equal(D.create('c_9', { name: 'F社', term: '夏インターン' }).term, 'インターン');
  assert.equal(D.normalize(co({ term: '夏インターン' })).term, 'インターン');
  /* 前の名前のままの行も、同じ区分として重複を見つけ、本選考へ引き継げる */
  const old = co({ id: 'o', name: 'O社', term: '夏インターン' });
  assert.equal(D.duplicateOf([old], 'O社', 'インターン').id, 'o');
  assert.equal(D.carryOver(old, 'c_10').term, '本選考');
  assert.throws(() => D.carryOver(old, 'c_11', 'インターン'), /同じ区分には引き継げません/);
});

test('本選考へ引き継ぐ：会社情報とフォルダを写し、選考は本選考の初期のルートの ES から', () => {
  const src = co({ term: 'インターン', stage: '内定', status: 'joined', url: 'https://a', loginId: 'ida',
    domain: 'a.co.jp', industry: '金融', logo: 'L', folderUrl: 'https://drive/a', route: ['エントリー', 'GD', '内定'], pw: 'secret' });
  const n = D.carryOver(src, 'c_2');
  assert.equal(n.id, 'c_2');
  assert.equal(n.term, '本選考');
  assert.equal(n.stage, 'ES');
  assert.equal(n.status, 'todo');
  assert.equal(n.loginId, 'ida');
  assert.equal(n.folderUrl, 'https://drive/a');
  assert.deepEqual(n.route, D.DEFAULT_ROUTES.main);
  assert.equal('pw' in n, false);
  assert.throws(() => D.carryOver(co({ term: '本選考' }), 'c_3'), /同じ区分/);
});

test('別の選考を足す：同じ区分・同じマイページ・同じルート', () => {
  const src = co({ url: 'https://a', route: ['説明会', 'ES', '内定'], stage: 'ES', folderUrl: 'https://drive/a' });
  const n = D.split(src, 'c_4', 'A社（別コース）');
  assert.equal(n.term, src.term);
  assert.equal(n.url, 'https://a');
  assert.deepEqual(n.route, ['説明会', 'ES', '内定']);
  assert.equal(n.stage, '説明会');
  assert.equal(n.folderUrl, 'https://drive/a');
});

test('別の選考を足す：元の会社が前の初期のルートのままなら、今の初期のルート（簡単なほう）で作る', () => {
  const old = co({ term: '本選考', route: D.LEGACY_ROUTE.slice(), stage: '面接', routeLinks: ['ES'] });
  const n = D.split(old, 'c_6', 'B社（別コース）');
  assert.deepEqual(n.route, D.defaultRoute('本選考'));
  assert.equal(n.stage, 'ES');
  assert.deepEqual(n.routeLinks, []);
  const intern = co({ term: 'インターン', route: D.LEGACY_ROUTE.slice() });
  assert.deepEqual(D.split(intern, 'c_8', 'C社（別コース）').route, D.defaultRoute('インターン'));
});

// ============================================================
// カレンダー
// ============================================================

test('締切の予定：時刻ありは30分枠、通知は4日前と2日前。パスワードは書かない', () => {
  const c = co({ name: 'A社', stage: 'ES', url: 'https://a', loginId: 'ida', pw: 'secret',
    dueAt: '2026-10-03T23:59', dueHasTime: true });
  const [d] = D.desiredCalendar(c, []);
  assert.equal(d.key, 'due');
  assert.equal(d.allDay, false);
  assert.equal(d.start, '2026-10-03T23:59');
  assert.equal(d.end, '2026-10-04T00:29');
  assert.deepEqual(d.reminders, [5760, 2880]);
  assert.match(d.title, /A社/);
  assert.match(d.description, /https:\/\/a/);
  assert.match(d.description, /ida/);
  assert.doesNotMatch(JSON.stringify(d), /secret|パスワード/);
});

test('締切の予定：時刻なしは終日（終わりは翌日）', () => {
  const [d] = D.desiredCalendar(co({ dueAt: '2026-12-31T23:59', dueHasTime: false }), []);
  assert.equal(d.allDay, true);
  assert.equal(d.start, '2026-12-31');
  assert.equal(d.end, '2027-01-01');
});

test('締切の予定は対応中のときだけ。見送り・落選・結果待ち・通過で消える', () => {
  const c = co({ stage: 'ES', dueAt: '2026-10-03T23:59', dueHasTime: true });
  const keys = (x) => D.desiredCalendar(x, []).map((i) => i.key);
  assert.deepEqual(keys(c), ['due']);
  for (const type of ['skip', 'fail', 'done', 'pass']) {
    assert.deepEqual(keys(D.apply(c, { type }, NOW)), [], type);
  }
  // 結果待ちから対応中に戻すと、残しておいた締切の予定が戻る
  assert.deepEqual(keys(D.apply(D.apply(c, { type: 'done' }, NOW), { type: 'reopen' }, NOW)), ['due']);
});

test('予定：単発は開始から1時間（終わりが無いとき）、通知は前日と1時間前', () => {
  const c = co({ id: 'c_1', name: 'A社', url: 'https://a' });
  const items = D.desiredCalendar(c, [
    { id: 'e1', companyId: 'c_1', kind: '面接', startAt: '2026-10-01T10:00', place: 'オンライン' },
    { id: 'e2', companyId: 'c_1', kind: '説明会', startAt: '2026-10-02T13:00', endAt: '2026-10-02T15:00' },
    { id: 'e3', companyId: 'c_other', kind: '面接', startAt: '2026-10-01T10:00' }
  ]);
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((i) => i.key), ['ev:e1', 'ev:e2']);
  assert.equal(items[0].title, '【面接】A社');
  assert.equal(items[0].end, '2026-10-01T11:00');
  assert.equal(items[0].description, 'オンライン\nマイページ: https://a');
  assert.deepEqual(items[0].reminders, [1440, 60]);
  assert.equal(items[1].end, '2026-10-02T15:00');
});

test('予定：終日は終わりの翌日まで、通知は前日だけ', () => {
  const [a] = D.desiredCalendar(co(), [{ id: 'e', companyId: 'c_1', kind: 'インターン', startAt: '2026-10-01T00:00', endAt: '2026-10-03T00:00', allDay: true }]);
  assert.equal(a.allDay, true);
  assert.equal(a.start, '2026-10-01');
  assert.equal(a.end, '2026-10-04');
  assert.deepEqual(a.reminders, [1440]);
});

test('予定：連日は日ごとに別の予定。初日だけ前日にも通知', () => {
  const items = D.desiredCalendar(co({ name: 'A社' }), [{ id: 'e', companyId: 'c_1', kind: 'インターン',
    startAt: '2026-08-01T10:00', endAt: '2026-08-03T17:00', daily: true }]);
  assert.equal(items.length, 3);
  assert.deepEqual(items.map((i) => i.key), ['ev:e#0', 'ev:e#1', 'ev:e#2']);
  assert.equal(items[1].start, '2026-08-02T10:00');
  assert.equal(items[1].end, '2026-08-02T17:00');
  assert.equal(items[2].title, '【インターン】A社（3/3日目）');
  assert.deepEqual(items[0].reminders, [1440, 60]);
  assert.deepEqual(items[1].reminders, [60]);
});

test('予定：連日は最大60日。終わりの時刻が開始より前なら1時間枠', () => {
  const items = D.desiredCalendar(co(), [{ id: 'e', companyId: 'c_1', kind: 'インターン',
    startAt: '2026-01-01T18:00', endAt: '2026-12-31T09:00', daily: true }]);
  assert.equal(items.length, 60);
  assert.equal(items[0].end, '2026-01-01T19:00');
});

test('見送り・落選では、これから先の予定だけを外し、終わった予定は残す', () => {
  const events = [
    { id: 'past', companyId: 'c_1', kind: '説明会', startAt: '2026-09-20T10:00' },
    { id: 'now', companyId: 'c_1', kind: '面接', startAt: '2026-09-24T11:30', endAt: '2026-09-24T12:30' },
    { id: 'future', companyId: 'c_1', kind: '面接', startAt: '2026-10-01T10:00' },
    { id: 'daily', companyId: 'c_1', kind: 'インターン', startAt: '2026-09-23T10:00', endAt: '2026-09-25T17:00', daily: true },
    { id: 'allday', companyId: 'c_1', kind: 'インターン', startAt: '2026-09-23T00:00', allDay: true }
  ];
  const keys = (c) => D.desiredCalendar(c, events, NOW).map((i) => i.key);
  const all = ['ev:past', 'ev:now', 'ev:future', 'ev:daily#0', 'ev:daily#1', 'ev:daily#2', 'ev:allday'];
  assert.deepEqual(keys(co()), all);
  for (const type of ['skip', 'fail']) {
    const closed = D.apply(co(), { type }, NOW);
    // 開催中（12:30 まで）と、連日の今日・あしたの分は外れる
    assert.deepEqual(keys(closed), ['ev:past', 'ev:daily#0', 'ev:allday'], type);
    assert.deepEqual(keys(D.apply(closed, { type: 'reopen' }, NOW)), all, type);
  }
  // 結果待ちや内定では予定をそのまま残す
  assert.deepEqual(keys(co({ status: 'waiting' })), all);
  assert.deepEqual(keys(co({ status: 'offer' })), all);
});

test('予定の入力をそろえる', () => {
  const e = D.createEvent('e1', 'c_1', { kind: ' 面接 ', startAt: '2026-10-01T10:00', endAt: '2026-10-01T09:00', daily: true, place: ' 本社 ' });
  assert.deepEqual(e, { id: 'e1', companyId: 'c_1', kind: '面接', startAt: '2026-10-01T10:00', endAt: '', allDay: false, daily: false, place: '本社' });
  const a = D.createEvent('e2', 'c_1', { startAt: '2026-10-01', endAt: '2026-10-03', allDay: true, daily: true });
  assert.equal(a.kind, '予定');
  assert.equal(a.startAt, '2026-10-01T00:00');
  assert.equal(a.endAt, '2026-10-03T00:00');
  assert.equal(a.daily, false);
  assert.equal(D.createEvent('e3', 'c_1', { startAt: '2026-10-01T10:00', endAt: '2026-10-03T17:00', daily: true }).daily, true);
  assert.throws(() => D.createEvent('e4', 'c_1', { startAt: '' }), /形式/);
  assert.throws(() => D.createEvent('e5', 'c_1', { startAt: '2026-10-01T10:00', endAt: 'x' }), /終わり/);
  assert.throws(() => D.createEvent('e6', '', { startAt: '2026-10-01T10:00' }), /会社/);
});

test('予定：開始が読めないものは置かない', () => {
  assert.deepEqual(D.desiredCalendar(co(), [{ id: 'e', companyId: 'c_1', startAt: '' }]), []);
});

test('差分：無いものは作り、違うものは直し、要らないものは消す', () => {
  const c = co({ dueAt: '2026-10-03T23:59', dueHasTime: true });
  const events = [{ id: 'e1', companyId: 'c_1', kind: '面接', startAt: '2026-10-01T10:00' }];
  const want = D.desiredCalendar(c, events);
  const res = D.calendarDiff(want, {
    due: { id: 'g1', sig: D.calendarSig(want[0]) },   // 同じ中身
    'ev:e1': 'g2',                                     // 中身がわからない
    'ev:old': 'g3'                                     // もう要らない
  });
  assert.deepEqual(res.keep, [{ key: 'due', id: 'g1' }]);
  assert.deepEqual(res.update.map((u) => u.id), ['g2']);
  assert.deepEqual(res.remove, [{ key: 'ev:old', id: 'g3' }]);
  assert.deepEqual(res.create, []);

  // 見送りにすると、締切とこれから先の面接は消す側に回る
  const skipped = D.apply(c, { type: 'skip' }, NOW);
  const res2 = D.calendarDiff(D.desiredCalendar(skipped, events, NOW), { due: 'g1', 'ev:e1': 'g2' });
  assert.deepEqual(res2.remove, [{ key: 'due', id: 'g1' }, { key: 'ev:e1', id: 'g2' }]);
  assert.deepEqual(D.calendarDiff(want, {}).create.length, 2);
});

test('差分：改名すると見出しが変わるので直す側に入る', () => {
  const c = co({ name: 'A社', dueAt: '2026-10-03T23:59', dueHasTime: true });
  const before = D.desiredCalendar(c, []);
  const after = D.desiredCalendar(D.apply(c, { type: 'rename', name: 'A社（新）' }, NOW), []);
  const res = D.calendarDiff(after, { due: { id: 'g1', sig: D.calendarSig(before[0]) } });
  assert.equal(res.update.length, 1);
});

test('指紋は通知の順番に左右されない', () => {
  const a = { title: 't', start: '2026-01-01', end: '2026-01-02', allDay: true, reminders: [60, 1440] };
  assert.equal(D.calendarSig(a), D.calendarSig(Object.assign({}, a, { reminders: [1440, 60] })));
});

// ============================================================
// 社名と業種
// ============================================================

test('社名の短縮：法人格と全角英数を落とす', () => {
  assert.equal(D.shortName('株式会社ＮＴＴデータ'), 'NTTデータ');
  assert.equal(D.shortName('（株）日立製作所'), '日立製作所');
  assert.equal(D.shortName('ソニー(株)'), 'ソニー');
  assert.equal(D.shortName('株式会社'), '株式会社');
  assert.equal(D.shortName(null), '');
});

test('業種の推定：細かい方を先に当てる。手で入れた業種が優先', () => {
  assert.equal(D.industryOf('株式会社NTTデータ'), 'IT・SIer');
  assert.equal(D.industryOf('NTT東日本'), '通信');
  assert.equal(D.industryOf('三菱UFJ銀行'), '金融');
  assert.equal(D.industryOf('日本航空（JAL）'), '航空・運輸');
  assert.equal(D.industryOf('謎の会社'), 'その他');
  /* 銀行の「システム」コースは金融、銀行系でも IT 子会社は IT、研究所はコンサル */
  assert.equal(D.industryOf('三菱UFJ(システムデジタル)'), '金融');
  assert.equal(D.industryOf('みずほFG（Experience ITシステム）'), '金融');
  assert.equal(D.industryOf('MUIT'), 'IT・SIer');
  assert.equal(D.industryOf('NTTDATA研究'), 'コンサル');
  assert.equal(D.industryOf('NTT DATA'), 'IT・SIer');
  assert.equal(D.industryOf('NTTファイナンス'), '金融');
  assert.equal(D.industryOf('日本アイ・ビー・エム'), 'IT・SIer');
  assert.equal(D.industryOf('伊藤忠テクノソリューションズ'), 'IT・SIer');
  /* 前は「その他」や別の業界に入っていたもの */
  for (const n of ['ジェーシービー', '第一生命', 'りそな', 'JAL CARD']) assert.equal(D.industryOf(n), '金融', n);
  for (const n of ['JTB', 'HIS', '令和トラベル']) assert.equal(D.industryOf(n), '旅行・観光', n);
  for (const n of ['ニコン', 'JFE', '旭化成']) assert.equal(D.industryOf(n), 'メーカー', n);
  assert.equal(D.INDUSTRY_NAMES.filter((x) => x === 'IT・SIer').length, 1);   // 候補の一覧に同じ業界を2回出さない
  assert.equal(D.industryFor({ name: '三菱UFJ銀行', industry: 'メガバンク' }), 'メガバンク');
  assert.equal(D.industryFor({ name: '三菱UFJ銀行', industry: ' ' }), '金融');
});

// ============================================================
// 記録タブ
// ============================================================

function sample() {
  const mk = (id, over) => Object.assign(D.create(id, { name: id, term: '本選考', route: D.LEGACY_ROUTE }), over);
  return [
    mk('A銀行', { stage: '面接', status: 'failed', lostStage: '面接' }),                                // エントリー〜GD 通過、面接で落選
    mk('B銀行', { stage: '内定', status: 'offer' }),                                                   // 最後まで
    mk('C商事', { stage: 'ES', status: 'waiting', submittedAt: '2026-09-14' }),                         // 結果待ち 10日
    mk('Dシステム', { stage: 'ES', status: 'todo', dueAt: '2026-09-20T23:59', dueHasTime: true }),      // 締切経過で結果待ち
    mk('E社', { stage: 'エントリー', status: 'skipped' }),                                              // 数えない
    mk('F社', { stage: '面接', status: 'failed', lostStage: '面接', industry: '金融' }),
    mk('テストセンター', { kind: 'mgmt', stage: 'ES' })                                                  // 管理用は数えない
  ];
}

test('記録：社数・通過数・進行中・終了・見送り', () => {
  const t = D.tally(sample(), NOW);
  assert.equal(t.entered, 5);
  assert.equal(t.skipped, 1);
  assert.equal(t.failed, 2);
  assert.equal(t.live, 3);
  // A:4 + B:7 + C:1 + D:1 + F:4 = 17
  assert.equal(t.passes, 17);
  assert.deepEqual(t.breakdown, { todo: 0, waiting: 2, joined: 0, offer: 1 });
});

test('記録：段階別の通過率と、一番多く終わった段階', () => {
  const t = D.tally(sample(), NOW);
  const s = Object.fromEntries(t.stages.map((x) => [x.stage, x]));
  assert.deepEqual(t.stages.map((x) => x.stage), D.LEGACY_ROUTE);
  assert.deepEqual([s['面接'].pass, s['面接'].fail, s['面接'].rate], [1, 2, 33]);
  assert.deepEqual([s['ES'].pass, s['ES'].wait, s['ES'].rate], [3, 2, 100]);
  assert.equal(s['内定'].rate, 100);
  assert.deepEqual(t.worst, { stage: '面接', count: 2, share: 100 });
});

test('記録：最も進んだ段階はルート内の割合で比べる', () => {
  const t = D.tally(sample(), NOW);
  assert.deepEqual(t.deepest, { stage: '内定', rate: 100 });
  const short = D.tally([Object.assign(D.create('x', { name: 'X' }), { route: ['ES', '面談', '内定'], stage: '面談' }),
    Object.assign(D.create('y', { name: 'Y', route: D.LEGACY_ROUTE }), { stage: '面接' })], NOW);
  // 3段階中の2つ目（50%）より、7段階中の5つ目（67%）の方が進んでいる
  assert.deepEqual(short.deepest, { stage: '面接', rate: 67 });
});

test('記録：結果待ちの件数・平均・最長（締切経過の行は締切日から数える）', () => {
  const t = D.tally(sample(), NOW);
  assert.equal(t.waiting.count, 2);
  assert.equal(t.waiting.avg, 7);   // (10 + 4) / 2
  assert.deepEqual(t.waiting.longest, { name: 'C商事', days: 10 });
});

test('記録：業界別は社を単位に、決着した社のうち決定まで行った割合', () => {
  const t = D.tally(sample(), NOW);
  const fin = t.industries.find((x) => x.name === '金融');
  assert.deepEqual([fin.count, fin.got, fin.fail, fin.live, fin.rate], [3, 1, 2, 0, 33]);
  // (4/6 + 1 + 4/6) / 3 = 78%
  assert.equal(fin.reach, 78);
  assert.equal(t.industries[0].name, '金融');
});

test('記録：業界は件数の多い順、「その他」は多くても最後', () => {
  const mk = (id) => D.create(id, { name: id });
  const t = D.tally([mk('謎1'), mk('謎2'), mk('謎3'), mk('X銀行')], NOW);
  assert.deepEqual(t.industries.map((x) => x.name), ['金融', 'その他']);
});

test('記録：業界×段階は結果が出たものだけ数える', () => {
  const t = D.tally(sample(), NOW);
  const fin = t.industryStages.find((x) => x.name === '金融');
  const s = Object.fromEntries(fin.stages.map((x) => [x.stage, x]));
  assert.deepEqual([s['面接'].pass, s['面接'].fail, s['面接'].rate], [1, 2, 33]);
  // C商事（商社）は ES が結果待ちなので、通過したエントリーだけが出る
  const trade = t.industryStages.find((x) => x.name === '商社');
  assert.deepEqual(trade.stages.map((x) => x.stage), ['エントリー']);
});

test('記録：ルートに無い段階も数え、既定の段階の後ろに並べる', () => {
  const t = D.tally([Object.assign(D.create('x', { name: 'X' }), { stage: '独自面談', status: 'failed', lostStage: '独自面談' })], NOW);
  assert.deepEqual(t.stages.map((x) => [x.stage, x.fail]), [['独自面談', 1]]);
  assert.deepEqual(t.worst, { stage: '独自面談', count: 1, share: 100 });
});

test('記録：0件でも落ちない', () => {
  const t = D.tally([], NOW);
  assert.equal(t.entered, 0);
  assert.equal(t.deepest, null);
  assert.equal(t.worst, null);
  assert.equal(t.waiting.longest, null);
  assert.deepEqual(t.industries, []);
});


// ============================================================
// 「次とまとめて結果が出る」の印
// ============================================================

/* ES とテストをつないだ本選考の会社 */
function linked(over) {
  return Object.assign(D.create('L', { name: 'L社', term: '本選考', route: ['ES', 'テスト', '面接', '内定'], routeLinks: ['ES'] }), over || {});
}

test('印：段階ごとに付け外しでき、最後の段階には付けられない', () => {
  let c = D.create('x', { name: 'X社', term: '本選考' });
  c = D.apply(c, { type: 'setLink', stage: 'ES', on: true }, NOW);
  c = D.apply(c, { type: 'setLink', stage: 'テスト', on: true }, NOW);
  assert.deepEqual(c.routeLinks, ['ES', 'テスト']);
  assert.deepEqual(D.gatesOf(c), [['ES', 'テスト', '面接'], ['内定']]);
  c = D.apply(c, { type: 'setLink', stage: 'テスト', on: false }, NOW);
  assert.deepEqual(D.gatesOf(c), [['ES', 'テスト'], ['面接'], ['内定']]);
  assert.throws(() => D.apply(c, { type: 'setLink', stage: '内定', on: true }, NOW), /最後の段階には付けられません。/);
  assert.throws(() => D.apply(c, { type: 'setLink', stage: '無い', on: true }, NOW), /ルートに無い/);
  /* 外すのは最後の段階でもできる（印が無いのでそのまま） */
  assert.deepEqual(D.apply(c, { type: 'setLink', stage: '内定', on: false }, NOW).routeLinks, ['ES']);
});

test('印の無いルートは今までどおり：関門は段階ごと、提出して次へは使えない', () => {
  const c = co({ stage: 'ES' });
  assert.deepEqual(D.linksOf(c), []);
  assert.equal(D.gatesOf(c).length, D.LEGACY_ROUTE.length);
  assert.throws(() => D.apply(c, { type: 'advance' }, NOW), /印が付いていません/);
  assert.equal(D.apply(c, { type: 'done' }, NOW).status, 'waiting');
});

test('提出して次へ：結果待ちを通らず次の段階の対応中へ。締切は空にし、締切の予定も消える', () => {
  const c = linked({ stage: 'ES', dueAt: '2026-10-01T23:59', dueHasTime: true });
  assert.equal(D.nextStage(c), 'テスト');
  assert.deepEqual(D.desiredCalendar(c, [], NOW).map((i) => i.key), ['due']);
  const n = D.apply(c, { type: 'advance' }, NOW);
  assert.deepEqual([n.stage, n.status, n.dueAt, n.dueHasTime, n.submittedAt], ['テスト', 'todo', '', false, '']);
  assert.deepEqual(D.desiredCalendar(n, [], NOW), []);
  /* テストには印が無いので、次は今までどおり完了にして結果待ちへ */
  assert.throws(() => D.apply(n, { type: 'advance' }, NOW), /印が付いていません/);
  const w = D.apply(n, { type: 'done' }, NOW);
  assert.equal(w.status, 'waiting');
  /* 通過すると、つながりの次の関門（面接）へ */
  assert.equal(D.apply(w, { type: 'pass' }, NOW).stage, '面接');
  assert.throws(() => D.apply(linked({ stage: 'ES', status: 'waiting' }), { type: 'advance' }, NOW), /次へ進めません/);
});

test('1段階戻すで、つながりの途中に戻れる', () => {
  const n = D.apply(linked({ stage: 'テスト' }), { type: 'prev' }, NOW);
  assert.deepEqual([n.stage, n.status], ['ES', 'todo']);
  const f = D.apply(linked({ stage: '面接', status: 'failed', lostStage: '面接' }), { type: 'prev' }, NOW);
  assert.equal(f.stage, 'テスト');
});

test('ルートを並べ替えても、印は段階の名前で残る。ルートから外れた段階と最後の段階の印は外れる', () => {
  let c = linked();
  c = D.apply(c, { type: 'setRoute', route: ['テスト', '面接', '内定', 'ES'] }, NOW);
  assert.deepEqual(c.routeLinks, []);            // ES が最後になったので外れる
  c = D.apply(linked(), { type: 'setRoute', route: ['ES', 'テスト', '面接', '内定', '入社'] }, NOW);
  assert.deepEqual(c.routeLinks, ['ES']);
  c = D.apply(c, { type: 'setRoute', route: c.route, links: ['テスト', '入社'] }, NOW);
  assert.deepEqual(c.routeLinks, ['テスト']);
});

// ============================================================
// 段階を消す
// ============================================================

test('段階を消す：今の段階でなければ、現在地はそのまま', () => {
  const n = D.apply(co({ stage: 'ES' }), { type: 'removeStage', stage: 'GD' }, NOW);
  assert.equal(n.stage, 'ES');
  assert.equal(n.route.includes('GD'), false);
});

test('段階を消す：今の段階なら次の段階が現在地。最後の段階なら1つ前。締切は残す', () => {
  const c = co({ stage: 'GD', dueAt: '2026-10-01T23:59', dueHasTime: true });
  assert.equal(D.removalTarget(c, 'GD'), '面接');
  assert.equal(D.removalTarget(c, '面接'), '');     // 今の段階でなければ空
  const n = D.apply(c, { type: 'removeStage', stage: 'GD' }, NOW);
  assert.deepEqual([n.stage, n.dueAt, n.status], ['面接', '2026-10-01T23:59', 'todo']);
  const last = co({ stage: '内定', status: 'offer' });
  assert.equal(D.removalTarget(last, '内定'), '最終面接');
  assert.equal(D.apply(last, { type: 'removeStage', stage: '内定' }, NOW).stage, '最終面接');
});

test('段階を消す：落選した会社で落ちた段階を消すと、落ちた段階も同じ決まりで動く', () => {
  const f = D.apply(co({ stage: '面接' }), { type: 'fail' }, NOW);
  assert.equal(D.removalTarget(f, '面接'), '最終面接');
  const n = D.apply(f, { type: 'removeStage', stage: '面接' }, NOW);
  assert.deepEqual([n.stage, n.lostStage, n.status], ['最終面接', '最終面接', 'failed']);
});

test('段階を消す：2つより少なくなる削除はできない。ルートに無い段階は消せない', () => {
  const c = co({ route: ['ES', '内定'], stage: 'ES' });
  assert.throws(() => D.apply(c, { type: 'removeStage', stage: 'ES' }, NOW), /2つ以上/);
  assert.throws(() => D.apply(co(), { type: 'removeStage', stage: '無い' }, NOW), /ルートに無い/);
});

test('段階を消しても、印のつながりは崩れない', () => {
  const chain = (links) => Object.assign(D.create('C', { name: 'C社', term: '本選考', route: ['A', 'B', 'C', 'D', 'E'], routeLinks: links }), { stage: 'A' });
  const gates = (c, s) => D.gatesOf(D.apply(c, { type: 'removeStage', stage: s }, NOW)).map((g) => g.join('＋'));
  /* A＋B＋C / D / E */
  const c = chain(['A', 'B']);
  assert.deepEqual(gates(c, 'B'), ['A＋C', 'D', 'E']);   // つながりの途中を消す → つながったまま
  assert.deepEqual(gates(c, 'C'), ['A＋B', 'D', 'E']);   // つながりの最後を消す → B が最後。D とはつながらない
  assert.deepEqual(gates(c, 'A'), ['B＋C', 'D', 'E']);   // つながりの最初を消す
  assert.deepEqual(gates(c, 'D'), ['A＋B＋C', 'E']);     // つながりの外は関係ない
  /* 最後の段階を消して、印の付いた段階が最後になったら、その印は外れる */
  const d = chain(['C', 'D']);                            // A / B / C＋D＋E
  assert.deepEqual(gates(d, 'E'), ['A', 'B', 'C＋D']);
});

// ============================================================
// 記録タブ：つながった段階は1つの関門として数える
// ============================================================

test('記録：つながった段階は1つの関門（「ES＋テスト」で1行）。通過・落選は1回だけ数える', () => {
  const mk = (id, over) => Object.assign(linked({ id, name: id }), over);
  const t = D.tally([
    mk('通過社', { stage: '面接', status: 'waiting' }),                 // ES＋テストを通過、面接は結果待ち
    mk('途中落ち社', { stage: 'ES', status: 'failed', lostStage: 'ES' }),   // つながりの途中で落選 → 関門の落選
    mk('最後落ち社', { stage: 'テスト', status: 'failed', lostStage: 'テスト' }),
    mk('途中社', { stage: 'テスト', status: 'todo' }),                   // つながりの途中にいる → 関門は結果待ち
    mk('内定社', { stage: '内定', status: 'offer' })
  ], NOW);
  const s = Object.fromEntries(t.stages.map((x) => [x.stage, x]));
  assert.deepEqual(t.stages.map((x) => x.stage), ['ES＋テスト', '面接', '内定']);
  assert.deepEqual([s['ES＋テスト'].pass, s['ES＋テスト'].fail, s['ES＋テスト'].wait], [2, 2, 1]);
  assert.deepEqual([s['面接'].pass, s['面接'].wait], [1, 1]);
  assert.equal(t.passes, 2 + 1 + 1);
  assert.deepEqual(t.worst, { stage: 'ES＋テスト', count: 2, share: 100 });
  const x = t.industryStages[0].stages.find((r) => r.stage === 'ES＋テスト');
  assert.deepEqual([x.pass, x.fail], [2, 2]);
});

test('記録：印の無い会社と印のある会社が混ざっても、関門ごとに並ぶ', () => {
  const t = D.tally([linked({ id: 'a', stage: '面接', status: 'waiting' }), co({ id: 'b', stage: 'GD', status: 'waiting' })], NOW);
  assert.deepEqual(t.stages.map((x) => x.stage), ['エントリー', 'ES', 'ES＋テスト', '適性検査', 'GD', '面接']);
});

// ============================================================
// 締切と予定のつながり
// ============================================================

const ev = (over) => Object.assign(D.createEvent('e_1', 'c_1', { kind: '面接', startAt: '2026-10-05T14:00', endAt: '2026-10-05T15:30' }), over || {});

test('つなぐのは日程が必ず決まる段階（面接・GD・面談・インターン）だけ。ES やテストはつながない', () => {
  assert.equal(D.scheduleKind('一次面接'), '面接');
  assert.equal(D.scheduleKind('最終面接'), '面接');
  assert.equal(D.scheduleKind('GD'), 'GD');
  assert.equal(D.scheduleKind('リクルーター面談'), '面談');
  assert.equal(D.scheduleKind('インターン'), 'インターン');
  for (const s of ['ES', '適性検査', 'テスト', 'エントリー']) assert.equal(D.scheduleKind(s), '', s);
  assert.equal(D.canLinkDue(co({ stage: '一次面接' }), '面接'), true);
  assert.equal(D.canLinkDue(co({ stage: 'ES' }), '面接'), false);
  assert.equal(D.canLinkDue(co({ stage: '面接', status: 'waiting' }), '面接'), false);
});

test('予定を足す：締切が空ならつないで締切にも入れる。別の日時の締切は聞くまで上書きしない', () => {
  const c = co({ stage: '面接' });
  let p = D.linkOnAdd(c, ev(), []);
  assert.equal(p.event.link, 'due');
  assert.deepEqual(p.due, { dueAt: '2026-10-05T14:00', hasTime: true });

  const other = co({ stage: '面接', dueAt: '2026-10-07T10:00', dueHasTime: true });
  p = D.linkOnAdd(other, ev(), []);
  assert.equal(p.conflict, true);
  assert.equal(p.event.link, '');
  p = D.linkOnAdd(other, ev(), [], { replaceDue: true });
  assert.equal(p.event.link, 'due');
  assert.equal(p.due.dueAt, '2026-10-05T14:00');

  /* 同じ日時の締切なら、聞かずにつなぐ（締切は書き換えない） */
  p = D.linkOnAdd(co({ stage: '面接', dueAt: '2026-10-05T14:00', dueHasTime: true }), ev(), []);
  assert.equal(p.event.link, 'due');
  assert.equal(p.due, null);
  /* 終日の予定は、時刻なしの締切にする */
  p = D.linkOnAdd(c, ev({ allDay: true, startAt: '2026-10-05T00:00', endAt: '' }), []);
  assert.deepEqual(p.due, { dueAt: '2026-10-05', hasTime: false });
  /* もうつないだ予定があれば、2つ目はつながない。種類が違う予定もつながない */
  assert.equal(D.linkOnAdd(c, ev({ id: 'e_2' }), [ev({ link: 'due' })]).event.link, '');
  assert.equal(D.linkOnAdd(c, ev({ kind: '説明会' }), []).event.link, '');
});

test('締切を動かす：つないだ予定も長さを保って動く。未定にすると予定を消す', () => {
  const before = co({ stage: '面接', dueAt: '2026-10-05T14:00', dueHasTime: true });
  const linkedEv = ev({ link: 'due' });
  let after = D.apply(before, { type: 'setDue', dueAt: '2026-10-06T10:00', hasTime: true }, NOW);
  let p = D.syncLinked(before, after, [linkedEv], () => 'e_new');
  assert.equal(p.write.length, 1);
  assert.equal(p.write[0].startAt, '2026-10-06T10:00');
  assert.equal(p.write[0].endAt, '2026-10-06T11:30');
  assert.equal(p.write[0].link, 'due');

  after = D.apply(before, { type: 'setDue', dueAt: '' }, NOW);
  p = D.syncLinked(before, after, [linkedEv], () => 'e_new');
  assert.deepEqual(p.remove, ['e_1']);
});

test('段階が変わった・対応中でなくなったら、予定は残してつながりだけ外す', () => {
  const before = co({ stage: '面接', dueAt: '2026-10-05T14:00', dueHasTime: true });
  const linkedEv = ev({ link: 'due' });
  for (const type of ['pass', 'fail', 'skip', 'done']) {
    const after = D.apply(before, { type }, NOW);
    const p = D.syncLinked(before, after, [linkedEv], () => 'e_new');
    assert.equal(p.remove.length, 0, type);
    assert.equal(p.write.length, 1, type);
    assert.equal(p.write[0].link, '', type);
  }
});

test('段階を終える操作で、つないだ予定がまだ終わっていなければ外す（始まる前は消す、途中なら終わりを今にする）', () => {
  const before = co({ stage: '面接', dueAt: '2026-10-05T14:00', dueHasTime: true });
  const linkedEv = ev({ link: 'due' });
  /* 始まる前（NOW は 9/24、面接は 10/5）：どの終え方でも消す */
  for (const type of ['done', 'pass', 'fail', 'skip']) {
    const after = D.apply(before, { type }, NOW);
    const p = D.syncLinked(before, after, [linkedEv], () => 'e_new', { type }, NOW);
    assert.deepEqual(p, { write: [], remove: ['e_1'] }, type);
  }
  /* 面接の途中（14:00〜15:30 の 14:40）：記録に残し、終わりを今にする */
  const mid = jst('2026-10-05T14:40');
  let after = D.apply(before, { type: 'done' }, mid);
  let p = D.syncLinked(before, after, [linkedEv], () => 'e_new', { type: 'done' }, mid);
  assert.equal(p.remove.length, 0);
  assert.equal(p.write[0].endAt, '2026-10-05T14:40');
  assert.equal(p.write[0].link, '');
  /* 終わったあと：今まで通りつながりだけ外す */
  const later = jst('2026-10-06T09:00');
  after = D.apply(before, { type: 'pass' }, later);
  p = D.syncLinked(before, after, [linkedEv], () => 'e_new', { type: 'pass' }, later);
  assert.equal(p.remove.length, 0);
  assert.equal(p.write[0].endAt, '2026-10-05T15:30');
  assert.equal(p.write[0].link, '');
  /* 終日の予定は、その日の途中でも消す（今にそろえる終わりが無い） */
  const allDay = ev({ link: 'due', allDay: true, startAt: '2026-10-05T00:00', endAt: '' });
  const dayDue = co({ stage: '面接', dueAt: '2026-10-05', dueHasTime: false });
  after = D.apply(dayDue, { type: 'done' }, mid);
  assert.deepEqual(D.syncLinked(dayDue, after, [allDay], () => 'e_new', { type: 'done' }, mid).remove, ['e_1']);
  /* 連日の予定（10/10〜10/12 毎日 10:00〜17:00）：毎日の時間は変えず、始まった最後の日まで残す */
  const daily = ev({ link: 'due', startAt: '2026-10-10T10:00', endAt: '2026-10-12T17:00', daily: true });
  const dailyDue = co({ stage: '面接', dueAt: '2026-10-10T10:00', dueHasTime: true });
  const cutAt = (s) => { const t = jst(s); return D.syncLinked(dailyDue, D.apply(dailyDue, { type: 'done' }, t), [daily], () => 'e_new', { type: 'done' }, t); };
  assert.equal(cutAt('2026-10-11T14:00').write[0].endAt, '2026-10-11T17:00');
  assert.equal(cutAt('2026-10-11T08:00').write[0].endAt, '2026-10-10T17:00');
  const kept = cutAt('2026-10-11T08:00').write[0];
  const items = D.desiredCalendar(D.apply(dailyDue, { type: 'done' }, jst('2026-10-11T08:00')), [kept], NOW).filter((x) => x.key !== 'due');
  assert.deepEqual(items.map((x) => [x.start, x.end]), [['2026-10-10T10:00', '2026-10-10T17:00']]);
  /* 始まってすぐ（同じ分のうち）に終えたら、長さが無くなるので消す */
  const justNow = new Date(jst('2026-10-05T14:00').getTime() + 30000);
  assert.deepEqual(D.syncLinked(before, D.apply(before, { type: 'done' }, justNow), [linkedEv], () => 'e_new', { type: 'done' }, justNow).remove, ['e_1']);
  /* ルートで現在地を移した・1段階戻すのは、用事が済んだわけではないので消さない */
  const renamed = Object.assign({}, before, { stage: '一次面接', route: ['ES', '一次面接', '内定'] });
  p = D.syncLinked(before, renamed, [linkedEv], () => 'e_new', { type: 'setRoute' }, NOW);
  assert.equal(p.remove.length, 0);
  /* 今の時刻を渡さない呼び方は、今まで通りつながりだけ外す */
  p = D.syncLinked(before, D.apply(before, { type: 'done' }, NOW), [linkedEv], () => 'e_new', { type: 'done' });
  assert.equal(p.remove.length, 0);
});

test('結果待ちから対応中に戻したら、残っていた締切から予定をつなぎ直す（無ければ作る）', () => {
  const todo = co({ stage: '面接', dueAt: '2026-10-05T14:00', dueHasTime: true });
  const waiting = D.apply(todo, { type: 'done' }, NOW);
  const back = D.apply(waiting, { type: 'reopen' }, NOW);
  let p = D.syncLinked(waiting, back, [], () => 'e_new', { type: 'reopen' }, NOW);
  assert.equal(p.write.length, 1);
  assert.equal(p.write[0].id, 'e_new');
  assert.equal(p.write[0].startAt, '2026-10-05T14:00');
  assert.equal(p.write[0].link, 'due');
  /* 同じ日時の予定が残っていれば、作らずにそれをつなぐ */
  p = D.syncLinked(waiting, back, [ev()], () => 'e_new', { type: 'reopen' }, NOW);
  assert.equal(p.write[0].id, 'e_1');
  assert.equal(p.write[0].link, 'due');
});

test('日程の決まる段階に締切を入れたら、予定を作る。同じ日時の予定がもうあれば、それをつなぐ', () => {
  const before = co({ stage: '一次面接', route: ['ES', '一次面接', '内定'] });
  const after = D.apply(before, { type: 'setDue', dueAt: '2026-10-05T14:00', hasTime: true }, NOW);
  let p = D.syncLinked(before, after, [], () => 'e_new');
  assert.equal(p.write.length, 1);
  assert.equal(p.write[0].id, 'e_new');
  assert.equal(p.write[0].kind, '一次面接');
  assert.equal(p.write[0].startAt, '2026-10-05T14:00');
  assert.equal(p.write[0].endAt, '2026-10-05T15:00');
  assert.equal(p.write[0].link, 'due');

  p = D.syncLinked(before, after, [ev()], () => 'e_new');
  assert.equal(p.write.length, 1);
  assert.equal(p.write[0].id, 'e_1');
  assert.equal(p.write[0].link, 'due');

  /* この仕組みより前に入れた締切は、同じ日時のまま「締切を保存」を押せばつながる。保存以外の操作では作らない */
  const old = co({ stage: '面接', dueAt: '2026-10-05T14:00', dueHasTime: true });
  const resaved = D.apply(old, { type: 'setDue', dueAt: '2026-10-05T14:00', hasTime: true }, NOW);
  assert.equal(D.syncLinked(old, resaved, [], () => 'e_new', { type: 'setDue' }).write.length, 1);
  assert.equal(D.syncLinked(old, D.apply(old, { type: 'setInfo', url: 'https://x.example' }, NOW), [], () => 'e_new', { type: 'setInfo' }).write.length, 0);

  /* ES の締切では作らない */
  const es = co({ stage: 'ES' });
  assert.deepEqual(D.syncLinked(es, D.apply(es, { type: 'setDue', dueAt: '2026-10-05T23:59', hasTime: true }, NOW), [], () => 'x'), { write: [], remove: [] });
});

test('前からある締切と予定をまとめてつなぐ：はっきりしたものだけつなぎ、迷うものは触らない', () => {
  const id = () => 'e_new';
  const due = { stage: '面接', dueAt: '2026-10-05T14:00', dueHasTime: true };
  /* 同じ日時の予定がある → つなぐ */
  let p = D.linkExisting(co(due), [ev()], id, NOW);
  assert.equal(p.result, 'link');
  assert.equal(p.write[0].id, 'e_1');
  assert.equal(p.write[0].link, 'due');
  /* 予定が無い → 締切から作る */
  p = D.linkExisting(co(due), [], id, NOW);
  assert.equal(p.result, 'create');
  assert.equal(p.write[0].id, 'e_new');
  /* 日時が違う → 触らない */
  p = D.linkExisting(co(due), [ev({ startAt: '2026-10-06T14:00', endAt: '2026-10-06T15:00' })], id, NOW);
  assert.equal(p.result, 'mismatch');
  assert.equal(p.write.length, 0);
  /* 締切が未定で、これからの予定が1つ → 締切に入れる。終わった予定は数えない */
  const past = ev({ id: 'e_0', startAt: '2026-09-01T10:00', endAt: '2026-09-01T11:00' });
  p = D.linkExisting(co({ stage: '面接' }), [past, ev()], id, NOW);
  assert.equal(p.result, 'fromEvent');
  assert.equal(p.write[0].id, 'e_1');
  assert.deepEqual(p.due, { dueAt: '2026-10-05T14:00', hasTime: true });
  /* これからの予定が2つ → 触らない */
  p = D.linkExisting(co({ stage: '面接' }), [ev(), ev({ id: 'e_2', startAt: '2026-10-08T10:00', endAt: '2026-10-08T11:00' })], id, NOW);
  assert.equal(p.result, 'many');
  /* もうつながっている・ES・対応中でない・予定も締切も無い → 何もしない */
  assert.equal(D.linkExisting(co(due), [ev({ link: 'due' })], id, NOW).result, '');
  assert.equal(D.linkExisting(co({ stage: 'ES', dueAt: '2026-10-05T23:59', dueHasTime: true }), [], id, NOW).result, '');
  assert.equal(D.linkExisting(co(Object.assign({}, due, { status: 'waiting' })), [], id, NOW).result, '');
  assert.equal(D.linkExisting(co({ stage: '面接' }), [past], id, NOW).result, '');
  /* 種類の違う予定（説明会）は候補にしない */
  assert.equal(D.linkExisting(co(due), [ev({ kind: '説明会' })], id, NOW).result, 'create');
});

test('参加決定のインターンは、インターンの予定を実施日としてつなぐ', () => {
  const id = () => 'e_new';
  const joined = co({ term: 'インターン', status: 'joined', stage: '内定' });
  const day = ev({ kind: 'インターン', startAt: '2026-12-21T00:00', endAt: '2026-12-25T00:00', allDay: true });
  /* 前からあるもの：これからのインターンの予定が1つならつなぐ。2つなら触らない。説明会は数えない */
  let p = D.linkExisting(joined, [day, ev({ id: 'e_2', kind: '説明会' })], id, NOW);
  assert.equal(p.result, 'day');
  assert.equal(p.write[0].link, 'due');
  assert.equal(p.due, null);
  assert.equal(D.linkExisting(joined, [day, Object.assign({}, day, { id: 'e_3' })], id, NOW).result, 'many');
  /* 足したとき：つなぐが、締切は作らない */
  p = D.linkOnAdd(joined, day, []);
  assert.equal(p.event.link, 'due');
  assert.equal(p.due, undefined);
  /* 参加決定になったとき：インターンの予定が1つならつなぐ。つないでいたインターンの予定は外さない */
  const before = co({ term: 'インターン', stage: 'インターン', dueAt: '2026-12-21', dueHasTime: false });
  assert.equal(D.syncLinked(before, joined, [day], id).write[0].link, 'due');
  assert.equal(D.syncLinked(before, joined, [Object.assign({}, day, { link: 'due' })], id).write.length, 0);
  /* 面接とつないだまま参加決定になったら、面接のつながりは外す */
  assert.equal(D.syncLinked(co({ stage: '面接' }), joined, [ev({ link: 'due' })], id).write[0].link, '');
  /* 実施日を直す：日時が変わり、まだつないでいなければつなぐ。対応中の締切とつないだ予定なら締切も動かす */
  p = D.moveEvent(joined, day, { startAt: '2026-12-22T00:00', endAt: '2026-12-26T00:00', allDay: true }, [day]);
  assert.equal(p.event.startAt, '2026-12-22T00:00');
  assert.equal(p.event.link, 'due');
  assert.equal(p.due, null);
  const todo = co({ stage: '面接', dueAt: '2026-10-05T14:00', dueHasTime: true });
  p = D.moveEvent(todo, ev({ link: 'due' }), { startAt: '2026-10-06T10:00', endAt: '2026-10-06T11:00' }, []);
  assert.deepEqual(p.due, { dueAt: '2026-10-06T10:00', hasTime: true });
  /* 概要に出す予定：つないだ予定、無ければこれからのインターン */
  assert.equal(D.dayEvent(joined, [ev({ id: 'e_9', kind: '説明会', startAt: '2026-10-01T10:00', endAt: '' }), day], NOW).id, 'e_1');
});

test('カレンダー：締切が予定とつながっているときは、予定のほうだけ入れる（同じ面接を2つ並べない）', () => {
  const c = co({ stage: '面接', dueAt: '2026-10-05T14:00', dueHasTime: true });
  assert.deepEqual(D.desiredCalendar(c, [ev()]).map((i) => i.key), ['due', 'ev:e_1']);
  assert.deepEqual(D.desiredCalendar(c, [ev({ link: 'due' })]).map((i) => i.key), ['ev:e_1']);
});
test('インターンの区分で途中に「インターン」があるルートは、その手前で通過すれば参加決定になる', () => {
  const r = ['ES', '面接', 'インターン', '内定'];
  const c = co({ term: 'インターン', stage: '面接', route: r });
  assert.equal(D.isFinalStep(c), true);
  const n = D.apply(c, { type: 'pass' }, NOW);
  assert.deepEqual([n.stage, n.status], ['インターン', 'joined']);
  /* 本選考なら最後の手前だけ */
  assert.equal(D.isFinalStep(co({ stage: '面接', route: ['ES', '面接', '最終面接', '内定'] })), false);
  assert.equal(D.isFinalStep(co({ stage: '最終面接', route: ['ES', '面接', '最終面接', '内定'] })), true);
});

test('参加決定からルートで前の段階へ戻したら、提出日も消す（対応中は提出日を持たない）', () => {
  let c = co({ term: 'インターン', stage: '面接', route: ['ES', '面接', 'インターン'] });
  c = D.apply(c, { type: 'done' }, NOW);
  c = D.apply(c, { type: 'join' }, NOW);
  const back = D.apply(c, { type: 'setRoute', route: c.route, stage: '面接' }, NOW);
  assert.deepEqual([back.status, back.submittedAt], ['todo', '']);
});

test('面接をつないだまま参加決定になったら、インターンの予定を実施日としてつなぎ直す', () => {
  const c = co({ term: 'インターン', stage: '面接', route: ['ES', '面接', 'インターン'], dueAt: '2026-10-05T14:00', dueHasTime: true });
  const iv = Object.assign(D.createEvent('e_iv', c.id, { kind: '面接', startAt: '2026-10-05T14:00', endAt: '2026-10-05T15:00' }), { link: 'due' });
  const day = D.createEvent('e_day', c.id, { kind: 'インターン', startAt: '2026-11-01T10:00', endAt: '2026-11-01T17:00' });
  const after = D.apply(c, { type: 'pass' }, NOW);
  assert.equal(after.status, 'joined');
  const p = D.syncLinked(c, after, [iv, day], () => 'e_new', { type: 'pass' }, NOW);
  assert.equal(p.write.find((e) => e.id === 'e_day').link, 'due');
  /* 面接はまだ先なので、終えた段階の予定として消える */
  assert.deepEqual(p.remove, ['e_iv']);
});

test('日付だけの締切は、その日の 23:59 台はまだ対応中で、翌日 0:00 に結果待ちへ', () => {
  const c = D.apply(co({ stage: 'ES' }), { type: 'setDue', dueAt: '2026-10-10', hasTime: false }, NOW);
  assert.equal(D.viewStatus(c, new Date(jst('2026-10-10T23:59').getTime() + 30000)), 'todo');
  assert.equal(D.viewStatus(c, jst('2026-10-11T00:00')), 'waiting');
  /* 時刻つきの締切はその時刻で切れる */
  const t = D.apply(co({ stage: 'ES' }), { type: 'setDue', dueAt: '2026-10-10T23:59', hasTime: true }, NOW);
  assert.equal(D.viewStatus(t, jst('2026-10-10T23:59')), 'waiting');
});

test('予定の終わり：終日は翌日 0:00、終わりの無い予定は1時間。終日に時刻を付けて渡しても日付だけにする', () => {
  const e = (f) => D.createEvent('e', 'c', f);
  assert.equal(D.eventEnd(e({ startAt: '2026-10-10T10:00' })), D.parseWall('2026-10-10T11:00'));
  assert.equal(D.eventEnd(e({ startAt: '2026-10-10T10:00', endAt: '2026-10-10T12:00' })), D.parseWall('2026-10-10T12:00'));
  const all = e({ startAt: '2026-10-10T15:00', endAt: '2026-10-11T15:00', allDay: true });
  assert.deepEqual([all.startAt, all.endAt], ['2026-10-10T00:00', '2026-10-11T00:00']);
  assert.equal(D.eventEnd(all), D.parseWall('2026-10-12T00:00'));
  assert.equal(D.eventEnd({ startAt: 'bad' }), null);
});

test('選考中に今の段階を消して、次が行き着く段階（内定）なら、1つ前の段階へ戻す', () => {
  const c = co({ stage: '面接', route: ['ES', 'テスト', '面接', '内定'] });
  const n = D.apply(c, { type: 'removeStage', stage: '面接' }, NOW);
  assert.deepEqual([n.stage, n.status], ['テスト', 'todo']);
  assert.deepEqual(n.route, ['ES', 'テスト', '内定']);
  /* 次が行き着く段階でなければ、今までどおり次の段階へ */
  const m = D.apply(co({ stage: 'テスト', route: ['ES', 'テスト', '面接', '内定'] }), { type: 'removeStage', stage: 'テスト' }, NOW);
  assert.equal(m.stage, '面接');
  /* 先頭で次が行き着く段階なら、消せない */
  assert.throws(() => D.apply(co({ term: 'インターン', stage: 'ES', route: ['ES', 'インターン', '内定'] }), { type: 'removeStage', stage: 'ES' }, NOW), /最後の段階/);
});

test('60日を超える連日の予定は60日目まで作り、件名の分母も60にする', () => {
  const c = co({ name: '長い商事' });
  const e = D.createEvent('e1', c.id, { kind: 'インターン', startAt: '2030-01-01T10:00', endAt: '2030-03-06T17:00', daily: true });
  const items = D.desiredCalendar(c, [e], NOW).filter((x) => x.key.startsWith('ev:'));
  assert.equal(items.length, 60);
  assert.match(items[59].title, /（60\/60日目）/);
});
