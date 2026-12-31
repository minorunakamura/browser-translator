# Feature Map（browser-translator）

対象: 内蔵エンジン（モデルなしの案内・モデルの取得・offscreen document での翻訳と送信内容・起動し直しての再利用・計算に使う装置・offscreen document を閉じて開き直す）、基準ページでの置き換え翻訳（オン・オフ・原文の吹き出し）と対訳表示、白いページ・暗いページでの吹き出しの色、React のページ（react.dev）での置き換え・対訳、あとから追加された段落（MutationObserver）、SPA の URL 変更での継続、リロードでの終了、llama-server に接続できないときの表示、設定画面（URL・モデル・送り方・表示方法・用語集）とその反映、リーダー表示、リーダーの中の翻訳（翻訳モードとの統合・リーダーの中の吹き出し・接続エラーの通知）、表のセル・定義リスト・図のキャプション（対象の追加・送らない段落・表で並べたコードの行・対訳表示で表を外す）。
対象外（まだ手順がない）: 内蔵エンジンの読み込み・推論の失敗の通知（意図的に起こす手段がない。コードの確認だけ）、直列と並列の訳語統一の比較、用語集の語形の違い、react.dev 以外の React のページ、ページが訳文の段落を書き換えたときの訳し直し（react.dev では起きなかった）、リーダーの中で表で並べたコードの行（3b）を送らないか（Readability が `style` を外すので、リーダーの中では空白を保つ指定が残らず効かない可能性がある。未確認）。訳文の品質の定量評価、Chrome 以外のブラウザ。

この Map は手順と期待結果だけを持つ。各回の観測結果は `.pi/verification-evidence/<run>/run.md` に書く。

既定の翻訳エンジンは内蔵。「内蔵エンジン」以外の節（ローカル LLM）は、到達方法の最初に設定画面で「ローカル LLM」を選んで URL を保存する（helper は `--server` で行う。`applyOptions` に `url` を渡すとローカル LLM を選ぶ）。

## 内蔵エンジン（モデルなし・モデルの取得・翻訳・送信内容・起動し直し・装置・閉じる）

- **到達方法**: 新しいプロファイルの Chrome に `dist/` を読み込み、基準ページでツールバーのボタンを押す（モデルがないので設定画面が開く）。設定画面の「モデルを取得」を押す。取得後、同じプロファイルで Chrome を起動し直し、基準ページ・react.dev/learn・リーダーの中で訳す。続けて設定画面の「計算に使う装置」を CPU・WebGPU にしてそれぞれ基準ページを訳し、1 つの Chrome で CPU で訳している間に WebGPU を保存、CPU に戻してページを読み込み直して訳す。最後に 1 つの Chrome で基準ページを訳し、翻訳モードのまま 5 分強待ち、ページを読み込み直して訳す。
- **前提**: huggingface.co（`*.hf.co`）と外部サイトにアクセスできること。llama-server は不要。
- **操作**: `caffeinate -i -s timeout 7200 node scripts/verify-builtin.ts <evidenceDir>`（スリープさせない。[SKILL.md](../SKILL.md) の手順 2a）（1 run に 1 回だけ取得する。装置だけなら `--only=device`、閉じる処理だけなら `--only=close`）。offscreen document があるかは CDP の `Target.getTargets` の `chrome-extension://<id>/offscreen.html` の target で見る。外部との通信は、各起動の Chrome の net log（`--log-net-log`）から拡張が起点の要求（service worker・offscreen document・設定画面とそれらの Worker）を取り出して数える（`extensionNetLog`）。プロンプトは service worker の `chrome.runtime.sendMessage` を CDP で包んで記録する（`recordBuiltinRequests`。製品に検証用の API はない）。読み込みの装置は offscreen document のコンソールの `load_tensors: <backend> model buffer size` の行で見分ける（`recordOffscreenConsole`・`modelLoads`）。
- **期待と観測**（`builtin.json` の `checks`）:
  - `noModelDefaultEngine`: 新しいプロファイルでは設定が保存されていない（`loadSettings` が既定の `engine: "builtin"` を返す）。
  - `noModelOpensOptions`: ボタンを押すと `options.html` の target（`chrome://extensions` の上のダイアログ）が開く。
  - `noModelQuietlyOff`: バッジが空、ページに拡張の目印（通知・⚠ を含む）が 0。
  - `noRequestsBeforeLocalLlmChosen`: helper が設定画面のラジオで「ローカル LLM」を選ぶまで（ボタンを押す・設定画面を内蔵で開く間）、拡張が起点の通信（net log）が 0（外部にも llama-server にも送らない）。`localLlmRadioOnlyModels`: ラジオで「ローカル LLM」を選んでから「モデルを取得」を押すまでの通信は、保存済みの URL の `/v1/models` だけ（今までどおりのモデルの一覧）。
  - `optionsSaveIgnoresHiddenUrl`: 設定画面で「ローカル LLM」を選び URL に `abc` を入れてから「内蔵」に戻して保存すると「保存しました」になり、storage は `engine: "builtin"`、url は以前の値（`abc` を保存しない）。
  - `optionsEngineRows`: 設定画面の初期表示で内蔵の欄だけが見え、状態が「未取得…」でボタンが押せる。ラジオで「ローカル LLM」を選ぶと（保存せずに）URL・モデルの欄だけになる。
  - `downloadProgress`: 取得中の表示（「取得中… N%（a / bMB）」）の ％ が 3 種類以上で、減らない。`downloadDone`: 「取得済み（573MB）」になり、ボタンが押せない、エラーの表示なし。
  - `storageAboutModel`: `navigator.storage.estimate()` の使用量の増分が 573MB 以上 700MB 未満。
  - `downloadOnlyHf`: 取得中の拡張の通信先のホストが `huggingface.co` と `*.hf.co` だけ。
  - `translateHelperPassed` / `bilingualHelperPassed`: `verify-translate.ts translate`・`bilingual` を `--builtin` で実行して exit 0（「置き換え翻訳」「対訳表示」の checks がすべて true）。
  - `reactHelperPassed`: `verify-react.ts replace --builtin` が exit 0。`readerHelperPassed`: `verify-reader-translate.ts replace --builtin` が exit 0。どちらも `allRequestsToServer` は「service worker から外への送信がなく、すべて offscreen document へのメッセージ」。
  - `<name>NoExternal` / `promptsNoExternal`: その起動の間、拡張が起点の外部への通信が 0（翻訳中は外と通信しない）。
  - `restartNoHf`: 取得の後に起動し直したすべての Chrome で、HF への通信が 0（取得し直さない）。
  - 送信内容（直列・用語集 `pi = パイ` / `harness = 実行基盤`、続けて並列。`prompts`）:
    - `promptsSerialOneAtATime`: 直列は offscreen document への要求の重なりがない。
    - `promptsSerialHistory`: 履歴のある要求があり、履歴はそれより前の要求の入力と、エンジンが返した訳文の 1 組。context に前後の段落がない。
    - `promptsGlossary`: `harness` を語として含む段落の要求だけに `glossary` の `harness = 実行基盤` があり、`pi` はどこにもない。
    - `promptsParallelContext`: 並列は同時に 2 つ以上、context に `Previous/Next paragraph` があり、履歴がない。
    - `promptsSettings`: temperature は 0（訳し直しは 0.3）、どの要求も失敗せず `finish_reason` が `stop` か `length`（分布は `serialFinishReasons`）。
  - 計算に使う装置:
    - `deviceCpuHelperPassed` / `deviceWebgpuHelperPassed`: `verify-translate.ts translate --builtin --device=cpu`・`--device=webgpu` が exit 0。その中の `deviceLoaded`: 読み込みが 1 回で、CPU では `WebGPU` の model buffer size の行がなく、WebGPU ではある。`deviceCpuNoExternal` / `deviceWebgpuNoExternal`: その起動の外部への通信が 0。
    - `deviceSwitchSaved`: 保存した装置が CPU → WebGPU → CPU。`deviceSwitchWhileRunning`: WebGPU を保存した時点で、CPU の要求が実行中。
    - `deviceSwitchRequests`: 要求の装置が CPU → WebGPU → CPU の順で、失敗した要求が 0（古いインスタンスは実行中の要求が終わってから閉じる）。
    - `deviceSwitchReloads`: モデルの読み込みが 3 回で、2 回目だけが WebGPU（変えるたびに次の要求で読み込み直す）。
    - `deviceSwitchTranslated`: WebGPU に変えた後も訳した段落が増え、CPU に戻して読み込み直したページも訳される。`deviceSwitchNoExternal`: その起動の外部への通信が 0。
  - offscreen document を閉じる（`close`）:
    - `closeOpenWhileTranslating`: 訳す前は offscreen document の target がなく、訳している間（要求が実行中の 1 秒ごとの観測）はずっとある（処理中は閉じない）。失敗した要求が 0。
    - `closeAfterIdle`: 最後の応答（service worker が受け取った時刻）から 5 分 −5 秒〜5 分 +60 秒の間に target が消え、4 分 45 秒より後まではある（5 秒ごとの観測）。待つ間タブは翻訳モードのまま（バッジ `ON`）で、要求は 0（タブの翻訳モードは数えない）。`closedAfterSeconds` に閉じるまでの秒数（記録値）。
    - `reopenTranslates`: ページを読み込み直した時点で target はなく、訳すと target が現れ（訳している間ずっとある）、失敗なく訳される。モデルの読み込みは run の Chrome で 2 回（閉じる前と開き直した後）。
    - `closeNoExternal`: その起動の外部への通信が 0。
