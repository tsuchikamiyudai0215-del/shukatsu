---
name: gas-deploy
description: 就活ボードの GAS（Google Apps Script）を直して反映するときの手順。v2/gas/ や domain.js を開発用・本番へ送る、ウェブアプリを新しい版に差し替える、clasp・デプロイ ID・スクリプト ID を扱うときに読む。
---

# GAS の反映

GAS がするのは、カレンダーへの自動登録（画面の側は `v2/js/calendar.js`）と、足した会社の書類フォルダ作り（`v2/js/folder.js`）だけ。会社と予定の本体は端末の中にある。本番のスプレッドシートは、対応表の `calendar` シートのほかは控えなので書き換えない。

**本番（`push:prod`・本番のウェブアプリの差し替え・本番のシートとカレンダー）には、本人に聞いて OK をもらうまで触らない。**

準備と更新の細かい手順は `v2/GAS_SETUP.md` にある（送り方は5章、手元での試し方は7章）。

## 手順

- **GAS のコードを直したら**：まず `npm run push` で開発用に送り、開発用のウェブアプリを同じデプロイ ID のまま新しい版に差し替えて試す（`npx clasp create-deployment --deploymentId <ID> --description "v2 開発版"`）。本番へは本人に聞いてから `npm run push:prod` と `npx clasp -P .clasp.prod.json create-deployment --deploymentId <本番のID> --description "v2 本番"`。`list-deployments` の版の表示は少し遅れて変わる

## 今の版と、ID の置き場所

- ウェブアプリ：今の版は `list-deployments` で見る。本番用の版13は、カレンダーの登録（`syncCalendar`）と、前のスプレッドシートにつなぐ操作の両方を受ける最後の版（2027-01-02 に差し替えた）。カレンダーの登録だけにした版で困ったら、同じデプロイ ID を版13に戻す
- 開発用：単独の GAS プロジェクト「就活ボード v2（開発）」。開発用シートと開発用カレンダー「就活ボード開発」を指している
- 本番用：単独の GAS プロジェクト「就活ボード v2」。`ALLOW_PRODUCTION` = `yes` が入っている。URL と鍵はリポジトリに書かない（URL は `npx clasp -P .clasp.prod.json list-deployments` で見る。鍵は本番用のスクリプトのプロパティの `API_KEY`）
- **ID を置く場所**：スクリプト ID は `v2/.clasp.dev.json`・`v2/.clasp.prod.json`、デプロイ ID は `list-deployments` で見る。どちらもリポジトリ（公開）には書かない。`v2/.clasp.json` はいつも開発用にしておく
