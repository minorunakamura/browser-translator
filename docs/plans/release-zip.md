# ビルド済み拡張を GitHub Releases で配布する

## 目的

issue #34（https://github.com/minorunakamura/browser-translator/issues/34 「pnpm でビルドしないと使えません！」）に応え、Node.js / pnpm がなくても使えるよう、ビルド済みの拡張（`dist/` の中身）を zip にして GitHub Release に添付する。

## 要件・決定事項

ユーザー確認済み（2026-12-04）:

- 配布方法: `v*` タグの push で動く GitHub Actions ワークフロー `.github/workflows/release.yml` が、ビルドした拡張を zip にして Release に添付する。
- Release は **ドラフト** で作る（`gh release create --draft`）。リリースノートは `--generate-notes`。ユーザーが GitHub 上で zip とノートを確かめてから手動で Publish する。
- 初回リリースは version を変えず `v0.1.0`（`package.json`・`src/manifest.json` とも `0.1.0`）。
- リポジトリに MIT の `LICENSE` を追加する。著作権表記は `Copyright (c) 2026 minorunakamura`。
- Release を Publish した後、issue #34 に Release のリンク付きで返信して close する（実行前にユーザーへ確認する）。

Root の決定（配布の条件・安全のため）:

- zip の名前は `browser-translator-v<version>.zip`。zip の直下に `manifest.json` が来る（展開したフォルダをそのまま「パッケージ化されていない拡張機能を読み込む」で選べる）。
- zip には `dist/` の中身に加えて、ライセンス文を入れる。バンドル後の `dist/*.js` と `wllama.wasm` にはライセンス表記が残らないため、同梱しないと MIT / Apache-2.0 の配布条件を満たさない。
  - `LICENSE`（本リポジトリ、MIT）
  - `node_modules/@wllama/wllama/LICENCE`（MIT）
  - `node_modules/@mozilla/readability/LICENSE.md`（Apache-2.0）
  - llama.cpp（MIT、`wllama.wasm` に含まれる）のライセンス文。npm パッケージに含まれないため、llama.cpp リポジトリ（https://github.com/ggml-org/llama.cpp の `LICENSE`）の本文をリポジトリにコミットして同梱する（置き場所は Implementation が決める。例: `licenses/llama.cpp-LICENSE`）。
  - zip 内のファイル名は依存ごとに区別できるようにする（例: `licenses/wllama-LICENCE`, `licenses/readability-LICENSE.md`, `licenses/llama.cpp-LICENSE`）。
- ワークフローはタグ名（`v` を除く）と `package.json`・`src/manifest.json` の `version` が一致しなければ失敗し、Release を作らない。
- ワークフローは `pnpm run check`（build を含む）が成功した場合だけ zip と Release を作る。
- 新しい Action は追加しない。既存 `ci.yml` と同じ SHA 固定の `actions/checkout`・`pnpm/action-setup`・`actions/setup-node`（Node 24、`cache: pnpm`）、`pnpm install --frozen-lockfile` を使い、zip はランナーの `zip`、Release はランナー標準の `gh`（`GH_TOKEN: ${{ github.token }}`）で作る。
- `permissions: contents: write` はこの release ワークフローだけに付ける（`ci.yml` は `contents: read` のまま）。

## 制約・対象外

- Chrome Web Store への公開、署名付き `.crx`、自動の version 更新・changelog 生成ツールは入れない。
- `ci.yml`・`package.json` の scripts・依存は変更しない（梱包は workflow 内のシェルで行う）。
- `dist/` はコミットしない（`.gitignore` のまま）。
- 拡張の動作（`src/`）は変更しない。
- タグの push・Release の Publish・issue への返信と close は、それぞれ実行前にユーザーの許可を得る。

## 実装方針

1. `LICENSE`（MIT、`Copyright (c) 2026 minorunakamura`）を追加する。
2. llama.cpp の `LICENSE` 本文を改変せずリポジトリに追加する（取得元 URL は README の「依存」の節に記す）。
3. `.github/workflows/release.yml` を追加する: `on: push: tags: ['v*']` → checkout → pnpm → setup-node → install → version 一致の確認 → `pnpm run check` → `dist/` にライセンス文を加えて `browser-translator-<tag>.zip` を作る → `gh release create <tag> <zip> --draft --generate-notes --verify-tag`。
4. 文書更新（README のみ。既存の文書構成に従う）:
   - 「拡張の読み込みと使い方」に、Releases から zip を取得・展開し、`chrome://extensions` のデベロッパーモードで展開したフォルダを読み込む手順を先頭に追加する。ビルドして `dist/` を読み込む手順は「ソースからビルドする場合」として残す。「必要なもの」の Node.js / pnpm はソースからビルドするときだけ要る旨にする。
   - 更新時は新しい zip を展開して置き換え、`chrome://extensions` で再読み込みする旨（内蔵モデルは拡張の保存領域にあるため、同じフォルダを置き換えて再読み込みすれば取得し直さない見込み。未確認なら断定しない）。
   - リリースの出し方（version を `package.json` と `src/manifest.json` で揃えて `v<version>` タグを push → ドラフトを確認して Publish）を短く記す。
   - 「依存」の節に llama.cpp（MIT、`wllama.wasm` に含まれる）とライセンス文の同梱を追記し、末尾に「ライセンス: MIT（LICENSE）」を加える。

