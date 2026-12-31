# ブラウザ翻訳拡張（ローカル LLM）基本設計

最終更新: 2026-11-29（ブラウザ内の翻訳エンジン（wllama）を追加）

## 目的と期待する結果

Chromium 系ブラウザで英語の Web ページ（主に技術記事）を読むとき、Chrome や Safari の翻訳より正確で自然な日本語にする。

Chrome の翻訳で困っていたのは、文中の `code`、リンク、強調で文が崩れることだった。

> 原文: Parse a PDF, chunk it, embed it, and search it locally with `agent.knowledge.search()`.
> Chrome 翻訳: PDFを解析し、チャンク化し、埋め込み、ローカルで検索しますagent.knowledge.search()。

次の状態になれば目的を満たす。

- 文中の要素（`code`・リンク・強調）が、日本語として自然な位置に保たれる。
- `code` の中身や製品名は訳さない。
- 技術用語（LLM、pi など）を、別分野の意味に取り違えない。
- llama-server を起動しなくても、拡張だけで使い始められる。動作が重い、または精度が足りないと感じた利用者は、設定で llama-server に切り替えられる。

確認には、[An Indic Voice Agent with CUGA](https://huggingface.co/blog/ibm-research/an-indic-voice-agent-with-cuga) を基準ページとして使う。

## 範囲

**扱う**
- Chromium 系ブラウザの拡張機能（Manifest V3）
- PLaMo 3 Translate（GGUF）を使うローカル翻訳。翻訳エンジンは 2 つ。
  - 内蔵（既定）: ブラウザ内で wllama（llama.cpp の WebAssembly 版）を使い、0.8B を動かす
  - ローカル LLM: 利用者が起動した llama-server を使い、0.8B / 2B / 8B から選ぶ
- 英語から日本語への翻訳

**扱わない**
- クラウドの API（Claude、OpenAI、Gemini など）
- 汎用のローカル LLM（Qwen など、PFML3 以外の形式で訳すもの）
- ローカルファイルと PDF
- 拡張からの llama-server の起動・管理
- 内蔵エンジンでの 0.8B 以外のモデル、利用者が指定する GGUF
- 以前の設定からの移行（利用者がいないため）

## 全体構成

```
【内蔵（既定）】                          【ローカル LLM】
offscreen document（拡張の隠しページ）     llama-server（router モード、利用者が常駐させる）
  └ wllama + PLaMo 3 Translate 0.8B          └ PLaMo 3 Translate 0.8B / 2B / 8B（GGUF Q4_K_M）
    （GGUF Q4_K_M、OPFS に保存）
        ▲ PFML3 を createCompletion に渡す      ▲ PFML3 を /v1/completions に送る。
        │  （chrome.runtime のメッセージ）     │  モデルは /v1/models から選ぶ
        └───────────────┬───────────────────────┘
                        │
service worker（拡張の裏方）
  ・PFML3 のプロンプトを組み立て、設定の翻訳エンジンに送る（並列か直列か）
  ・設定（翻訳エンジン、計算に使う装置、URL、モデル、送り方、表示方法、原文の吹き出し、用語集）を管理する
  ・offscreen document を開き、最後の要求から 5 分たったら閉じる（5 分の時計は offscreen document が持ち、
    service worker に知らせる。service worker は 30 秒ほどで止まるため）
        ▲ メッセージでやり取り
        │
content script（タブごと）
  ・段落を抽出し、文中の要素を本物の HTML タグ（要素の名前のまま）にして送る
  ・訳文のタグを検証し、元の要素に戻してページに反映する
  ・翻訳モードの間、追加・変更された要素を監視する
```

## 主要な振る舞い

### 翻訳エンジン
- 設定の「翻訳エンジン」で、内蔵（既定）か、ローカル LLM（llama-server）かを選ぶ。プロンプト、タグの検証、表示は両方で共通にする。
- 内蔵のモデルは、公式の `pfnet/plamo-3-translate-0.8b-GGUF` の Q4_K_M に固定する。URL は `main` ではなくコミットを指定し、上流でファイルが差し替わっても挙動を変えない。
- モデルは、設定画面の「モデルを取得」ボタンで明示的に取得する（約 0.57GB、進捗を表示）。取得したモデルは OPFS（拡張ごとのブラウザ内の保存領域）に保存し、次回からは取得しない。黙ってダウンロードはしない。
- モデルがない状態で翻訳ボタンを押したら、エラーにせず設定画面を開き、取得を促す。
- wllama は offscreen document で動かす。service worker の中では Worker や DOM を使えず、寿命も短いため。
- 内蔵で最初に翻訳したときにモデルを読み込む（`n_ctx: 4096`、`n_threads`・`n_parallel` は wllama の既定）。最後の翻訳の要求（の完了）から 5 分、新しい要求がなければ offscreen document を閉じて、メモリ（0.6GB 強）を解放する（タブの翻訳モードは数えない）。閉じた後の要求は、開き直してモデルを読み込み直す（1 秒前後）。5 分の時計は offscreen document の側に置き、満了を service worker に知らせて、service worker が閉じる（service worker は 30 秒ほどで止まり、時計を持てない）。要求の処理中は閉じない。
- wllama は npm の 4.0.0 をパッチを当てずにそのまま使う。manifest の CSP（`content_security_policy.extension_pages`）を `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'` にする（`'wasm-unsafe-eval'` がないと `WebAssembly.compile` が拒否される）。COOP/COEP は入れない（なくてもマルチスレッドが有効）。
- 権限は `offscreen` と `unlimitedStorage`（保存領域が逼迫したときに、取得したモデルを消されないため。権限の警告は出ない）を足す。`host_permissions` は変えない（HF は拡張の Origin に CORS を返す）。
- 送り方（並列・直列）の設定は、内蔵でもそのまま使う。wllama は llama-server と同じく、複数の要求をまとめて計算できる（既定 `n_parallel: 4`）。
- 計算に使う装置は設定「計算に使う装置」で CPU（既定）か WebGPU を選ぶ。CPU なら `n_gpu_layers: 0` で読み込み、WebGPU なら wllama の既定で読み込む（WebGPU を使えないときは wllama が CPU で動かす）。装置の設定が変わったら、次の要求でモデルを読み込み直す（古いインスタンスは実行中の要求が終わってから閉じる）。

### 翻訳の開始と範囲
- ツールバーのボタンで、そのタブの翻訳モードを切り替える。オフにすると原文に戻す。
- 見えている段落を先に訳し、そのあと残りを上から順に訳す（`IntersectionObserver`）。
- 翻訳モードの間は、あとから追加・変更された段落も訳す（`MutationObserver`）。
  - 拡張が差し込んだ要素には目印を付け、監視の対象から外す。
  - SPA で URL が変わっても、同じタブにいる間は翻訳モードを続ける。

### 抽出とタグ
- 対象は `p`・`li`・見出し（`h1`〜`h6`）・表のセル（`td`・`th`）・定義リスト（`dt`・`dd`）・図のキャプション（`figcaption`）の文章の段落。`pre` やコードブロックは送らない。中に文字のあるブロックを含む要素は飛ばし、内側の段落を訳す。
  - Draft.js のブロック（`.public-DraftStyleDefault-block`。読み取り専用のエディタで表示した記事。ログインした X の記事など）も段落として訳す（置き換え・対訳とも）。Draft.js のブロックでは、中の `div`（X がリンクを包むものなど）を中のブロックとみなさない。外側の `h2`・`li` などは、中にブロックを含むので送らない（二重に送らない）。
  - 編集できる要素の中（`isContentEditable` が true。`contenteditable="true"` の中。Draft.js の入力欄、メールの作成画面など）は、どの段落も訳さない。
  - 対訳表示では表のセル（`td`・`th`）を対象にしない（表の高さがほぼ 2 倍になるため）。`dt`・`dd`・`figcaption` は対訳表示でも訳す。リーダーの中の翻訳も同じ表示方法に従う。
  - 送らない段落: `code` の外の文字に英字がないもの（`<code>null</code>` だけのセルなど）と、`code` の外の文字が空白を含まない大文字だけの1語（数字・`_`・`-` を含んでよい。`DELETE`・`HTTPS` など）のもの。`td`・`th`・`dt`・`dd`・`figcaption` では、中身がリンク 1 つだけで、その文字が空白を含まない1語で `href`（パーセントエンコードを戻したもの）に大文字と小文字の違いを無視して含まれるもの（ファイル名のリンクなど）も送らない。`td`・`th` では、表で並べたコードの行（`code` の外の英字のテキストがすべて、計算済みスタイルで空白を保つ指定（`white-space: pre`・`pre-wrap`・`break-spaces`）の要素の中にあるセル。gist や GitHub の古い diff 表示）も送らない。送らない段落には目印を付けない。
- 段落内の要素（`a`・`code`・`strong`・`em`・`span`・`sup`・`br`・カスタム要素など）は、要素の名前のままの HTML タグ（`<a>…</a>`）で送り、返ってきた訳文で元の要素に戻す。元の要素の属性（`href` など）は送らない。入れ子はそのまま入れ子で送る。
- 段落の中で同じ名前の要素が 2 つ以上あるときだけ、その名前の要素すべてに `id="<n>"` を付ける（`n` は段落内のすべての要素を文書順に数えた 1 からの通し番号）。名前が 1 つだけの要素には属性を付けない（idDup）。
- 中に文字がない要素（`br`・`img` など）は `<br></br>` のように開始と終了の組で送り、戻すときは元の要素を丸ごと複製する。
- 文字列部分の `&`・`<`・`>` は `&amp;`・`&lt;`・`&gt;` にして送り、訳文の文字列部分ではこの 3 つだけを元の文字に戻す。原文の `<h1>` のような文字列もそのまま訳せる。
- 訳文のタグは、入れ子の形が正しく（開始と終了が対応し、交差しない）、開始タグ（名前 + 属性）の組が原文とちょうど一致しなければならない。順序は原文と違ってよい。`code` の中身は、訳文にかかわらず原文の中身を使う。
- タグが合わないときは、1 回だけ訳し直す。それでも合わなければ、文中の要素を外して文字だけを送り、訳文を文字だけで表示する（その段落の文中の要素は消える）。それでも訳せなければ原文のまま残し、訳せなかったことを示す小さな目印を付ける。

### PLaMo への送り方
- 1 リクエストで 1 段落を、PFML3 形式で送る（ローカル LLM は Completions API、内蔵は wllama の `createCompletion`）。
- **既定は並列**：前後の段落の原文と、ページの説明を `context` に入れる。
- **直列も選べる**：直前の段落の原文と訳文を、翻訳履歴として渡す。
- ページの説明は、`<title>` と `meta description` から自動で作る。
- 文体は `form=polite`（です・ます調）を指定する。

### 用語集
- PLaMo の `glossary` 機能を使い、設定画面で「原語 → 訳語」を編集する。既定は空。
- 段落に含まれる用語だけを、語の区切りで照合して送る（`pi` が `api` に当たらないようにする）。
- 用語集は意味を区別せずに当てはめられる。そのため、ページ内で意味が 1 つに決まる語にだけ使う。

### 表示
- 既定は置き換え。マウスを乗せると、原文を自前の吹き出しで表示する（[reader-mode.md](reader-mode.md)）。
- 段落の下に訳文を差し込む対訳表示も選べる。React などのページで置き換えが崩れるときの逃げ道にもなる。
- 本文を抜き出して読みやすく表示するリーダー表示がある（[reader-mode.md](reader-mode.md)）。

### 状態とキャッシュ
- 訳文を保存するキャッシュは持たない。翻訳モードの間だけ、タブのメモリに原文と訳文を持つ（内蔵エンジンのモデルの保存とは別）。
- 翻訳エンジンを使えないとき（llama-server につながらない、内蔵のモデルを読み込めない）は、その旨を表示する。

## 決定と理由

| 決定 | 理由 |
| --- | --- |
| 翻訳はローカルだけで行う | 費用がかからず、ページの内容を外部に送らない。外部と通信するのは、内蔵エンジンのモデルを取得するときの huggingface.co だけ |
| 既定は内蔵エンジン、llama-server は選択肢 | サーバーを立てずに使い始められる。品質（2B・8B）や速さが必要な利用者は llama-server に切り替える |
| 内蔵は wllama を offscreen document で動かす | 拡張だけで llama.cpp と同じ GGUF を動かせる。同じ構成の既存の拡張（Sakutto、PLaMo_translate_ex）がある |
| wllama は npm の 4.0.0 をパッチなしで使う（版を固定） | offscreen document では `blob:` の Worker が拒否されず、パッチなしで動いた（2026-11-29 の Probe）。改変版（3.8.1）の同梱や自前ビルドより、最新の速さを使えて更新もしやすい |
| 装置は CPU を既定にし、WebGPU は設定で選ぶ | M1 Pro では CPU（5 スレッド）が WebGPU より 1.5〜2 倍速かった |
| offscreen document は最後の要求から 5 分で閉じる | タブの翻訳モードを正しく数えるには新しい仕組みが要る（content script は読み込み直しで「オフ」を送らない）。翻訳モードのまま放置してもメモリを返せる |
| COOP/COEP は入れない | なくても `SharedArrayBuffer` が使え、マルチスレッド（5 スレッド）が有効だった |
| 内蔵のモデルは設定画面で明示的に取得する | 0.57GB を黙って取得しない。初回は翻訳ボタンから設定画面に案内する |
| 送り方の設定は両エンジンで共通 | wllama も複数の要求をまとめて計算できるため、特別扱いがいらない |
| PLaMo 3 Translate に絞る | 翻訳専用で、タグの保持・`context`・`glossary`・文体指定に元から対応している。速く、作る量も最小になる |
| ローカル LLM は llama-server（GGUF）を使う | 今回の Mac では oMLX より速く、付属の Python コード（`trust_remote_code`）を実行する必要がない。router モードで、1 つの URL から複数のモデルを選べる |
| モデルと送り方を設定で選べるようにする | 速さと品質の兼ね合いが、サイズと送り方で大きく変わる |
| 既定は「並列 + 前後の原文」 | 並列は直列より 2〜2.6 倍速い。訳語の統一が弱くなる分は、`context` と用語集で補う |
| 保存するキャッシュは持たない | ローカルで速いので利点が小さく、古い訳が残る問題を避けられる |
| 本物の HTML タグ（idDup）で送る | Probe で番号付きタグより失敗が少なく、タグそっくりの文字列も扱える |

## 実験で確認したこと

環境: M1 Pro / 32GB、llama.cpp 1.0.0（build 12359）、oMLX 0.8.3。基準ページの 8 段落を各条件 1〜3 回ずつ。

| モデル（Q4_K_M） | サイズ | 直列 | 並列（8 本同時） | 品質（目視） |
| --- | --- | --- | --- | --- |
| 0.8B | 0.57GB | 2.7 秒 | 1.4 秒 | 細かい誤訳が 2〜3 か所 |
| 2B | 1.81GB | 7.5〜7.8 秒 | 3.0 秒 | 誤りが 1 か所 |
| 8B | 5.28GB | 22.5〜23.9 秒 | 8.9 秒 | 誤りは見つからず |

- タグと `code` は、すべての条件で 8/8 保たれた。
- oMLX（MLX-4bit）は、直列で 1.3〜1.9 倍遅く、並列でも llama-server より遅かった。
- llama.cpp 0.7.0 と 1.0.0 で、速度も訳文も変わらなかった。
- Qwen 3.6 35B-A3B（LM Studio）もタグを保てたが、思考モードを止めないと 127 秒以上かかった。
- 技術の文では、LLM と pi を誤訳しなかった。ページの説明があると、法学修士の意味の LLM まで「LLM」のまま残した。
- 用語集 `pi→pi` を指定すると、円周率の pi まで「pi の値」と訳された。
- Q2_K は、意味が逆になる誤訳があった。
- 量子化は、公式が標準とする Q4_K_M を使う。
- 文中の要素の送り方（2026-11-27、基準ページと react.dev/learn 系 4 ページの 177 段落、0.8B / 2B、temperature 0）: 番号付きタグは 166/177（0.8B）・171/177（2B）、本物の HTML タグ（idDup）は両モデルとも 176/177 でタグが合った。番号付きで失敗した段落はすべて idDup で成功した。idDup の失敗は入れ子の 1 段落で、出力の形が崩れた。`& < >` をエンティティにして送った 13 段落は全件エンティティのまま返った。`sup`・`kbd`・`br`・`img`・`span`・カスタム要素などを実際の名前で送った 12 段落も両モデルとも 12/12。

### 内蔵エンジンについて調べたこと（2026-11-28〜29。2026-11-29 に Probe で動かした）

- llama.cpp は 2025-12-28 に PLaMo 3 に対応した（PR #17304）。wllama 4.0.0（2026-11-22）は、それより新しい llama.cpp を使っている。
- wllama は npm の 3.8.1 と 4.0.0 のどちらでも、`createWorker` が Worker を `blob:` URL で起動する。emscripten のスレッドも `mainScriptUrlOrBlob` に Blob を渡すと `blob:` で起動する。PLaMo_translate_ex は 3.8.1 を改変し、静的ファイルの `llama-cpp-worker.js` から起動している。
- wllama の中には llama-server と同じサーバー処理がある。`createCompletion` は要求 ID を返し、結果は `get_result` で 1 歩ずつ取り出す。`n_parallel` の既定は 4、`kv_unified` は既定で有効。wasm の呼び出しは一度に 1 つずつ実行される。
- Sakutto は特定のコミットの wllama を自前でビルドし、`offscreen` と `unlimitedStorage` の権限を使っている。
- Probe（M1 Pro / 32GB、Chrome 158。証拠は `.pi/verification-evidence/wllama-probe-20261129T013416/`、Git 管理外）:
  - npm の 4.0.0 は、パッチなしで offscreen document で動いた（`blob:` の Worker は拒否されなかった）。必要なのは CSP の `'wasm-unsafe-eval'` だけ。
  - COOP/COEP なし（`crossOriginIsolated: false`）でもマルチスレッドが有効（`pthreadPoolSize: 5`）。1 スレッドにすると CPU で 4.4 倍遅い。
  - モデル（573,126,848 バイト）の取得は 48〜49 秒。`huggingface.co` から `us.aws.cdn.hf.co` にリダイレクトされる。HF は拡張の Origin に CORS を返し、`host_permissions` なしで取得できた。OPFS に保存され、2 回目からは 0.7〜1.4 秒で読み込み、外部への通信は 0。
  - 基準ページの 105 段落（temperature 0）で、タグ付きの 78 段落はすべての条件でタグが一致した（llama-server も 78/78）。訳文が llama-server と完全に同じだったのは WebGPU で 103/105、CPU で 85〜89/105（違いは語の選び方程度）。
  - 105 段落の合計: llama-server 17 秒（同時 4）/ 25 秒（直列）、wllama CPU 5 スレッド 76 秒 / 77 秒、WebGPU 115 秒 / 154 秒。内蔵は llama-server より 4 倍ほど遅い。時間の 99.8% は llama.cpp の wasm の計算。

## 未確認・リスク

| 項目 | 影響 | 確認方法 |
| --- | --- | --- |
| service worker から `localhost` の llama-server を呼べるか | 通らなければ構成の前提が崩れる。サーバー側は確認済み：llama-server 1.0.0 は `chrome-extension://` の Origin に対し、事前確認（preflight）と POST の両方で `Access-Control-Allow-Origin` を返した（curl で確認）。拡張の `host_permissions` を含めたブラウザ側は未確認 | 最初に、最小の拡張で確かめる |
| React などのページで、置き換えが崩れたり元に戻されたりする | 置き換えを既定にした場合の最大のリスク | 実際のサイトで試す。崩れるページは対訳表示に切り替えてもらう |
| 「並列 + 前後の原文」と直列の、訳語統一の差 | 既定の送り方の妥当性 | 長めの記事で 3 方式を比べる |
| 1〜2 語だけの見出しやメニューの訳 | 誤訳が起きやすい箇所 | 前後の原文を `context` に入れたときの効果を試す |
| 自動で作ったページの説明の効き目 | 用語の取り違えを防ぐ効果が弱まるかもしれない | タイトルと description だけで、LLM と pi の例を試し直す |
| 用語集の語形の違い（複数形・大文字小文字）と「訳さない指定」 | 用語集の使い勝手 | 小さな例で試す |
| メモリ使用量、同時に送る数（4 や 16）の最適値 | 既定値の決め方 | 計測する |
| ~~PLaMo 3 0.8B が wllama 4.0.0 の offscreen document で読み込め、タグ付きの段落を llama-server と同等に訳せるか~~ | 確認済み（2026-11-29 の Probe）: パッチなしで動き、タグ付きの 78 段落はすべて一致 | - |
| ~~内蔵の速さ（WebGPU と CPU）、並列（4 本）の効果~~ | 確認済み（同）: M1 Pro では CPU 5 スレッドが WebGPU より 1.5〜2 倍速く、CPU では同時 4 と 1 の合計時間がほぼ同じ。COOP/COEP なしでマルチスレッドが有効 | - |
| ~~`createWorker` と pthread の差し替えパッチ~~ | 確認済み（同）: パッチは不要になった（パッチなしで動く） | - |
| ~~モデルの取得に必要な `host_permissions`（HF のリダイレクト先）~~ | 確認済み（同）: `host_permissions` は不要。`unlimitedStorage` は Sakutto と同じく入れる（効果は下の行で未確認） | - |
| 他の機種での WebGPU と CPU の速さ | GPU が強く CPU が弱い機種では WebGPU が速いかもしれない | 装置の設定で利用者が選ぶ |
| 保存領域が逼迫したときに OPFS のモデルが残るか（`unlimitedStorage` の効果） | 消されると取得し直しになる | 未確認 |
| 将来の Chrome で、offscreen document の `blob:` の Worker が拒否される可能性 | 拒否されると内蔵エンジンが動かない | 起きたら、Worker を静的ファイルにするパッチ（Probe で動作確認済み）に戻る |
| 0.8B の訳の質 | 既定のエンジンの品質。実験では細かい誤訳が 2〜3 か所あった | 実際の利用で、不満があれば llama-server の 2B・8B に切り替えてもらう |

## 参考

- PLaMo 3 Translate: https://huggingface.co/pfnet/plamo-3-translate-0.8b （PFML3、glossary、context、form、量子化ごとの精度）
- GGUF 版: https://huggingface.co/pfnet/plamo-3-translate-0.8b-GGUF （llama-server の起動例）
- ライセンス: PLaMo Community License（個人・非商用は無料）
- wllama: https://github.com/ngxson/wllama （4.0.0、`guides/intro-v4.md`、`README-dev.md`）、npm 版のコード https://unpkg.com/@wllama/wllama@4.0.0/esm/index.js
- 同じ構成の既存の拡張（どちらも MIT）: https://github.com/jammaru/sakutto 、https://github.com/highants/PlaMo_translate_ex （`offscreen.js`、`vendor/wllama`）
- MV3 で wllama を動かすときの制約（`blob:` の Worker、COOP/COEP）: https://dylanroy.com/i-put-a-language-model-inside-a-chrome-new-tab-page-here-is-what-broke/
- offscreen document: https://developer.chrome.com/docs/extensions/reference/api/offscreen
- llama.cpp の PLaMo 3 対応: https://github.com/ggml-org/llama.cpp/pull/17304
- llama.cpp を PLaMo 0.8B 向けに CPU で高速化した例（Windows x86 向け。今回の Mac には当てはまらない）: https://note.com/eurekachan/n/n6bf0aa78200b
- 実験に使ったファイル: `/tmp/kba-exp/`、`/tmp/kba-scripts/`、モデルは `/tmp/kba-dl/`、`/tmp/kba-mlx/`（一時的な場所）
