/*
 * この端末にあるデータを、つなぐ先・読み込む分とどう合わせるかを聞く。
 */
import { ask } from '../../ui/dialog.js';
import * as db from '../../local/db.js';

/**
 * この端末にデータがあるときに、つなぐ先・読み込む分とどう合わせるかを聞く。
 * 'merge' / 'replace' / null（やめる）
 */
export async function askHow(what) {
  db.reset();
  if (!db.hasData()) return 'replace';
  const a = await ask({ title: 'この端末のデータをどうしますか？', message: '「統合」はこの端末の分も残して' + what + 'と合わせます。「置き換え」はこの端末の分を消して、' + what + 'の分だけにします。', ok: '統合する', cancel: '置き換える', dismiss: null });
  if (a === null) return null;
  if (a) return 'merge';
  const sure = await ask({ title: 'この端末のデータを消しますか？', message: 'この端末にある会社・予定・パスワードが消え、元には戻せません。先に JSON で書き出しておくと安心です。', slide: '引いて置き換え', tone: 'red' });
  return sure ? 'replace' : null;
}