- **証拠**: `builtin.json`、`builtin-1-{before,page-after-click,options-opened}.png`、`builtin-2-{options-no-model,options-llama-radio,downloading,downloaded}.png`、`builtin-4-{options-serial,serial-glossary,options-parallel,parallel}.png`、`builtin-5-options-{cpu,webgpu,cpu-again}.png`、`builtin-5-switch-{webgpu,cpu-again}.png`、`builtin-5-switch-offscreen-console.json`、`builtin-6-{options,first,reopened}.png`、`builtin-6-offscreen-console.json`、`builtin-device-{cpu,webgpu}/`（`translate.json`・`translate-offscreen-console.json`・スクリーンショット）、`builtin-<name>.log`、`builtin-helpers/`（下位の helper の JSON とスクリーンショット）。
- **注意**: 取得は 1 分ほどで、HF の負荷を避けるため 1 run に 1 回。内蔵は llama-server より 4 倍ほど遅く、run 全体で 45〜65 分かかる（閉じる段は実時間で 5 分待つ）。訳文はモデルの出力なので、用語集の訳語が訳文に入るか（`glossaryApplied`）は内蔵では見ない（0.8B は従わない段落がある）。内蔵の読み込み・推論の失敗の通知（「内蔵の翻訳エンジンを使えません（…）」）は起こす手段がないため、コードの確認と、通知の仕組みはローカル LLM の「接続エラー」で見る。実際のボタンのクリック・取得の進捗の見え方は手動の節。WebGPU が使えない環境では wllama が CPU で動くため、WebGPU の `deviceLoaded`・`deviceSwitchReloads` は false になる（M1 Pro の Mac + Chrome 158 では WebGPU を使える。Probe で確認済み）。

## 置き換え翻訳（基準ページ）

