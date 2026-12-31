<p align="center">
  <a href="https://hordecode.com"><img src="assets/logo.svg" alt="Hordecode" width="96" height="96"></a>
</p>
<h1 align="center">Hordecode</h1>
<p align="center">1回のやり取りに収まらない作業のための AI コーディングエージェント。</p>
<p align="center">
  <a href="https://hordecode.com">Web サイト</a> |
  <a href="https://hordecode.com/docs/">ドキュメント</a> |
  <a href="CHANGELOG.md">変更履歴</a>
</p>
<p align="center">
  <a href="https://www.npmjs.com/package/hordecode"><img alt="npm" src="https://img.shields.io/npm/v/hordecode?style=flat-square" /></a>
  <a href="https://github.com/siliconstencil/hordecode/actions/workflows/fork-typecheck.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/siliconstencil/hordecode/fork-typecheck.yml?style=flat-square&branch=main" /></a>
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> |
  <a href="README.zh.md">简体中文</a> |
  <a href="README.zht.md">繁體中文</a> |
  <a href="README.ko.md">한국어</a> |
  <a href="README.de.md">Deutsch</a> |
  <a href="README.es.md">Español</a> |
  <a href="README.fr.md">Français</a> |
  <a href="README.it.md">Italiano</a> |
  <a href="README.da.md">Dansk</a> |
  <a href="README.ja.md">日本語</a> |
  <a href="README.pl.md">Polski</a> |
  <a href="README.ru.md">Русский</a> |
  <a href="README.bs.md">Bosanski</a> |
  <a href="README.ar.md">العربية</a> |
  <a href="README.no.md">Norsk</a> |
  <a href="README.br.md">Português (Brasil)</a> |
  <a href="README.th.md">ไทย</a> |
  <a href="README.tr.md">Türkçe</a> |
  <a href="README.uk.md">Українська</a> |
  <a href="README.bn.md">বাংলা</a> |
  <a href="README.gr.md">Ελληνικά</a> |
  <a href="README.vi.md">Tiếng Việt</a>
</p>

<p align="center">これは翻訳版です。正確な内容は英語版の <a href="README.md">README</a> を参照してください。</p>

<p align="center"><img src="assets/screenshot.png" alt="Hordecode が git push の前に確認する様子"></p>

## Hordecode とは？

Hordecode は、AI コーディングエージェントのためのオープンソースプラットフォームで、ターミナル上で動作します。やりたいことを自然な言葉で伝えるだけで、プロジェクトを読み取り、ファイルを変更し、コマンドやテストを実行し、すべての手順を見せてくれます。

Hordecode は、1 回のリクエストの周辺にある作業のために作られています。数日かかる作業、忘れてはいけない判断、並行して進められる部分、そしてあなたの確認が必要な操作です。言語モデルは毎回のセッションをゼロから始めます。Hordecode は、モデルの周りで記憶し、計画し、委任し、確認し、問いかける部分です。

名前がその仕組みを表しています。協力して動くエージェントの群れ（horde）と、そのすべてを把握するスーパーバイザーです。

| 必要なこと | Hordecode が提供するもの |
| --- | --- |
| 数日続く作業 | チェックポイント、コンテキストがいっぱいになった後の再構築、停止やクラッシュ後の復旧 |
| プロジェクトを理解するエージェント | プロジェクトメモリ、過去のすべてのセッション内検索、`/dream` と `/distill` |
| 同時に進める複数の作業 | サブエージェント、専用の git worktree で動く子セッション、全体のライブ表示 |
| 基準を満たす作業 | Harness と research パイプライン、ワークフロー、`/goal`、`/contract` |
| 繰り返す作業 | スケジュールされたジョブとループ |
| コントロール | 権限の確認、プロジェクトの信頼、回答の記録 |
| 把握できるコスト | 利用上限、リアルタイムのコスト、プロバイダーの使用量メーター |
| 自分のツール | 200 以上のプロバイダー、ローカルモデル、MCP サーバー、プラグイン、スキル |

複数のセッションや複数のエージェントにまたがる作業にも、その合間の小さな変更にも使えます。

## インストール

```bash
# macOS, Linux, Windows
npm install -g hordecode

# macOS, Linux
curl -fsSL https://hordecode.com/install | bash
```

次に、プロジェクトフォルダを開いて起動します。

```bash
cd my-project
horde
```

初回起動時に `/connect` と入力してプロバイダーを選びます。API キー、ChatGPT Plus/Pro、GitHub Copilot、OpenCode プラン、またはローカルモデルが使えます。200 以上のプロバイダーがカタログにあります。Hordecode は無料で、支払うのは利用するモデルプロバイダーへの料金だけです。

## できること

### 長時間の作業

- **チェックポイント。** 作業中、Hordecode はセッションの状態を保存します。目標、判断、ルール、ファイル、次のステップです。
- **再構築。** コンテキストがいっぱいになると、セッションはチェックポイントから続行します。`/rebuild` で好きなときに実行できます。
- **復旧。** クラッシュ後にセッションを開き直して続きから再開できます。`/recover` は中断されたターンを続行します。回答の途中で接続が切れても、止まったところから回答が続きます。
- **目標と契約。** `/goal` は、判定モデルが目標達成と判断するまでエージェントに作業を続けさせます。`/contract` は、指定したチェックコマンドが通ったときだけ作業を受け入れます。
- **復帰時の要約。** しばらく離れて戻ると、短いメモで現在の状況が分かります。

