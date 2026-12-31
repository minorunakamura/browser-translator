---
name: verify-project
description: browser-translator（Chrome MV3 拡張。翻訳エンジンは内蔵（offscreen document の wllama + PLaMo 3 Translate 0.8B）かローカル llama-server）の実動作確認。dist/ を一時プロファイルの Chrome に読み込み、内蔵エンジンでモデルなしの案内・設定画面のモデルの取得（huggingface.co）・offscreen document での翻訳と送信内容・起動し直しての再利用・計算に使う装置（CPU / WebGPU）・使わない間に offscreen document を閉じて開き直すことを確かめ、ローカル LLM を選んで所有するポートの llama-server（router モード）で基準ページと React のページ（react.dev）を翻訳し、リーダー表示を開閉し、リーダーの中の翻訳（翻訳モードとの統合・リーダーの中の吹き出し・接続エラーの通知）を確かめ、設定画面の操作・service worker の送信内容・DOM の照合とスクリーンショットを残して後始末する。拡張の翻訳・表示（置き換え・対訳・原文の吹き出し）・リーダー表示（右クリックメニュー・ショートカット・バー・見た目の保存・Esc・リンク）・リーダーの中の翻訳（バーの翻訳ボタン・閉じた後の再開・リーダーの中の吹き出しの色とフォント）・あとから追加された段落・Draft.js の記事と入力欄・SPA での継続・接続エラー・設定（翻訳エンジン・計算に使う装置・モデルの取得・URL・モデル・送り方・表示方法・用語集）・内蔵エンジン（offscreen document・wllama）を変更したときに使う。
---

# verify-project（browser-translator）

拡張を実際の Chrome に読み込み、利用者の入口（ツールバーのボタン）から翻訳モードを操作して、ページの DOM を照合する。
対象機能は [Feature Map](references/feature-map.md) から、今回の変更に関係するものだけを選ぶ。Map にない機能や実行しなかった手順を検証済みとしない。
この Skill は `pnpm run check`（自動テスト）や Root の受け入れ判断の代わりにはならない。

## 前提

- cwd はリポジトリのルート。Node.js 24、pnpm、`pnpm install --frozen-lockfile` 済み。
- Google Chrome（`/Applications/Google Chrome.app`、確認済みは 158）。ブランド版は `--load-extension` を受け付けないため、`scripts/cdp.ts` が `--remote-debugging-pipe --enable-unsafe-extension-debugging` で起動し、CDP の `Extensions.loadUnpacked` で `dist/` を読み込む。プロファイルは毎回新しい一時ディレクトリ（終了時に削除）。
- ローカル LLM の検証のときだけ: llama-server 1.0.0 以降（`llama-server --version`）と PLaMo 3 Translate の GGUF を 1 つのディレクトリに置いたもの（例: `plamo-3-translate-0.8b-Q4_K_M.gguf`）。無ければ取得してよいか利用者に確認する（数百 MB〜数 GB）。内蔵エンジンの検証（`verify-builtin.ts`）には要らない。
- 外部サイト（基準ページ）にアクセスできること。内蔵エンジンの検証では huggingface.co（とリダイレクト先の `*.hf.co`）からモデル（573MB）を 1 run に 1 回取得する（1 分ほど）。
- 拡張の既定の翻訳エンジンは内蔵。ローカル LLM の helper は `--server`（または `verify-settings.ts` の第 2 引数）を渡すと、設定画面で「ローカル LLM」を選んでその URL を保存してから訳す。

## ポートの決め方（重要）

拡張の既定の送信先は `http://127.0.0.1:8080`。helper は設定画面で URL を変えられるので、検証用の llama-server は 8080 以外の自分のポート（例 `18080`）で起動する。

1. `lsof -iTCP:8080 -sTCP:LISTEN` と `lsof -iTCP:18080 -sTCP:LISTEN` を確かめる。8080 にいるプロセス（利用者の常駐 llama-server など）は**止めたり使ったりしない**。
2. 18080 が空いていれば、そこで自分の llama-server を起動する（下記）。使われていれば別の空いたポートを選ぶ（`host_permissions` の都合で `127.0.0.1` か `localhost` に限る）。
3. helper には `--server=http://127.0.0.1:18080`（`verify-translate.ts`・`verify-react.ts`）か第 2 引数（`verify-settings.ts`）で渡す。helper が設定画面で URL を保存してから翻訳する。

