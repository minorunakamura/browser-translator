# 表のセル・定義リスト・図のキャプションの翻訳と、訳さない段落の判定

## 目的

表のセル（`td`・`th`）、定義リスト（`dt`・`dd`）、図のキャプション（`figcaption`）に直接書かれた英文を、今の段落と同じ仕組みで訳す。
あわせて、送っても訳文が変わらない段落（`code` だけのもの）と、誤訳される識別子（大文字だけの1語、リンク先の名前と同じファイル名など）を送らないようにし、無駄な送信と誤訳を減らす。

## 再計画での変更点（2026-11-30、REPLAN_REQUIRED）

- 追加: 要件 3b（表で並べたコードの行を送らない。規則・適用範囲はユーザー判断）と、その完了条件・実動作確認（gist と GitHub の古い diff 表示を既定のページに足す）。理由は「背景」の再計画の項。
- 追加: 部分実装へのレビューで採用済みの指摘（`isNamedLinkCell` でコメントノードを数えない、`verify-tables.ts` で `src/text.ts` の `toTagged` を import する、`dtTranslated` の check、Feature Map にセルの中の `<p>` は訳される旨）を Implementation の範囲に含める。
- それ以外の要件・決定事項・対象外は承認済みの版のまま。既存の未コミット変更・部分実装（ブランチ `feat/table-cells`）を保持して続ける。

## 背景（調査・実験の結果）

- 今の対象は `p, li, h1〜h6`（`src/content.ts` の `PARAGRAPHS`）だけで、セルに直接書かれた文字は訳されない。`<p>` や `<li>` を含むセル・`dd` は、今もその中の段落が訳される。設計書（`docs/designs/browser-translator.md` の「抽出とタグ」）には「`p`、`li`、見出しなど」とだけあり、表を外す判断の記録はない。
- 実験 1（`.pi/verification-evidence/table-exp-20261130T135823/`、GitHub の durable の README、0.8B、llama-server）: `td, th` を足すと README の表の 90 セルのうち 53 が訳され、⚠ は 0。リクエストは 356 → 446。対訳表示では表の高さがほぼ 2 倍（3816 → 7176px）。リンクのファイル名 `28-sandbox-per-conversation` が「1会話あたり28個のサンドボックス」、`30-reload-and-restart` が「30-リロードして再起動」と訳された（35 個のうち 2 個）。
- 実験 2（`.pi/verification-evidence/values-exp-20261130T141821/`、MDN の等価比較・単位・`Array.prototype.map`、Wikipedia の HTTP）: `<code>null</code>`・`<code>✅ true</code>` だけのセルは 143 回送られ、すべて原文のまま返った（等価比較のページで送信 584 → 746）。`DELETE`・`CONNECT`・`OPTIONS`・`QUERY` が「削除」「接続」「オプション」「クエリ」と訳された（`GET`・`POST` などは残った。結果は安定しない）。説明文のセル・`dt`・`dd`・`figcaption` は自然に訳された。
- Probe（判定規則だけを実ページに当てはめて数えた。翻訳はしていない）: 「リンク1つだけで、その文字が `href` に含まれる」をすべての段落に当てはめると、react.dev の目次（`Writing markup with JSX`）、Wikipedia の表の見出し（`Request methods`）、図のキャプション（`Tim Berners-Lee`）など、今は正しく訳されている文も飛ばしてしまう（Wikipedia で 344 段落）。セルの中、かつ空白を含まない1語に絞ると、当たるのは GitHub のファイル名 34 個と Wikipedia の `Proprietary`・`Khronos` の 2 個だけ。`code` だけ・大文字1語の規則は、基準ページと react.dev では 0 個で、当たるのは値（`null` など）と略語・識別子（`HTTPS`・`DELETE`・`MIT`）だけ。
- 再計画（REPLAN_REQUIRED、2026-11-30）: Implementation の実動作確認で、GitHub の gist（https://gist.github.com/mbostock/1353700 ）のように `pre`・`code` を使わず `<table class="highlight">` の `td.blob-code` にコードを1行ずつ並べるページでは、置き換え表示でコードの行が送られ書き換わった（0.8B で 121 行中 11 行。`Math.abs`→`数学.abs`、`<form>`→`<フォーム>`、`top: 1em;`→`上: 1em;`。証拠 `.pi/verification-evidence/wi29-gist-20261130T220108/tables-replace.json`）。ユーザーは「翻訳されるとまったく理解できないものになる」と判断した。
- Probe（再計画。判定だけを実ページに当てはめて数えた。翻訳はしていない）: 「`td, th` の、`code` の外にある英字のテキストノードがすべて、計算済みスタイルで空白を保つ要素（`white-space-collapse` が `preserve` か `break-spaces`）の中にある」に当たったのは、gist 1353700 のコード 112 行（`td` そのものが `white-space: pre`）、gist 3883245 のコード 50 行（同じページの CSV の表 1282 セルは当たらない）、GitHub の古い diff 表示（https://github.com/d3/d3-array/pull/250/files ）のコード 70 行（中の `span.blob-code-inner` が `pre`）だけ。durable README、MDN 3 ページ、Wikipedia 4 ページ（HTTP・ステータスコード一覧・構文比較・ASCII）、Python の `stdtypes`、RFC 9110、Stack Overflow、Hacker News、react.dev では 0 個。

