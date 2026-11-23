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
  "tui.home.agreement.prefix": "使用 Hordecode 即表示你同意我們的",
  "tui.home.agreement.terms": "服務協議",
  "tui.home.agreement.separator": "和",
  "tui.home.agreement.privacy": "隱私政策",
  "tui.home.agreement.suffix": "",

  // Prompt bottom hints (trigger characters)

  // Tips

  // Command palette UI
  "tui.command.palette.title": "指令",
  "tui.command.palette.suggested": "推薦",

  // Command categories
  "tui.command.category.session": "工作階段",
  "tui.command.category.agent": "智慧代理",
  "tui.command.category.provider": "供應商",
  "tui.command.category.system": "系統",
  "tui.command.category.prompt": "輸入框",
  "tui.command.category.internal": "內建",
  "tui.command.category.external": "第三方",

  // Built-in slash command descriptions

  // Language switching
  "tui.command.language.switch.title": "切換語言",
  "tui.command.language.switch.description": "變更顯示語言",

  // App-level commands
  "tui.command.session.list.title": "切換工作階段",
  "tui.command.session.new.title": "新增工作階段",
  "tui.command.workflow.list.title": "工作流程",
  "tui.command.model.list.title": "切換模型",
  "tui.command.model.cycle_recent.title": "循環切換模型",
  "tui.command.model.cycle_recent_reverse.title": "反向循環切換模型",
  "tui.command.model.cycle_favorite.title": "循環切換收藏模型",
  "tui.command.model.cycle_favorite_reverse.title": "反向循環切換收藏模型",
  "tui.command.agent.list.title": "切換智慧代理",
  "tui.command.mcp.list.title": "切換 MCP",
  "tui.command.agent.cycle.title": "循環切換智慧代理",
  "tui.command.variant.cycle.title": "循環切換模型變體",
  "tui.command.variant.list.title": "切換模型變體",
  "tui.command.agent.cycle.reverse.title": "反向循環切換智慧代理",
  "tui.command.provider.connect.title": "連線供應商",
  "tui.command.console.org.switch.title": "切換組織",
  "tui.command.opencode.status.title": "檢視狀態",
  "tui.command.worktree.list.title": "工作樹",
  "tui.command.theme.switch.title": "切換主題",
  "tui.dialog.image.title": "背景圖片",
  "tui.dialog.image.import.option": "選擇新圖片…",
  "tui.dialog.image.import.title": "匯入背景圖片",
  "tui.dialog.image.import.placeholder": "/path/to/image.png 或 .jpg",
  "tui.dialog.image.import.invalid": "僅支援 .png、.jpg 和 .jpeg 檔案",
  "tui.dialog.image.import.not_found": "檔案不存在",
  "tui.dialog.image.import.success": "背景圖片已匯入",
  "tui.dialog.image.none": "無（使用星空背景）",
  "tui.command.help.show.title": "說明",
  "tui.dialog.help.close_hint": "esc/enter",
  "tui.dialog.help.command_list": "按 {{keybind}} 檢視目前內容中所有可用的操作與命令。",
  "tui.dialog.help.ok": "確定",
  "tui.dialog.close_hint": "esc",
  "tui.dialog.ok": "確定",
  "tui.dialog.confirm.cancel": "取消",
  "tui.dialog.agreement.title": "服務協議與隱私政策",
  "tui.dialog.agreement.message": "請閱讀並同意後繼續使用。",
  "tui.dialog.agreement.confirm": "同意並繼續",
  "tui.dialog.export.title": "匯出選項",
  "tui.dialog.export.filename": "檔案名稱：",
  "tui.dialog.export.filename_placeholder": "輸入檔案名稱",
  "tui.dialog.export.include_thinking": "包含思考過程",
  "tui.dialog.export.include_tool_details": "包含工具詳細資料",
  "tui.dialog.export.include_assistant_metadata": "包含助理中繼資料",
  "tui.dialog.export.open_without_saving": "直接開啟而不儲存",
  "tui.dialog.export.hint.toggle_prefix": "按",
  "tui.dialog.export.hint.toggle_action": "切換",
  "tui.dialog.export.hint.confirm_action": "確認",
  "tui.dialog.export.hint.options_action": "查看選項",
  "tui.toast.unknown_error": "發生未知錯誤",
  "tui.command.docs.open.title": "開啟文件",
  "tui.command.app.exit.title": "結束應用程式",
  "tui.command.app.debug.title": "切換偵錯面板",
  "tui.command.app.console.title": "切換主控台",
  "tui.command.app.heap_snapshot.title": "匯出堆積快照",
  "tui.command.terminal.suspend.title": "暫停終端機",

  // Session-level commands
  "tui.command.session.rename.title": "重新命名工作階段",
  "tui.command.session.timeline.title": "跳到訊息",
  "tui.command.session.fork.title": "分支工作階段",
  "tui.command.session.compact.title": "壓縮工作階段",
  "tui.command.session.undo.title": "復原上一條訊息",
  "tui.command.session.redo.title": "重做",
  "tui.command.session.first.title": "第一條訊息",
  "tui.command.session.last.title": "最後一條訊息",
  "tui.command.messages.copy.title": "複製最後一條助理訊息",
  "tui.command.session.copy.title": "複製對話記錄",
  "tui.command.session.export.title": "匯出對話記錄",
  "tui.command.session.parent.title": "返回父工作階段",

  // Prompt commands
  "tui.command.prompt.clear.title": "清空輸入框",
  "tui.command.prompt.submit.title": "送出提示詞",
  "tui.command.prompt.paste.title": "貼上",
  "tui.command.session.interrupt.title": "中斷工作階段",
  "tui.command.prompt.editor.title": "開啟編輯器",
  "tui.command.prompt.skills.title": "技能",
  "tui.command.prompt.stash.title": "暫存提示詞",
  "tui.command.prompt.stash.pop.title": "彈出暫存",
  "tui.command.prompt.stash.list.title": "暫存清單",

  // Tips toggle / Plugins
  "tui.command.plugins.list.title": "外掛",
  "tui.command.plugins.install.title": "安裝外掛",

  // Question i18n -- plan_enter

  // Question i18n -- plan_exit

  // Session badges

  // Workspace trust
} satisfies Partial<Record<Keys, string>>
