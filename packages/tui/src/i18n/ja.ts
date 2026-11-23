import { dict as en } from "./en"

type Keys = keyof typeof en

export const dict = {
  // Language names
  "language.en": "English",
  "language.zh": "简体中文",
  "language.zht": "繁體中文",
  "language.ko": "한국어",
  "language.de": "Deutsch",
  "language.es": "Español",
  "language.fr": "Français",
  "language.da": "Dansk",
  "language.ja": "日本語",
  "language.pl": "Polski",
  "language.ru": "Русский",
  "language.ar": "العربية",
  "language.no": "Norsk",
  "language.br": "Português (Brasil)",
  "language.bs": "Bosanski",
  "language.th": "ไทย",
  "language.tr": "Türkçe",

  // Prompt placeholders
  "tui.home.agreement.prefix": "Hordecode をご利用いただくことで、",
  "tui.home.agreement.terms": "利用規約",
  "tui.home.agreement.separator": "および",
  "tui.home.agreement.privacy": "プライバシーポリシー",
  "tui.home.agreement.suffix": "に同意したものとみなされます",

  // Prompt bottom hints (trigger characters)

  // Tips

  // Command palette UI
  "tui.command.palette.title": "コマンド",
  "tui.command.palette.suggested": "おすすめ",

  // Command categories
  "tui.command.category.session": "セッション",
  "tui.command.category.agent": "エージェント",
  "tui.command.category.provider": "プロバイダ",
  "tui.command.category.system": "システム",
  "tui.command.category.prompt": "プロンプト",
  "tui.command.category.internal": "組み込み",
  "tui.command.category.external": "外部",

  // Built-in slash command descriptions

  // Built-in bundled skill descriptions (user-facing, decoupled from SKILL.md description which targets the LLM)
  "tui.skill.docx-official.description": "Microsoft Word (.docx) ファイルの作成・編集・読み取り",
  "tui.skill.xlsx-official.description": "Microsoft Excel (.xlsx) ブックの作成・編集・読み取り",
  "tui.skill.pdf-official.description": "PDF ファイルの作成・編集・変換・読み取り",
  "tui.skill.pptx-official.description": "Microsoft PowerPoint (.pptx) スライドの作成・編集・読み取り",
  "tui.skill.hordecode.description": "Hordecode の機能・設定・コマンドに関するセルフドキュメント",
  "tui.skill.evolve.description": "自身のあらゆる層を書き換える——ツール、フック、知識、ワークフロー、UIまで",
  "tui.skill.frontend-design.description": "個性的で意図的な UI ビジュアルデザインのガイド",
  "tui.skill.loop.description": "プロンプトを一定間隔で繰り返し実行するようスケジュール",
  "tui.skill.html-to-video-pipeline.description": "ショート動画の神ツール - HTML でショート動画を制作",
  "tui.skill.arxiv.description": "arXiv 論文の検索・引用・ダウンロード・追跡",
  "tui.skill.skill-creator.description": "エージェントスキルの作成・レビュー・改善",
  "tui.skill.research-paper-writing.description": "学術論文の執筆・推敲・査読者視点の批評",
  "tui.skill.codex.description": "スクリプト、CI、Docker、Kubernetes で Codex CLI を自律実行",
  "tui.skill.claude-code.description": "コーディングタスクを Claude Code CLI に委任",
  "tui.skill.design-blueprint.description": "モックアップ着手前に設計仕様（DESIGN.md + Decision Trace）を作成",
  "tui.skill.super-research.description": "自律型研究——実験ループ、調査、量的分析、ベンチマーク、根本原因調査、アブレーション、論文再現、論文執筆",
  "tui.skill.deep-research.description": "深層マルチソース調査、クロスチェック付き引用レポート",
  "tui.skill.modern-python-toolchain.description": "モダン Python プロジェクト構成：uv, ruff, pyright",
  "tui.skill.data-analytics.description": "製品・事業データの分析、KPI 設計、ダッシュボードとレポートの作成",
  "tui.skill.product-design.description": "製品・UX デザインの調査、監査、プロトタイプ作成、検証",
  "tui.skill.sales.description": "商談準備、アカウント調査、案件計画、営業システムの活用",
  "tui.skill.hordecode:ask.description": "ユーザーに判断や確認を求める",
  "tui.skill.hordecode:brainstorm.description": "実装前に要件と設計を探索する",
  "tui.skill.hordecode:debug.description": "修正提案前に体系的にデバッグ",
  "tui.skill.hordecode:execute.description": "レビューチェックポイント付きで実装計画を実行",
  "tui.skill.hordecode:feedback.description": "コードレビューのフィードバックを厳密に処理",
  "tui.skill.hordecode:merge.description": "完了した作業を統合 — マージ、PR、またはクリーンアップ",
  "tui.skill.hordecode:parallel.description": "独立したタスクを並行実行",
  "tui.skill.hordecode:plan.description": "仕様からステップバイステップの実装計画を作成",
  "tui.skill.hordecode:report.description": "実装成果を最終状態レポートに統合",
  "tui.skill.hordecode:review.description": "マージ前に成果物が要件を満たすか検証",
  "tui.skill.hordecode:subagent.description": "独立タスクをサブエージェントに委譲",
  "tui.skill.hordecode:tdd.description": "テスト駆動開発 — コードの前にテストを書く",
  "tui.skill.hordecode:verify.description": "検証コマンドを実行し合格を確認",
  "tui.skill.hordecode:worktree.description": "機能開発用の隔離ワークスペースを作成",

  // Language switching
  "tui.command.language.switch.title": "言語を切り替え",
  "tui.command.language.switch.description": "表示言語を変更します",

  // App-level commands
  "tui.command.session.list.title": "セッションを切り替え",
  "tui.command.session.new.title": "新規セッション",
  "tui.command.workflow.list.title": "ワークフロー",
  "tui.command.model.list.title": "モデルを切り替え",
  "tui.command.model.cycle_recent.title": "モデルを循環",
  "tui.command.model.cycle_recent_reverse.title": "モデルを逆循環",
  "tui.command.model.cycle_favorite.title": "お気に入りを循環",
  "tui.command.model.cycle_favorite_reverse.title": "お気に入りを逆循環",
  "tui.command.agent.list.title": "エージェントを切り替え",
  "tui.command.mcp.list.title": "MCP を切り替え",
  "tui.command.agent.cycle.title": "エージェントを循環",
  "tui.command.variant.cycle.title": "バリアントを循環",
  "tui.command.variant.list.title": "モデルバリアントを切り替え",
  "tui.command.agent.cycle.reverse.title": "エージェントを逆循環",
  "tui.command.provider.connect.title": "プロバイダに接続",
  "tui.command.console.org.switch.title": "組織を切り替え",
  "tui.command.opencode.status.title": "ステータスを表示",
  "tui.command.theme.switch.title": "テーマを切り替え",
  "tui.command.help.show.title": "ヘルプ",
  "tui.dialog.help.close_hint": "esc/enter",
  "tui.dialog.help.command_list": "{{keybind}} を押すと、任意のコンテキストで利用できるすべての操作とコマンドを表示できます。",
  "tui.dialog.help.ok": "OK",
  "tui.dialog.close_hint": "esc",
  "tui.dialog.ok": "OK",
  "tui.dialog.confirm.cancel": "キャンセル",
  "tui.dialog.agreement.title": "利用規約とプライバシー",
  "tui.dialog.agreement.message": "内容を確認し、同意のうえで続行してください。",
  "tui.dialog.agreement.confirm": "同意して続行",
  "tui.dialog.export.title": "エクスポートオプション",
  "tui.dialog.export.filename": "ファイル名:",
  "tui.dialog.export.filename_placeholder": "ファイル名を入力",
  "tui.dialog.export.include_thinking": "思考過程を含める",
  "tui.dialog.export.include_tool_details": "ツール詳細を含める",
  "tui.dialog.export.include_assistant_metadata": "アシスタントメタデータを含める",
  "tui.dialog.export.open_without_saving": "保存せずに開く",
  "tui.dialog.export.hint.toggle_prefix": "押す",
  "tui.dialog.export.hint.toggle_action": "切り替え",
  "tui.dialog.export.hint.confirm_action": "確認",
  "tui.dialog.export.hint.options_action": "オプション",
  "tui.toast.unknown_error": "不明なエラーが発生しました",
  "tui.command.docs.open.title": "ドキュメントを開く",
  "tui.command.app.exit.title": "アプリを終了",
  "tui.command.app.debug.title": "デバッグパネルを切替",
  "tui.command.app.console.title": "コンソールを切替",
  "tui.command.app.heap_snapshot.title": "ヒープスナップショットを書き出し",
  "tui.command.terminal.suspend.title": "ターミナルをサスペンド",

  // Session-level commands
  "tui.command.session.rename.title": "セッションをリネーム",
  "tui.command.session.timeline.title": "メッセージにジャンプ",
  "tui.command.session.fork.title": "セッションを分岐",
  "tui.command.session.compact.title": "セッションを圧縮",
  "tui.command.session.ask.title": "サイド質問をする",
  "tui.command.session.ask.description": "現在のセッションを中断せずに質問する",
  "tui.command.session.undo.title": "直前のメッセージを取り消す",
  "tui.command.session.redo.title": "やり直し",
  "tui.command.session.first.title": "最初のメッセージ",
  "tui.command.session.last.title": "最後のメッセージ",
  "tui.command.messages.copy.title": "アシスタントの最後のメッセージをコピー",
  "tui.command.session.copy.title": "セッションのトランスクリプトをコピー",
  "tui.command.session.export.title": "セッションのトランスクリプトをエクスポート",
  "tui.command.session.parent.title": "親セッションへ戻る",

  // Prompt commands
  "tui.command.prompt.clear.title": "プロンプトをクリア",
  "tui.command.prompt.submit.title": "プロンプトを送信",
  "tui.command.prompt.paste.title": "貼り付け",
  "tui.command.session.interrupt.title": "セッションを中断",
  "tui.command.prompt.editor.title": "エディタを開く",
  "tui.command.prompt.skills.title": "スキル",
  "tui.command.prompt.stash.title": "プロンプトを退避",
  "tui.command.prompt.stash.pop.title": "退避から復元",
  "tui.command.prompt.stash.list.title": "退避一覧",

  // Tips toggle / Plugins
  "tui.command.plugins.list.title": "プラグイン",
  "tui.command.plugins.install.title": "プラグインをインストール",

  // Hordecode Auto (free) -- TUI login dialog

  // CLI: providers command (auth login)

  // Question i18n -- plan_exit

  // Session badges

  // Workspace trust
} satisfies Partial<Record<Keys, string>>