## 要件・決定事項

1. **対象を広げる**: 段落の対象を `p, li, h1, h2, h3, h4, h5, h6, td, th, dt, dd, figcaption` にする。
   - 中に文字のあるブロック（`NESTED_BLOCKS`）を含む要素を飛ばし、内側を訳す今の規則はそのまま使う。`NESTED_BLOCKS` は `PARAGRAPHS` を含むので、`<p>` を含むセル・`dd` は今までどおり中の `<p>` を訳す。中に表を含むセルは飛ばし、内側の表のセルを訳す。
2. **送らない段落（すべての段落に当てはめる）**:
   - `code` の外の文字に英字がない段落（例: `<code>null</code>`、`<code>✅ true</code>`）。
   - `code` の外の文字が、空白を含まない大文字だけの1語（数字・`_`・`-` を含んでよい）の段落（例: `DELETE`、`HTTPS`、`JSONL`）。略語は訳しても変わらないので、送らなくても失うものはない。
3. **送らない段落（`td, th, dt, dd, figcaption` だけに当てはめる）**: 中身がリンク（`a`）1つだけで、その文字が空白を含まない1語で、`href` の中に含まれる段落（例: `28-sandbox-per-conversation` → `…/28-sandbox-per-conversation.ts`）。比べるときは、大文字と小文字の違いを無視し、`href` はパーセントエンコードを戻してから比べる。
3b. **送らない段落（`td, th` だけ。再計画で追加）**: 表で並べたコードの行。セルの中で `code` の外にある英字を含むテキストノードが1つ以上あり、それらが**すべて**、計算済みスタイルの `white-space-collapse` が `preserve` か `break-spaces` の要素（つまり `white-space: pre / pre-wrap / break-spaces`）の中にあるセルは送らない（原文のまま、⚠ も付けない）。
   - サイトを限定しない（すべてのサイトの `td, th` に当てはめる）。GitHub のクラス名（`table.highlight`・`.blob-code`）や等幅フォントは判定に使わない（ユーザー判断）。
   - `p, li`、見出し、`dt, dd, figcaption` には当てはめない（チャットやコメントの普通の文章も `pre-wrap` のことが多いため）。
   - 受け入れる前提: コードの中のコメント（`// frame of reference` など）も訳されない（`pre` の中と同じ）。空白を保つ指定の普通の文章の表があれば訳されない（Probe の 16 ページでは見つからなかった。見つかったら規則を見直す）。
