/*
 * 書類フォルダをまだ作っていない会社の控え。頼むのは js/folder.js。
 *
 * 会社を足した端末だけが持つ（全部の端末が頼むと、同じフォルダを何度も頼むことになるため）。
 * 電波が無いときに足しても、アプリを閉じても、次に同期できたときに作れるよう端末に残す。入れるのは会社の id だけ。
 */
import * as storage from '../storage.js';
import { calendarOn } from './settings.js';

/** まだ作っていない会社。[{ id, n（断られた回数）}] */
export function folderTodo() {
  const a = storage.getJson('folder_todo', []);
  return Array.isArray(a) ? a.filter((x) => x && x.id) : [];
}

export function setFolderTodo(list) {
  if (list.length) storage.setJson('folder_todo', list); else storage.remove('folder_todo');
}

/** 会社を足したときに呼ぶ。GAS につないでいなければ控えない（後からつないだときに、昔の会社の分まで作らないため） */
export function wantFolder(id) {
  if (calendarOn()) setFolderTodo(folderTodo().concat({ id, n: 0 }));
}
