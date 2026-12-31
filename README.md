# Browser Translator

英語の Web ページを PLaMo 3 Translate で日本語に置き換える（または段落の下に訳文を差し込む）Chrome 拡張（Manifest V3）。文中の `code`・リンク・強調を保ったまま訳す。

翻訳エンジンは 2 つから選ぶ。

- **内蔵**（既定）: 拡張の中（offscreen document）で [wllama](https://github.com/ngxson/wllama)（llama.cpp の WebAssembly 版）を動かし、PLaMo 3 Translate 0.8B で訳す。llama-server は要らない。計算は CPU（既定）か WebGPU。
- **ローカル LLM**: 自分で起動した llama-server に送る。内蔵より 4 倍ほど速く、2B・8B のモデルも使える。

外部と通信するのは、内蔵のモデルを取得するとき（設定画面の「モデルを取得」を押したとき）の `huggingface.co`（とそのリダイレクト先の `*.hf.co`）だけ。翻訳中の送信先は、内蔵なら拡張の中、ローカル LLM ならローカルの llama-server だけ。

## 必要なもの

- Google Chrome
- ソースからビルドするときだけ: Node.js 24 と pnpm（版は `package.json` の `packageManager` で固定）
- ローカル LLM を使うときだけ: llama-server（llama.cpp）と PLaMo 3 Translate の GGUF

## 依存

- [@wllama/wllama](https://github.com/ngxson/wllama) 4.0.0（MIT）: 内蔵エンジン。パッチを当てずにそのまま使う。`wllama.wasm`（約 11MB）は build で `dist/` に写す。
- [@mozilla/readability](https://github.com/mozilla/readability) 0.6.0（Apache-2.0）: リーダー表示の本文の抜き出し。Apache License 2.0 の全文は `licenses/apache-2.0.txt`（取得元は https://www.apache.org/licenses/LICENSE-2.0.txt）で、zip では Readability の告知文に連結して同梱する。
- [llama.cpp](https://github.com/ggml-org/llama.cpp)（MIT）: `wllama.wasm` に含まれる。ライセンス文は `licenses/llama.cpp-LICENSE`（取得元は https://github.com/ggml-org/llama.cpp の `LICENSE`）。llama.cpp が組み込む nlohmann/json（MIT）のライセンス文は `licenses/nlohmann-json-LICENSE`（取得元は llama.cpp の `licenses/LICENSE-jsonhpp`）で、zip では llama.cpp のライセンス文に連結して同梱する。

Release の zip には、本リポジトリの `LICENSE` と各依存のライセンス文（`licenses/`）を同梱する。

## セットアップ（ソースからビルドする場合）

```sh
pnpm install --frozen-lockfile
pnpm run build   # dist/ に拡張を出力する
```

## 正式チェック

`pnpm run check` で次を順に実行する（1 つでも失敗すれば失敗）。

| コマンド | 内容 |
| --- | --- |
| `pnpm run format:check` | biome で整形を確認（直すときは `pnpm run format`） |
| `pnpm run lint` | `oxlint --type-aware --deny-warnings`（警告も失敗） |
| `pnpm run typecheck` | `tsc --noEmit` |
| `pnpm run test` | `vitest run`（`test/*.test.ts`） |
| `pnpm run build` | `node scripts/build.ts`（Vite で `dist/` を作る） |

## llama-server の起動（ローカル LLM を使うとき）

内蔵エンジンだけを使うなら、この節は不要。

モデルは https://huggingface.co/pfnet/plamo-3-translate-0.8b-GGUF （2B・8B も同様）から Q4_K_M の GGUF を取得し、1 つのディレクトリに置く。`hf` CLI（`huggingface_hub`）で次のように取得できる。

```sh
mkdir -p ~/.local/share/models/plamo
hf download pfnet/plamo-3-translate-0.8b-GGUF plamo-3-translate-0.8b-Q4_K_M.gguf --local-dir ~/.local/share/models/plamo
hf download pfnet/plamo-3-translate-2b-GGUF plamo-3-translate-2b-Q4_K_M.gguf --local-dir ~/.local/share/models/plamo
# 8B を使うとき
hf download pfnet/plamo-3-translate-8b-GGUF plamo-3-translate-8b-Q4_K_M.gguf --local-dir ~/.local/share/models/plamo
```

```text
~/.local/share/models/plamo/
  plamo-3-translate-0.8b-Q4_K_M.gguf
  plamo-3-translate-2b-Q4_K_M.gguf
```

このディレクトリには PLaMo 以外のモデルを置かない（router モードではディレクトリ内の GGUF がすべてモデルの一覧に並ぶため）。

router モードで起動する（ファイル名から拡張子を除いたものがモデル名になる）。

```sh
llama-server --models-dir ~/.local/share/models/plamo --host 127.0.0.1 --port 8080 --parallel 4 --sleep-idle-seconds 600
```

`--sleep-idle-seconds 600` は、600 秒（10 分）翻訳しない状態が続くとモデルを読み込んだプロセスをスリープさせ、メモリを減らす（0.8B で約 1.8GB → 約 0.7GB）。スリープ中に翻訳すると自動で起き、最初の段落だけモデルを読み込み直す分遅れる。常に起きたままにするならこのオプションを外す。

設定画面で「ローカル LLM」を選ぶと、拡張は既定で `http://127.0.0.1:8080` に接続し、`/v1/models` の先頭のモデルを使う（設定画面で変えられる）。

## 拡張の読み込みと使い方

1. [Releases](https://github.com/minorunakamura/browser-translator/releases) から `browser-translator-v<version>.zip` を取得して展開する。
2. `chrome://extensions` を開き、デベロッパーモードをオンにして「パッケージ化されていない拡張機能を読み込む」で展開したフォルダを選ぶ。
   - ソースからビルドする場合: `pnpm run build` して、リポジトリの `dist/` を選ぶ。
3. 初回（内蔵エンジンのモデルがまだないとき）は、英語のページでツールバーの拡張のボタンを押すと設定画面が開く（翻訳モードはオンにならない）。「モデルを取得」を押すと、PLaMo 3 Translate 0.8B（約 0.57GB）を huggingface.co から取得する（1 分ほど。進捗が ％ と MB で出て、終わると「取得済み（573MB）」）。取得したモデルは拡張の保存領域（OPFS）に残り、Chrome を起動し直しても取得し直さない。取得の途中で設定画面を閉じると止まり、もう一度押すと続きから取得する。ローカル LLM を使うときは、設定画面で「ローカル LLM」を選んで保存する。
4. 英語のページでツールバーの拡張のボタンを押すと翻訳モードになる（バッジ `ON`）。置き換え表示では段落にマウスを乗せて 0.5 秒ほどで、段落の下（入らなければ上）に原文の吹き出しが出る（文字を選んでコピーできる。吹き出しへマウスを移しても消えない。設定でオフにできる）。対訳表示では各段落の下に訳文が出る。もう一度押すと原文に戻る。
   - 段落・リスト・見出しのほか、表のセル・定義リスト・図のキャプションも訳す。対訳表示では表のセルは訳さない。`code` だけのセルや大文字だけの1語（`DELETE` など）、リンク先と同じ名前のファイル名のリンクだけのセル、表で並べたコードの行（gist など、空白を保つ指定のセル）は送らない。
   - Draft.js で書かれた記事（ログインした X の記事など）も訳す。入力欄など編集できる要素の中は訳さない。
   - 翻訳モードの間は、ページがあとから追加・変更した段落も訳す。
   - ページを読み込み直さない URL の変更（SPA のページ内の移動）では翻訳モードが続き、新しい内容も訳す。
   - 訳文の中のタグ（文中の `code`・リンク・強調など）が原文と合わないときは 1 回訳し直し、それでも合わなければ文中の要素を外して文字だけで訳す（その段落の強調・リンクなどは消える）。それでも訳せなかった段落は原文のまま `⚠` の目印が付く。
   - llama-server に接続できないとき（ローカル LLM）や、内蔵の翻訳エンジンがモデルを読み込めない・推論に失敗したとき（内蔵）は、ページ右上の通知（「llama-server に接続できません（…）」/「内蔵の翻訳エンジンを使えません（…）」）とバッジ `ERR` で示す。
   - ページの読み込み直しや通常の移動で翻訳モードは終わる。

### 更新

新しい zip を展開して、前に読み込んだフォルダの中身と置き換え、`chrome://extensions` で拡張の再読み込みボタンを押す。内蔵エンジンのモデルは拡張の保存領域にあるため、同じフォルダを置き換えて再読み込みすれば取得し直さない見込み（未確認）。

## リーダー表示

広告やサイドバーを除いた本文だけを、今のタブの上に重ねて表示する。

- 開き方: ツールバーの拡張のボタンを右クリックするか、ページを右クリックして「リーダー表示」を選ぶ。ショートカットは `Alt+Shift+R`（Mac は Option+Shift+R）。同じ操作をもう一度すると閉じる。ツールバーのボタンを（左）クリックしたときは今までどおり翻訳モードの切り替え。
- 上部のバー: 翻訳（`翻訳 ON` / `翻訳 OFF` / `翻訳 ERR`。ツールバーのボタンと同じ翻訳モードを切り替える）、背景（黒・セピア・白）、ゴシック/明朝、文字の大きさ −/+（14〜28px の 7 段階）、行幅 −/+（30〜60em の 6 段階）、✕（閉じる）。
- 閉じ方: ✕ か Esc（文字を選んでいても閉じる。Esc はページに渡さない）。閉じると元のページは開く前の位置のまま。
- リーダーの中のリンクを押すと、リーダーを閉じて元のページでそのリンク先へ移動する。
- 背景・フォント・文字の大きさ・行幅は保存され、次に開いたときも使われる（`chrome.storage.local` の `reader`。設定画面には無い）。初めて開いたときは黒・ゴシック・18px・40em。
- 翻訳: 翻訳モードはタブに 1 つで、バーの翻訳とツールバーのボタンのどちらでも切り替わり、バッジも同じ。リーダーを開いている間はリーダーの中だけを訳し（見えている段落が先）、元のページの翻訳は止める（それまでの訳文は残る）。閉じたとき翻訳モードがオンなら、元のページの未訳の段落と、その間にページが足した・変えた段落を訳す。リーダーの中の訳は閉じると捨てる。表示方法（置き換え・対訳）は設定に従う。llama-server に接続できないとき・内蔵の翻訳エンジンを使えないときの通知はリーダーの上に出る。内蔵のモデルがないときは、バーの翻訳ボタンでも設定画面が開き、翻訳モードはオフのまま。
- リーダーの中の原文の吹き出しは背景に合わせた色（黒: 濃い灰色、セピア・白: 薄い黄）と、リーダーのフォントで出る。背景・フォントを変えると次に出す吹き出しから変わる。
- ショートカットは `chrome://extensions/shortcuts` で変えられる。他の拡張と同じキーだと Chrome が割り当てないことがあり、そのときはそこで別のキーを選ぶ。

## 設定

ツールバーの拡張のアイコンを右クリックして「オプション」を選ぶと、`chrome://extensions` の上に設定画面がダイアログで開く（`chrome://extensions` の拡張の「詳細」→「拡張機能のオプション」からも開ける）。「保存」で保存する（`chrome.storage.local`）。翻訳エンジン・URL・モデル・用語集は次に送る段落から、送り方・表示方法・原文の吹き出しは次に翻訳モードをオンにしたときから使われる。一番上の「翻訳エンジン」で選んだエンジンの欄だけが表示される（保存前でも切り替わる）。送り方・表示方法・原文の吹き出し・用語集は両方のエンジンで使う。

| 項目 | 内容 | 既定 |
| --- | --- | --- |
| 翻訳エンジン | 内蔵（拡張の中の wllama + PLaMo 3 Translate 0.8B）か、ローカル LLM（llama-server） | 内蔵 |
| モデルの取得（内蔵のとき） | モデルの状態（未取得 / 取得中の ％ と MB / 取得済み）と「モデルを取得」ボタン。押した時点で取得する（「保存」とは別）。取得済みなら押せない。失敗したときはボタンの横に理由を出す。取得し直す・削除する機能はない | 未取得 |
| 計算に使う装置（内蔵のとき） | CPU か WebGPU。WebGPU を選んで使えないときは CPU で動く。変えたら次の翻訳でモデルを読み込み直す。M1 Pro の Mac では CPU のほうが速かった | CPU |
| llama-server の URL（ローカル LLM のとき） | 送信先。解析できる URL だけ保存でき、末尾の `/` は除く。拡張が接続できるのは `http://localhost` と `http://127.0.0.1` のみ（`host_permissions`）。URL を変えたら「モデルの一覧を取り直す」を押す | `http://127.0.0.1:8080` |
| モデル（ローカル LLM のとき） | その URL の `/v1/models` の一覧から選ぶ。「先頭のモデルを使う」は一覧の先頭 | 先頭のモデルを使う |
| 送り方 | 並列: 同時に 4 段落まで送り、ページの説明と前後の段落の原文を `context` に入れる。直列: 1 段落ずつ順に送り、直前に訳せた段落の原文と訳文を翻訳履歴として渡す（`context` はページの説明だけ） | 並列 |
| 表示方法 | 置き換え: 段落の中身を訳文に置き換え、マウスを乗せて 0.5 秒ほどで段落の下か上に原文の吹き出しを出す（選んでコピーできる。下の設定でオフにできる）。対訳: 原文はそのままで、段落の下に訳文を差し込む。ページ側のスクリプトによって置き換えが元に戻されたり崩れたりするときに使う | 置き換え |
| 原文の吹き出し | 「置き換えた段落にマウスを乗せると原文の吹き出しを出す」のチェック。元のページとリーダーの両方に効く。対訳ではもともと吹き出しが出ないので関係しない | オン |
| 用語集 | 1 行に 1 語「原語 = 訳語」（最初の `=` で分ける。空行や片方が空の行は無視）。段落にその語があるときだけ PLaMo の `glossary` として送る。大文字小文字は区別せず、語の区切りで照合する（`pi` は `API` に当たらない）。複数形などの語形の違いは扱わない | 空 |

内蔵を選んで保存するときは、隠れている URL の欄を検証しない（入っている値をそのまま保存する）。内蔵を選んでいる間は、設定画面は llama-server に通信しない。

用語集は意味を区別せずに当てはめられるため、ページ内で意味が 1 つに決まる語にだけ使う。

## 現在の制限

- 内蔵エンジンは llama-server より遅い（M1 Pro の Mac で 4 倍ほど。基準ページの 105 段落で 76 秒前後）。速さが要るときはローカル LLM を使う。
- 内蔵エンジンのモデルは PLaMo 3 Translate 0.8B だけ（2B・8B や任意の GGUF はローカル LLM で使う）。内蔵エンジンの offscreen document は、最後の翻訳から 5 分、新しい翻訳がなければ閉じてメモリ（0.6GB 強）を返す（翻訳モードのままのタブは数えない）。閉じた後の最初の翻訳は、開き直してモデルを読み込み直すぶん 1 秒前後遅れる。

- ページが訳文をさらに書き換えた段落は、その内容を新しい原文として訳し直す。オフにしたとき、ページが書き換えた段落はページの内容のまま残す。
- 用語集は語形の違い（複数形など）を扱わない。
- 中に段落やリストを持つリスト項目の直下の文字は訳さない。
- リーダー表示は開いた時点のページの写しで、その後のページの変化は反映しない（開き直す）。本文を抜き出せないページでは開かず、「このページはリーダー表示にできません」と短く通知する。
- リーダー表示の Esc は、ページが拡張より先に window の capture で受け取る設定にしている場合はページにも届く。
- 文中に、名前に大文字や `_`・`.` を含む要素（SVG の `clipPath` など）がある段落は、文中の要素を外して文字だけで訳す（その要素は消える）。

## リリースの出し方

1. `package.json` と `src/manifest.json` の `version` を揃えて `main` に入れる。
2. `v<version>` のタグを push する（例: `git tag v0.1.0 && git push origin v0.1.0`）。Actions（`.github/workflows/release.yml`）が version の一致と `pnpm run check` を確かめ、zip を添付したドラフト Release を作る。
3. GitHub でドラフトの zip とリリースノートを確認して Publish する。

## ライセンス

MIT（`LICENSE`）