## 手順

内蔵エンジンの検証（手順 2a）は llama-server が要らないので、手順 3〜8 と並行して走らせてよい（Chrome は helper ごとに別の一時プロファイル）。

証拠のディレクトリを run ごとに決める: `EVID=.pi/verification-evidence/<run名>-$(date +%Y%m%dT%H%M%S)`（Git 管理外）。続けて `mkdir -p "$EVID"`（手順 1 と 3 がこの中に書き込む）。

1. 版を記録する: `git rev-parse HEAD > $EVID/source.txt; git status --short >> $EVID/source.txt`。
2. ビルドする: `pnpm run build`（検証の前に必ず。読み込むのは `dist/`）。
2a. 内蔵エンジン（Feature Map「内蔵エンジン」。内蔵エンジン・設定画面・offscreen document・送り方に関わる変更のとき）:
   `caffeinate -i -s timeout 7200 node scripts/verify-builtin.ts $EVID/builtin`（`caffeinate` は必須。画面を見ない長い run では Mac がアイドルスリープし（`pmset -g log` の `Entering Sleep`）、内蔵の推論や helper の待ちが止まって 6〜10 倍遅くなり、訳し終わる前に照合されて失敗する。2026-11-29 の wi21 で確認）
   1 run で 1 つの一時プロファイル（`${TMPDIR}/bt-chrome-builtin-*`、終了時に削除）を使い回す: (1) モデルなしでツールバーのボタン → 設定画面、(2) 設定画面の「モデルを取得」（1 分ほど、HF への通信はここだけ）、(3) Chrome を起動し直して `verify-translate.ts translate`・`bilingual` を `--builtin --profile=… --net-log=…` で、(4) 直列＋用語集・並列で offscreen document に届くプロンプト、(5) `verify-react.ts replace`、`verify-reader-translate.ts replace` を同じく `--builtin` で、(6) 計算に使う装置: `verify-translate.ts translate` を `--device=cpu` と `--device=webgpu` で 1 回ずつ、続けて 1 つの Chrome で CPU → 訳している間に WebGPU を保存 → CPU に戻してページを読み込み直して訳す、(7) offscreen document を閉じる: 1 つの Chrome で基準ページを訳し（訳している間 offscreen document の target があること）、翻訳モードのまま実時間で 5 分強待って target が消えること、ページを読み込み直して訳すと target が現れてモデルを読み込み直し訳せること。各段は Chrome を起動し直すので、(3) 以降は「起動し直して取得しない」の確認を兼ねる。exit 0 で `$EVID/builtin/builtin.json` の `checks` がすべて true（下位の helper の JSON・スクリーンショットは `$EVID/builtin/builtin-helpers/`、出力は `builtin-<name>.log`）。合計 45〜65 分（内蔵は llama-server より 4 倍ほど遅い。閉じる段は待ちの 5 分を含めて 7 分ほど）。
   装置だけを確かめるとき（装置の設定・offscreen document の読み込みだけの変更）は `--only=device` を付ける。新しいプロファイルにモデルが要るので (1)・(2) の取得は行い（HF からの取得は 1 run に 1 回のまま）、その後は装置の段だけを走らせる。閉じる処理だけを確かめるとき（offscreen document を閉じる・開き直す処理だけの変更）は同じく `--only=close` を付け、(1)・(2) の後に閉じる段だけを走らせる（10 分ほど）。
   手動確認（人がヘッドありで 1 回）は helper を使わず、`open -na "Google Chrome" --args --user-data-dir=$(mktemp -d) --no-first-run` で新しいプロファイルの Chrome を開き、`chrome://extensions` で `dist/` を読み込んで、ツールバーのボタン → 設定画面 →「モデルを取得」→ 基準ページで訳す、を行う（終わったらそのプロファイルのディレクトリを消す）。
3. llama-server を router モードで起動し、PID を控える（ローカル LLM の検証のとき）:
   ```sh
   llama-server --models-dir <GGUF のディレクトリ> --host 127.0.0.1 --port 18080 --parallel 4 > $EVID/llama-server.log 2>&1 &
   echo $! > $EVID/llama-server.pid
   ```
   使用可能になるまで待ち、`curl -s http://127.0.0.1:18080/v1/models > $EVID/models.json` に目的のモデル（先頭が 0.8B。設定の確認には 2 つ以上）が並ぶことを確かめる。拡張は設定でモデルが未選択なら `/v1/models` の先頭を使う。
