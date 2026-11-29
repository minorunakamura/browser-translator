# ブラウザ内の翻訳エンジン（wllama）

## 目的

`docs/designs/browser-translator.md`（2026-11-29 更新。以下「設計書」）の「翻訳エンジン」を実装する。llama-server を起動しなくても、拡張だけで PLaMo 3 Translate 0.8B を使って翻訳できるようにする。既定のエンジンは内蔵とし、ローカル LLM（llama-server）は設定で選べる形で残す。

## 成立性の確認（Probe、2026-11-29、合格）

証拠は `.pi/verification-evidence/wllama-probe-20261129T013416/`（Git 管理外。`run.md`・JSON・`compare.txt`・試作のコード `probe-src/`）。試作は `/tmp/bt-wllama-probe/` で作り、本実装には残していない。環境は M1 Pro / 32GB、Chrome 158、llama-server 1.0.0。

1. **npm の `@wllama/wllama` 4.0.0 は、パッチなしで offscreen document で動く**。設計書の「MV3 の拡張のページは `blob:` の Worker を拒否する」は、offscreen document では成り立たなかった（`unpatched/`）。必要なのは manifest の CSP に `'wasm-unsafe-eval'` を足すことだけ（ないと `WebAssembly.compile` が拒否される）。パッチを当てた版（Worker を作る 3 か所を静的ファイルにしたもの）も動いた。
2. **COOP/COEP なしでマルチスレッド（5 スレッド）が有効**（`crossOriginIsolated: false` でも `Multithread enabled: true, pthreadPoolSize: 5`）。1 スレッドにすると CPU で 4.4 倍遅い。
3. **モデルの取得**: コミット `7de4409f84a9d70e3a5e87b81e84883d49f77b58` の `plamo-3-translate-0.8b-Q4_K_M.gguf`（573,126,848 バイト）を 48〜49 秒で取得し、OPFS に保存した（quota 11.3GB、`persisted: false`）。`huggingface.co` から `us.aws.cdn.hf.co` にリダイレクトされる。HF は拡張の Origin に CORS を返すため、`host_permissions` を足さなくても取得できた（`noperm/`）。2 回目からは OPFS から 0.7〜1.4 秒で読み込み、外部への通信は 0。
4. **品質**: 基準ページの 105 段落（現行の拡張が llama-server に送った PFML3 をそのまま使用、temperature 0）で、タグ付きの 78 段落は、すべての条件でタグが一致した（llama-server も 78/78）。訳文が llama-server と完全に同じだったのは WebGPU で 103/105、CPU で 85〜89/105（違いは語の選び方程度）。
5. **速さ**（105 段落の合計）:

| 条件 | 同時 4 | 同時 1 |
| --- | --- | --- |
| llama-server（参考） | 17 秒 | 25 秒（直列） |
| wllama WebGPU（+5 スレッド） | 115 秒 | 154 秒 |
| wllama CPU 5 スレッド | 76 秒 | 77 秒 |

この Mac では CPU が WebGPU より 1.5〜2 倍速く、CPU では同時 4 と 1 の合計時間がほぼ同じ。内蔵は llama-server より 4 倍ほど遅い。

6. **時間の内訳**（CPU・同時 1 の 105 段落、wllama の応答の `timings`）: 要求ごとの経過時間の合計 76.8 秒のうち、llama.cpp の計算（プロンプトの処理と生成）が 76.7 秒（99.8%）。JS の側（メッセージの受け渡し・待ち）は 0.2%。

## 実装の言語（Plan Review の質問への回答）

