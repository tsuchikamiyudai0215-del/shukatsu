---
name: windows-app
description: 就活ボードの Windows 版（win/、Rust と wgpu）を直す・試す・測るときの手順。win/ のファイルを変える、cargo でビルドやテストをする、通知・常駐・窓・GPU・ガラスの不具合を調べる、v2/ の変更が Windows 版に響くかを見るときに読む。
---

# Windows 版を直すとき

作りと、そうした理由は同じフォルダーの `NOTES.md` にある（約7千字）。触る所の言葉で検索して、その行を読んでから直す。前に直した不具合を戻さないため。分け方が分からないときは「コードの分け方」を見る。

- `v2/` の画面のコードと CSS を、そのまま読み込んで動かしている。`v2/` を直すと Windows 版にも出る
- 見た目の決まりは `RENEWAL_PLAN.md` の9章（iPhone 版と共通）
- 本物のデータで試さない。試すときは `--demo` か `--run`、または `SHUKATSU_DEV` と `SHUKATSU_DATA` を付ける

## 確かめ方

- 試し方は `win/src/main.rs` の先頭に書いてある。テストは `win/` で `cargo test` と `node --test test/notify.test.mjs`
- `v2/js/` のファイルを足したり消したりしたら、`win/src/js/bundle.rs` の一覧も直す（`v2/` の `npm test` が漏れを見つける）
- 同期・通信を変えたら `node win/test/sync.mjs` も回す（立て方は `NOTES.md` の「3段目（同期）の作り」）
- Playwright で Edge を開いたら、終わりに `node win/test/tidy.mjs` を1回回す。Alt+Tab に白い札が残っていれば、エクスプローラーを再起動して消す（本人の OK あり。毎回聞かなくてよい）。`sync.mjs` は自分で呼ぶ