4. 設定の照合（Feature Map「設定画面」「URL」「モデル」「直列」「用語集」。設定に関わる変更のとき）:
   `node scripts/verify-settings.ts $EVID http://127.0.0.1:18080`
   exit 0 で、`$EVID/settings.json` の `checks` がすべて true。`settings-options-*.png` に設定画面、`settings-*-*.png` に訳したページが写っている。並列・直列・並列の 3 回訳すため、0.8B〜2B で 2 分ほどかかる。
5. 翻訳の照合（Feature Map「置き換え翻訳」）:
   `node scripts/verify-translate.ts translate $EVID --server=http://127.0.0.1:18080`
   exit 0 で、`$EVID/translate.json` の `checks` がすべて true（`bubble*` は原文の吹き出し。`bubbleColors` は薄い黄 `#fff6cc`・枠 `#b8921a`・文字 `#1f1f1f`）。スクリーンショット（`translate-*.png`）を開いて、日本語の本文・`code`・リンクの見た目と、`translate-4-bubble.png`（段落の下）・`translate-5-bubble-above.png`（段落の上）の吹き出しを目で確かめる。吹き出しの位置・`font-size`・幅・色は `translate.json` の `bubble` を `run.md` に書く。
   吹き出しの設定に関わる変更のときは、オフでも確かめる: 同じコマンドの証拠の先を `$EVID/no-bubble` にして `--no-bubble` を付ける（既定の実行と同じファイル名になるため別のディレクトリに）。exit 0 で `checks` がすべて true。`translate-options.png`・`translate-options-reopened.png` でチェックが外れていること、`translate-4-bubble.png` で吹き出しが出ていないことを目で確かめる。
   吹き出しの見た目を変えたときは、白いページと暗いページでも撮る（Feature Map「吹き出しの色（白いページ・暗いページ）」）: `node scripts/verify-bubble-colors.ts $EVID --server=http://127.0.0.1:18080`。exit 0 で、`bubble-colors.json` の `checks` がすべて true。`bubble-colors-light.png`・`bubble-colors-dark.png` で吹き出しが本文と区別できることを目で確かめ、色と `bodyBackground` を `run.md` に書く。
6. 対訳表示（Feature Map「対訳表示（基準ページ）」）:
   `node scripts/verify-translate.ts bilingual $EVID --server=http://127.0.0.1:18080`
   exit 0 で、`$EVID/bilingual.json` の `checks` がすべて true。`bilingual-2-*.png` で原文の下に訳文（`code`・強調・リンク付き）が出ていることを目で確かめる。
7. React のページ（Feature Map「React のページ・あとから追加された段落・SPA・リロード」）:
   `node scripts/verify-react.ts replace $EVID --server=http://127.0.0.1:18080` と
   `node scripts/verify-react.ts bilingual $EVID --server=http://127.0.0.1:18080`
   それぞれ exit 0 で、`react-<display>.json` の `checks` がすべて true。崩れ・戻しの目安（`idleRequests`・`shownBeforeIdle` / `shownAfterIdle`）・bfcache の使用（`back.restoredFromCache`）・ページのエラー（`pageErrors`）は記録値なので、`run.md` に書き、`react-<display>-*.png` を目で確かめる。1 回 2〜3 分（0.8B）。
7a. リーダーの中の翻訳と吹き出し（Feature Map「リーダーの中の翻訳・吹き出し」。手順 8 より前、llama-server が動いている間に）:
   `timeout 900 node scripts/verify-reader-translate.ts replace $EVID --server=http://127.0.0.1:18080` と `bilingual`（基準ページ）、
   同じく `replace` と `bilingual` を react.dev/learn で（`$EVID/react` のように別のディレクトリに。ファイル名がページで変わらないため）: `timeout 900 node scripts/verify-reader-translate.ts replace $EVID/react --server=http://127.0.0.1:18080 https://react.dev/learn`。
   それぞれ exit 0 で、`reader-translate-<display>.json` の `checks` がすべて true。`observed.whileOpen`（開く前にページで訳済みの段落数・開いている間の送信数・リーダーの段落数・⚠ の数）、`observed.afterClose`（再開後の送信数）、`observed.bubbles`（置き換えのとき。黒・セピア・白の色と `font-family`）を `run.md` に書き、`reader-translate-<display>-*.png`（訳したリーダー、各背景の吹き出し、バーで OFF、ツールバーで ON）を目で確かめる。1 回 2〜4 分（0.8B）。
   吹き出しの設定に関わる変更のときは、`replace`（基準ページ）を `$EVID/no-bubble` と `--no-bubble` でも実行する。exit 0 で `checks` がすべて true。`reader-translate-replace-3-bubble-black.png`（リーダーの中）と `-5b-page-bubble-shadow.png`（閉じた後のページ）で吹き出しが出ていないことを目で確かめる。
