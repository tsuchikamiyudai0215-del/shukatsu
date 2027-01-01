---
name: gas-deploy
description: 就活ボードの GAS（Google Apps Script）を直して反映するときの手順。v2/gas/ や domain.js を開発用・本番へ送る、ウェブアプリを新しい版に差し替える、clasp・デプロイ ID・スクリプト ID を扱う、シートの移行やパスワードの一括入力をするときに読む。
---

# GAS の反映

GAS は互換モードと控えのために残してある。本人の2台は端末内保存で使っていて、ここを使うのはカレンダーへの自動登録だけ（`v2/js/calendar.js`）。

**本番（`push:prod`・本番のウェブアプリの差し替え・本番のシートとカレンダー）には、本人に聞いて OK をもらうまで触らない。**

準備・移行・切り替え・戻し方の細かい手順は `v2/GAS_SETUP.md` にある（送り方は7章、手元での試し方は8章）。

## 手順

- **GAS のコードを直したら**：まず `npm run push` で開発用に送り、開発用のウェブアプリを同じデプロイ ID のまま新しい版に差し替えて試す（`npx clasp create-deployment --deploymentId <ID> --description "v2 開発版"`）。本番へは本人に聞いてから `npm run push:prod` と `npx clasp -P .clasp.prod.json create-deployment --deploymentId <本番のID> --description "v2 本番"`。`list-deployments` の版の表示は少し遅れて変わる
- **パスワードの一括入力**：Claude がパスワードを書いたファイルを作ると安全確認に止められる。本人が GAS のエディタで直接行う（`v2/GAS_SETUP.md` の 6-5）

## 今の版と、ID の置き場所

- ウェブアプリ：開発用「v2 開発版」は版12、本番用「v2 本番」は版13。どちらも、端末内保存の端末からカレンダーの登録だけを受ける `syncCalendar`（`gas/calendar_push.js`）まで入っている（本番は 2027-01-02 に本人の OK をもらって差し替えた。戻すなら版12）。どちらも結果の履歴（history 列）まで入っている（本番は 2026-10-26 22:19 に本人の OK をもらって差し替えた。本番のシートの history 列は、最初に開いたときに右端へ自動で足される）。どちらも、返事に GAS の中の時間（gasMs）を付ける・プロパティをまとめて読む・本番では既定のカレンダーかを確かめない、まで入っている（本番は 2026-10-07 21:59 に差し替えた）。どちらも getData をロック無しで読む直しまで入っている（本番は 2026-10-01 21:39 に本人の OK をもらって差し替えた）。それ以外の直しは画面だけ
- 開発用：単独の GAS プロジェクト「就活ボード v2（開発）」。開発用シート・開発用カレンダー「就活ボード開発」・開発用の Drive を指している
- 本番用：単独の GAS プロジェクト「就活ボード v2」。`ALLOW_PRODUCTION` = `yes` が入っている。URL と鍵はリポジトリに書かない（URL は `npx clasp -P .clasp.prod.json list-deployments` で見る。鍵は本番用のスクリプトのプロパティの `API_KEY`）
- **ID を置く場所**：スクリプト ID は `v2/.clasp.dev.json`・`v2/.clasp.prod.json`、デプロイ ID は `list-deployments` で見る。どちらもリポジトリ（公開）には書かない。`v2/.clasp.json` はいつも開発用にしておく