## 完了条件

1. `LICENSE`・llama.cpp のライセンス文・`.github/workflows/release.yml`・README の更新がある。
2. `actionlint` がエラー 0 件、ローカルで `pnpm run check` が成功する。
3. `main` に変更が入った後、`v0.1.0` タグの push でワークフローが成功し、`browser-translator-v0.1.0.zip` を添付したドラフト Release ができる。
4. その zip の直下に `manifest.json`（version `0.1.0`）・`background.js`・`content.js`・`options.js`・`offscreen.js`・`options.html`・`offscreen.html`・`wllama.wasm` と 4 つのライセンス文がある。
5. zip を展開したものを Chrome に読み込んで拡張が動く（下記の直接確認）。
6. ユーザーが Publish した後、issue #34 に Release のリンク付きで返信して close した（ユーザーの許可のうえ）。

## 動作確認方法

- 保証対象: release ワークフローの構文、タグ push からドラフト Release と zip の添付までが成功すること、version 不一致で失敗すること（ロジックの確認）、zip の中身と構成、zip を展開した拡張が Chrome で読み込めて内蔵エンジンで翻訳できること、README の手順の正しさ。
- 対象外: ローカル LLM（llama-server）経由の翻訳・リーダー表示など拡張の機能全般（`src/` を変えないため）。Chrome Web Store。
- 自動テスト: 追加しない（ワークフローと文書だけの変更）。TDD は不採用。
- 直接確認:
  1. `actionlint .github/workflows/release.yml` → エラー 0 件。`pnpm run check` → 成功。
  2. version 確認と梱包のシェルをローカルで同じ内容で実行して（例: 一時ディレクトリで）、zip の中身を `unzip -l` で確認する。version 不一致（例: タグ名を `v0.0.0` として実行）で失敗することも確かめる。
  3. ユーザーの許可を得て `main` に push 後、`v0.1.0` タグを push する。`gh run view --log` でジョブ成功、`gh release view v0.1.0 --json isDraft,assets` で `isDraft: true` と zip の添付を確認する。
  4. `gh release download v0.1.0` で zip を一時ディレクトリに取得し、`unzip -l` で完了条件 4 を確認する。
  5. 展開した拡張の実動作: 既存の検証 Skill `.pi/skills/verify-project/SKILL.md` の内蔵エンジンの確認（`scripts/verify-builtin.ts`: モデルなしの案内・モデルの取得・offscreen document での翻訳）を使う。helper は `dist/` を読み込むため、手元の `dist/` を一時退避して zip の展開物に置き換えて実行し、終わったら `pnpm run build` で戻す。期待結果は Skill の内蔵エンジンの期待結果と同じ。
- 検証資産: 上記 5 は既存の verify-project Skill と `scripts/verify-builtin.ts` で会話履歴なしに実行できる（読み込むディレクトリを置き換える手順だけ今回の Plan に記載）。Create の予定は現時点でない。Implementation の Root は、手段が不足すると分かった場合（例: 読み込むディレクトリを helper が選べない不便）、承認済みの保証対象・期待結果を変えずに最小の手順・helper の補完（Skill への追記を含む）を判断してよい。追加 install や利用者・共有環境の変更が必要なら事前にユーザーに確認する。GitHub 上で実行できない（権限など）・Chrome で確認できない場合は、試した方法と再開条件を示して BLOCKED とし、成功扱いにしない。
- 分担: Worker は 1・2 と README・ファイルの作成。Root はタグ push（許可後）、3〜5 の確認と証拠（run URL、`gh release view` の結果、`unzip -l` の出力、verify-builtin の結果）の取得、一時ディレクトリの削除と `dist/` の再ビルドによる後始末。ワークフローが失敗してタグを打ち直す場合、タグ・ドラフト Release の削除はユーザーの許可を得てから行う。
- issue #34 への返信と close は、ユーザーが Publish した後、返信文を示して許可を得てから行う。