4. **対訳表示では表のセルを訳さない**: 表示方法が対訳のとき、`td, th` は段落の対象にしない（`dt, dd, figcaption` は対訳表示でも訳す）。置き換え表示では `td, th` も訳す。リーダーの中の翻訳も同じ表示方法に従う。
5. 送らない段落は、今の「英字がない段落」と同じく、翻訳の対象にしない（⚠ の目印も付けない）。ページがあとから書き換えたときの判定（`collect` の `isParagraph`）にも同じ規則が効く。

## 制約・対象外

- 1語でない識別子、文の中のリンクの識別子、`li` の中の固有名詞の誤訳（Wikipedia のナビボックスの `Dolphin → イルカ` など。今の実装でも起きる）は防がない。
- 頭文字だけを大文字で書いた普通の単語（`Note` など）や、HTML に大文字で書かれた普通の単語（`NOTE`・`YES`）の扱いは、2 の規則の結果のまま（後者は訳さない）。
- 対訳表示での表の新しい見せ方（セルの中に小さく出すなど）は作らない。
- 表示方法・送り方・用語集・タグの仕組み・`background.ts` は変えない。新しい設定は足さない。
- `pre`・`code` を使わず、空白を保つ指定もないコードの表（もしあれば）は防がない。`td, th` 以外の要素に空白を保つ指定で書かれたコードも、3b の対象外。
- 訳文の品質の定量評価、2B のモデル、内蔵エンジンでの表の比較は対象外。

## 実装方針

- `src/content.ts`
  - `PARAGRAPHS` に `td, th, dt, dd, figcaption` を足す。対訳表示用に `td, th` を除いたセレクタを用意し、`translator()` の中で `bilingual` に応じて使い分ける。`PARAGRAPHS` を直接使っている `touchedParagraphs()`・`resume()`・`isParagraph()`（`NESTED_BLOCKS` 経由）に、`translator` が選んだセレクタが届くようにする（モジュールの定数から `translator` の引数・局所変数へ）。
  - `isParagraph()` の最後の判定（今は `/[A-Za-z]/.test(textOf(el))`）を、`code` の外の文字（`textOf` と同じたどり方で `code` 要素を飛ばして集めたもの）を使う判定に置き換える。セルの要素のときだけ、子がリンク1つかを調べ、リンクの文字と `href` を判定に渡す。
  - 3b: `isParagraph()` に、`td, th` のときだけ「表で並べたコードの行」かを調べる判定を足す（`textOf` と同じく拡張が挿入した要素と `code` を飛ばし、英字を含むテキストノードの親要素の `getComputedStyle(...).whiteSpaceCollapse` を見る）。計算済みスタイルを使うので `content.ts` に置く（`text.ts` には置かない）。
  - 部分実装に対するレビューの採用済み指摘: `isNamedLinkCell` は子を数えるときコメントノードを数えない（要素とテキストノードだけを見る）。
- `src/text.ts`（DOM を持たない純粋な判定。既存の `text.ts` の役割に合わせる）
  - 2 の判定（`code` の外の文字を受け取り、送るかを返す）と、3 の判定（リンクの文字と `href` を受け取り、名前が `href` に含まれるかを返す）を足す。名前は実装で決める。
- `scripts/verify-react.ts:73` に直接書かれている `NESTED_BLOCKS` と同じセレクタを、新しい `NESTED_BLOCKS` に合わせる。基準ページ・react.dev の照合の候補（`p`・`li`・見出し）は変えない（Probe で、両ページで新しい規則に当たる段落は 0）。
- 文書:
  - `docs/designs/browser-translator.md` の「抽出とタグ」の対象の行を、新しい対象・送らない段落・対訳表示で表を外すことに更新する。
  - `README.md` の翻訳モードの説明に、表のセル・定義リスト・図のキャプションも訳すこと、対訳表示では表を訳さないことを 1 行で足す。
  - 設計書と README には、表で並べたコードの行（空白を保つ指定のセル）を訳さないことも書く。
  - 検証 Skill の Feature Map（`.pi/skills/verify-project/references/feature-map.md`）に「表・定義リスト・図のキャプション」の節を足し、`SKILL.md` の手順と helper の一覧に新しい helper を足す。Map の節には、セルの中の `<p>` は（セルではなく）段落として訳されること（採用済みのレビュー指摘）と、表で並べたコードの行を訳さないことも書く。
