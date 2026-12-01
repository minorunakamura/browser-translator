# Draft.js で書かれた記事（ログインした X の記事など）の翻訳

## 目的

Draft.js の読み取り専用エディタで表示された記事（ログインした状態の X の記事 https://x.com/addyosmani/status/2117512471930167377 など）を、今の段落と同じ仕組みで翻訳できるようにする。今は本文・見出し・箇条書きが 1 つも送られず、翻訳モードをオンにしても何も訳されない。

## 背景（調査・実験の結果）

- 利用者が Chrome DevTools でログインした状態の X の記事からコピーした `sample.html`（リポジトリのルート。Git 管理外、約 1MB）を、スクリプトを除いて Chrome で静的に表示して数えた（Probe）。
  - 記事は `div[data-testid="longformRichTextComponent"][contenteditable="false"]` の中の Draft.js。どのブロックも `<外側 data-block="true"> > div.public-DraftStyleDefault-block > span > span[data-text]` という形。
  - `.public-DraftStyleDefault-block` は 74 個。73 個は記事で、外側の内訳は `div` 57・`h2` 8・`li` 8。残りの 1 個はポストの入力欄（`div.notranslate.public-DraftEditor-content[contenteditable="true"]`）。英字を含むブロックは 72 個。
  - ブロックの中にある、文字の入ったブロック要素は、X がリンクを包む `div.css-g5y9jx > a` の 21 個だけ。`code`・`pre` はない。
- 今の拡張（`src/content.ts`）が訳さない理由:
  - 外側が `div` の本文は `PARAGRAPHS` に入っていない。
  - 外側が `h2`・`li` のブロックは、中に文字の入った `div` があるので、`isParagraph()` の `NESTED_BLOCKS` の判定で外れる。
  - そのため記事の英文は 1 つも送られない。
- ログインしていない状態でサーバーが返す HTML では、同じ記事が `p`・`h3`・`li` で書かれていて、今のままで訳せる（別の DOM）。
- リーダー表示: sample.html を Readability で取り出すと `p`・`li`・`h2` になり、Draft.js のブロックは残らない。リーダーの中の翻訳は今のままで訳せる。
- `.public-DraftStyleDefault-block` は Draft.js（Meta の React 用リッチテキストエディタのライブラリ）がブロックごとに出力するクラスで、X 独自のものではない。Draft.js はほとんどが入力欄として使われる。
- 確認できないこと: X の React が、翻訳で書き換えたブロックを描き直すかどうか。ログインした X は、検証の制約（利用者の Chrome・アカウントを使わない）のため自動では開けない。

## 要件・決定事項

1. **Draft.js のブロックを段落の対象にする**: `.public-DraftStyleDefault-block` を段落の対象に足す（置き換え表示と対訳表示の両方）。
   - `div` を一般的に対象にはしない（ユーザー判断）。X 専用のクラス（`css-…`）、`data-testid`、URL での判定は入れない（Draft.js の DOM の決まりに合わせる。ユーザー判断）。
   - 外側の `h2`・`li` は、中に文字の入ったブロックを含むので、今の規則のまま飛ばされる（二重には送らない）。
   - 対訳表示でも訳す（Root の判断）。表のセルと違い、高さが極端に増える理由はなく、普通の段落と同じ扱いでよい。
2. **Draft.js のブロックの中の `div` は段落の区切りとみなさない**: `.public-DraftStyleDefault-block` の段落では、`NESTED_BLOCKS` のうち `div` を中のブロックとして数えない。ほかの段落の判定は変えない。
3. **編集できる要素の中は訳さない（すべての段落）**: `isContentEditable` が true の要素（`contenteditable="true"` などの中）は段落の対象にしない。Draft.js の入力欄のほか、Gmail の作成画面など、入力欄の中の `p` も書き換えなくなる（ユーザー判断 A）。読み取り専用の Draft.js（`contenteditable="false"`）は `isContentEditable` が false なので訳す。
4. ページがあとから足したり書き換えたりしたブロックも、今の MutationObserver の仕組み（`touchedParagraphs` は `translator` が選んだセレクタを使う）で拾う。新しい仕組みは足さない。

## 制約・対象外

