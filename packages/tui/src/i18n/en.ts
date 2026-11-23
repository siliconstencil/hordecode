export const dict: Record<string, string> = {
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
  "tui.home.agreement.prefix": "By using Hordecode, you agree to our ",
  "tui.home.agreement.terms": "Terms of Service",
  "tui.home.agreement.separator": " and ",
  "tui.home.agreement.privacy": "Privacy Policy",
  "tui.home.agreement.suffix": "",

  // Prompt bottom hints (trigger characters)

  // Tips

  // Command palette UI
  "tui.command.palette.title": "Commands",
  "tui.command.palette.suggested": "Suggested",

  // Command categories
  "tui.command.category.session": "Session",
  "tui.command.category.agent": "Agent",
  "tui.command.category.provider": "Provider",
  "tui.command.category.system": "System",
  "tui.command.category.prompt": "Prompt",
  "tui.command.category.internal": "Internal",
  "tui.command.category.external": "External",

  // Built-in slash command descriptions

  // Built-in bundled skill descriptions (user-facing, decoupled from SKILL.md description which targets the LLM)
  "tui.skill.docx-official.description": "Create, edit, and read Microsoft Word (.docx) files",
  "tui.skill.xlsx-official.description": "Create, edit, and read Microsoft Excel (.xlsx) workbooks",
  "tui.skill.pdf-official.description": "Create, edit, transform, and read PDF files",
  "tui.skill.pptx-official.description": "Create, edit, and read Microsoft PowerPoint (.pptx) decks",
  "tui.skill.hordecode.description": "Self-documentation for Hordecode features, config, and commands",
  "tui.skill.evolve.description": "Rewrite any layer of yourself — tools, behavior hooks, knowledge, workflows, even the UI",
  "tui.skill.frontend-design.description": "Guidance for distinctive, intentional visual UI design",
  "tui.skill.loop.description": "Schedule a prompt to run on a recurring interval",
  "tui.skill.html-to-video-pipeline.description": "Short-video magic — make short videos with HTML",
  "tui.skill.arxiv.description": "Search, cite, download, and track arXiv papers",
  "tui.skill.skill-creator.description": "Create, review, and improve agent skills",
  "tui.skill.research-paper-writing.description": "Draft, polish, and reviewer-style critique for academic papers",
  "tui.skill.codex.description": "Run Codex CLI autonomously in scripts, CI, Docker, and Kubernetes",
  "tui.skill.claude-code.description": "Delegate coding tasks to Claude Code CLI",
  "tui.skill.design-blueprint.description":
    "Produce a design blueprint (DESIGN.md + Decision Trace) before mocking up any visual",
  "tui.skill.super-research.description":
    "Autonomous research — experiments, surveys, quantitative analysis, benchmarks, RCA, ablation, paper reproduction & writing",
  "tui.skill.deep-research.description":
    "Deep multi-source investigation with cross-checked, cited reports",
  "tui.skill.modern-python-toolchain.description":
    "Modern Python project setup with uv, ruff, and pyright",
  "tui.skill.data-analytics.description":
    "Analyze product and business data, design KPIs, and build dashboards and reports",
  "tui.skill.product-design.description": "Research, audit, prototype, and validate product and UX designs",
  "tui.skill.sales.description": "Prepare meetings, research accounts, plan deals, and work with sales systems",
  "tui.skill.hordecode:ask.description": "Ask the user for decisions or clarifications",
  "tui.skill.hordecode:brainstorm.description": "Explore requirements and design before implementation",
  "tui.skill.hordecode:debug.description": "Systematic debugging before proposing fixes",
  "tui.skill.hordecode:execute.description": "Execute an implementation plan with review checkpoints",
  "tui.skill.hordecode:feedback.description": "Handle code review feedback with technical rigor",
  "tui.skill.hordecode:merge.description": "Integrate completed work — merge, PR, or cleanup",
  "tui.skill.hordecode:parallel.description": "Run independent tasks concurrently",
  "tui.skill.hordecode:plan.description": "Create a step-by-step implementation plan from spec",
  "tui.skill.hordecode:report.description": "Consolidate implementation into a final-state report",
  "tui.skill.hordecode:review.description": "Verify work meets requirements before merging",
  "tui.skill.hordecode:subagent.description": "Dispatch independent tasks to fresh sub-agents",
  "tui.skill.hordecode:tdd.description": "Test-driven development — write tests before code",
  "tui.skill.hordecode:verify.description": "Run verification and confirm passing output",
  "tui.skill.hordecode:worktree.description": "Create an isolated workspace for feature work",

  // Language switching
  "tui.command.language.switch.title": "Switch language",
  "tui.command.language.switch.description": "Change the display language",

  // App-level commands
  "tui.command.session.list.title": "Switch session",
  "tui.command.session.new.title": "New session",
  "tui.command.workflow.list.title": "Workflows",
  "tui.command.model.list.title": "Switch model",
  "tui.command.model.cycle_recent.title": "Model cycle",
  "tui.command.model.cycle_recent_reverse.title": "Model cycle reverse",
  "tui.command.model.cycle_favorite.title": "Favorite cycle",
  "tui.command.model.cycle_favorite_reverse.title": "Favorite cycle reverse",
  "tui.command.agent.list.title": "Switch agent",
  "tui.switches.title": "Hordecode features",
  "tui.switches.env": "env: {{value}}",
  "tui.switches.footer": "An environment variable that is set wins over this setting. Restart Hordecode to apply.",
  "tui.switches.saved": "Saved. Restart Hordecode to apply.",
  "tui.switches.hint.toggle": "toggle",
  "tui.switches.hint.save": "save",
  "tui.advisor.title": "Advisor",
  "tui.advisor.model_title": "Advisor model",
  "tui.advisor.sensitivity_title": "Advisor sensitivity",
  "tui.advisor.enabled.on": "Advisor: On",
  "tui.advisor.enabled.off": "Advisor: Off",
  "tui.advisor.model": "Model: {{value}}",
  "tui.advisor.model_not_set": "Model: not set",
  "tui.advisor.sensitivity": "Sensitivity: {{value}}",
  "tui.advisor.sensitivity.low.title": "Low",
  "tui.advisor.sensitivity.low.description": "Quiet: only clear trouble (12 files, 4 failures, 85% context)",
  "tui.advisor.sensitivity.default.title": "Default",
  "tui.advisor.sensitivity.default.description": "Balanced (8 files, 3 failures, 70% context)",
  "tui.advisor.sensitivity.high.title": "High",
  "tui.advisor.sensitivity.high.description": "Watchful (5 files, 2 failures, 60% context)",
  "tui.advisor.notes.important": "Notes: important only",
  "tui.advisor.notes.all": "Notes: all",
  "tui.advisor.notes.blockers": "Notes: blockers only",
  "tui.advisor.updated": "Advisor updated.",
  "tui.advisor.no_provider": "No connected provider. Connect one with /connect first.",

  // Step limit dialog
  "tui.step_limit.title": "Step limit",
  "tui.step_limit.saved": "Step limit set to {{value}}.",
  "tui.step_limit.saved_none": "Step limit removed; there is no limit.",
  "tui.step_limit.option.none": "No limit",
  "tui.step_limit.invalid": "Enter a whole number between 1 and 1000.",
  "tui.step_limit.custom_title": "Custom step limit",
  "tui.step_limit.option.custom": "Custom",
  "tui.step_limit.option.custom_description": "Enter the global step limit (1-1000); it does not apply to an agent spawned with its own budget",

  "tui.command.mcp.list.title": "Toggle MCPs",
  "tui.command.agent.cycle.title": "Agent cycle",
  "tui.command.variant.cycle.title": "Variant cycle",
  "tui.command.variant.list.title": "Switch model variant",
  "tui.command.agent.cycle.reverse.title": "Agent cycle reverse",
  "tui.command.provider.connect.title": "Connect provider",
  "tui.command.console.org.switch.title": "Switch org",
  "tui.command.opencode.status.title": "View status",
  "tui.command.worktree.list.title": "Worktrees",
  "tui.command.theme.switch.title": "Switch theme",
  "tui.dialog.image.title": "Background images",
  "tui.dialog.image.import.option": "Choose new image…",
  "tui.dialog.image.import.title": "Import background image",
  "tui.dialog.image.import.placeholder": "/path/to/image.png or .jpg",
  "tui.dialog.image.import.invalid": "Only .png, .jpg and .jpeg files are supported",
  "tui.dialog.image.import.not_found": "File not found",
  "tui.dialog.image.import.success": "Background image imported",
  "tui.dialog.image.none": "None (use starry background)",
  "tui.command.help.show.title": "Help",
  "tui.dialog.help.close_hint": "esc/enter",
  "tui.dialog.help.command_list": "Press {{keybind}} to see all available actions and commands in any context.",
  "tui.dialog.help.ok": "ok",
  "tui.dialog.close_hint": "esc",
  "tui.dialog.ok": "ok",
  "tui.dialog.confirm.cancel": "Cancel",
  "tui.dialog.agreement.title": "Terms & Privacy",
  "tui.dialog.agreement.message": "Please review and agree to continue.",
  "tui.dialog.agreement.confirm": "Agree & Continue",
  "tui.dialog.export.title": "Export Options",
  "tui.dialog.export.filename": "Filename:",
  "tui.dialog.export.filename_placeholder": "Enter filename",
  "tui.dialog.export.include_thinking": "Include thinking",
  "tui.dialog.export.include_tool_details": "Include tool details",
  "tui.dialog.export.include_assistant_metadata": "Include assistant metadata",
  "tui.dialog.export.open_without_saving": "Open without saving",
  "tui.dialog.export.hint.toggle_prefix": "Press",
  "tui.dialog.export.hint.toggle_action": "to toggle",
  "tui.dialog.export.hint.confirm_action": "to confirm",
  "tui.dialog.export.hint.options_action": "for options",
  "tui.toast.unknown_error": "An unknown error has occurred",
  "tui.command.docs.open.title": "Open docs",
  "tui.command.app.exit.title": "Exit the app",
  "tui.command.app.debug.title": "Toggle debug panel",
  "tui.command.app.console.title": "Toggle developer log",
  "tui.command.app.heap_snapshot.title": "Write heap snapshot",
  "tui.command.terminal.suspend.title": "Suspend terminal",

  // Session-level commands

  // Prompt commands
  "tui.command.prompt.clear.title": "Clear prompt",
  "tui.command.prompt.submit.title": "Submit prompt",
  "tui.command.prompt.paste.title": "Paste",
  "tui.command.session.interrupt.title": "Interrupt session",
  "tui.command.prompt.editor.title": "Open editor",
  "tui.command.prompt.skills.title": "Skills",
  "tui.command.prompt.stash.title": "Stash prompt",
  "tui.command.prompt.stash.pop.title": "Stash pop",
  "tui.command.prompt.stash.list.title": "Stash list",

  // Tips toggle / Plugins
  "tui.command.plugins.list.title": "Plugins",
  "tui.command.plugins.install.title": "Install plugin",

  // Question i18n -- plan_exit

  // Session badges

  // Context rebuild boundary marker (inserted by /rebuild)

  // Workspace trust
}