- wasm の部分は自分では書かない。wllama の `wllama.wasm` は llama.cpp（C++）を emscripten で wasm にしたもので、SIMD（relaxed SIMD を含む）とマルチスレッドの計算を持つ。npm の 4.0.0 をそのまま使う。
- 拡張の側（service worker、offscreen document、設定画面、content script）は、今のプロジェクトと同じ TypeScript で書く。wllama を呼び、メッセージを受け渡すだけの薄い層。
- Rust で書き直しても速くならない。時間の 99.8% は llama.cpp の wasm の計算で、TypeScript の層は 0.2%（Probe 6）。推論そのものを Rust（candle など）で wasm にする案は、作る量が非常に大きく、llama.cpp の最適化された計算より速くなる根拠もないため採らない。
- llama-server が 4 倍速いのは、Mac のネイティブの CPU 命令と Metal（GPU）を使えるため。ブラウザの中では wasm と WebGPU に限られ、これは言語では変わらない。速さが必要な利用者はローカル LLM に切り替える（設計書のとおり）。

## 設計書から変える点（利用者と合意、2026-11-29）

Probe の結果を受けて、次を合意した。設計書の該当箇所は、この Plan の文書の更新（「実装方針」の文書）で直す。それまでは、この Plan の方針が設計書より優先する。

| 設計書の記述 | この Plan の方針 | 理由 |
| --- | --- | --- |
| wllama は npm の 4.0.0 に build 時のパッチを当て、`createWorker` と pthread の起動を静的ファイルに差し替える。パッチが当たらなければ build を失敗させる | **パッチを当てない**。npm の 4.0.0 を版を固定してそのまま使う | offscreen document では `blob:` の Worker が拒否されず、パッチなしで動いた（Probe 1） |
| WebGPU が使えれば WebGPU を使い、使えなければ CPU | 設定「計算に使う装置」で **CPU（既定）と WebGPU を選べる**。WebGPU を選んで使えないときは wllama が CPU で動かす | この Mac では CPU のほうが速かった（Probe 5） |
| すべてのタブで翻訳モードがオフになってから一定時間（仮に 5 分）たったら offscreen document を閉じる | **最後の翻訳の要求から 5 分たったら閉じる**（タブを数えない） | 今の content script は読み込み直しで「オフ」を送らず、正しく数えるには新しい仕組みが要る。翻訳モードのまま放置してもメモリを返せる。閉じた後の要求はモデルを読み込み直す（1 秒前後） |
| マルチスレッド（COOP/COEP）を入れるかは計測で決める | **COOP/COEP は入れない** | なしでもマルチスレッドが有効（Probe 2） |

## 要件・決定事項

設計書の「翻訳エンジン」を、上の変更を加えたうえで要件とする。

### エンジンの切り替え

- 設定に「翻訳エンジン」（`内蔵`（既定）/ `ローカル LLM`）と「計算に使う装置」（`CPU`（既定）/ `WebGPU`、内蔵のときだけ使う）を足す。以前の設定からの移行はしない（保存されていない項目は既定値になる、今の `loadSettings` のまま）。
- プロンプトの組み立て（PFML3、`context`・翻訳履歴・用語集）、タグの検証、表示、送り方（並列・直列）、訳し直し（2 回目は temperature 0.3）は両エンジンで共通にする。内蔵でも `max_tokens: 600`、`stop: PLAMO_STOP`、出力が `max_tokens` に達したら今の「長すぎて途中で切れました」と同じ扱い。
- ローカル LLM のときの振る舞い（URL、`/v1/models` のモデル選択、接続エラー）は今と同じ。

### 内蔵エンジン

- wllama は offscreen document（`chrome.offscreen`、理由 `WORKERS`）で動かす。モデルは最初の翻訳の要求で読み込み、以後は使い回す。
- 読み込みの設定: `n_threads` は wllama の既定（`hardwareConcurrency / 2`）、`n_parallel` は wllama の既定の 4、`n_ctx` は 4096（Probe の値）。装置が CPU なら `n_gpu_layers: 0`、WebGPU なら wllama の既定。装置の設定が変わったら、次の要求でモデルを読み込み直す。
- 最後の翻訳の要求（の完了）から 5 分、新しい要求がなければ offscreen document を閉じる。要求の処理中は閉じない。閉じた後の要求は、offscreen document を開き直してモデルを読み込む。
- モデルは `https://huggingface.co/pfnet/plamo-3-translate-0.8b-GGUF/resolve/7de4409f84a9d70e3a5e87b81e84883d49f77b58/plamo-3-translate-0.8b-Q4_K_M.gguf` に固定する。

