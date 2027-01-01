# GAS の準備と更新

GAS は、Google カレンダーへの自動登録だけをする。会社と予定の本体は端末の中にあり、ここには来ない。

使うのはスプレッドシートとカレンダーだけ。スプレッドシートには、どの予定を作ったかの対応表（`calendar` シート）だけを置く。前に使っていた `companies`・`events` などのシートは控えで、GAS は読みも書きもしない。

スプレッドシートを本体にしていたころの手順（移行・本番への切り替え・戻し方・パスワードの一括入力）は、commit `b1a6880` のこのファイルにある。

## 本番を守る決まり

開発中は、開発用のシートとカレンダーだけを使う。コードにも安全装置がある。

- `SHEET_ID` が本番のシート（ID が `1v-nnIz3` で始まるもの）を指していたら開かない
- `CALENDAR_ID` が既定のカレンダーを指していたら使わない
- 別のカレンダーの予定を指す ID を見つけても、その予定には触らない

この安全装置は、スクリプトのプロパティ `ALLOW_PRODUCTION` を `yes` にすると外れる。入れてあるのは本番用のプロジェクトだけ。

---

## 1. clasp にログインする

`v2/` で次を実行する。ブラウザが開くので、シートを持っている Google アカウントを選んで許可する。

```
npx clasp login
```

## 2. GAS のプロジェクトを作る（シートに結びつけない）

開発用と本番用は作ってある。紐付けは `v2/.clasp.dev.json` と `v2/.clasp.prod.json` にあり、`v2/.clasp.json` はいつも開発用にしておく（どれも公開リポジトリには置かない）。新しく作るときだけ、次を行う。

```
npx clasp create-script --type standalone --title "就活ボード v2（開発）" --rootDir gas
git checkout -- gas/appsscript.json
npm run push
```

`gas/appsscript.json` は、作ったばかりのプロジェクトの中身で上書きされるので、git で元に戻してから送る。

## 3. スクリプトのプロパティを入れる

鍵（`API_KEY`）は長いランダムな文字列にする。`v2/` で次を実行すると作れる。パスワード管理アプリなどに控えておく。

```
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
```

1. `npx clasp open-script` でエディタを開く
2. 左の歯車「プロジェクトの設定」→ いちばん下の「スクリプト プロパティを追加」
3. 次の3つを入れて「スクリプト プロパティを保存」

| プロパティ | 値 |
|---|---|
| `SHEET_ID` | 対応表を置くスプレッドシートの ID |
| `CALENDAR_ID` | 予定を入れるカレンダーの ID |
| `API_KEY` | 上で作った鍵 |

前に入れた `DRIVE_PARENT_ID`・`LEGACY_LOGOS` が残っていても、使わないので害はない。

鍵の間違いが続くと（20回）、正しい鍵でも15分断る。自分で止めてしまったときは、エディタで `unlockApi` を実行するとすぐ戻る。

## 4. 設定を確かめる（初回は権限の許可が出る）

1. エディタ上部の関数の選択で `checkSetup` を選び「実行」
2. 「承認が必要です」→「権限を確認」→ アカウントを選ぶ
3. 「このアプリは Google で確認されていません」と出たら「詳細」→「就活ボード v2（開発）（安全ではないページ）に移動」→「許可」。自分で作ったスクリプトなので、この表示が出るのは普通
4. 実行ログに、シート名・カレンダー名と「本番への切り替え：オフ（開発中）」が出れば準備完了

## 5. ウェブアプリとして公開する・更新する

公開の設定（実行するユーザーは自分、アクセスは全員）は `gas/appsscript.json` に書いてある。URL が知られても、`API_KEY` が無ければ全部弾く。

初めて公開するとき（開発用も本番用も公開済み）

```
npx clasp create-deployment --description "v2 開発版"
```

デプロイ ID は `npx clasp list-deployments` で見られる（「v2 開発版」の行。`@HEAD` の行ではない）。公開リポジトリには書かない。

コードを直したあとは、送ってから同じデプロイを新しい版に差し替える。こうすると URL は変わらない。

```
npm run push
npx clasp create-deployment --deploymentId <デプロイ ID> --description "v2 開発版"
```

- `npm run push` は、`shared/domain.js` を `gas/` へ写して（`npm run sync`）から `clasp push --force` を行う。`--force` を付けないと、向こうの `appsscript.json` と違うときに確認を求めて止まる（ターミナルからは答えられず「Skipping push.」になる）
- 手元で消したファイルを向こうからも消すときは `npm run push:clean`
- 本番用は `npm run push:prod`・`npm run push:prod:clean` と、`npx clasp -P .clasp.prod.json …`。**本番へは、本人に聞いて OK をもらってから**

## 6. 画面で自動登録を始める

同期している端末の「アカウント」→「カレンダーに自動で登録」に、`https://script.google.com/macros/s/<デプロイ ID>/exec` と `API_KEY` を入れる。入れるのは1台だけでよい。URL と鍵は暗号化した同期でほかの端末に渡り、どの端末で変えてもカレンダーに届く。

- 最初に呼ばれたときに、対応表を置く `calendar` シートが自動で足される
- 「自動登録をやめる」を押すと、どの端末からも登録しなくなる。作ってある予定は残る

## 7. 画面を手元で試す

```
node scripts/dev-server.js
```

`http://localhost:8787/v2/` で画面が開く。データは自分で足す（ブラウザの保存領域に入る）。

自動登録を試すときは、手元の同期サーバー（`node worker/test/server.mjs`）につないでから、URL `http://localhost:8787/api` と鍵 `dev-key` を入れる。GAS のコードを模擬環境で動かすので、Google には一切つながない。