詳細: [long-work continuity](docs/FEATURE-REFERENCE.md#2-long-work-continuity)。

### メモリ

- **プロジェクトメモリ。** 「これを覚えておいて...」と言えば、後のセッションでも分かります。最も重要なルールと判断はセッション開始時に読み込まれます。
- **キーワード検索と意味検索。** キーワード検索はすぐに使えます。意味検索と 2 段階目のランキングはあなたのコンピューター上で動作し、必要なときに有効にできます。
- **完全な履歴。** エージェントは、過去のセッションの正確な言葉、コマンド、結果を見つけられます。
- **育つメモリ。** `/dream` は散らばったメモをまとめます。`/distill` は繰り返す作業をスキル、エージェント、またはコマンドに変えます。

メモリはあなたのコンピューター上にプレーンな Markdown ファイルとして保存されます。エントリの削除には必ずあなたの確認が必要です。

詳細: [memory and recall](docs/FEATURE-REFERENCE.md#1-memory-and-recall)。

### エージェントの群れ

- **サブエージェント。** メインエージェントは調査、レビュー、実装をサブエージェントに任せながら、自分も作業を続けます。デフォルトでは最大 8 つが同時に動き、サブエージェントが自分の補助を持つこともできます。
- **エージェントごとに任意のモデル。** 強力なモデルが計画を立て、より安価なモデルやローカルモデルが単純な部分を担当できます。
- **子セッション。** 独立したタスクは完全なセッションとして実行され、必要ならそれぞれ専用の git worktree で動き、あなたが同意したときにマージされます。
- **ライブ表示。** サイドバーにすべてのエージェント、その作業内容、実行時間が表示されます。クリックするとそのセッションを開けます。
- **メッセージ。** エージェントやセッションは互いにメッセージを送り合えます。同じコンピューター上の Hordecode ウィンドウ同士も、有効にすれば同じことができます。
- **共有タスクボード。** タスクは完了するまで、すべてのエージェントに見える状態で残ります。
- **アドバイザー。** 2 つ目のモデルがリスクのある作業を見て、短いメモを追加できます。`/advisor` で有効にします。

詳細: [agents and delegation](docs/FEATURE-REFERENCE.md#3-agents-and-delegation)。

### パイプラインと自動化

- **Harness。** 丁寧な開発のための 16 個のスキルを備えたモードです。ブレインストーミング、計画、テスト先行、デバッグ、レビュー、検証などが含まれます。
- **Research。** 質問から文書化された判断まで、9 つのステップで進むモードです。`/deep-research` は複数のエージェントに検索させ、1 つのレポートにまとめます。
- **ワークフロー。** 多数のエージェントを決まった順序で、並列または順番に実行するスクリプトです。4 つが組み込み済みで、自分で書くこともできます。中断されたワークフローは再開できます。
- **スケジュールされたジョブ。** 「平日の 9 時にビルドを確認して」のように指定できます。ジョブは Hordecode が開いている間に実行され、見逃した 1 回分は後で補われます。その中のシェルコマンドにはあなたの承認が必要です。
- **スキル。** PDF ファイルや科学論文向けなど、23 個のスキルが同梱されています。Markdown ファイル 1 つで独自のスキルを追加できます。

詳細: [pipelines and automation](docs/FEATURE-REFERENCE.md#4-pipelines-and-automation)、[skills](docs/FEATURE-REFERENCE.md#5-skills)。

### コントロールと安全性

- **危険な操作の前に確認。** 削除、システムの変更、`git push` や `npm publish` などのコマンドによる公開は、自動モードでも毎回確認されます。
- **3 つのレベル。** `careful` はすべての変更前に確認し、`normal` はあなたのルールに従い、`auto` は自律的に動きますが、上記の操作では確認を求めます。
- **プロジェクトの信頼。** 信頼していないプロジェクトは、独自のコードを実行したり、ルールを緩めたり、あなたのキーを別のアドレスに送ったりできません。
- **記録。** `/approvals` で、何が確認され、どう答えたかを確認でき、権限を取り消すこともできます。
- **安全な編集。** エージェントはファイルを変更する前に必ず読み取り、他の誰かがファイルを変更したことも検知します。
- **必要に応じて追加の保護。** Linux 向けの experimental なシェルサンドボックスと、改ざん検知可能な権限ログを有効にできます。

詳細: [advisor and guards](docs/FEATURE-REFERENCE.md#8-guardrails-and-safety)、[permissions, trust and approvals](docs/FEATURE-REFERENCE.md#85-permissions-trust-and-approvals)。

### コスト

- **リアルタイムのコスト。** サイドバーにコスト、トークン、コンテキストが表示され、すべてのサブエージェントも含まれます。
- **利用上限。** セッション全体（すべてのサブエージェントを含む）または 1 日の上限を設定できます。上限に達すると、開いているセッションは確認を求め、バックグラウンド作業は停止します。
- **使用量メーター。** 対応しているサブスクリプションでは、残りの利用枠とリセット時刻が表示されます。

詳細: [budget and usage](docs/FEATURE-REFERENCE.md#6-budget-usage-and-notices)。

### あなたのデータ

- **すべてローカル。** セッションとメモリは、あなたのコンピューター上のデータベースとファイルに保存されます。
- **整理された保存。** 古いセッションは検証済みバックアップ付きで圧縮された月次アーカイブに移動し、必要なときに再び開けます。`db.cold_after_days` で日数を設定できます。
- **セッションの持ち込み。** `horde session import-claude`、`import-codex`、`import-opencode` で、以前の Claude Code、Codex、opencode のセッションを取り込めます。

詳細: [storage and archives](docs/FEATURE-REFERENCE.md#10-storage-and-operations)。

## 最初のステップ

次のようなメッセージをそのまま入力してください。

| こう言う | 起きること |
| --- | --- |
| "このプロジェクトを説明して。" | コードを読み取り、説明します。 |
| "このプロジェクトは Bun を使うと覚えておいて。" | 後のセッションでも分かります。 |
| "未コミットの変更をバックグラウンドでレビューして。" | サブエージェントが専用セッションで作業し、結果を報告します。 |
| "平日の毎朝9時にビルドを確認して。" | スケジュールされたジョブが作成され、Hordecode が開いている間に実行されます。 |

コマンドは `/` で始まります。`/` を入力すると、短い説明付きですべて表示されます。最初に知っておくとよいもの:

| 目的 | コマンド |
| --- | --- |
| 長時間の作業 | `/goal`, `/contract`, `/rebuild`, `/recover` |
| エージェントとバックグラウンド作業 | `/btw`, `/workflows`, `/loops`, `/peers`, `/advisor` |
| 調査とレビュー | `/deep-research`, `/review`, `/diff` |
| メモリ | `/dream`, `/distill` |
| コントロール | `/approvals`, `/usage`, `/undo`, `/connect`, `/models` |

各コマンドの説明: [Guide](docs/GUIDE.md#commands)。

## モード

`Tab` で切り替えます。

- **build**: デフォルト。直接変更するためのモードです。
- **plan**: コードを変更せずに調査と計画を行います。
- **harness**: 計画、テスト先行、実装、レビュー、検証という決まった手順で進めます。
- **research**: 根拠と情報源、判断が必要な問いに向いたモードです。

2 つの experimental なモードは、設定で有効にするまでオフです。詳しくは [feature reference](docs/FEATURE-REFERENCE.md#31-modes-tab-switches) を参照してください。

- **max**: 各ステップで複数の候補を作り、判定が 1 つを選び、その 1 つだけを実行します。モデル呼び出しが増えるため、コストも高くなります。
- **orchestrator**: すべての作業を子セッションに任せて調整します。複数のプロジェクトにまたがることもできます。

## 安全性とプライバシー

- Hordecode は、ファイルの削除、公開、システムの変更の前に確認し、信頼していないプロジェクトがルールを緩めることはできません。
- セッションとメモリはあなたのコンピューターに保存されます。モデルが回答に必要とする内容は、選んだプロバイダーに送信されます。
- 製品テレメトリはありません。[すべてのネットワーク接続](docs/NETWORK.md)が一覧化されており、無効にする方法も記載されています。
- 権限の確認はサンドボックスではありません。完全な隔離が必要な場合はコンテナまたは仮想マシンを使ってください。[SECURITY.md](SECURITY.md) を参照してください。

> [!WARNING]
> Hordecode は活発に開発中です（0.1.x）。アップグレード前にデータフォルダをバックアップしてください。場所は `horde debug paths` で確認できます（`data`）。

## 詳しく知る

- [ドキュメント](https://hordecode.com/docs/)
- [ガイド](docs/GUIDE.md): 仕組み、活用例、すべてのツール、測定結果
- [設定](docs/CONFIGURATION.md) と [機能リファレンス](docs/FEATURE-REFERENCE.md)
- [トラブルシューティング](https://hordecode.com/docs/troubleshooting/)
- [既知の制限事項](CHANGELOG.md#known-limitations) と [セキュリティポリシー](SECURITY.md)
- [コントリビュート](CONTRIBUTING.md) と [ロードマップ](ROADMAP.md)

## 起源とライセンス

Hordecode は [Silicon Stencil](https://siliconstencil.com) が [MIT license](LICENSE) のもとで開発・保守しています。
[opencode](https://github.com/anomalyco/opencode) から始まり、スーパーバイザーと harness は
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code) の設計をもとにしています。現在は独立して開発されており、どちらのプロジェクトとも提携・承認関係にはありません。既存の opencode の設定ファイル、プラグイン、MCP サーバーはそのまま動作します。

MiMo Code は MIT license のもとで公開されており、Xiaomi の [Use Restrictions](USE_RESTRICTIONS.md) も適用されます。これは MiMo Code とその派生物に適用され、このファイルは変更せずに同梱されています。

<!-- translated from README.md 6b581d71e468 -->