### モデルの取得（設定画面）

- 設定画面の中で、「モデルを取得」ボタンを押したときだけ取得する（wllama の `ModelManager` を使い、保存先は wllama の OPFS のキャッシュ）。進捗（％と MB）を表示する。黙って取得しない。
- 取得済みなら「取得済み（573MB）」のように表示し、ボタンは押せない（または出さない）。取得し直す・削除する機能は作らない。
- 取得の途中で設定画面を閉じると止まる。もう一度押すと続きから取得する（wllama の再開機能）。取得の失敗（通信、保存領域の不足など）は、ボタンの横に理由を表示する。
- 取得は「保存」とは独立に、押した時点で行う。

### モデルがないとき

- 内蔵エンジンでモデルがない（未取得、取得の途中を含む）状態で翻訳の要求が来たら、エラーにせず設定画面を開き（`chrome.runtime.openOptionsPage()`。開いていれば前に出る）、そのタブの翻訳モードを静かにオフにする（通知も `ERR` も出さない）。入口（ツールバーのボタン、リーダーのバーの翻訳ボタン）を問わず同じ。
- 設定画面は内蔵エンジンの欄で「未取得」を表示する（取得を促す文を添える）。

### エラーの見せ方

- 内蔵エンジンの読み込みや推論に失敗したとき（モデルの読み込みの失敗、wasm の異常終了など）は、今の接続エラーと同じ扱い（その翻訳モードの送信を止め、ページ右上の赤い通知とバッジ `ERR`、リーダーのバーも `error`）にする。通知の文は「Browser Translator: 内蔵の翻訳エンジンを使えません（理由）」。ローカル LLM の通知の文（「llama-server に接続できません（…）」）は変えない。
- 次にボタンを押すと翻訳モードがオフになり通知が消える（今と同じ）。次にオンにしたときは、offscreen document を開き直して（またはモデルを読み込み直して）もう一度試す。

### 設定画面

- 「翻訳エンジン」のラジオ（内蔵 / ローカル LLM）を一番上に置く。選んだエンジンに応じて、次の欄だけを表示する（保存前でもラジオの選択で切り替える）。
  - 内蔵: モデルの状態と「モデルを取得」ボタン、「計算に使う装置」（CPU / WebGPU）。
  - ローカル LLM: 今の「llama-server の URL」「モデルの一覧を取り直す」「モデル」。
- 送り方・表示方法・用語集は両方で表示する。
- 内蔵を選んで保存するとき、URL の欄は検証しない（隠れた欄の値は保存しておいてよい）。ローカル LLM を選んだときだけ、今の URL の検証を行う。

## 制約・対象外

