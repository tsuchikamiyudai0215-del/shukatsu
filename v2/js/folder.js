/*
 * 足した会社の書類フォルダを、GAS に頼んで Google ドライブに作り、リンクを会社に入れる。
 *
 * つなぎ先はカレンダーの登録と同じ GAS（受ける側は gas/folder.js）。送るのはフォルダの名前（会社名）だけ。
 * 動かすのは、カレンダーの登録がうまくいったあと（app/cloud.js）。
 */
import * as store from './store.js';
import { folderTodo, setFolderTodo } from './local/folders.js';
import { calendarLink } from './local/settings.js';
import { callGas } from './gas.js';

/* ここまで断られたら、あきらめて知らせる。黙って頼み続けると、作られないことに気付けない */
const MAX_TRIES = 3;
/* GAS の返事が書き換えられていても、よそのページへのボタンを作らない */
const DRIVE = /^https:\/\/drive\.google\.com\//;

let running = false;

/* いまもフォルダが要る会社か。頼んでいる間に、消した・自分でリンクを貼ったことがある */
const need = (id) => { const c = store.company(id); return c && !c.folderUrl ? c : null; };
const done = (id) => setFolderTodo(folderTodo().filter((x) => x.id !== id));

/** 控えてある会社の分を作る。あきらめた会社の名前を返す */
export async function makeFolders() {
  const gaveUp = [];
  if (running) return gaveUp;
  running = true;
  try {
    for (const { id, n } of folderTodo()) {
      const c = need(id), link = calendarLink();
      if (!c) { done(id); continue; }
      if (!link) break;
      /* 同じ会社の別コースを続けて足したときは、先にできたフォルダを使う */
      const want = Domain.folderFor(store.companies(), c);
      try {
        const url = want.url || (await callGas(link, 'makeFolder', { name: want.name })).url;
        if (!want.url && !DRIVE.test(url)) throw new Error('フォルダの場所が返ってきませんでした。');
        if (need(id)) store.mutate(id, 'setFolder', { url });
        done(id);
      } catch (e) {
        /* つながらない・鍵が違うときは、この会社のせいではない。数えずに、次の同期でまた頼む */
        if (e.transient || e.unauthorized) break;
        if (n + 1 < MAX_TRIES) { setFolderTodo(folderTodo().map((x) => (x.id === id ? { id, n: n + 1 } : x))); continue; }
        done(id);
        gaveUp.push(c.name);
      }
    }
  } finally {
    running = false;
  }
  return gaveUp;
}