7b. 表・定義リスト・図のキャプション（Feature Map「表・定義リスト・図のキャプション」。手順 8 より前に）:
   `node scripts/verify-tables.ts replace $EVID --server=http://127.0.0.1:18080` と
   `node scripts/verify-tables.ts bilingual $EVID --server=http://127.0.0.1:18080`
   それぞれ exit 0 で、`tables-<display>.json` の `checks` に `false` がない（`null` は外部ページに対象がない「対象なし」で、`notApplicable` に並ぶ。`run.md` に書く）。各ページの `requests`・`codeRowCells`（表で並べたコードの行に当たったセルの数と送った数）と `tables-<display>-*-table*.png` の見た目を `run.md` に書く。`replace` では `gist.codeRowCellsNotSent`・`diff.codeRowCellsNotSent` が true（`null` でない）であること。1 回 5〜8 分（0.8B）。
7c. Draft.js の記事・入力欄（Feature Map「Draft.js の記事・入力欄」。手順 8 より前に）:
   `node scripts/verify-draftjs.ts replace $EVID --server=http://127.0.0.1:18080` と
   `node scripts/verify-draftjs.ts bilingual $EVID --server=http://127.0.0.1:18080`
   それぞれ exit 0 で、`draftjs-<display>.json` の `checks` に `false` がない。リンクの段落が文字だけになった数（`linkBlocksTextOnly`）と送信数（`requests`）を `run.md` に書き、`draftjs-<display>-2-translated.png` で記事が日本語・入力欄が英語のままであることを目で確かめる。ログインした X での確認は Feature Map「ログインした X の記事（手動）」で利用者が行う。1 回 30 秒ほど（0.8B）。
8. 接続エラーの表示（Feature Map「接続エラー」）: 自分の llama-server を PID で止め（`kill $(cat $EVID/llama-server.pid)`）、`lsof -iTCP:18080 -sTCP:LISTEN` が空になったのを確かめてから:
   `node scripts/verify-translate.ts unreachable $EVID --server=http://127.0.0.1:18080`
   exit 0 で、`unreachable.json` の `checks` がすべて true。`unreachable-1-on.png` に赤い通知（URL を含む）が写っている。
   続けて、リーダーを開いた状態の接続エラー（Feature Map「リーダーの中の翻訳・吹き出し」）:
   `timeout 300 node scripts/verify-reader-translate.ts unreachable $EVID --server=http://127.0.0.1:18080`
   exit 0 で、`reader-translate-unreachable.json` の `checks` がすべて true。`reader-translate-unreachable-2-error.png` でリーダーの上に赤い通知が見えることを目で確かめる。
8a. リーダー表示（Feature Map「リーダー表示」。llama-server は不要なので、手順 3 の前後どちらでもよい）:
   `timeout 400 node scripts/verify-reader.ts $EVID`
   exit 0 で、`$EVID/reader.json` の `checks` がすべて true。`reader-react-2-code.png` でコードブロックの行の間が空いていないこと、`reader-mdn-2-table.png` で表が描かれていることを目で確かめる。`observed.react`・`observed.hf`・`observed.mdn` の見出し・アンカー・表・画像・`pre` の数と `observed.fonts`（実際のフォント名）を `run.md` に書く。1 回 2 分ほど。
9. 実行記録 `$EVID/run.md` を書く: 対象機能と入口、source の版と未コミット変更、前提（Chrome・llama-server の版、モデル）、操作、期待結果と観測結果、成否、未確認の範囲。
10. 後始末: 自分が起動した llama-server だけを PID で止める（プロセス名で一括終了しない）。Chrome と一時プロファイルは helper が終了時に閉じて消す（`ls -d ${TMPDIR:-/tmp}/bt-chrome-*` で残りが無いか確かめる）。証拠は消さない。後始末の後に `$EVID` の JSON と PNG が読めることを確かめる。