- 検証 helper: `scripts/verify-tables.ts` を足す（下の「動作確認方法」）。実験で使った `.pi/verification-evidence/table-exp-20261130T135823/table.ts` と `values-exp-20261130T141821/run.ts` を元にしてよい。既存の `cdp.ts`・`extension.ts`（`applyOptions`・`recordWorkerRequests`）を使う。ページの中で送る形を再現する部分は、手書きの複製ではなく `src/text.ts` の `toTagged` を import して使う（採用済みのレビュー指摘。ページで評価する式に関数の本文を埋め込むなど、方法は Implementation で決める）。

## 完了条件

- 置き換え表示で、GitHub の durable の README の表の説明の列（`Notes`・`Shows`）のセルが日本語になり、⚠ がない。
- 同じ表のファイル名のリンクのセル（`13-chat`〜`47-fit-images`）は送られず、原文のまま。
- MDN の等価比較の表の `code` だけのセル（`null`・`✅ true` など）は送られない。
- Wikipedia の HTTP の `DELETE`・`CONNECT` などの1語の `dt`・`th` は送られず、原文のまま。`Request methods`（リンクの見出し）・`Tim Berners-Lee`（図のキャプション）・`Yes`/`No` のセル・`dd`・`figcaption` は訳される。
- 置き換え表示で、gist（https://gist.github.com/mbostock/1353700 ）と GitHub の古い diff 表示（https://github.com/d3/d3-array/pull/250/files ）の、表で並べたコードの行のセル（3b に当たるセル）が1つも送られず、原文のまま。上の durable・MDN・Wikipedia の確認したセルは 3b に当たらない（今までどおりの結果）。
- 置き換え表示で、文の `dt`（Wikipedia の HTTP など）が訳される（採用済みのレビュー指摘の `dtTranslated` の check）。
- 対訳表示では `td, th` の中に訳文が足されず、`dt, dd, figcaption` には足される。
- 翻訳モードをオフにすると、セルを含めて DOM が翻訳前に戻る（目印が 0）。
- `pnpm run check` が通り、既存の検証（基準ページの置き換え・対訳、react.dev の置き換え、リーダーの中の翻訳の置き換え）が通る。

## 動作確認方法

### 保証する対象と対象外
- 保証: 段落の対象の追加、送らない段落の判定（2・3・3b）、対訳表示で表を外すこと、オフで元に戻ること、既存の段落の翻訳が変わらないこと（回帰）。
- 対象外: 訳文の文言・品質、2B のモデル、内蔵エンジンで表を訳したときの結果（判定は content script の中で、エンジンに依らない）。

### 自動テスト（TDD を採用する範囲）
- `src/text.ts` に足す 2 つの純粋な判定だけを、`test/text.test.ts` で test-first にする（実験で分かった例をそのままテストにできるため）。公開インターフェースは、`text.ts` から export する判定関数。
  - 送る: `Nothing is persisted.`、`Centimeters`、`Yes`、`HTML basics (study …)`、`thisArg Optional`。
  - 送らない（2）: 空文字（`code` だけ）、`✅`、`DELETE`、`HTTPS`、`X-FORWARDED-FOR` のような大文字と `-` だけの1語。
  - 名前が `href` に含まれる（3）: `28-sandbox-per-conversation` と `/…/test/examples/28-sandbox-per-conversation.ts`、`Proprietary` と `https://en.wikipedia.org/wiki/Proprietary_software`、パーセントエンコードされた `href`。含まれない: `Request methods`（空白を含む）、`Blink-based` とそれを含まない `href`。
