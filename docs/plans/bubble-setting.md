# 原文の吹き出しを設定でオン・オフできるようにし、v0.2.0 としてリリースする

## 目的

置き換え表示で、訳した段落にマウスを乗せると出る原文の吹き出しを、設定画面でオフにできるようにする（既定はオン）。この変更を v0.2.0 としてリリースする。

## 要件・決定事項

ユーザー確認済み（2027-01-01）:

- 吹き出しを出すかどうかを設定で制御する。既定はオン。
- 設定は 1 つで、元のページとリーダー表示の中の両方の吹き出しに効く。
- この変更を v0.2.0 としてリリースする。

Root の決定:

- 設定のキーは `Settings.bubble: boolean`（`src/settings.ts`）、既定 `true`。`chrome.storage.local.get(DEFAULT_SETTINGS)` が未保存のキーを既定値で返すので、v0.1.0 からの利用者は何もしなくてもオンのまま（移行処理は要らない）。
- 設定画面（`src/options.html`・`src/options.ts`）の「表示方法」の `fieldset` の中、2 つのラジオの下に、チェックボックス 1 つ（`name="bubble"`、文言の目安「置き換えた段落にマウスを乗せると原文の吹き出しを出す」）を置く。既存の「保存」で他の設定と一緒に保存する。対訳表示ではもともと吹き出しが出ないので、対訳のときこの設定は効かない（無効化などの連動は付けない）。
- 反映は他の設定（送り方・表示方法）と同じく、次に翻訳モードをオンにしたときから（`toggleMode` の `loadSettings()`）。開いているページへの即時反映（`storage.onChanged`）は付けない。
- オフのとき、`startBubble` を呼ばない（リスナーを付けない）。吹き出しのない段落に `title` 属性などの代わりの表示は付けない。
- リリースは README「リリースの出し方」と `docs/plans/release-zip.md` の方式のまま: `package.json` と `src/manifest.json` の `version` を `0.2.0` に揃えて `main` に入れ、`v0.2.0` タグを push → `.github/workflows/release.yml` がドラフト Release と `browser-translator-v0.2.0.zip` を作る → ユーザーが GitHub で確認して Publish する。

確認済みの事実: `HEAD` は `v0.1.0` と同じコミットで `origin/main` と一致、作業ツリーは clean（v0.2.0 に入る変更はこの Plan のものだけ）。

## 制約・対象外

- ページとリーダーで別々の設定、吹き出しの遅延・色・位置の設定、ツールバーや右クリックメニューからの切り替え、開いているページへの即時反映は入れない。
- 吹き出しの動作そのもの（`src/bubble.ts`）は変えない。オンのときの動作は v0.1.0 と同じ。
- `release.yml`・`ci.yml`・依存は変更しない。changelog のファイルは作らない（リリースノートは `--generate-notes`）。
- `main` への push、`v0.2.0` タグの push は、それぞれ実行前にユーザーの許可を得る。Publish はユーザーが行う。ワークフローが失敗してタグを打ち直す場合、タグ・ドラフト Release の削除もユーザーの許可を得てから行う。

## 実装方針

1. `src/settings.ts`: `Settings` に `bubble: boolean`、`DEFAULT_SETTINGS` に `bubble: true`。
2. `src/options.html`・`src/options.ts`: チェックボックスの追加、`init` での反映、`submit` での保存（`data.get("bubble") !== null` 相当）。
3. `src/content.ts`: `toggleMode` → `start` → `translator` の options に設定を渡し、`showBubbles` の条件 `on && !bilingual` に加える。ページ用とリーダー用の `translator()` の両方に同じ値を渡す（`readerOpened` 側を忘れない）。
4. version: `package.json` と `src/manifest.json` を `0.2.0` に。
5. 文書（既存の構成に従う）:
   - `README.md`: 設定の表に行を追加（既定オン、両方に効く、次に翻訳モードをオンにしたときから）。「拡張の読み込みと使い方」と「表示方法」の行の吹き出しの記述に「設定でオフにできる」旨を足す。
   - `docs/designs/reader-mode.md`「原文の吹き出し」: 設定でオフにできること（既定オン、ページとリーダー共通）と最終更新日。
   - `.pi/skills/verify-project/SKILL.md` と `references/feature-map.md`: 下記の helper の更新に合わせて、吹き出しオフの手順・期待結果・証拠を該当箇所に足す。

## 完了条件