手順 5・6・8 の `--server` を省くと、helper は設定を変えずに既定の `http://127.0.0.1:8080` へ送る（8080 が空いていて自分で起動した場合だけ使う）。

失敗したら、llama-server が使用可能か（`/v1/models`）と `dist/` が最新かを確かめ直してから再実行する。helper の不具合は helper を直して再実行する。製品の不具合を期待値の緩和で隠さない。

## helper

- `scripts/cdp.ts`: Chrome の起動（一時プロファイル）、拡張の読み込み、service worker への attach、`Runtime.evaluate`。
- `scripts/cdp.ts` の `launchChrome({ keptUserDataDir })`: 呼び出し側が作ったプロファイルを使い、終了時に消さない（モデルを取得したプロファイルを起動し直して使うため）。
- `scripts/extension.ts`: 設定画面（`chrome-extension://<id>/options.html`）を新しいタブで開き、利用者と同じくフォームを埋めて「保存」を押す `applyOptions`（`url` を渡すと「ローカル LLM」を選んで URL・モデルの一覧を扱い、渡さないと「内蔵」を選んで URL とモデルの欄を飛ばす。保存後のスクリーンショットと `chrome.storage.local` の中身を返す）。内蔵エンジンの送信（service worker から offscreen document へのメッセージ）を、CDP で service worker の `chrome.runtime.sendMessage` を包み `Runtime.addBinding` で受け取って `recordWorkerRequests` と同じ形（url は `BUILTIN_COMPLETIONS`。本文に装置 `device` も入る）で記録する `recordBuiltinRequests`（製品には手を入れない）。offscreen document が開いたら attach してそのコンソールを記録する `recordOffscreenConsole`、その記録から読み込みごとの `load_tensors: <backend> model buffer size` の backend の一覧を返す `modelLoads`（WebGPU で読み込むと `WebGPU` を含み、CPU では含まない）。Chrome の net log（`--log-net-log`）から拡張が起点の通信（service worker・offscreen document・設定画面とその Worker）を取り出す `extensionNetLog`（offscreen document の Worker の通信は CDP の Network では見えないため、外部との通信はこれで数える）。service worker のセッションで `Network.enable` し、送信の URL・時刻・本文・応答の訳文と `finish_reason` を記録する `recordWorkerRequests`、同時送信数の `maxInFlight`、PFML3 を要素に分ける `pfml3Elements`。
- `scripts/verify-settings.ts <evidenceDir> <serverUrl> [pageUrl]`: 1 つの Chrome で、設定画面から (1) URL（末尾 `/` 付きで入力）・2 番目のモデル・並列・用語集 `pi = パイ` / `harness = 実行基盤` を保存して訳す、(2) 直列・先頭のモデルにして訳す、(3) 並列に戻して訳す。送信内容とページを照合して `settings.json` とスクリーンショットを保存する。
- `scripts/verify-translate.ts <translate|bilingual|unreachable> <evidenceDir> [pageUrl] [--server=<url>]`: `--server` があれば先に設定画面でその URL を保存する（`bilingual` は表示方法「対訳」も保存する）。新しいタブで基準ページを開き、翻訳前に段落の原文を page の main world の `WeakMap` に控え（ページの DOM は変えない）、CDP の `Extensions.triggerAction`（ツールバーのボタンを押したときと同じく `chrome.action.onClicked` が発火する）で翻訳モードを切り替え、DOM を照合する。`translate` では CDP の `Input.dispatchMouseEvent` で訳した段落にマウスを乗せ、原文の吹き出し（Shadow DOM の中身・`font-size`・幅・位置・`user-select`・色、吹き出しへ移っても残る、離れると消える）を観測する。JSON とスクリーンショットを保存する。
- `scripts/verify-bubble-colors.ts <evidenceDir> --server=<url> [pageUrl]`: 設定画面で URL と表示方法「置き換え」を保存し、React のページ（既定 https://react.dev/learn ）を CDP の `Emulation.setEmulatedMedia` で `prefers-color-scheme: light` と `dark` にしてそれぞれ開いて訳し、訳した段落にマウスを乗せて吹き出しを撮る。吹き出しの計算済みの色と body の背景色を `bubble-colors.json` に、スクリーンショットを `bubble-colors-{light,dark}.png` に保存する。
- `scripts/verify-react.ts <replace|bilingual> <evidenceDir> --server=<url> [pageUrl] [--link=<path>]`: 設定画面で URL と表示方法を保存し、React のページ（既定 https://react.dev/learn ）で (1) 翻訳（`code` の中に `<` を含む段落が ⚠ ではなく訳されたかを含む）、(2) 待つ・スクロール・ホバーの後に React が原文に戻したか、(3) ページ側から段落を 1 つ足して訳されるか（送信が 1〜2 回で止まるか）と、その段落をページが同じ本文で描き直したとき訳文が戻るか、(4) ページ内のリンク（既定 `/learn/describing-the-ui`）を CDP のマウス操作で押して SPA の移動（同じ document のまま）後もバッジ `ON` で新しい内容が訳されるか、(5) 変化がない間に送信が出ないか、(6) オフ、(7) オンにしてリロードで翻訳モードが終わるか、(8) オンにして通常の移動の後に履歴で戻ったとき（bfcache を含む）翻訳モードが終わっているか、を観測して `react-<display>.json` とスクリーンショットを保存する。
- `scripts/verify-reader.ts <evidenceDir> [--empty=<url>]`: リーダー表示。`chrome.commands.getAll()` を記録し、各ページで最初に開くときは CDP の `Input.dispatchKeyEvent` で `Alt+Shift+R` を押す（`chrome.commands.onCommand` が発火し、利用者のショートカットと同じく activeTab が与えられる。CDP から service worker の関数を呼ぶだけでは activeTab が無く注入できない）。2 回目以降の開閉は service worker に公開した `toggleReaderTab(tabId)`（右クリックメニューとショートカットが呼ぶ関数）を呼ぶ。react.dev/learn で初回の黒・コードブロックの行と字下げ・ホイールでリーダーだけがスクロール・バーの操作（`Input.dispatchMouseEvent`）と保存・開き直し・`CSS.getPlatformFontsForNode`・✕・Esc（選択中、ページの `keydown`・`keyup` の目印）・Shift+Tab で背後へ移ったフォーカスの後の閉じたときのスクロール位置・`#…` と別ページのリンク・bfcache を、基準ページと MDN の `table` のページで本文の数を、本文のないページ（既定は画像の URL）で通知を観測し、`reader.json` とスクリーンショットを保存する。
- `scripts/verify-reader-translate.ts <replace|bilingual|unreachable> <evidenceDir> --server=<url> [pageUrl]`: リーダーの中の翻訳（既定は基準ページ）。設定画面で URL と表示方法を保存し、service worker のセッションの送信を `recordWorkerRequests` で記録する。翻訳オフでショートカット（CDP のキー入力）で開いて原文・送信 0・バー `off` を見て、リーダーの `article` の原文（`innerHTML`・`textContent`・各段落の文字と `code`・`strong`・リンク）を控える。`replace`/`bilingual`: ページで `triggerAction` でオンにし、3 段落訳されたらリーダーを開き（`toggleReaderTab`）、ページの body に一意な英文の段落を足して、リーダーの中が訳され送信がリーダーの段落だけか、閉じると再開し開く前の訳済みの段落を送らず足した段落を訳すか、バーの翻訳ボタン（`Input.dispatchMouseEvent`）で OFF・ツールバーで ON、オフ・閉じるで DOM が戻るかを見る。`replace` ではリーダーの中の吹き出しを黒・セピア・白・明朝で観測する。`unreachable`: リーダーを開いた状態でオンにして、通知がリーダーの上に見えるか（`document.elementFromPoint`）・バッジ `ERR`・バー `error` を見る。`reader-translate-<mode>.json` とスクリーンショットを保存する。
- `scripts/verify-tables.ts <replace|bilingual> <evidenceDir> --server=<url> [pageUrl...]`: 設定画面で URL と表示方法を保存し、各ページ（既定は GitHub の durable、MDN の等価比較、Wikipedia の HTTP、gist、GitHub の古い diff 表示）を `triggerAction` でオンにして、終わりまでスクロールし送信が止まるまで待つ。`td`・`th`・`dt`・`dd`・`figcaption` の前後の文字・目印・差し込み・⚠・表で並べたコードの行か（`codeRow`、計算済みスタイルから）と、service worker の送信の原文（`recordWorkerRequests`。セルの送る形は `src/text.ts` の `toTagged`・`toPlain` で作って照合）を記録し、オフで全セルが戻ることを見る。check が見た表を表の範囲で切り出して撮る。対象のセルがない check は `null`。`tables-<display>.json` とスクリーンショットを保存する。
- `scripts/verify-draftjs.ts <replace|bilingual> <evidenceDir> --server=<url>`: `test/fixtures/draftjs-article.html`（Draft.js の記事と入力欄）を Node の `http` で 127.0.0.1 の空いたポートから配り（終了時に閉じる）、設定画面で URL と表示方法を保存して `triggerAction` でオンにし、送信が止まるまで待つ。各 Draft.js のブロック・外側の `data-block` の要素・`contenteditable` の `<p>` の前後の文字・目印・差し込み・⚠・リンクと、service worker の送信の原文（`recordWorkerRequests`。送る形は `src/text.ts` の `toTagged`・`toPlain` で作って照合）を記録し、オフで `body` が戻ることを見る。`draftjs-<display>.json` とスクリーンショットを保存する。
- `scripts/verify-builtin.ts <evidenceDir> [--only=device|--only=close]`: 内蔵エンジン（手順 2a）。`--only=device` はモデルの取得の後に装置の段だけ、`--only=close` は閉じる段だけ（`Target.getTargets` の `offscreen.html` の target の有無を見て、実時間で 5 分強待つ）。
- `verify-translate.ts`・`verify-react.ts`・`verify-reader-translate.ts`（`replace`/`bilingual`）は `--builtin`（設定画面で「内蔵」を選んで保存）、`--profile=<dir>`（そのプロファイルを使い、消さない）、`--net-log=<file>` を受け付ける。`verify-translate.ts` は `--builtin` と一緒に `--device=<cpu|webgpu>` も受け付け、その装置も保存し、offscreen document のコンソールで読み込みが 1 回・その装置だったことを `checks.deviceLoaded` で照合する（コンソールは `<mode>-offscreen-console.json`）。`verify-builtin.ts` が呼ぶ。内蔵では送信を `recordBuiltinRequests` で記録し、`allRequestsToServer` は「service worker から外へ送信がなく、すべて offscreen document へのメッセージ」を意味する。内蔵は遅いので、訳し終わりの判定の静かな時間を 15 秒にしている。
- `verify-translate.ts translate`（`--server` のとき）と `verify-reader-translate.ts replace` は `--no-bubble` を受け付ける。設定画面で吹き出しのチェックを外して保存し（`applyOptions` の `bubble`。開いた時点のチェックは結果の `bubbleAtOpen`）、吹き出しが出ることの check の代わりに、訳した段落にマウスを乗せても出ないことを見る。
- `scripts/verify-connection.ts`: Work Item 1 の接続確認（service worker から `/v1/models` と `/v1/completions`）。

