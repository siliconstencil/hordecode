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
  "tui.home.agreement.prefix": "Используя Hordecode, вы соглашаетесь с нашими ",
  "tui.home.agreement.terms": "Условиями использования",
  "tui.home.agreement.separator": " и ",
  "tui.home.agreement.privacy": "Политикой конфиденциальности",
  "tui.home.agreement.suffix": "",

  // Prompt bottom hints (trigger characters)

  // Tips

  // Command palette UI
  "tui.command.palette.title": "Команды",
  "tui.command.palette.suggested": "Рекомендуемые",

  // Command categories
  "tui.command.category.session": "Сессия",
  "tui.command.category.agent": "Агент",
  "tui.command.category.provider": "Провайдер",
  "tui.command.category.system": "Система",
  "tui.command.category.prompt": "Ввод",
  "tui.command.category.internal": "Внутренние",
  "tui.command.category.external": "Внешние",

  // Built-in slash command descriptions

  // Built-in bundled skill descriptions (user-facing, decoupled from SKILL.md description which targets the LLM)
  "tui.skill.docx-official.description": "Создание, редактирование и чтение файлов Microsoft Word (.docx)",
  "tui.skill.xlsx-official.description": "Создание, редактирование и чтение книг Microsoft Excel (.xlsx)",
  "tui.skill.pdf-official.description": "Создание, редактирование, преобразование и чтение PDF-файлов",
  "tui.skill.pptx-official.description": "Создание, редактирование и чтение презентаций Microsoft PowerPoint (.pptx)",
  "tui.skill.hordecode.description": "Самодокументация функций, конфигурации и команд Hordecode",
  "tui.skill.evolve.description": "Перепишите любой свой слой — инструменты, hooks, знания, workflows и даже UI",
  "tui.skill.frontend-design.description": "Руководство по выразительному, осмысленному визуальному дизайну UI",
  "tui.skill.loop.description": "Запланировать запуск промпта с периодичностью",
  "tui.skill.html-to-video-pipeline.description": "Магический инструмент для коротких видео — создавайте короткие видео с помощью HTML",
  "tui.skill.arxiv.description": "Поиск, цитирование, загрузка и отслеживание статей arXiv",
  "tui.skill.skill-creator.description": "Создание, проверка и улучшение skills агента",
  "tui.skill.research-paper-writing.description": "Написание, полировка и рецензирование научных статей",
  "tui.skill.codex.description": "Автономный запуск Codex CLI в скриптах, CI, Docker и Kubernetes",
  "tui.skill.claude-code.description": "Делегирование задач программирования Claude Code CLI",
  "tui.skill.design-blueprint.description":
    "Создать проектную спецификацию (DESIGN.md + Decision Trace) до макетов",
  "tui.skill.super-research.description":
    "Автономные исследования — эксперименты, обзоры, количественный анализ, бенчмарки, RCA, абляция, воспроизведение и написание статей",
  "tui.skill.deep-research.description":
    "Глубокое многоисточниковое исследование с перекрёстной проверкой и цитированием",
  "tui.skill.modern-python-toolchain.description":
    "Настройка Python-проекта с uv, ruff и pyright",
  "tui.skill.data-analytics.description":
    "Анализ данных о продукте и бизнесе, проектирование KPI, создание дашбордов и отчётов",
  "tui.skill.product-design.description":
    "Исследование, аудит, прототипирование и проверка дизайна продукта и UX",
  "tui.skill.sales.description":
    "Подготовка встреч, исследование клиентов, планирование сделок и работа с системами продаж",
  "tui.skill.hordecode:ask.description": "Запросить у пользователя решение или уточнение",
  "tui.skill.hordecode:brainstorm.description": "Исследовать требования и дизайн перед реализацией",
  "tui.skill.hordecode:debug.description": "Системная отладка перед предложением исправлений",
  "tui.skill.hordecode:execute.description": "Выполнить план реализации с контрольными точками",
  "tui.skill.hordecode:feedback.description": "Обработать отзывы код-ревью с технической строгостью",
  "tui.skill.hordecode:merge.description": "Интегрировать завершённую работу — merge, PR или очистка",
  "tui.skill.hordecode:parallel.description": "Выполнять независимые задачи параллельно",
  "tui.skill.hordecode:plan.description": "Создать пошаговый план реализации из спецификации",
  "tui.skill.hordecode:report.description": "Свести результаты реализации в итоговый отчёт",
  "tui.skill.hordecode:review.description": "Проверить соответствие требованиям перед merge",
  "tui.skill.hordecode:subagent.description": "Делегировать независимые задачи субагентам",
  "tui.skill.hordecode:tdd.description": "Разработка через тестирование — тесты перед кодом",
  "tui.skill.hordecode:verify.description": "Запустить проверку и подтвердить успешный результат",
  "tui.skill.hordecode:worktree.description": "Создать изолированное рабочее пространство",

  // Language switching
  "tui.command.language.switch.title": "Сменить язык",
  "tui.command.language.switch.description": "Изменить язык интерфейса",

  // App-level commands
  "tui.command.session.list.title": "Сменить сессию",
  "tui.command.session.new.title": "Новая сессия",
  "tui.command.workflow.list.title": "Рабочие процессы",
  "tui.command.model.list.title": "Сменить модель",
  "tui.command.model.cycle_recent.title": "Цикл моделей",
  "tui.command.model.cycle_recent_reverse.title": "Цикл моделей (в обратном порядке)",
  "tui.command.model.cycle_favorite.title": "Цикл избранных моделей",
  "tui.command.model.cycle_favorite_reverse.title": "Цикл избранных моделей (в обратном порядке)",
  "tui.command.agent.list.title": "Сменить агента",
  "tui.command.mcp.list.title": "Переключить MCP",
  "tui.command.agent.cycle.title": "Цикл агентов",
  "tui.command.variant.cycle.title": "Цикл вариантов",
  "tui.command.variant.list.title": "Сменить вариант модели",
  "tui.command.agent.cycle.reverse.title": "Цикл агентов (в обратном порядке)",
  "tui.command.provider.connect.title": "Подключить провайдера",
  "tui.command.console.org.switch.title": "Сменить организацию",
  "tui.command.opencode.status.title": "Посмотреть статус",
  "tui.command.theme.switch.title": "Сменить тему",
  "tui.command.help.show.title": "Справка",
  "tui.dialog.help.close_hint": "esc/enter",
  "tui.dialog.help.command_list":
    "Нажмите {{keybind}}, чтобы увидеть все доступные действия и команды в любом контексте.",
  "tui.dialog.help.ok": "OK",
  "tui.dialog.close_hint": "esc",
  "tui.dialog.ok": "OK",
  "tui.dialog.confirm.cancel": "Отмена",
  "tui.dialog.agreement.title": "Условия и конфиденциальность",
  "tui.dialog.agreement.message": "Ознакомьтесь и примите их, чтобы продолжить.",
  "tui.dialog.agreement.confirm": "Принять и продолжить",
  "tui.dialog.export.title": "Параметры экспорта",
  "tui.dialog.export.filename": "Имя файла:",
  "tui.dialog.export.filename_placeholder": "Введите имя файла",
  "tui.dialog.export.include_thinking": "Включить рассуждения",
  "tui.dialog.export.include_tool_details": "Включить детали инструментов",
  "tui.dialog.export.include_assistant_metadata": "Включить метаданные ассистента",
  "tui.dialog.export.open_without_saving": "Открыть без сохранения",
  "tui.dialog.export.hint.toggle_prefix": "Нажмите",
  "tui.dialog.export.hint.toggle_action": "для переключения",
  "tui.dialog.export.hint.confirm_action": "для подтверждения",
  "tui.dialog.export.hint.options_action": "для параметров",
  "tui.toast.unknown_error": "Произошла неизвестная ошибка",
  "tui.command.docs.open.title": "Открыть документацию",
  "tui.command.app.exit.title": "Выйти из приложения",
  "tui.command.app.debug.title": "Переключить панель отладки",
  "tui.command.app.console.title": "Переключить консоль",
  "tui.command.app.heap_snapshot.title": "Сохранить снимок кучи",
  "tui.command.terminal.suspend.title": "Приостановить терминал",

  // Session-level commands
  "tui.command.session.rename.title": "Переименовать сессию",
  "tui.command.session.timeline.title": "Перейти к сообщению",
  "tui.command.session.fork.title": "Разветвить сессию",
  "tui.command.session.compact.title": "Сжать сессию",
  "tui.command.session.ask.title": "Задать побочный вопрос",
  "tui.command.session.ask.description": "Задайте вопрос текущей сессии, не прерывая её",
  "tui.command.session.undo.title": "Отменить предыдущее сообщение",
  "tui.command.session.redo.title": "Повторить",
  "tui.command.session.first.title": "Первое сообщение",
  "tui.command.session.last.title": "Последнее сообщение",
  "tui.command.messages.copy.title": "Скопировать последнее сообщение ассистента",
  "tui.command.session.copy.title": "Скопировать стенограмму сессии",
  "tui.command.session.export.title": "Экспортировать стенограмму",
  "tui.command.session.parent.title": "Перейти в родительскую сессию",

  // Prompt commands
  "tui.command.prompt.clear.title": "Очистить ввод",
  "tui.command.prompt.submit.title": "Отправить запрос",
  "tui.command.prompt.paste.title": "Вставить",
  "tui.command.session.interrupt.title": "Прервать сессию",
  "tui.command.prompt.editor.title": "Открыть редактор",
  "tui.command.prompt.skills.title": "Навыки",
  "tui.command.prompt.stash.title": "Сохранить ввод во временное хранилище",
  "tui.command.prompt.stash.pop.title": "Восстановить из хранилища",
  "tui.command.prompt.stash.list.title": "Список временных запросов",

  // Tips toggle / Plugins
  "tui.command.plugins.list.title": "Плагины",
  "tui.command.plugins.install.title": "Установить плагин",

  // Hordecode Auto (free) -- TUI login dialog

  // CLI: providers command (auth login)

  // Question i18n -- plan_exit

  // Session badges

  // Workspace trust
} satisfies Partial<Record<Keys, string>>