- リーダー表示（`src/reader.ts`）は変えない（Readability の出力に Draft.js のブロックは残らない）。
- 送り方・表示方法・用語集・タグの仕組み・`background.ts`・設定は変えない。新しい設定は足さない。
- X の React がブロックを描き直したときの見た目の崩れや、元の英文に戻ることへの専用の対策は作らない（手での確認で問題が見つかったら、別に計画する）。
- Draft.js 以外のエディタ（Lexical・ProseMirror など）の読み取り専用表示は対象外。
- `sample.html` そのものはコミットしない（ログインした状態の情報を含むため）。

## 実装方針

- `src/content.ts`
  - `PARAGRAPHS` と `BILINGUAL_PARAGRAPHS` に `.public-DraftStyleDefault-block` を足す（定数の名前・セレクタの書き方は実装で決める）。`NESTED_BLOCKS` は `PARAGRAPHS` から作られるので、このクラスも中のブロックに数えられるが、Draft.js のブロックは入れ子にならないので影響はない。
  - `isParagraph()`:
    - 中のブロックの判定で、`el` が Draft.js のブロックのときは `div` を数えない。
    - `el.isContentEditable` が true なら false を返す。
  - ほかの関数は変えない。
- `scripts/verify-react.ts:73` に直接書かれた `NESTED_BLOCKS` と同じセレクタを、新しい `NESTED_BLOCKS` に合わせる（react.dev の結果は変わらない）。
- fixture: `test/fixtures/draftjs-article.html` を足す（数 KB）。`sample.html` の DOM の形（`longformRichTextComponent`・`data-block`・`public-DraftStyleDefault-block`・`span[data-text]`・リンクを包む `div.css-g5y9jx > a`）を保ち、次の部分だけを残す。外側が `div` の本文 数段落（リンクを包んだものを含む）、外側が `h2` の見出し、外側が `li` の箇条書き、画像だけのブロック（`section`）、ポストの入力欄の Draft.js（`contenteditable="true"`、英文 1 段落）。アカウント名・おすすめ欄・スクリプト・ログインに関わる情報は入れない。Draft.js 以外の確認用に、`contenteditable="true"` の `div` の中の `<p>`（英文）も 1 つ入れる。
- 検証 helper: `scripts/verify-draftjs.ts` を足す（下の「動作確認方法」）。既存の `cdp.ts`・`extension.ts`（`applyOptions`・`recordWorkerRequests`）を使う。fixture は helper の中で、Node の `http` を自分のポート（空いた 127.0.0.1 の高い番号）で起動して配り、終了時に閉じる。
- 文書:
  - `docs/designs/browser-translator.md` の「抽出とタグ」の対象の行に、Draft.js のブロック（`.public-DraftStyleDefault-block`）と、その中の `div` を区切りとみなさないこと、編集できる要素の中を訳さないことを書く。
  - `README.md` の翻訳モードの説明（今の 80 行目の箇条書き）に、Draft.js で書かれた記事（ログインした X の記事など）も訳すこと、入力欄の中は訳さないことを 1 行で足す。
  - 検証 Skill: `.pi/skills/verify-project/references/feature-map.md` に「Draft.js の記事・入力欄」の節を足し、`SKILL.md` の手順（7b の後）と helper の一覧に `verify-draftjs.ts` を足す。手での確認（ログインした X）の節も Map の「（手動）」の節の形式で足す。

## 完了条件

- fixture を置き換え表示で訳すと、記事の Draft.js のブロック（外側が `div`・`h2`・`li`）のうち英字を含むものがすべて送られ、目印 `translated` 付きの日本語になり、⚠ がない。外側の `h2`・`li`・`div[data-block]` は送られない（各ブロックは 1 回だけ送られる）。
- リンクを包んだ段落では、訳文の中に元の `a`（`href` が同じ）が残る（タグが合わずに文字だけになった場合は ⚠ にならず訳されていればよいが、その数を記録する）。
- ポストの入力欄の Draft.js のブロックと、`contenteditable="true"` の中の `<p>` は送られず、DOM が翻訳前のまま。
- 対訳表示では、記事のブロックの中に訳文（`lang="ja"` の差し込み）が足され、入力欄には足されない。
- 翻訳モードをオフにすると、fixture の DOM が翻訳前に戻る（目印 0）。
- `pnpm run check` が通る。既存の検証（基準ページの置き換え・対訳、react.dev の置き換え、表・定義リスト・図のキャプションの置き換え・対訳）が通る。
- **手での確認（利用者がログインした X で 1 回。受け入れの条件。ユーザー判断）**: `dist/` を読み込んだ Chrome でログインした X の記事（上の URL）を開き、置き換えと対訳でそれぞれボタンを押す。本文・見出し・箇条書きが日本語になること、スクロールしても X の描き直しで元の英文に戻り続けないこと、オフで原文に戻ること、ポストの入力欄に打った英文が書き換わらないことを見る。結果（見えたこと・問題）を `run.md` に書く。

