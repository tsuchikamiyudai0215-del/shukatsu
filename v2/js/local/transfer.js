/*
 * 端末内のデータの書き出し・読み込みと、GAS（スプレッドシート）からの取り込み。
 *
 * 読み込むときは、どこから来たデータでも id をランダムな UUID に振り直す
 * （GAS の id「c_…」や、別の端末の書き出しの id をそのままクラウドへ出さないため。予定の companyId もつなぎ直す）。
 * 値は知っている項目だけを、決まった型にそろえて取り込む（知らない項目や、型の違う値をそのまま入れない）。
 */
import * as db from './db.js';
import { newId, viewCompanies } from './backend.js';

export const FORMAT = 'shukatsu-board-export';

const STR_C = ['kind', 'name', 'term', 'status', 'stage', 'lostStage', 'dueAt', 'submittedAt', 'resultAt', 'url', 'loginId',
  'domain', 'industry', 'logo', 'folderUrl'];
const BOOL_C = ['dueHasTime', 'logoManual'];
const STR_E = ['kind', 'startAt', 'endAt', 'place', 'link'];
const BOOL_E = ['allDay', 'daily'];
/* 1つの値の長さの上限。壊れたファイルや悪意のあるファイルで、端末の保存領域をあふれさせない */
const MAX_LEN = 2000;

const str = (v) => (v == null ? '' : String(v)).slice(0, MAX_LEN);
const strList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' || typeof x === 'number').map(str).slice(0, 50) : []);

const OUTCOMES = new Set(['pass', 'fail', 'offer', 'joined']);
function cleanHistory(v) {
  if (!Array.isArray(v)) return [];
  return v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)).slice(0, 100).map((x) => {
    const o = {};
    ['stage', 'dueAt', 'submittedAt', 'resultAt', 'outcome'].forEach((k) => { if (x[k] != null) o[k] = str(x[k]); });
    /* Domain が付ける結果の印だけ。知らない印は表示にも日数の計算にも使えない */
    if (!OUTCOMES.has(o.outcome)) delete o.outcome;
    return o;
  });
}

