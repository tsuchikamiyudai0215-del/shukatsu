/*
 * 画面からの操作の受付。操作名と中身を受けて、端末の中だけで処理する。
 * オフラインでも、ここはその場で終わる。クラウドへ送るのは同期（js/sync/engine.js）の仕事。
 *
 * 処理は companies.js（会社）と events.js（予定）、レコードの読み書きは records.js、保存領域は db.js。
 */
import * as db from './db.js';
import { has, viewCompanies } from './records.js';
import { companyOps } from './companies.js';
import { eventOps } from './events.js';

const OPS = {
  getData: () => ({ ok: true, companies: viewCompanies(), events: db.list('e') }),
  ...companyOps,
  ...eventOps
};

/**
 * 成功も失敗も { ok, … } の形で返す。書いた分は最後に1回だけ保存する
 * （途中で失敗したら、書きかけを保存しない）
 */
export function route(action, args) {
  if (!has(OPS, action)) return { ok: false, error: '知らない操作です：' + action };
  db.reset();
  try {
    const out = OPS[action](args && typeof args === 'object' ? args : {});
    if (action !== 'getData' && action !== 'getPassword') db.commit();
    return out;
  } catch (err) {
    db.reset();
    if (err && err.conflict) return { ok: false, conflict: true, error: err.message, company: err.company, events: err.events };
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}