- 対象外（設計書・kickoff のとおり）: 内蔵エンジンでの 0.8B 以外のモデル、利用者が指定する GGUF、訳文のキャッシュ、拡張からの llama-server の起動・管理、以前の設定からの移行。
- 対象外（この Plan）: モデルの削除・取得し直しの機能、WebGPU と CPU の自動選択、offscreen document でのモデルの取得、タブの翻訳モードを集める仕組み、COOP/COEP、wllama へのパッチ。
- 外部との通信は、内蔵のモデルの取得のときの `huggingface.co`（とそのリダイレクト先 `*.hf.co`）だけ。`host_permissions` は変えない（Probe 3）。翻訳中は外部と通信しない。
- 依存は `@wllama/wllama` 4.0.0（`dependencies`、版を固定。MIT）だけ増やす。pnpm の `minimumReleaseAge` で 4.0.0（2026-11-22 公開）の install が拒否される場合は、既存の書き方に合わせて `pnpm-workspace.yaml` の `minimumReleaseAgeExclude` に `@wllama/wllama@4.0.0` を足してよい。
- 権限: `permissions` に `offscreen` と `unlimitedStorage` を足す（`unlimitedStorage` は、保存領域が逼迫したときに 48 秒かけて取得したモデルを消されないため。Sakutto と同じ。権限の警告は出ない）。`content_security_policy.extension_pages` を `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'` にする。
- `dist/` は wasm（10.8MB）と、wllama を含む offscreen・設定画面の JS の分だけ大きくなる（12MB 前後の見込み）。
- 正式チェックは `pnpm run check`。
- 作業開始時点で `docs/designs/browser-translator.md` が未コミット（今回の設計の更新）。保持し、変更・破棄しない（文書の更新で、この Plan の「設計書から変える点」を反映する編集は行う）。コミットに含める時期は Implementation で利用者に確認する。
- 過去の Approved Plan（`docs/plans/*.md`）は書き換えない。

## 実装方針

既存の構成（content script がタブの状態を持ち、service worker がすべての送信を受け持つ）を保ち、service worker の送り先をエンジンで振り分ける。

- `package.json`: `@wllama/wllama` を `4.0.0` で `dependencies` に足す。
- `scripts/build.ts`: エントリーに `offscreen` を足し、静的ファイルに `offscreen.html` を足す。`node_modules/@wllama/wllama/esm/wasm/wllama.wasm` を `dist/wllama.wasm` に写す（見つからなければ build を失敗させる）。各エントリーは今どおり iife の 1 ファイル（wllama の ESM は `import.meta` を使わないので、iife に入れられる見込み。入らなければ offscreen だけ ESM で出すなど、build の中で解決してよい）。
- `src/manifest.json`: 「制約」の権限と CSP。`description` を内蔵エンジンに合わせる。
- `src/settings.ts`: `engine: "builtin" | "llama"`（既定 `builtin`）、`device: "cpu" | "webgpu"`（既定 `cpu`）を足す。
- `src/background.ts`:
  - `translate()` で `settings.engine` を見て、ローカル LLM なら今の `complete()`、内蔵なら offscreen document に送る。プロンプトの組み立ては共通の 1 か所のまま。
  - offscreen document を必要なときに開く（同時の要求で 2 回開かない）。offscreen document からの「閉じてよい」の知らせで `chrome.offscreen.closeDocument()` を呼ぶ（5 分の時計は offscreen document の側に置く。service worker は 30 秒ほどで止まり、時計を持てないため）。
  - モデルがないという応答なら `chrome.runtime.openOptionsPage()` を呼び、content script には「モデルがない」と返す。
  - `TranslateResponse` に「モデルがない」と「内蔵エンジンの失敗」を表せるようにする（形は実装で決める。今の `unreachable`・`truncated` と同じ並び）。