- 3b（表で並べたコードの行）は計算済みスタイルを使う DOM の判定なので、自動テストにせず TDD も使わない。下の実動作確認で見る。
- DOM を使う部分（`isParagraph`・セレクタの切り替え）は自動テストにしない（content script の DOM のテストの仕組みがなく、新しく作らない）。下の実動作確認で見る。

### 実動作確認（検証 Skill `verify-project`）
- 再計画前の run（`.pi/verification-evidence/wi29-20261130T210125/`・`wi29-gist-20261130T220108/`）は変更前の差分の結果なので、受け入れの証拠に流用しない。改訂後の差分で下の確認をやり直す。
- 既存の手段で足りる部分: `.pi/skills/verify-project/SKILL.md` の手順 1〜3（版の記録・ビルド・自分のポート 18080 での llama-server）、手順 5（`verify-translate.ts translate`）、手順 6（`bilingual`）、手順 7（`verify-react.ts replace`）、手順 7a（`verify-reader-translate.ts replace`、基準ページ）を回帰の確認として実行する。手順 9・10 の記録と後始末も同じ。
- 不足: 表・定義リスト・図のキャプションを確かめる helper と Feature Map の節がない。最小の補完として `scripts/verify-tables.ts` と Map の節を作る（Implementation で作り、同じ run で実行する）。
  - `verify-tables.ts <replace|bilingual> <evidenceDir> --server=<url> [pageUrl...]`: 設定画面で URL と表示方法を保存し、各ページを開いてツールバーのボタン（`Extensions.triggerAction`）を押し、スクロールしながら送信が止まるまで待つ。`td, th, dt, dd, figcaption` の前後の文字・目印・⚠ と、service worker の送信（`recordWorkerRequests`）の原文を記録し、上の完了条件を `checks` にする。オフにして DOM が戻ることも見る。表のスクリーンショット（表の範囲で切り出す）を残す。
  - 各セルの記録に、3b の判定（ページの中で計算済みスタイルから求めた「表で並べたコードの行か」）を足す。check: 3b に当たるセルが1つも送られず原文のまま（gist・古い diff）、確認対象の説明のセル・`dt`・`dd` などは 3b に当たらない（durable・MDN・Wikipedia）、文の `dt` が訳される（`dtTranslated`）。
  - 既定のページ: GitHub の durable（https://github.com/earendil-works/pi/tree/main/packages/durable ）、MDN の等価比較、Wikipedia の HTTP、gist（https://gist.github.com/mbostock/1353700 ）、GitHub の古い diff 表示（https://github.com/d3/d3-array/pull/250/files ）。gist と古い diff は `replace` で確かめる（対訳表示では `td, th` をもともと訳さない）。外部のページなので、内容が変わって条件に当たるセルがなくなったときは、その check を失敗にせず「対象なし」と記録する（期待値をゆるめて成功にはしない）。
- 証拠: `.pi/verification-evidence/<run>/` に各 helper の JSON とスクリーンショット、`run.md`。自分が起動した llama-server だけを PID で止め、一時プロファイルが残っていないことを確かめる。8080 の llama-server には触らない。
- Worker / Root の分担: Worker が実装・テスト・helper の作成と実行・`run.md` を行う。Root は差分と証拠（JSON・表のスクリーンショット）を直接確かめて受け入れを判断する。helper の成功を Root の確認の代わりにしない。
- 手段の具体化の裁量: Implementation の Root は、上の保証対象・期待結果を変えない範囲で、helper の作り方や待ち方を具体化・補完してよい。追加のインストールや、利用者の Chrome・常駐の llama-server を使うことはしない。成り立たないときは理由と再開条件を示して止める。