## 動作確認方法

### 保証する対象と対象外
- 保証: Draft.js のブロックを訳すこと、その中のリンクを包む `div` で外れないこと、外側の `h2`・`li` を二重に送らないこと、編集できる要素の中を訳さないこと（Draft.js 以外を含む）、対訳表示、オフで元に戻ること、既存のページの結果が変わらないこと（回帰）。
- 対象外（自動）: X の React の描き直しへの耐性（手での確認で見る）、訳文の文言・品質、内蔵エンジン（判定は content script の中で、エンジンに依らない）、リーダー表示（変えない）。

### 自動テストと TDD
- 変更は DOM の判定（`isParagraph` とセレクタ）だけで、`src/text.ts` に足す純粋な関数はない。content script の DOM のテストの仕組みはなく、新しく作らない（jsdom などの依存も足さない）。そのため自動テストは足さず、TDD も使わない。下の実動作確認で見る。
- `pnpm run check`（既存の自動テスト・lint・型・ビルド）は通す。

### 実動作確認（検証 Skill `verify-project`）
- 既存の手段で足りる部分（回帰）: `.pi/skills/verify-project/SKILL.md` の手順 1〜3（版の記録・ビルド・自分のポート 18080 の llama-server）、手順 5（`verify-translate.ts translate`）、手順 6（`bilingual`）、手順 7（`verify-react.ts replace`）、手順 7b（`verify-tables.ts replace` と `bilingual`）。手順 9・10 の記録と後始末も同じ。`isParagraph` の変更はすべての段落に効くため、これらで今までの結果が変わらないことを見る。
- 不足: Draft.js の DOM を確かめる helper・ページ・Feature Map の節がない。最小の補完として fixture と `scripts/verify-draftjs.ts` と Map の節を作る（Implementation で作り、同じ run で実行する）。
  - `verify-draftjs.ts <replace|bilingual> <evidenceDir> --server=<url>`: fixture を自分のポートの HTTP で配り、設定画面で URL と表示方法を保存し、ページを開いてツールバーのボタン（`Extensions.triggerAction`）を押し、送信が止まるまで待つ。各 Draft.js のブロック・外側の要素・入力欄・`contenteditable` の `<p>` の前後の文字・目印・⚠・差し込みと、service worker の送信（`recordWorkerRequests`）の原文を記録し、上の完了条件を `checks` にする（送ったかどうかの照合は `verify-tables.ts` と同じく `src/text.ts` の `toTagged`・`toPlain` を使う）。オフにして DOM が戻ることも見る。スクリーンショットを残す。exit 0 で `draftjs-<display>.json` の `checks` に false がない。
- 手での確認: 上の完了条件の「手での確認」を、利用者が自分の Chrome とアカウントで行う。Agent は利用者の Chrome・アカウント・Cookie を使わず、手順を示して結果を受け取り、`run.md` に書く。
- 証拠: `.pi/verification-evidence/<run>/` に各 helper の JSON とスクリーンショット、`run.md`。自分が起動した llama-server と fixture の HTTP だけを PID で止め、一時プロファイルが残っていないことを確かめる。8080 の llama-server には触らない。
- Worker / Root の分担: Worker が実装・fixture・helper の作成と実行・`run.md` を行う。Root は差分と証拠（JSON・スクリーンショット）を直接確かめ、利用者の手での確認の結果を受け取って受け入れを判断する。helper の成功を Root の確認の代わりにしない。
- 手段の具体化の裁量: Implementation の Root は、上の保証対象・期待結果を変えない範囲で、fixture の中身、helper の作り方・待ち方・ポートの選び方を具体化・補完してよい。追加のインストールや、利用者の Chrome・常駐の llama-server を使うことはしない。成り立たないときは理由と再開条件を示して止める。