`Extensions.triggerAction` は CDP からの発火で、画面上のボタンを物理的に押すわけではない。実際のボタンのクリックは、ヘッドありの Chrome で人が少なくとも 1 回確かめる（Feature Map の注意を参照）。

## 証拠と安全性

- 保存先は `.pi/verification-evidence/<run>/`（`.gitignore` 済み）。run ごとに新しいディレクトリを使い、古い成功を流用しない。
- 保存するのは JSON の照合結果、スクリーンショット、必要な最小限のログだけ。秘密値や個人情報は保存しない。基準ページは公開記事。
- 利用者の普段の Chrome プロファイルや常駐の llama-server を使わない・止めない。
- 内蔵エンジンのモデルの取得は 1 run で 1 回だけ（HF の負荷）。`verify-builtin.ts` を何度も走らせない。net log には訪れたページの URL が入るため、証拠には拡張が起点の URL だけを JSON に残す（net log そのものは一時ディレクトリごと消す）。後始末は自分が起動した PID と自分が作った一時ディレクトリに限る。

## 再利用

Pi をこのリポジトリで起動し（project trust を確認）、`/skill:verify-project <今回の対象>` で呼び出すか、この `SKILL.md` を明示的に読み込む。Skill を更新したら新しいセッションか `/reload`。通常の変更では関係する機能だけを実行し、変わった手順・helper・Map の該当箇所だけを直す。
