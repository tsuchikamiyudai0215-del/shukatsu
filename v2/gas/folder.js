/*
 * 会社の書類フォルダを Google ドライブに作る。呼ぶのは js/folder.js（会社を足したあと）。
 *
 * 作る先は、スクリプトのプロパティ DRIVE_PARENT_ID のフォルダの中だけ。消す・動かす・中を見る処理は置かない。
 */
function makeFolder_(args) {
  var name = typeof args.name === 'string' ? args.name.trim() : '';
  if (!name || name.length > 200) throw new Error('フォルダの名前が正しくありません。');
  var parent = DriveApp.getFolderById(prop_('DRIVE_PARENT_ID', true));
  /* 返事が届かずにもう一度頼まれても2つにしない。手で作ったフォルダがあれば、それを使う */
  var it = parent.getFoldersByName(name);
  while (it.hasNext()) {
    var f = it.next();
    /* ゴミ箱の中のものも見つかる。それを指すと、30日で書類ごと消える */
    if (!f.isTrashed()) return { ok: true, url: f.getUrl() };
  }
  return { ok: true, url: parent.createFolder(name).getUrl() };
}