- **到達方法**: 一時プロファイルの Chrome に `dist/` を読み込み、設定画面で「ローカル LLM」を選んで URL を保存し、https://huggingface.co/blog/ibm-research/an-indic-voice-agent-with-cuga を開いて、ツールバーのボタン（`chrome.action.onClicked`）を押す。もう一度押すとオフ。
- **前提**: 自分のポート（例 127.0.0.1:18080）で自分が起動した llama-server（router モード）が使用可能（[SKILL.md](../SKILL.md) の手順 1〜3）。
- **操作**: `node scripts/verify-translate.ts translate <evidenceDir> --server=http://127.0.0.1:18080`（設定画面で URL を保存してから、ボタンを CDP の `Extensions.triggerAction` で押す）。
- **期待と観測**（`translate.json` の `checks` と `observed`）:
  - `optionsSaved`（`--server` のとき）: 設定画面で保存した `engine: "llama"` と URL が `chrome.storage.local` に入った（`--builtin` のときは `engine: "builtin"`）。
  - `badgeOn`: オンでバッジが `ON`。
  - `articleJapanese`: `.blog-content` の本文の段落（`p`・`li`・見出し。中に段落を持つ `li` を除く）が、訳されたか目印付き（`.blog-content` の外の目印は数えない）で、訳された段落はすべて日本語を含む。
  - `preUnchanged`: `pre` の中身が翻訳前と同じで、日本語も拡張の目印もない。
  - `knowledgeEngine` / `guardrails`: 「The knowledge engine.」「Keep guardrails cheap.」の段落で `code` が `agent.knowledge.search()` / `OFF_TOPIC` のまま 1 つ残り、`strong` が 1 つ残る。自然な位置かは `observed.*.html` とスクリーンショットで目で確かめる。
  - `cugaLink`: 「CUGA (ConfigUrable …」の段落に `href="https://cuga.dev"` の `a`（中身 CUGA）が残る。
  - `noLeftoverTags`: 訳された段落の `code` の外に、送ったタグの文字列（`<a>`・`<code id="2">`・`</strong>` など）が残っていない（`code` の中の `<h1>` などは原文の文字なので数えない。タグの抜け・重複がある訳は採用されないため、目印のない段落は抜け・重複がない）。`observed.failed` に訳せなかった段落（原文のまま ⚠ の目印）があれば一覧される。
  - 原文の吹き出し（「Keep guardrails cheap.」の段落。CDP の `Input.dispatchMouseEvent` の `mouseMoved` で乗せる。観測値は `bubble`）:
    - `bubbleShowsOriginal`: 乗せて 0.2 秒では出ておらず、0.7 秒後に吹き出しが 1 つ出る。`<html>` の直下の目印付きの要素の open な Shadow DOM の中身が原文（翻訳前に page の main world の `WeakMap` に控えた段落の文字）、`font-size` が段落の計算済みの値と同じ、幅と左端が段落と同じ（誤差 1px）、`user-select` が `none` でない。段落に `title` 属性がない。
    - `bubblePlacement`: 段落を画面の中央に置くと吹き出しは段落の下、画面の下端に置く（下に入らない）と段落の上。どちらも「下に入れば下、入らず上に入れば上」の期待どおり。
    - `bubbleColors`: 吹き出しの中の `div` の計算済みの `background-color` / `border-top-color` / `color` が `rgb(255, 246, 204)` / `rgb(184, 146, 26)` / `rgb(31, 31, 31)`（`#fff6cc`・`#b8921a`・`#1f1f1f`。元のページは固定の薄い黄）。観測値は `bubble.colors`。
    - `bubbleStaysOnHover`: マウスを吹き出しの中央へ動かして 1 秒後も残る。`bubbleHidesOnLeave`: 段落と吹き出しの外（左の余白）へ動かして 1 秒後に消える。
  - `bubbleOnByDefault`（`--server` で `--profile` なしのとき）: 新しいプロファイルの設定画面で吹き出しのチェックが入っていて、そのまま保存すると `bubble: true`。
  - 吹き出しオフ（`--no-bubble`。証拠は `<evidenceDir>/no-bubble` など別のディレクトリに。上の `bubble*` の代わりに見る）:
    - `bubbleOffSaved`: チェックを外して保存すると `bubble: false`。設定画面を開き直してもチェックが外れていて、そのまま保存しても `false`（`optionsReopened`）。
    - `noBubbleOnHover`: 同じ段落にマウスを乗せて 1 秒後、段落が訳されたままマウスの下にあり（`:hover`）、吹き出しの host が 0。
  - `offRestoresDom` / `offBadgeCleared`: オフ後、対象の全段落と `pre` の `textContent` と `outerHTML` が翻訳前と一致し（拡張は段落の `title` 属性に触れない）、吹き出しを含む拡張の目印（`data-browser-translator`）が 0、バッジが空。
- **証拠**: `translate.json`、`translate-options.png`（`--server` のとき）、`translate-0-before.png`、`translate-1-top.png`、`translate-2-{cuga,knowledge,guardrails}.png`、`translate-4-bubble.png`（段落の下の吹き出し）、`translate-5-bubble-above.png`（段落の上の吹き出し）、`translate-3-off.png`。`--no-bubble` では `translate-options-reopened.png`（開き直した設定画面）が加わり、`translate-4-bubble.png` は吹き出しのないホバー、`translate-5-*` はない。
- **注意**: 訳文はモデルの出力なので、run ごとに文言は変わる。中に段落を持つ `li`（目次など）の直下の文字は訳さない（content.ts の shortcut）。吹き出しの見た目（薄い黄 `#fff6cc`・枠 `#b8921a`・文字 `#1f1f1f`・影）は `translate-4-bubble.png` / `translate-5-bubble-above.png` で目で確かめる。白いページと暗いページで本文と区別できるかは下の「吹き出しの色（白いページ・暗いページ）」で見る。吹き出しの文字の選択とコピーそのものは CDP では見ない（手動の節）。対訳表示では吹き出しを出さない。

## 吹き出しの色（白いページ・暗いページ）

- **到達方法**: 設定画面で「ローカル LLM」と表示方法「置き換え」を保存し、https://react.dev/learn を `prefers-color-scheme: light`（白い背景）と `dark`（暗い背景）で開いてボタンを押し、訳した段落にマウスを乗せる。
- **前提**: 「置き換え翻訳」と同じ。外部サイト react.dev にアクセスできること。
- **操作**: `node scripts/verify-bubble-colors.ts <evidenceDir> --server=http://127.0.0.1:18080`。配色は CDP の `Emulation.setEmulatedMedia`（`features: [{ name: "prefers-color-scheme", value }]`）で切り替え、各配色でページを開き直す。マウスは `Input.dispatchMouseEvent` の `mouseMoved` で、`article` の 2 行以上の最初の訳した段落に乗せて 0.9 秒後に撮る。
- **期待と観測**（`bubble-colors.json`）:
  - `optionsSaved`: URL と `display: "replace"` が入った。
  - `lightBubbleColors` / `darkBubbleColors`: 吹き出しが 1 つ出て、色が `bubbleColors` と同じ固定の値（ページの明暗で変わらない）。`light.bodyBackground` / `dark.bodyBackground` に body の背景色を残す（react.dev では白 `rgb(255, 255, 255)` と暗い `rgb(35, 39, 47)` の見込み）。
  - 目視: `bubble-colors-light.png`・`bubble-colors-dark.png` で、吹き出しが本文（背景と下の段落）と区別できる。
- **証拠**: `bubble-colors.json`、`bubble-colors-options.png`、`bubble-colors-light.png`、`bubble-colors-dark.png`。
- **注意**: 区別できるかの判断は目視（checks は色の値だけ）。react.dev の配色が変われば `bodyBackground` も変わる。

## 対訳表示（基準ページ）

- **到達方法**: 設定画面で「ローカル LLM」と「表示方法」の「対訳」を選んで保存し、基準ページでボタンを押す。もう一度押すとオフ。
- **前提**: 「置き換え翻訳」と同じ。
- **操作**: `node scripts/verify-translate.ts bilingual <evidenceDir> --server=http://127.0.0.1:18080`。
- **期待と観測**（`bilingual.json` の `checks`）:
  - `optionsSaved`: `chrome.storage.local` に URL と `display: "bilingual"`。
  - `badgeOn`・`articleJapanese`・`preUnchanged`・`noLeftoverTags`: 置き換え翻訳と同じ（訳文は差し込んだ要素の中）。
  - `knowledgeEngine` / `guardrails` / `cugaLink`: 差し込んだ訳文に `code`・`strong`・リンクが保たれる。
  - `bilingualBelow`: 置き換えた段落が 0、訳文はすべて段落の最後の子で `display:block`（原文の下）。3 つの段落では訳文の上端が段落の上端より下。
  - `bilingualOriginalKept`: 差し込んだ要素を除くと、全段落と `pre` の `outerHTML` が翻訳前と一致する（原文の DOM に手を入れない）。
  - `offRestoresDom` / `offBadgeCleared`: オフで差し込みが消え、DOM が翻訳前と一致し、目印 0、バッジが空。
- **証拠**: `bilingual.json`、`bilingual-options.png`、`bilingual-0-before.png`、`bilingual-1-top.png`、`bilingual-2-{cuga,knowledge,guardrails}.png`、`bilingual-3-off.png`。

## React のページ・あとから追加された段落・SPA・リロード

- **到達方法**: 設定画面で「ローカル LLM」と表示方法を選んで保存し、https://react.dev/learn でボタンを押す。ページ内のリンク（左のメニューや本文の `/learn/describing-the-ui`）を押して移動する。リロードする。
- **前提**: 「置き換え翻訳」と同じ。外部サイト react.dev にアクセスできること。
- **操作**: `node scripts/verify-react.ts replace <evidenceDir> --server=http://127.0.0.1:18080` と `node scripts/verify-react.ts bilingual <evidenceDir> --server=http://127.0.0.1:18080`。送信は service worker のセッションの Network で数える。リンクは CDP の `Input.dispatchMouseEvent` で押す。
- **期待と観測**（`react-<display>.json` の `checks`）:
  - `optionsSaved`・`badgeOn`: 設定が入り、オンでバッジ `ON`。
  - `translated`: `article` の段落（content.ts と同じ規則）がすべて訳されたか ⚠。`codeWithLtTranslated`: `code` の中に `<` を含む段落（例 `<MyButton />`）が 1 つ以上あり、すべて ⚠ ではなく訳された（`translated.codeWithLt`）。`noNestedInserted`: 差し込み要素の中に差し込み要素がない。`bilingualBelow`（対訳のとき）: 置き換えた段落 0、訳文はすべて段落の最後の `display:block` の子。
  - `stillTranslatedAfterIdle`: 5 秒待ち、最後までスクロールし、リンクにマウスを乗せ、さらに 5 秒待った後も訳されたまま。
  - `addedTranslated` / `addedNoLoop`: ページ側で `article` に足した英語の段落が日本語になり、そのための送信が 1〜2 回（訳し直しを含む）で止まる。
  - `redrawnTranslated` / `redrawnNoLoop`: ページがその段落を自分の子の複製で描き直す（差し込み要素は落ちる）と、日本語の表示が戻る。対訳では消えた訳文を訳し直す送信が 1〜2 回で止まり、置き換えでは本文が訳文のままなので送信 0。
  - `spaSameDocument`: リンクを押すと `location.pathname` が変わり、document の移動（`Page.frameNavigated`）がなく、`window` に置いた目印が残る。
  - `spaBadgeOn`: 移動の直後と訳し終わった後もバッジ `ON`。`spaTranslated`: 新しいページの `article` の段落がすべて訳されたか ⚠ で、送信がある。
  - `quietNoRequests`: その後 8 秒、送信が 0（訳文や差し込み要素を訳し直さない）。
  - `offNoMarkers` / `offBadgeCleared`: オフで目印 0、バッジが空。
  - `reloadEndsMode`: オンにした後リロードすると、目印 0、`window` の目印が消え（新しい document）、バッジが空。
  - `backEndsMode`: オンにして目印が付いた後、同じタブで通常の移動（`/blog` へ `Page.navigate`）をして履歴で戻る（`Page.navigateToHistoryEntry`）と、目印 0、バッジが空で、ボタンを押すとバッジ `ON`（オンになる）。`back.restoredFromCache`（`window` の目印が残った＝ bfcache から戻った）と `back.bfcacheNotUsed`（`Page.backForwardCacheNotUsed` の理由）を記録する。
  - `allRequestsToServer`: 送信は設定の URL か、設定画面を開いたときの既定 URL の `/v1/models` だけ。
- **記録値**（checks ではない。`run.md` に書く）: `translated.failedParagraphs` / `spa.failedParagraphs`（⚠ の段落と目印の `title`）と `retried`（訳し直した段落の送った入力と、最初と訳し直しの応答。⚠ の原因がモデルの出力か送り方の誤りかを見分ける）、`idleRequests`（待つ・スクロール・ホバーの間の翻訳の送信数。ページが訳文を原文に戻すと content.ts が目印を外して訳し直すため、戻しはここに出る）と `shownBeforeIdle` / `shownAfterIdle`（置き換えた段落と差し込んだ訳文の数。戻しが残れば減る）、`pageErrors` / `errorsAfterTranslation`（ページの例外と `console.error`。ハイドレーションエラーなど）、`translated.horizontalOverflow` / `scrollHeight`（崩れの目安）、`spaRequests`、`navigations`。崩れの有無はスクリーンショットを目で確かめる。崩れや戻しがあった場合は、対訳で読めるかを `react-bilingual-*` で確かめる。
- **証拠**: `react-<display>.json`、`react-<display>-options.png`、`react-<display>-{0-before,1-translated,2-after-idle,3-added,4-spa,5-off,6-reload,7-back}.png`。
- **注意**: react.dev の内容が変わると候補の段落数やリンクが変わる。リンクが無くなったら `--link=<path>` で別のページ内リンクを渡す。バッジは Chrome がタブごとに持ち、document の移動（リロード・通常の移動・bfcache からの戻り）で消える。SPA の移動では消えない。

## 接続エラー

- **到達方法**: 設定画面で「ローカル LLM」を選び、設定の URL に何も listen していない状態で、基準ページでボタンを押す。
- **前提**: 自分の llama-server を PID で止め、`lsof -iTCP:18080 -sTCP:LISTEN` が空。
- **操作**: `node scripts/verify-translate.ts unreachable <evidenceDir> --server=http://127.0.0.1:18080`。
- **期待と観測**（`unreachable.json`）: `optionsSaved`、`noticeShown`（ページ右上に「llama-server に接続できません」と設定の URL を含む通知）、`badgeError`（バッジが `ERR`）。`options.modelsStatus` は設定画面での一覧の取得失敗の表示（「モデルの一覧を取得できません（…）」）。
- **証拠**: `unreachable.json`、`unreachable-options.png`（一覧の取得失敗の表示）、`unreachable-0-before.png`、`unreachable-1-on.png`。

## 設定画面・URL・モデル・直列・用語集

- **到達方法**: `chrome-extension://<id>/options.html`（`chrome://extensions` の「拡張機能のオプション」と同じページ。製品では `chrome://extensions` の上のダイアログで開くが、helper はこのページをタブで直接開く）を開き、「ローカル LLM」を選び、URL を入れて「モデルの一覧を取り直す」、モデルを選び、送り方を選び、用語集を書いて「保存」。その後、基準ページでボタンを押す。
- **前提**: 自分のポート（例 127.0.0.1:18080）で llama-server（router モード、`/v1/models` に 2 つ以上）が使用可能。
- **操作**: `node scripts/verify-settings.ts <evidenceDir> http://127.0.0.1:18080`。送信内容は service worker のセッションの `Network.requestWillBeSent` / `loadingFinished`（URL・時刻・本文）と `Network.getResponseBody`（訳文）で観測する。製品コードに観測用の分岐はない。
- **期待と観測**（`settings.json` の `checks`。`phase1`〜`phase3` に送信数・送信先・モデル・同時送信数・context／履歴の有無）:
  - `optionsListModels`: 設定画面の select に `/v1/models` の全モデルが並ぶ（加えて「先頭のモデルを使う」）。
  - `optionsSaved`: 「保存しました」と表示され、`chrome.storage.local` に URL（入力の末尾 `/` を除いたもの）・選んだモデル・並列・用語集 2 語が入る。
  - `urlUsed`: (1) の翻訳の送信がすべて設定の URL。
  - `modelUsed`: (1) の `/v1/completions` の `model` がすべて選んだ 2 番目のモデル。`serialFirstModel`: 「先頭のモデルを使う」に戻すと `/v1/models` の先頭。
  - `parallelTranslated` / `parallelAgain`: 並列は同時送信が 2 以上、context に `Previous/Next paragraph` があり、履歴がない。直列から戻しても同じ。
  - `serialOneAtATime`: 直列は送信の重なりがない（同時 1）。`serialNoNeighbours`: context に前後の段落がない（ページの説明だけ）。
  - `serialHistory`: 最初の段落は履歴なし、2 件目以降は、それより前の送信のうち採用された（応答が切れておらず、`src/text.ts` の `restoreTags` で送ったタグに対して復元できる）最新の送信の入力と、モデルが返した訳文（タグ付きのまま）の 1 組だけが `input`/`output` として入る。採用されなかった応答（訳し直しの対象や ⚠ になった応答）は履歴に一度も現れない（`phase2.historyFromPrevious` が一致した数、`phase2.rejected` が採用されなかった送信の数）。
  - `glossaryOnlyWhereMatched`: `harness` を語として含む段落のプロンプトだけに `glossary`（`harness`）があり、`pi` はどのプロンプトにも入らない（基準ページに単語の pi はない）。
  - `piNotInApi`: `API` を含む段落（「…speech APIs…」）のプロンプトに `pi` の glossary がない。
  - `glossaryApplied`: `harness` を含む段落の訳文がすべて訳語「実行基盤」を含む（`phase1.harnessTranslations`）。
  - `allRequestsToServerOrDefaultModels`: run 中の送信はすべて設定の URL か、設定画面を最初に開いたときの既定 URL の `/v1/models`（何もいないので失敗）だけ（`allRequests`）。
- **証拠**: `settings.json`、`settings-options-{1,2,3}.png`（保存後の設定画面）、`settings-1-parallel-model-glossary.png`、`settings-2-serial.png`、`settings-3-parallel-again.png`。
- **注意**: 訳文はモデルの出力なので、`glossaryApplied` は run によって変わりうる（2B で確認。0.8B では glossary を送っても従わない段落があった）。`pi` が `api` に当たらないことの網羅は `test/glossary.test.ts`。直列の訳語統一が並列より良いかは対象外。

## リーダー表示

- **到達方法**: ツールバーの拡張のボタンかページを右クリックして「リーダー表示」、またはショートカット `Alt+Shift+R`（Mac は Option+Shift+R）。同じ操作でもう一度押すと閉じる。✕・Esc でも閉じる。
- **前提**: 外部サイト（基準ページ、https://react.dev/learn 、https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/table ）にアクセスできること。llama-server は不要（翻訳モードはオフのまま。リーダーの中の翻訳は「リーダーの中の翻訳・吹き出し」）。
- **操作**: `timeout 400 node scripts/verify-reader.ts <evidenceDir>`。各ページの最初の開閉は CDP のキー入力でショートカットを押し、以降は service worker の `toggleReaderTab(tabId)` を呼ぶ。バー・リンクは `Input.dispatchMouseEvent`、Esc は `Input.dispatchKeyEvent`。
- **期待と観測**（`reader.json` の `checks` と `observed`）:
  - `commandAssigned`: `chrome.commands.getAll()` に `toggle-reader` があり、ショートカットが割り当てられている（Mac では `⌥⇧R`）。
  - `shortcutOpens` / `reactRendered`: ショートカットで `<html>` 直下の目印付きの `position:fixed` の要素（open な Shadow DOM）が 1 つでき、見出し・段落・`pre` が描かれる。
  - `firstOpenBlack` / `defaultLook`: 保存値なし（一時プロファイル）で初めて開くと背景 `rgb(30, 30, 30)`・文字 `rgb(212, 212, 212)`、ゴシック・18px・40em（720px）。`translateButtonOff`: 翻訳オフで開くと、バーの翻訳ボタンは押せて（disabled でない）`data-state="off"`・`aria-pressed="false"`。
  - `reactPreSame`: react.dev/learn のリーダーの `pre` の数が元のページと同じで、中に `p`・`div` がなく、各 `pre` の行数・各行の字下げと文字が元のページ（`.cm-line` ごと）と一致する。行の間が空いていないかは `reader-react-2-code.png` を目で確かめる。
  - `onlyReaderScrolls`: ホイールでリーダーの中がスクロールし、ページの `scrollY` は変わらない。
  - `barTheme` / `barFont` / `barSize` / `barWidth`: セピア・白の背景色と文字色、明朝（`pre` は等幅のまま）、文字 20px、行幅 45em（900px）が計算済みスタイルに出る。`lookStored`: `chrome.storage.local` の `reader` に入る。`reopenSameLook`: ✕ で閉じて開き直すと同じ値。`observed.fonts`: ゴシック・明朝それぞれの `CSS.getPlatformFontsForNode`（実際のフォント名）。
  - `closeButtonCloses` / `closeKeepsScroll` / `toggleCloses`: ✕ でも、同じ切り替えでも閉じ、ページの `scrollY` は開く前と同じ。
  - `escCloses` / `escNotPassed` / `escKeyupNotPassed` / `escKeepsScroll`: リーダーの文字を選んだ状態で Esc を押すと閉じ、helper がページに置いた `keydown` の目印（document の capture・bubble、window）も `keyup` の目印（document の capture、window の bubble）も Esc を受け取っていない。`observed.escapeAfterClose` に、閉じた後の Esc は `keydown`・`keyup` ともページに届くことを残す。ページが拡張より先に window の capture に置いた listener には届く（README の制限）。
  - `shiftTabEscKeepsScroll` / `shiftTabCloseButtonKeepsScroll`: ページを `scrollY` 400 にして開き、CDP のキー入力で Shift+Tab を 3 回送ってフォーカスを背後のページの要素へ移す（`observed.shiftTab.*.whileOpen` にそのときのページの `scrollY` とフォーカス先）。Esc・✕ で閉じると、ページの `scrollY` が開く前と同じ。
  - `hashLinkClosesAndMoves` / `linkClosesAndMoves`: リーダーの `#…` のリンクと別ページのリンクを押すと、リーダーが閉じて元のページ（同じタブ）がそこへ移る。
  - `bfcacheCloses`: リーダーを開いたまま移動して履歴で戻ると（bfcache。`observed.bfcache.restoredFromCache`）、リーダーは閉じている。
  - `hfRendered` / `mdnRendered`（と `*Closed`）: 基準ページと MDN の `table` のページでも開いて描かれ（MDN は表あり）、閉じると 0。`observed.{react,hf,mdn}` に元のページの本文の範囲とリーダーの見出し・見出しのアンカー・表・画像・`pre` の数（記録値）。
  - `emptyNotOpened` / `emptyNoticeGoes`: 本文のないページ（既定は Google のロゴ画像の URL。`--empty=` で変えられる）では開かず、右上に「このページはリーダー表示にできません」の通知が出て、数秒後に目印 0。
- **証拠**: `reader.json`、`reader-react-{1-open,2-code,3-white-mincho,4-link}.png`、`reader-hf-{1-open,2-code}.png`、`reader-mdn-{1-open,2-table}.png`、`reader-empty-notice.png`。
- **注意**: 右クリックメニューを CDP から押す手段はない（手動の節）。ショートカットは CDP のキー入力で発火するが、物理キーではない。Readability の抽出結果はページの変更で変わる。リーダーの中の翻訳・吹き出しは次の節。

## リーダーの中の翻訳・吹き出し

- **到達方法**: 設定画面で「ローカル LLM」と表示方法を選んで保存し、基準ページか https://react.dev/learn で、ツールバーのボタンで翻訳モードをオンにしてからリーダーを開く（またはリーダーを開いてからバーの「翻訳」かツールバーのボタンでオン）。閉じる・バーの「翻訳」・ツールバーのボタンでオフ。置き換えた段落にマウスを乗せると原文の吹き出し。
- **前提**: 「置き換え翻訳」と同じ（自分のポートの llama-server）。`unreachable` は「接続エラー」と同じく自分の llama-server を止めた後。
- **操作**: `timeout 900 node scripts/verify-reader-translate.ts <replace|bilingual> <evidenceDir> --server=http://127.0.0.1:18080 [pageUrl]`、`timeout 300 node scripts/verify-reader-translate.ts unreachable <evidenceDir> --server=http://127.0.0.1:18080`。最初の開きはショートカットのキー入力、以降は `toggleReaderTab(tabId)`。ツールバーのボタンは `Extensions.triggerAction`、バーと吹き出しは `Input.dispatchMouseEvent`。送信は service worker のセッションの Network（`recordWorkerRequests`）で数え、`/v1/completions` のプロンプトの最後の `input` を文字にして（タグを除く）段落の原文と照合する。
- **期待と観測**（`reader-translate-<mode>.json` の `checks` と `observed`）:
  - `optionsSaved`: URL と表示方法が入った。
  - `offOpens` / `offOpenOriginal`: 翻訳オフで開くと（helper が控えたのはこの 1 回目の開き）、リーダーの `article` に目印 0、バー `data-state="off"`・`aria-pressed="false"`・押せる、送信 0、バッジ空。helper は `<html>` の子の変化を見て、リーダーの host が付くたびに（翻訳の応答が届く前に）その `article` の `innerHTML`・`textContent`・段落の原文と `code`・`strong`・リンクを控える（以下の「原文」。開くたびにページの写しなので、ページが自分で変わる react.dev では開くごとに控え直す）。
  - `badgeOn`: ページでオン（`triggerAction`）にしてバッジ `ON`。ページの段落が 3 つ訳されたところでリーダーを開く。
  - `readerTranslated`: 翻訳オンで開いたリーダーの段落数が原文と同じで、訳されたか ⚠ が 9 割以上、訳した段落はすべて日本語。置き換えでは差し込み 0、対訳では置き換え 0。`observed.whileOpen.reader.failed` が ⚠ の数。
  - `readerInlineKept`: 訳した段落の `code`（文字も）・`strong` の数・リンクの `href` が原文の段落と同じ（順序は問わない。訳文では語順が変わる）（`inlineChecked` はそれらを持つ段落の数、`inlineLost` に違った段落）。
  - `readerBarOn`: バー `data-state="on"`・`aria-pressed="true"`。
  - `noPageRequestsWhileOpen`: リーダーの host が付いた時刻（ページの `Date.now()`）以降の送信（送信の `wallTime` で分ける）が 1 つ以上あり、その原文がすべてリーダーの段落の原文のどれか（`observed.whileOpen.notReaderSources` が空）、開いた直後に helper がページの body に足した一意な英文の段落（`ADDED_TEXT`）は送られず訳されず、ページの訳済みの段落数が開いた直後（`pageTranslatedAtOpen`。開く前に送った応答が開く処理と同時に届くことがある）から閉じるまで変わらない。
  - `readerCopiesOriginal`: 翻訳オン（ページで訳済みの段落あり）で 2 回目に開いたとき、控えた段落の原文の一覧に日本語（ひらがな・カタカナ・漢字）がなく、基準ページでは翻訳オフで開いたとき（`observed.offOpen`）の一覧と完全に同じ（react.dev はページが自分で変わるので一覧の比較はしない）。開いている間の送信の原文にも日本語がない。
  - `noDuplicateSendsInReader`: 開いている間の送信のうち、retry（`temperature` 0.3、`src/background.ts`）を除いた最初の送信（`temperature` 0）の原文が 1 つ以上で、重複がない。
  - リーダーの中の吹き出し（`replace` のとき。`observed.bubbles`）: 画面の 1 画面分より下にある、訳した 2 行以上の `p` に乗せる。
    - `readerBubbleShowsOriginal`: 0.2 秒では出ず、0.7 秒後に 1 つ出る。`<html>` 直下でリーダーの host より後の目印付きの open な shadow host（z-index 2147483647）で、中身が原文、`font-size` と幅・左端が段落と同じ、`user-select` が `none` でない、`font-family` がリーダーの `article` と同じ、段落に `title` がない。
    - `readerBubblePlacement`: 段落を中央に置くと `bubbleSide` の期待どおり、下端に置くと上。
    - `readerBubbleStaysOnHover` / `readerBubbleHidesOnLeave`: 吹き出しへ動かして 1 秒後も残り、左の余白へ動かして 1 秒後に消える。
    - `readerBubbleBlack` / `readerBubbleSepia` / `readerBubbleWhite`: バーで背景を変えた後に出した吹き出しの中の `div` の `background-color` / `border-top-color` / `color` が、黒 `rgb(45, 45, 45)` / `rgb(90, 90, 90)` / `rgb(230, 230, 230)`、セピア `rgb(255, 246, 204)` / `rgb(184, 146, 26)` / `rgb(62, 47, 34)`、白 `rgb(255, 246, 204)` / `rgb(184, 146, 26)` / `rgb(31, 31, 31)`。
    - `readerBubbleGothic` / `readerBubbleMincho`: `font-family` がリーダーの `article` と同じで、ゴシック（`"Hiragino Sans"…`）・明朝（`"Hiragino Mincho ProN"…`）。
  - `closeRemovesReader`: 閉じるとリーダーの host と吹き出しが 0。
  - `pageResumes`: 閉じた後に送信があり、ページの訳済みの段落が増え、開いた直後に訳済みだった段落の原文（訳されていない段落にない文字）を送らない（`observed.afterClose.resentTranslatedBeforeOpen` が空）。`addedTranslatedAfterClose`: 足した段落が閉じた後に送られ、訳されたか ⚠。
  - 元のページの吹き出し（`replace` のとき。閉じた後のページで）:
    - `pageBubbleInsideShadowDom`（`observed.pageBubbleInShadow`）: 画面内の置き換えた段落の先頭に、helper が open な shadow root を持つ空の `span`（中身は shadow の中の `b` だけ。段落の light DOM の文字は変えないので訳し直されない）を足し、その `b` にマウスを乗せると 0.9 秒後に吹き出しが 1 つ出て中身がその段落の原文、段落は置き換えたまま。
    - `noPageBubbleOverReader`（`observed.pageBubbleOverReader`）: 別の置き換えた段落にマウスを乗せ、0.5 秒以内（`openedAfterMs`。乗せてからリーダーの host が付くまで）にショートカットで開き、マウスを動かさずに 1 秒待つと、吹き出しの host が 0。
  - 吹き出しオフ（`replace` に `--no-bubble`。証拠は別のディレクトリに。`readerBubble*` と `pageBubbleInsideShadowDom` の代わりに見る）:
    - `bubbleOffSaved`: チェックを外して保存すると `bubble: false`。
    - `noReaderBubbleOnHover`: リーダーの中の訳した段落にマウスを乗せて 1 秒後、段落が訳されたままマウスの下にあり（`:hover`）、吹き出しの host が 0。
    - `noPageBubbleAfterClose`: リーダーを閉じた後のページで、`pageBubbleInsideShadowDom` と同じ操作をしても吹き出しの host が 0。
  - `barOffOriginal`: 開き直して訳した後、バーの「翻訳」を押すと、`article` の `innerHTML`・`textContent` が原文と同じ、目印・吹き出し 0、バー `off`、バッジ空。
  - `toolbarOnTranslatesReader`: ツールバーのボタンでオンにすると、バッジ `ON`、バー `on`、リーダーの中が訳される。
  - `offClosedClean`: オフにして閉じると、リーダーの `article` が原文、目印・吹き出し 0、ページの全段落の `outerHTML`（`class` 属性を除く。react.dev は「On this page」の強調をスクロールで動かす）が翻訳前と同じ（helper が足した段落は除く。`pre` はページ自身が置き換える react.dev があるので比べない。`pre` を訳さないことは「置き換え翻訳」の `preUnchanged`）、ページの目印 0、バッジ空。
  - `unreachable`: `noticeAboveReader`（リーダーを開いた状態でオンにすると、設定の URL を含む「接続できません」の通知が `<html>` 直下に出て、通知の中心で `document.elementFromPoint` が通知を返す）、`badgeError`（`ERR`）、`barError`（バー `data-state="error"`・`aria-pressed="true"`）、`offClosedClean`。
  - `allRequestsToServer`: 送信は設定の URL か、設定画面を開いたときの既定 URL の `/v1/models` だけ。
- **証拠**: `reader-translate-<mode>.json`、`reader-translate-<mode>-{options,0-before,1-off-open}.png`、`replace`/`bilingual` は `-2-reader-translated.png`・`-5-closed-page.png`・`-6-bar-off.png`・`-7-toolbar-on.png`、`replace` は `-3-bubble-{black,sepia,white,white-mincho}.png`・`-4-bubble-above.png`・`-5b-page-bubble-shadow.png`・`-5c-hover-then-open.png`（`--no-bubble` では `-3-bubble-black.png` と `-5b-*` が吹き出しのないホバーで、ほかの `-3-*`・`-4-*` はない）、`unreachable` は `-2-error.png`。
- **注意**: 送信の照合は文字の一致なので、同じ文字の段落がページとリーダーの両方にあると区別できない（開いている間の送信がページ向けでないことは、足した段落が送られないことと訳済みの数が変わらないことでも見る）。開く前に送った応答は捨てられ、閉じた後に送り直される。吹き出しの文字の選択とコピーは手動の節。対訳では吹き出しを出さない。

## 表・定義リスト・図のキャプション

- **到達方法**: 設定画面で「ローカル LLM」と「表示方法」（置き換え・対訳）を選んで保存し、表・定義リスト・図のキャプションのあるページでボタンを押す。もう一度押すとオフ。
- **前提**: 外部サイト（https://github.com/earendil-works/pi/tree/main/packages/durable 、https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Equality_comparisons_and_sameness 、https://en.wikipedia.org/wiki/HTTP 、gist https://gist.github.com/mbostock/1353700 、GitHub の古い diff 表示 https://github.com/d3/d3-array/pull/250/files ）にアクセスできること。自分のポートの llama-server が使用可能なこと。
- **操作**: `node scripts/verify-tables.ts replace <evidenceDir> --server=http://127.0.0.1:18080` と `bilingual`。5 ページを 1 つの Chrome で順に開き、`triggerAction` でオンにして、ページの終わりまでスクロールし送信が 8 秒止まるまで待ち、オフにする。1 回 5〜8 分（0.8B）。
- **期待と観測**（各セルの `codeRow` は、ページの中で計算済みスタイルから求めた「表で並べたコードの行か」（`td`・`th` だけ。`code` と拡張の差し込みの外にある英字のテキストがすべて `white-space-collapse` が `preserve` か `break-spaces` の要素の中）。`tables-<display>.json` の `checks`。名前は `<ページ>.<check>`。外部ページの内容が変わって対象のセルがないときは `null`（対象なし）で、`notApplicable` に並ぶ。`null` は成功に数えない）:
  - `optionsSaved`: `chrome.storage.local` に URL と表示方法。各ページの `badgeOn`・`cellCountUnchanged`。
  - `durable.notesJapanese`（置き換え）: README の表の `Notes`・`Shows` の列の英文のセルが、目印 `translated` 付きの日本語になり ⚠ がない。
  - `durable.fileLinkCellsNotSent`: `Example` の列のファイル名のリンクだけのセル（`13-chat`〜`47-fit-images`）が送信の原文になく、文字・目印・差し込みとも翻訳前のまま。
  - `mdn.codeOnlyCellsNotSent`: 文字がすべて `code` の中のセル（`null`・`✅ true` など）が送られず、翻訳前のまま。
  - `wikipedia.upperWordsNotSent`: 大文字だけの1語の `dt`・`th`（`DELETE`・`CONNECT` など。両方がないときは `null`）が送られず、翻訳前のまま。
  - `durable` / `mdn` / `wikipedia` の `checkedCellsNotCodeRows`: 上の check が見た `td`・`th` が `codeRow` でない。
  - `wikipedia.dtTranslated`: 文の `dt`（中にブロックがなく、空白と小文字の英字を含むもの）が訳される。
  - `gist.codeRowCellsNotSent` / `diff.codeRowCellsNotSent`（置き換え）: `codeRow` のセル（コードの行）が1つも送られず、翻訳前のまま。各ページの `codeRowCells` に当たったセルの数と送った数。
  - `wikipedia.requestMethodsTranslated` / `yesNoTranslated`（置き換え）: リンクの見出し `Request methods` と `Yes`/`No` のセルが日本語になる。`timBernersLeeTranslated` / `figcaptionsTranslated` / `ddTranslated`: `figcaption`（`Tim Berners-Lee` を含む）と `dd` が訳される（対訳では差し込んだ `lang="ja"` の要素に日本語）。
  - `bilingualTableCellsUntouched`（対訳、各ページ）: `td`・`th` に訳文・⚠・目印がない。
  - `offRestoresCells` / `offBadgeCleared`: オフで全セルの `outerHTML` が翻訳前と一致し、ページの目印 0、バッジが空。
- **証拠**: `tables-<display>.json`（各ページの `cells` に前後の文字・目印・差し込み・⚠・送ったか、`sent` に送信の原文と応答）、`tables-<display>-options.png`、`tables-<display>-<page>-table<n>.png`（check が見た表の範囲を切り出したもの。高さは 4000px まで）。スクリーンショットで、置き換えでは説明の列が日本語でファイル名が英語のまま、対訳では表に訳文がないことを目で確かめる。
- **注意**: 外部ページなので、セルの内容・数は変わりうる。訳文の文言・品質は見ない。送ったかどうかは、送信の原文と、セルから `src/text.ts` の `toTagged`（タグ付き）・`toPlain`（文字だけ）で作った形の一致で見る。セルの中の `<p>` は（セルではなく）段落として訳されるので、そのセルは `hasBlock` で、セルの check からは外す。gist と古い diff は置き換えで確かめる（対訳ではもともと `td`・`th` を訳さない）。

## Draft.js の記事・入力欄

- **到達方法**: 設定画面で「ローカル LLM」と「表示方法」（置き換え・対訳）を選んで保存し、Draft.js で書かれた記事のページでボタンを押す。もう一度押すとオフ。
- **前提**: `test/fixtures/draftjs-article.html`（ログインした X の記事の DOM の形を写したもの。読み取り専用の Draft.js（`div[data-testid="longformRichTextComponent"][contenteditable="false"]`）の中に、外側が `div`・`h2`・`li` の `data-block` とその中の `.public-DraftStyleDefault-block`、リンクを包む `div.css-g5y9jx > a` の段落 2 つ、画像だけの `section`。その下にポストの入力欄の Draft.js（`contenteditable="true"`）と、`contenteditable="true"` の `div` の中の `<p>`）。helper が Node の `http` で 127.0.0.1 の空いたポートから配り、終了時に閉じる。自分のポートの llama-server が使用可能なこと。
- **操作**: `node scripts/verify-draftjs.ts replace <evidenceDir> --server=http://127.0.0.1:18080` と `bilingual`。fixture を開き、`triggerAction` でオンにして送信が 8 秒止まるまで待ち、オフにする。1 回 30 秒ほど（0.8B）。
- **期待と観測**（`draftjs-<display>.json` の `checks`。送ったかどうかは、送信の原文と `src/text.ts` の `toTagged`（タグ付き）・`toPlain`（文字だけ）で作った形の一致で見る）:
  - `optionsSaved`・`badgeOn`・`blockCountUnchanged`・`articleHasDivH2LiBlocks`（記事に外側が `div`・`h2`・`li` のブロックがある）。
  - `articleBlocksSentOnce`: 英字を含む記事のブロックがそれぞれ 1 回だけ（タグ付きの最初の送信が 1 回）送られる。`onlyArticleBlocksSent`: 送信はすべて記事のブロックのもの。`outerElementsNotSent`: 外側の `div[data-block]`・`h2`・`li`・`section` そのものは送られない。`imageSectionKept`: 画像だけの `section` が変わらない。
  - `articleBlocksTranslated`・`noFailureMarks`: 置き換えでは目印 `translated` 付きの日本語、対訳では差し込んだ `lang="ja"` の要素に日本語。⚠ がない。
  - `linkBlocksPresent`・`linkBlocksTranslatedWithLinks`: リンクを包んだ段落が訳され、元の `a`（`href` が同じ。対訳では差し込みの中）が残るか、タグが合わずに文字だけで訳された。文字だけになった数は記録値 `linkBlocksTextOnly`。
  - `postBoxPresent`・`postBoxNotSent`・`postBoxUnchanged`・`editablePNotSent`・`editablePUnchanged`・`editablesUnchanged`: 入力欄の Draft.js のブロックと `contenteditable` の `<p>` は送られず、`outerHTML` が翻訳前のまま。
  - `bilingualInsertedInArticleOnly`（対訳）: 記事のブロックに訳文の差し込みが 1 つずつあり、入力欄にはない。
  - `offRestoresDom`・`offBadgeCleared`: オフで `body` の `outerHTML` が翻訳前と一致し（目印が残ればここで外れる）、バッジが空。
- **証拠**: `draftjs-<display>.json`（`blocks` に各ブロックの前後の文字・目印・差し込み・⚠・リンク・送った回数、`outers`、`linkBlocks`、`sent` に送信の原文と応答）、`draftjs-<display>-{options,1-before,2-translated,3-off}.png`。
- **注意**: fixture は静的な DOM で、X の React の描き直しへの耐性は見ない（次の手動の節）。訳文の文言・品質は見ない。

## ログインした X の記事（手動）

- **到達方法**: 利用者が自分の Chrome とアカウントで、`dist/` を読み込んでログインした X の記事（例: https://x.com/addyosmani/status/2117512471930167377 ）を開き、置き換えと対訳でそれぞれツールバーのボタンを押す。Agent は利用者の Chrome・アカウント・Cookie を使わない。
- **期待**: 本文・見出し・箇条書きが日本語になる。スクロールしても X の描き直しで元の英文に戻り続けない。オフで原文に戻る。ポストの入力欄に打った英文が書き換わらない。
- **証拠**: 確認した人・日時・結果（見えたこと・問題）を `run.md` に書く。

## ツールバーのボタンの実クリック（手動）

- **到達方法**: ヘッドありの Chrome（一時プロファイル）で `dist/` を読み込み、基準ページでツールバーの拡張のボタン（パズルのアイコンから固定してもよい）を押す。
- **期待**: バッジが `ON` になり本文が日本語になる。もう一度押すと原文に戻り、バッジが消える。
- **証拠**: 確認した人・日時・結果を `run.md` に書く。CDP の `Extensions.triggerAction` は同じ `chrome.action.onClicked` を発火するが、画面上のクリックそのものではない。

## リーダー表示の右クリックメニューとショートカット（手動）

- **到達方法**: ヘッドありの Chrome（一時プロファイル）で `dist/` を読み込み、基準ページを開く。
- **期待**: ツールバーの拡張のボタンを右クリックすると「リーダー表示」が出て、選ぶとリーダーが開く。もう一度選ぶと閉じる。ページの右クリックでも同じ。Option+Shift+R（Mac）でも開閉できる。
- **証拠**: 確認した人・日時・結果を `run.md` に書く。

## 原文の吹き出しからのコピー（手動）

- **到達方法**: ヘッドありの Chrome（一時プロファイル）で `dist/` を読み込み、基準ページを置き換え表示で訳して、訳した段落にマウスを乗せる。リーダーの中でも、翻訳オンでリーダーを開き、訳した段落にマウスを乗せる。
- **期待**: 吹き出しの文字をドラッグで選んで ⌘C でコピーでき、貼り付けると原文になる（元のページとリーダーの中の両方）。吹き出しの外までドラッグして選択しても吹き出しが消えないことも見る（ヘッドありの Chrome、人が 1 回）。
- **証拠**: 確認した人・日時・結果を `run.md` に書く。

## 内蔵エンジンの初回（手動）

- **到達方法**: ヘッドありの Chrome を新しいプロファイルで開き（[SKILL.md](../SKILL.md) の手順 2a の手動確認）、`dist/` を読み込んで基準ページを開く。
- **期待**: ツールバーのボタンを押すと設定画面が開き、バッジは空、ページに通知が出ない。「モデルを取得」を押すと ％ と MB が増え、1 分ほどで「取得済み（573MB）」になる。基準ページでボタンを押すと訳される。
- **証拠**: 確認した人・日時・結果を `run.md` に書く。

## 通信先（静的な確認）

- `src/manifest.json` の `host_permissions` が `http://localhost/*` と `http://127.0.0.1/*` だけ。
- `src/` の `fetch(` は `background.ts` の `/v1/models` と `/v1/completions`（設定の URL 経由）だけ。設定画面のモデル一覧も `chrome.runtime.sendMessage({ type: "models" })` で background が取る。`dist/options.js`・`dist/offscreen.js` には wllama の `fetch(`（モデルの取得と `wllama.wasm` の読み込み）がある。外部への通信先は固定のモデル URL（`src/settings.ts` の `BUILTIN_MODEL_URL`）だけで、実際の通信は「内蔵エンジン」の net log の checks で見る。