1. 設定画面にチェックボックスがあり、新しいプロファイルではオン。オフにして保存すると `chrome.storage.local` の `bubble` が `false` になり、設定画面を開き直してもオフのまま。
2. オフで翻訳モードをオンにすると、置き換えた段落にマウスを乗せても、元のページでもリーダーの中でも吹き出しが出ない。翻訳・オフでの復元は変わらない。
3. オン（既定・未保存）では、元のページとリーダーの中の吹き出しが v0.1.0 と同じに出る（既存の `bubble*` の check がすべて true）。
4. `pnpm run check` が成功する。README・設計文書・検証 Skill が更新されている。
5. `package.json`・`src/manifest.json` が `0.2.0`。`v0.2.0` タグの push で release ワークフローが成功し、`browser-translator-v0.2.0.zip`（直下の `manifest.json` の version が `0.2.0`）を添付したドラフト Release ができている。
6. ユーザーに Release のドラフトの URL を示し、Publish を依頼した（Publish 自体はユーザー）。

## 動作確認方法

- 保証対象: 設定の保存と読み直し、オフでページ・リーダーとも吹き出しが出ないこと、既定（オン）で既存の吹き出しの動作が変わらないこと、version とタグの一致・ドラフト Release と zip。
- 対象外: 吹き出しの見た目（色・フォント・位置。変更しない）、内蔵エンジン・React のページ・表・Draft.js・接続エラーなど今回触れない機能、Chrome Web Store。
- 自動テスト: 追加しない。追加する分岐は設定値 1 つの `&&` だけで、既存の unit test（`test/`）は DOM・`chrome.storage` を扱わず、ここだけのために fake を作らない。TDD は不採用。`pnpm run check`（format・lint・typecheck・既存 test・build）は通す。
- 直接確認（既存の検証 Skill `.pi/skills/verify-project/SKILL.md`。ローカル LLM の手順 1〜3・5・7a・9・10 と Feature Map「置き換え翻訳」「リーダーの中の翻訳・吹き出し」「設定画面」）:
  1. 既定（オン）の回帰: `node scripts/verify-translate.ts translate $EVID --server=…` と `node scripts/verify-reader-translate.ts replace $EVID --server=…` が exit 0、`checks` がすべて true（`bubble*` を含む）。
  2. オフ: 設定画面でチェックを外して保存し（`stored.bubble === false`、スクリーンショットにチェックの外れた設定画面）、元のページで訳した段落にマウスを乗せて 0.7 秒以上（既存の観測と同じ待ち）経っても吹き出しの host が 0、リーダーの中でも同じく 0。段落は訳されており、オフで DOM が戻る。
- 検証資産の適否・不足: 1 は既存の helper でそのまま実行できる。2 は不足: `scripts/extension.ts` の `applyOptions` はチェックボックスを操作できず、`verify-translate.ts`・`verify-reader-translate.ts` は吹き出しが「出る」ことだけを見る。Implementation で最小の更新を行う（初期対象: `applyOptions` に `bubble?: boolean`、`verify-translate.ts translate` と `verify-reader-translate.ts replace` に吹き出しオフで走らせる指定（例 `--no-bubble`）を足し、そのとき `bubble*` の check を「出ない」に替える。形は Implementation が決めてよい）。更新後は 1 と 2 の両方を再実行する。Skill・Feature Map の該当箇所も同時に直す。
- Implementation Root は現在の手段を再確認し、上の保証対象・対象外・期待結果を保ったまま、手段を具体化・補完する最小の helper / Skill の作成・更新を判断してよい（ここに挙げていない小さい helper の追加も、それだけでは再計画を要しない）。追加 install や利用者・共有環境の変更（GGUF の取得を含む。Skill の前提どおり無ければユーザーに確認）は無断で行わない。常駐の 8080 の llama-server や普段の Chrome プロファイルは使わない・止めない。保証・期待結果・製品の仕様を変える必要が出たら REPLAN_REQUIRED、許可範囲で成立しない不足は試した方法と再開条件を示して BLOCKED とし、未確認を成功扱いにしない。
- リリースの確認（Root、許可後）: `gh run view` でジョブ成功、`gh release view v0.2.0 --json isDraft,assets` で `isDraft: true` と zip、`gh release download` で一時ディレクトリに取得して `unzip -p … manifest.json` の version が `0.2.0`。zip を展開した拡張での再検証は行わない（同じコミットの `dist/` を上の直接確認で見ており、梱包の方式は v0.1.0 で確認済みのまま変えない）。
- 分担: Worker は実装・文書・helper の更新と `pnpm run check`、直接確認 1・2 の実行と証拠（`$EVID` の JSON・スクリーンショット・`run.md`）。Root は証拠とスクリーンショットの確認、受け入れ判断、push とタグ（許可後）、リリースの確認、後始末の確認（自分の llama-server の PID 停止、`bt-chrome-*` の一時プロファイルが残っていないこと、一時ディレクトリの削除）。
