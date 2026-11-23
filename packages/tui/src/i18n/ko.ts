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
  "tui.home.agreement.prefix": "Hordecode를 사용함으로써 다음에 동의합니다: ",
  "tui.home.agreement.terms": "이용약관",
  "tui.home.agreement.separator": " 및 ",
  "tui.home.agreement.privacy": "개인정보처리방침",
  "tui.home.agreement.suffix": "",

  // Prompt bottom hints (trigger characters)

  // Tips

  // Command palette UI
  "tui.command.palette.title": "명령어",
  "tui.command.palette.suggested": "추천",

  // Command categories
  "tui.command.category.session": "세션",
  "tui.command.category.agent": "에이전트",
  "tui.command.category.provider": "제공자",
  "tui.command.category.system": "시스템",
  "tui.command.category.prompt": "프롬프트",
  "tui.command.category.internal": "내부",
  "tui.command.category.external": "외부",

  // Built-in slash command descriptions

  // Language switching
  "tui.command.language.switch.title": "언어 전환",
  "tui.command.language.switch.description": "표시 언어 변경",

  // App-level commands
  "tui.command.session.list.title": "세션 전환",
  "tui.command.session.new.title": "새 세션",
  "tui.command.workflow.list.title": "워크플로우",
  "tui.command.model.list.title": "모델 전환",
  "tui.command.model.cycle_recent.title": "모델 순환",
  "tui.command.model.cycle_recent_reverse.title": "모델 역순환",
  "tui.command.model.cycle_favorite.title": "즐겨찾기 순환",
  "tui.command.model.cycle_favorite_reverse.title": "즐겨찾기 역순환",
  "tui.command.agent.list.title": "에이전트 전환",
  "tui.command.mcp.list.title": "MCP 전환",
  "tui.command.agent.cycle.title": "에이전트 순환",
  "tui.command.variant.cycle.title": "변형 순환",
  "tui.command.variant.list.title": "모델 변형 전환",
  "tui.command.agent.cycle.reverse.title": "에이전트 역순환",
  "tui.command.provider.connect.title": "제공자 연결",
  "tui.command.console.org.switch.title": "조직 전환",
  "tui.command.opencode.status.title": "상태 보기",
  "tui.command.worktree.list.title": "작업 트리",
  "tui.command.theme.switch.title": "테마 전환",
  "tui.dialog.image.title": "배경 이미지",
  "tui.dialog.image.import.option": "새 이미지 선택…",
  "tui.dialog.image.import.title": "배경 이미지 가져오기",
  "tui.dialog.image.import.placeholder": "/path/to/image.png 또는 .jpg",
  "tui.dialog.image.import.invalid": ".png, .jpg 및 .jpeg 파일만 지원됩니다",
  "tui.dialog.image.import.not_found": "파일을 찾을 수 없음",
  "tui.dialog.image.import.success": "배경 이미지를 가져왔습니다",
  "tui.dialog.image.none": "없음 (별 배경 사용)",
  "tui.command.help.show.title": "도움말",
  "tui.dialog.help.close_hint": "esc/enter",
  "tui.dialog.help.command_list": "{{keybind}}를 눌러 모든 컨텍스트에서 사용 가능한 작업과 명령어를 확인하세요.",
  "tui.dialog.help.ok": "확인",
  "tui.dialog.close_hint": "esc",
  "tui.dialog.ok": "확인",
  "tui.dialog.confirm.cancel": "취소",
  "tui.dialog.agreement.title": "약관 및 개인정보",
  "tui.dialog.agreement.message": "계속하려면 검토하고 동의해주세요.",
  "tui.dialog.agreement.confirm": "동의하고 계속",
  "tui.dialog.export.title": "내보내기 옵션",
  "tui.dialog.export.filename": "파일명:",
  "tui.dialog.export.filename_placeholder": "파일명 입력",
  "tui.dialog.export.include_thinking": "생각 과정 포함",
  "tui.dialog.export.include_tool_details": "도구 세부정보 포함",
  "tui.dialog.export.include_assistant_metadata": "도우미 메타데이터 포함",
  "tui.dialog.export.open_without_saving": "저장하지 않고 열기",
  "tui.dialog.export.hint.toggle_prefix": "누르기",
  "tui.dialog.export.hint.toggle_action": "전환",
  "tui.dialog.export.hint.confirm_action": "확인",
  "tui.dialog.export.hint.options_action": "옵션",
  "tui.toast.unknown_error": "알 수 없는 오류가 발생했습니다",
  "tui.command.docs.open.title": "문서 열기",
  "tui.command.app.exit.title": "앱 종료",
  "tui.command.app.debug.title": "디버그 패널 전환",
  "tui.command.app.console.title": "콘솔 전환",
  "tui.command.app.heap_snapshot.title": "힙 스냅샷 쓰기",
  "tui.command.terminal.suspend.title": "터미널 일시 중단",

  // Session-level commands
  "tui.command.session.rename.title": "세션 이름 바꾸기",
  "tui.command.session.timeline.title": "메시지로 이동",
  "tui.command.session.fork.title": "세션 포크",
  "tui.command.session.compact.title": "세션 압축",
  "tui.command.session.undo.title": "이전 메시지 실행 취소",
  "tui.command.session.redo.title": "다시 실행",
  "tui.command.session.first.title": "첫 번째 메시지",
  "tui.command.session.last.title": "마지막 메시지",
  "tui.command.messages.copy.title": "마지막 도우미 메시지 복사",
  "tui.command.session.copy.title": "세션 대화록 복사",
  "tui.command.session.export.title": "세션 대화록 내보내기",
  "tui.command.session.parent.title": "부모 세션으로 이동",

  // Prompt commands
  "tui.command.prompt.clear.title": "프롬프트 지우기",
  "tui.command.prompt.submit.title": "프롬프트 제출",
  "tui.command.prompt.paste.title": "붙여넣기",
  "tui.command.session.interrupt.title": "세션 중단",
  "tui.command.prompt.editor.title": "편집기 열기",
  "tui.command.prompt.skills.title": "스킬",
  "tui.command.prompt.stash.title": "프롬프트 보관",
  "tui.command.prompt.stash.pop.title": "보관 팝",
  "tui.command.prompt.stash.list.title": "보관 목록",

  // Tips toggle / Plugins
  "tui.command.plugins.list.title": "플러그인",
  "tui.command.plugins.install.title": "플러그인 설치",

  // Question i18n -- plan_enter

  // Question i18n -- plan_exit

  // Session badges

  // Workspace trust
} satisfies Partial<Record<Keys, string>>
