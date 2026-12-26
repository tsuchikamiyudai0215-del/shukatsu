/* 通知の決め方の試し。cd win && node --test test/notify.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const Domain = globalThis.Domain = createRequire(import.meta.url)('../../v2/shared/domain.js');
const { plan, wait } = await import('../js/plan.js');

const at = (s) => Date.parse(s + ':00+09:00');
const H = 3600000;
const co = (o) => Object.assign({ id: 'c1', name: '見本商事', stage: 'ES', status: 'todo', dueAt: '2027-01-20T12:00', dueHasTime: true, url: '', loginId: '' }, o);
/* 時刻を順に進めながら見直す。書き換えた時刻は w で渡す */
function run(steps, saved) {
  const out = [];
  for (const [t, cs, es, w] of steps) { const r = plan(cs, es || [], saved, at(t), () => at(w || '2027-01-01T00:00')); saved = JSON.parse(JSON.stringify(r.saved)); out.push(r.show.map((x) => x.title + '｜' + x.body)); }
  return { out, saved };
}
const DUE = '見本商事 (ES) 締め切り｜';

test('締切は4日前と2日前に、1回ずつ出す', () => {
  const c = [co()];
  const { out } = run([['2027-01-10T00:00', c], ['2027-01-16T11:59', c], ['2027-01-16T12:00', c], ['2027-01-16T12:01', c], ['2027-01-18T12:00', c], ['2027-01-18T12:01', c], ['2027-01-20T11:00', c], ['2027-01-20T13:00', c]]);
  assert.deepEqual(out, [[], [], [DUE + 'あと4日 1/20(水) 12:00 まで'], [], [DUE + 'あさって 1/20(水) 12:00 まで'], [], [], []]);
});
test('日付だけの締切は、4日前と2日前の 0:00 に出す', () => {
  const c = [co({ dueAt: '2027-01-20', dueHasTime: false })];
  const { out } = run([['2027-01-15T23:59', c], ['2027-01-16T00:00', c], ['2027-01-18T00:00', c]]);
  assert.deepEqual(out, [[], [DUE + 'あと4日 1/20(水) まで'], [DUE + 'あさって 1/20(水) まで']]);
});
test('予定は前日と1時間前、終日の予定は前日だけ', () => {
  const c = [co({ dueAt: '' })];
  const e = [{ id: 'e1', companyId: 'c1', kind: '面接', startAt: '2027-01-20T15:00', endAt: '', allDay: false }, { id: 'e2', companyId: 'c1', kind: '説明会', startAt: '2027-01-22', endAt: '', allDay: true }];
  const { out } = run([['2027-01-10T00:00', c, e], ['2027-01-19T15:00', c, e], ['2027-01-20T14:00', c, e], ['2027-01-20T15:30', c, e], ['2027-01-21T00:00', c, e], ['2027-01-22T09:00', c, e]]);
  assert.deepEqual(out, [[], ['【面接】見本商事｜明日 1/20(水) 15:00'], ['【面接】見本商事｜今日 1/20(水) 15:00'], [], ['【説明会】見本商事｜明日 1/22(金)'], []]);
});
test('完了・見送り・落選にした会社の分は出さない。戻したら出す', () => {
  const e = [{ id: 'e1', companyId: 'c1', kind: '面接', startAt: '2027-01-20T12:00', endAt: '', allDay: false }];
  for (const status of ['wait', 'skipped', 'failed']) {
    const c = [co({ status })];
    assert.deepEqual(run([['2027-01-10T00:00', c], ['2027-01-16T12:00', c], ['2027-01-18T12:00', c]]).out.flat(), [], status);
  }
  for (const status of ['skipped', 'failed']) assert.deepEqual(run([['2027-01-10T00:00', [co({ status })], e], ['2027-01-19T12:00', [co({ status })], e]]).out.flat(), [], status);
  assert.equal(run([['2027-01-10T00:00', [co({ status: 'skipped' })]], ['2027-01-15T00:00', [co()], [], '2027-01-15T00:00'], ['2027-01-16T12:00', [co()]]]).out[2].length, 1);
});
test('切っていたあいだの分は、開いたときに新しい1つだけ出す。終わっていたら出さない', () => {
  const c = [co()], { saved } = run([['2027-01-10T00:00', c]]);
  assert.deepEqual(run([['2027-01-19T09:00', c], ['2027-01-19T09:01', c]], saved).out, [[DUE + '明日 1/20(水) 12:00 まで'], []]);
  /* 眠っているあいだにほかの端末で書き換えても、前から知っていた締切なら出す */
  assert.equal(run([['2027-01-19T09:00', c, [], '2027-01-19T08:00']], saved).out[0].length, 1);
  assert.deepEqual(run([['2027-01-21T09:00', c]], saved).out, [[]]);
});
test('ほかの端末で足した締切が、時刻を過ぎてから届いても出す', () => {
  const { saved } = run([['2027-01-10T00:00', []]]);
  assert.equal(run([['2027-01-18T20:00', [co()], [], '2027-01-15T10:00']], saved).out[0].length, 1);
});
test('足したときにもう過ぎていた分は出さない', () => {
  const c = [co()], w = '2027-01-19T09:00', { saved } = run([['2027-01-10T00:00', []]]);
  assert.deepEqual(run([['2027-01-19T09:00', c, [], w], ['2027-01-19T10:00', c, [], w], ['2027-01-20T11:00', c, [], w]], saved).out.flat(), []);
  /* はじめて開いた日に、前からの会社の分をまとめて出さない */
  assert.deepEqual(run([['2027-01-19T09:00', c]]).out.flat(), []);
});
test('締切を動かしたら、新しい日時で出し直す', () => {
  const a = [co()], b = [co({ dueAt: '2027-01-25T12:00' })];
  const { out } = run([['2027-01-10T00:00', a], ['2027-01-16T12:00', a], ['2027-01-17T00:00', b, [], '2027-01-17T00:00'], ['2027-01-18T12:00', b, [], '2027-01-17T00:00'], ['2027-01-21T12:00', b, [], '2027-01-17T00:00']]);
  assert.deepEqual(out.map((x) => x.length), [0, 1, 0, 0, 1]);
});
test('完了にして取り消しても、出した分をもう一度出さない', () => {
  const c = [co()];
  assert.deepEqual(run([['2027-01-10T00:00', c], ['2027-01-18T12:00', c], ['2027-01-18T13:00', [co({ status: 'wait' })]], ['2027-01-18T13:01', c]]).out.map((x) => x.length), [0, 1, 0, 0]);
});
test('済んだ予定は覚えておかない。次に出す時刻を答える', () => {
  assert.deepEqual(run([['2027-01-10T00:00', [co()]], ['2027-01-21T00:00', [co()]]]).saved.items, {});
  assert.equal(wait([co()], [], at('2027-01-16T10:00')), 2 * H);
  assert.equal(wait([co()], [], at('2027-01-19T10:00')), -1);
});