/* 押すと開く URL は http(s) だけにする（読み込んだファイルに javascript: や intent: を仕込ませない） */
const URL_C = ['url', 'folderUrl'];
const httpOnly = (v) => (/^https?:\/\//i.test(v) ? v : '');
/* ロゴは画像の URL か、端末の画像（data:image）か、「見つからなかった」の印（none）だけ */
const logoOnly = (v) => (v === 'none' || /^https:\/\//i.test(v) || /^data:image\/(png|jpe?g|gif|webp);/i.test(v) ? v : '');
/* 長すぎるロゴは入れない。ほかの値のように途中で切ると、壊れた画像になる */
const logoOf = (v) => (v == null || String(v).length > MAX_LEN ? '' : logoOnly(String(v)));

function cleanCompany(raw, id) {
  const c = { id };
  STR_C.forEach((k) => { c[k] = str(raw[k]); });
  URL_C.forEach((k) => { c[k] = httpOnly(c[k]); });
  c.logo = logoOf(raw.logo);
  BOOL_C.forEach((k) => { c[k] = raw[k] === true || raw[k] === 'TRUE' || raw[k] === 'true'; });
  c.kind = c.kind === 'mgmt' ? 'mgmt' : 'company';
  c.route = strList(raw.route);
  c.routeLinks = strList(raw.routeLinks);
  c.history = cleanHistory(raw.history);
  /* 状態に合わない値を片付ける（Domain に任せる。区分の古い名前もここでそろう） */
  return Domain.normalize(c);
}

function cleanEvent(raw, id, companyId) {
  const e = { id, companyId };
  STR_E.forEach((k) => { e[k] = str(raw[k]); });
  BOOL_E.forEach((k) => { e[k] = raw[k] === true || raw[k] === 'TRUE' || raw[k] === 'true'; });
  if (!e.kind) e.kind = '予定';
  return e;
}

/**
 * 読み込むデータを確かめて、新しい id にそろえる。
 * 受け付ける形：このアプリの書き出し（format）と、GAS の getData の返事（{ companies, events }）
 * 返すのは { companies, events, passwords, idMap（前の id → 新しい id）, skipped }
 */
export function parseImport(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('読み込めない形のファイルです。');
  if (obj.format != null && obj.format !== FORMAT) throw new Error('このアプリの書き出しではありません。');
  if (!Array.isArray(obj.companies)) throw new Error('会社の一覧が入っていません。');
  if (obj.companies.length > 1000) throw new Error('会社が多すぎます（1000社まで）。');
  const idMap = new Map();
  const companies = [];
  let skipped = 0;
  for (const raw of obj.companies) {
    if (!raw || typeof raw !== 'object' || !str(raw.name).trim()) { skipped++; continue; }
    const id = newId();
    try { companies.push(cleanCompany(raw, id)); } catch (e) { skipped++; continue; }
    if (raw.id != null) idMap.set(String(raw.id), id);
  }
  const events = [];
  for (const raw of Array.isArray(obj.events) ? obj.events.slice(0, 3000) : []) {
    const cid = raw && idMap.get(String(raw.companyId));
    if (!cid) { skipped++; continue; }
    if (Domain.parseWall(str(raw.startAt)) == null) { skipped++; continue; }
    events.push(cleanEvent(raw, newId(), cid));
  }
  /* パスワードは1社に1つ。数を見ないと、細工したファイルで端末の容量と同期の上限を使い切られる */
  const passwords = [];
  const hasPw = new Set();
  for (const raw of Array.isArray(obj.passwords) ? obj.passwords : []) {
    const cid = raw && idMap.get(String(raw.companyId));
    if (!cid || !str(raw.pw) || hasPw.has(cid)) continue;
    hasPw.add(cid);
    passwords.push({ id: newId(), companyId: cid, pw: str(raw.pw) });
  }
  return { companies, events, passwords, idMap, skipped };
}

/**
 * 端末内へ書く。replace なら今の分を消してから。merge なら、同じ区分に同じ名前の会社があるものは足さない
 * （予定とパスワードも一緒に足さない）。返すのは足した会社の数と、重なりで足さなかった数
 */
export function importInto(parsed, how) {
  db.reset();
  /* 置き換えでも、今の分は削除の印を残して消す。同期しているとき、印が無いとほかの端末とクラウドに古い分が残り続ける */
  if (how === 'replace') {
    for (const k of ['c', 'e', 'p', 'l']) db.list(k).forEach((x) => db.remove(x.id, { quiet: true }));
  }
  const have = db.list('c');
  const added = new Set();
  let dup = 0;
  for (const c of parsed.companies) {
    if (how !== 'replace' && Domain.duplicateOf(have, c.name, c.term)) { dup++; continue; }
    /* id は新しく振ったので、前の版は無い。今の時刻をそのまま updatedAt にもする */
    const t = Math.floor(db.now());
    c.updatedAt = new Date(t).toISOString();
    db.put('c', c.id, c, { at: t, quiet: true });
    have.push(c);
    added.add(c.id);
  }
  parsed.events.forEach((e) => { if (added.has(e.companyId)) db.put('e', e.id, e, { quiet: true }); });
  parsed.passwords.forEach((p) => { if (added.has(p.companyId)) db.put('p', p.id, p, { quiet: true }); });
  db.commit();
  return { added: added.size, dup };
}

/* 書き出し。パスワードは選んだときだけ入れる（ファイルは暗号化されないので） */
export function exportData(withPasswords) {
  db.reset();
  const snap = db.snapshot();
  const out = {
    format: FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    companies: viewCompanies(),
    events: snap.events
  };
  if (withPasswords) out.passwords = snap.passwords.map((p) => ({ companyId: p.companyId, pw: p.pw }));
  return out;
}