- `src/offscreen.ts` / `src/offscreen.html`（新規）: wllama を持つ。メッセージ（`chrome.runtime` の、offscreen document 宛てと分かる形）で、翻訳（プロンプト・temperature・装置）を受けて `createCompletion({ prompt, max_tokens: 600, temperature, stop })` の結果を返す。最初の要求で、OPFS のキャッシュにモデルがあるかを確かめ（`ModelManager.getModels()` の中の固定 URL、有効なものだけ）、なければ「モデルがない」を返す。読み込みは 1 回だけ（同時の要求は同じ読み込みを待つ）。5 分の時計を持つ。
- `src/options.html` / `src/options.ts`: 「設定画面」の要件。モデルの取得は wllama の `ModelManager.downloadModel(固定 URL, { progressCallback })`、状態の表示は `getModels()`。
- `src/content.ts`: 「モデルがない」の応答で、通知を出さずに翻訳モードをオフにする。接続エラーの処理（`showConnectionError`）は、内蔵エンジンの失敗のときに通知の文を替える。それ以外の翻訳処理は変えない。
- モデルの固定 URL は 1 か所（例 `src/settings.ts` か小さな新しいファイル）に置き、offscreen と設定画面で共有する。
- 文書（利用者と合意した時期: 実装の Work Item の中で、README と一緒に直す）:
  - `README.md`: 冒頭の説明と「通信先はローカルの llama-server だけ」を、内蔵（既定）とローカル LLM の 2 つと、外部と通信するのはモデルの取得のときの huggingface.co だけ、に直す。「必要なもの」から llama-server を必須でなくする（ローカル LLM を使うときだけ）。「拡張の読み込みと使い方」に、初回は翻訳ボタンで設定画面が開き「モデルを取得」を押すこと（約 0.57GB、1 分ほど）を足す。「設定」の表に翻訳エンジン・計算に使う装置・モデルの取得を足し、URL とモデルはローカル LLM のときだけと書く。接続エラーの記述（使い方、リーダー表示）を内蔵の通知にも合わせる。「現在の制限」に、内蔵は llama-server より遅い（この Mac で 4 倍ほど）こと、内蔵のモデルは 0.8B だけであることを足す。依存（wllama、MIT）に触れる。
  - 設計書 `docs/designs/browser-translator.md`: 「翻訳エンジン」の節と「決定と理由」「全体構成」を「設計書から変える点」の 4 行に合わせて直す（パッチなし、CPU 既定と装置の設定、最後の要求から 5 分、COOP/COEP なし、CSP の `'wasm-unsafe-eval'`、`unlimitedStorage`）。「内蔵エンジンについて調べたこと」を Probe の結果で更新し（「まだ動かしていない」を外す）、「未確認・リスク」の内蔵エンジンの 4 行を確認済みにする（残る未確認: 他の機種での WebGPU と CPU、保存領域が逼迫したときの挙動、`blob:` の Worker が将来拒否される可能性）。
  - 検証 Skill（`.pi/skills/verify-project/`）: 「動作確認方法」のとおり更新する。

## 完了条件

1. 設定の既定は内蔵エンジン・CPU。設定画面でエンジンを切り替えると、そのエンジンの欄だけが表示され、保存した値が `chrome.storage.local` に入る。
2. 新しいプロファイル（モデルなし）で翻訳ボタンを押すと、設定画面が開き、翻訳モードはオフのまま（バッジが空、通知なし）。この時点まで外部との通信は 0。
3. 設定画面で「モデルを取得」を押すと進捗が表示され、取得が終わると「取得済み」になる。通信先は huggingface.co とそのリダイレクト先だけ。
4. 取得後、内蔵エンジンで基準ページを訳せる（置き換え・対訳）。タグと `code`・リンク・強調が保たれ（既存の基準ページの照合がすべて true）、翻訳中の外部との通信は 0。並列・直列・用語集が内蔵でも今と同じプロンプトで送られる。
5. 2 回目以降（同じプロファイルで Chrome を起動し直しても）はモデルを取得しない（HF への通信 0）。
6. 装置に WebGPU を選ぶと WebGPU で、CPU を選ぶと CPU で読み込まれる（offscreen document のログで区別できる）。どちらでも基準ページを訳せる。
7. 最後の翻訳から 5 分たつと offscreen document が閉じ、その後に翻訳すると開き直して訳せる。
8. ローカル LLM に切り替えると、今までどおり llama-server で訳せる（既存の検証がすべて true）。
9. `pnpm run check` が成功する。
10. README・設計書・検証 Skill が実装に合っている。

## 動作確認方法

### 保証する・しない

- 保証する: 完了条件 1〜8 の振る舞い。内蔵でも既存の翻訳（タグ、表示、送り方、用語集、リーダーの中の翻訳）が壊れないこと。ローカル LLM が劣化しないこと。外部との通信がモデルの取得のときだけであること。
- 保証しない: 訳文の品質（0.8B の限界。Probe で llama-server とほぼ同じことを確認済み）、Mac（M1 Pro）以外の機種での速さと WebGPU、Chrome 以外のブラウザ、将来の Chrome で `blob:` の Worker が拒否されないこと、保存領域が逼迫したときにモデルが残ること。
- 内蔵エンジンの読み込み・推論の失敗の通知は、実動作では意図的に起こす手段がないため、コードと diff の確認に留める（通知の表示の仕組み自体は、ローカル LLM の接続エラーの検証で確かめる）。

### 自動テスト（`pnpm run check`）

- 既存のテスト（`test/*.test.ts`）は変わらず通る。プロンプトの組み立て・タグの検証は共通のままなので、テストは増やさない見込み。
- エンジンの振り分けや応答の対応付けを、DOM・Chrome の API に触れない小さな関数に分けた場合は、その関数に数ケースのテストを足す（実装で判断）。
- 追加しない自動化: wllama・offscreen document・OPFS・設定画面を jsdom などで動かすテスト、Chrome を使う E2E の CI 化。実際の wasm・Worker・OPFS・拡張の権限に依存し、fake では保証にならないため、下の実動作確認で見る。

### TDD

- 採用しない。中心は Chrome の API（offscreen、OPFS）と wllama の結合で、test-first の利点が小さい。小さな純粋関数を切り出した場合も、実装と同時にテストを書けば足りる。

### 実動作確認（検証 Skill `.pi/skills/verify-project/`）

- 再利用する: `SKILL.md` の手順（一時プロファイルの Chrome、`dist/` の読み込み、自分のポートの llama-server、証拠の保存、後始末）、`scripts/cdp.ts`・`scripts/extension.ts`、既存の helper（`verify-translate.ts`・`verify-settings.ts`・`verify-react.ts`・`verify-reader-translate.ts`・`verify-reader.ts`）と Feature Map の期待結果。Probe の試作（証拠の `probe-src/`。offscreen document への attach、ログの取り方、OPFS の観測）は参考にしてよい。
- 不足:
  - 既存の helper はすべて llama-server が前提で、`applyOptions` は URL を保存するだけ。既定が内蔵になると、`--server` を渡した既存の検証はローカル LLM を選んで保存しないと成り立たない。
  - 内蔵エンジンの手順（モデルなしで設定画面が開く、取得と進捗、内蔵での翻訳、offscreen document の閉じる、装置の切り替え）と、その送信内容の観測方法がない。内蔵では service worker が HTTP を送らないため、`recordWorkerRequests` ではプロンプトを観測できない。
- 必要な作成・更新（共通 `create-verification-skill` の関連更新の範囲。新しい Skill は作らず、既存の `verify-project` を更新する）:
  - `scripts/extension.ts` の `applyOptions`: 翻訳エンジン（と装置）を選べるようにし、`url` を渡したときはローカル LLM を選んで保存する。既存の helper の `--server` の検証はローカル LLM で今までどおり通る。
  - 内蔵エンジンの helper（例 `scripts/verify-builtin.ts`。名前・分け方は実装で決めてよい）。少なくとも次を観測し、JSON とスクリーンショットに残す:
    - 新しいプロファイルで基準ページを開き、ツールバーのボタン（`Extensions.triggerAction`）を押す → `options.html` のタブ（または設定画面の target）が開く、バッジが空、ページに通知・目印がない、外部への通信 0（service worker と offscreen document の Network を記録）。
    - 設定画面の「モデルを取得」を CDP で押す → 進捗の表示が変わり、「取得済み」になる。通信先が `huggingface.co` と `*.hf.co` だけ。`navigator.storage.estimate()` の使用量がモデルの大きさ程度。
    - 内蔵で基準ページを訳す（置き換え・対訳）。既存の `verify-translate.ts` の照合（`articleJapanese`・`knowledgeEngine`・`guardrails`・`cugaLink`・`noLeftoverTags`・`offRestoresDom` など）と同じ期待結果を満たす。既存の helper にエンジンの選択を足して使い回してよい。翻訳中の外部への通信 0。
    - 送り方と用語集: 内蔵で直列・用語集（`verify-settings.ts` と同じ値）を保存して訳し、offscreen document に届いたプロンプトに翻訳履歴・`glossary` が入り、並列では `context` に前後の段落が入る。観測は、製品にテスト専用の API を足さずに行う（例: CDP で offscreen document か service worker の中のメッセージの受け口を包んで記録する）。
    - 同じプロファイルで Chrome を起動し直して訳す → HF への通信 0（プロファイルは helper が作った一時ディレクトリを、その run の中だけ使い回してよい。終了時に消す）。
    - 装置: CPU と WebGPU のそれぞれで読み込み、offscreen document のコンソールのログ（例: `WebGPU model buffer size` の有無）で区別できる。どちらでも 1 ページ訳せる。
    - 閉じる: 最後の翻訳から 5 分（実時間で 1 回待つ）たつと offscreen document の target が消える。その後に翻訳すると target が現れ、訳せる。
  - react.dev/learn（置き換え）とリーダーの中の翻訳（置き換え）を、内蔵で 1 回ずつ（既存の helper にエンジンの選択を足して）。
  - `SKILL.md`（description に内蔵エンジン・モデルの取得・offscreen を足し、手順に内蔵の helper とモデルの取得の時間（1 分ほど）と HF への通信を足す。llama-server はローカル LLM の検証のときだけ必要と書く）と Feature Map（「内蔵エンジン」の節を足し、既存の節の到達方法に「ローカル LLM を選ぶ」を足す）。
- 実行する機能: 内蔵の helper の全項目、内蔵での `verify-translate.ts`（置き換え・対訳）・react.dev 置き換え・リーダーの中の翻訳（置き換え）。ローカル LLM での既存の検証（`verify-settings.ts`、`verify-translate.ts translate`・`bilingual`・`unreachable`、`verify-react.ts replace`、`verify-reader-translate.ts replace`・`unreachable`）。リーダー表示そのもの（`verify-reader.ts`）は、翻訳エンジンに触れないので必要な場合だけ。
- 手動（ヘッドありの Chrome、人が 1 回）: 新しいプロファイルで実際にツールバーのボタンを押して設定画面が開くこと、「モデルを取得」の進捗の見え方、取得後に訳せること。結果を `run.md` に書く。
- 分担: Worker が helper と Skill の作成・更新・実行、証拠（`.pi/verification-evidence/<run>/` の `run.md`・JSON・スクリーンショット）、自分が起動した llama-server・Chrome・一時プロファイルの後始末を行う。Root は証拠と diff とスクリーンショットを見て完了条件を受け入れ、必要なら同じ手順を自分で実行する。helper の成功を Root の受け入れの代わりにしない。手動の確認は利用者に依頼する。
- 裁量と限界: Implementation Root は今ある手段を確認し直し、承認済みの保証対象・期待結果を変えずに、helper の具体化と最小の補完（観測用の小さいコードの作成・保存・再利用を含む）をしてよい。上の helper の構成や名前は見込みであり、別の形でもよい。モデルの取得は 1 run で必要な回数に留める（HF への負荷を避ける）。既存の llama-server（8080 など利用者のもの）や利用者の Chrome プロファイルは使わない・止めない。追加の install や利用者の環境の変更が必要になったら、実行前に確認する。成立しない手順は成功扱いせず、試した方法と不足を記録して BLOCKED にする。保証対象・期待結果・製品の仕様を変える必要が出たら REPLAN_REQUIRED にする。
