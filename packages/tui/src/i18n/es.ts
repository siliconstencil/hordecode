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
  "tui.home.agreement.prefix": "Al usar Hordecode, aceptas nuestros ",
  "tui.home.agreement.terms": "Términos de servicio",
  "tui.home.agreement.separator": " y la ",
  "tui.home.agreement.privacy": "Política de privacidad",
  "tui.home.agreement.suffix": "",

  // Prompt bottom hints (trigger characters)

  // Tips

  // Command palette UI
  "tui.command.palette.title": "Comandos",
  "tui.command.palette.suggested": "Sugeridos",

  // Command categories
  "tui.command.category.session": "Sesión",
  "tui.command.category.agent": "Agente",
  "tui.command.category.provider": "Proveedor",
  "tui.command.category.system": "Sistema",
  "tui.command.category.prompt": "Entrada",
  "tui.command.category.internal": "Interno",
  "tui.command.category.external": "Externo",

  // Built-in slash command descriptions

  // Built-in bundled skill descriptions (user-facing, decoupled from SKILL.md description which targets the LLM)
  "tui.skill.docx-official.description": "Crear, editar y leer archivos de Microsoft Word (.docx)",
  "tui.skill.xlsx-official.description": "Crear, editar y leer libros de Microsoft Excel (.xlsx)",
  "tui.skill.pdf-official.description": "Crear, editar, transformar y leer archivos PDF",
  "tui.skill.pptx-official.description": "Crear, editar y leer presentaciones de Microsoft PowerPoint (.pptx)",
  "tui.skill.hordecode.description": "Autodocumentación de funciones, configuración y comandos de Hordecode",
  "tui.skill.evolve.description": "Reescribe cualquier capa de ti mismo — herramientas, hooks, conocimiento, workflows, incluso la UI",
  "tui.skill.frontend-design.description": "Guía para un diseño visual de UI distintivo e intencional",
  "tui.skill.loop.description": "Programar un prompt para ejecutarse en un intervalo recurrente",
  "tui.skill.html-to-video-pipeline.description": "El arma definitiva para vídeos cortos — crea vídeos cortos con HTML",
  "tui.skill.arxiv.description": "Busca, cita, descarga y sigue artículos de arXiv",
  "tui.skill.skill-creator.description": "Crea, revisa y mejora skills de agente",
  "tui.skill.research-paper-writing.description": "Redacta, pule y critica artículos académicos con perspectiva de revisor",
  "tui.skill.codex.description": "Ejecuta Codex CLI de forma autónoma en scripts, CI, Docker y Kubernetes",
  "tui.skill.claude-code.description": "Delega tareas de programación a Claude Code CLI",
  "tui.skill.design-blueprint.description":
    "Producir un plano de diseño (DESIGN.md + Decision Trace) antes de crear cualquier mockup",
  "tui.skill.super-research.description":
    "Investigación autónoma — experimentos, encuestas, análisis cuantitativo, benchmarks, RCA, ablación, reproducción y redacción de artículos",
  "tui.skill.deep-research.description":
    "Investigación multi-fuente profunda con informe citado y verificado",
  "tui.skill.modern-python-toolchain.description":
    "Configuración de proyecto Python moderno con uv, ruff y pyright",
  "tui.skill.data-analytics.description":
    "Analizar datos de producto y negocio, diseñar KPI y crear dashboards e informes",
  "tui.skill.product-design.description": "Investigar, auditar, prototipar y validar diseños de producto y UX",
  "tui.skill.sales.description":
    "Preparar reuniones, investigar cuentas, planificar ventas y usar sistemas comerciales",
  "tui.skill.hordecode:ask.description": "Solicitar decisiones o aclaraciones al usuario",
  "tui.skill.hordecode:brainstorm.description": "Explorar requisitos y diseño antes de implementar",
  "tui.skill.hordecode:debug.description": "Depuración sistemática antes de proponer correcciones",
  "tui.skill.hordecode:execute.description": "Ejecutar un plan de implementación con puntos de revisión",
  "tui.skill.hordecode:feedback.description": "Manejar feedback de revisión de código con rigor técnico",
  "tui.skill.hordecode:merge.description": "Integrar trabajo completado — merge, PR o limpieza",
  "tui.skill.hordecode:parallel.description": "Ejecutar tareas independientes en paralelo",
  "tui.skill.hordecode:plan.description": "Crear un plan de implementación paso a paso",
  "tui.skill.hordecode:report.description": "Consolidar la implementación en un informe final",
  "tui.skill.hordecode:review.description": "Verificar que el trabajo cumple los requisitos antes de merge",
  "tui.skill.hordecode:subagent.description": "Delegar tareas independientes a sub-agentes",
  "tui.skill.hordecode:tdd.description": "Desarrollo guiado por tests — tests antes que código",
  "tui.skill.hordecode:verify.description": "Ejecutar verificación y confirmar resultado exitoso",
  "tui.skill.hordecode:worktree.description": "Crear un espacio de trabajo aislado para desarrollo",

  // Language switching
  "tui.command.language.switch.title": "Cambiar idioma",
  "tui.command.language.switch.description": "Cambiar el idioma de la interfaz",

  // App-level commands
  "tui.command.session.list.title": "Cambiar sesión",
  "tui.command.session.new.title": "Nueva sesión",
  "tui.command.workflow.list.title": "Flujos de trabajo",
  "tui.command.model.list.title": "Cambiar modelo",
  "tui.command.model.cycle_recent.title": "Ciclo de modelos",
  "tui.command.model.cycle_recent_reverse.title": "Ciclo de modelos (inverso)",
  "tui.command.model.cycle_favorite.title": "Ciclo de favoritos",
  "tui.command.model.cycle_favorite_reverse.title": "Ciclo de favoritos (inverso)",
  "tui.command.agent.list.title": "Cambiar agente",
  "tui.command.mcp.list.title": "Alternar MCP",
  "tui.command.agent.cycle.title": "Ciclo de agentes",
  "tui.command.variant.cycle.title": "Ciclo de variantes",
  "tui.command.variant.list.title": "Cambiar variante de modelo",
  "tui.command.agent.cycle.reverse.title": "Ciclo de agentes (inverso)",
  "tui.command.provider.connect.title": "Conectar proveedor",
  "tui.command.console.org.switch.title": "Cambiar de organización",
  "tui.command.opencode.status.title": "Ver estado",
  "tui.command.theme.switch.title": "Cambiar tema",
  "tui.command.help.show.title": "Ayuda",
  "tui.dialog.help.close_hint": "esc/enter",
  "tui.dialog.help.command_list": "Pulsa {{keybind}} para ver todas las acciones y comandos disponibles en cualquier contexto.",
  "tui.dialog.help.ok": "Aceptar",
  "tui.dialog.close_hint": "esc",
  "tui.dialog.ok": "Aceptar",
  "tui.dialog.confirm.cancel": "Cancelar",
  "tui.dialog.agreement.title": "Términos y privacidad",
  "tui.dialog.agreement.message": "Revísalos y acepta para continuar.",
  "tui.dialog.agreement.confirm": "Aceptar y continuar",
  "tui.dialog.export.title": "Opciones de exportación",
  "tui.dialog.export.filename": "Nombre de archivo:",
  "tui.dialog.export.filename_placeholder": "Introduce el nombre de archivo",
  "tui.dialog.export.include_thinking": "Incluir razonamiento",
  "tui.dialog.export.include_tool_details": "Incluir detalles de herramientas",
  "tui.dialog.export.include_assistant_metadata": "Incluir metadatos del asistente",
  "tui.dialog.export.open_without_saving": "Abrir sin guardar",
  "tui.dialog.export.hint.toggle_prefix": "Pulsa",
  "tui.dialog.export.hint.toggle_action": "para alternar",
  "tui.dialog.export.hint.confirm_action": "para confirmar",
  "tui.dialog.export.hint.options_action": "para opciones",
  "tui.toast.unknown_error": "Ha ocurrido un error desconocido",
  "tui.command.docs.open.title": "Abrir documentación",
  "tui.command.app.exit.title": "Salir de la aplicación",
  "tui.command.app.debug.title": "Alternar panel de depuración",
  "tui.command.app.console.title": "Alternar consola",
  "tui.command.app.heap_snapshot.title": "Exportar snapshot del heap",
  "tui.command.terminal.suspend.title": "Suspender terminal",

  // Session-level commands
  "tui.command.session.rename.title": "Renombrar sesión",
  "tui.command.session.timeline.title": "Saltar a un mensaje",
  "tui.command.session.fork.title": "Bifurcar sesión",
  "tui.command.session.compact.title": "Compactar sesión",
  "tui.command.session.ask.title": "Hacer una pregunta lateral",
  "tui.command.session.ask.description": "Pregunta a la sesión actual sin interrumpirla",
  "tui.command.session.undo.title": "Deshacer mensaje anterior",
  "tui.command.session.redo.title": "Rehacer",
  "tui.command.session.first.title": "Primer mensaje",
  "tui.command.session.last.title": "Último mensaje",
  "tui.command.messages.copy.title": "Copiar último mensaje del asistente",
  "tui.command.session.copy.title": "Copiar transcripción de la sesión",
  "tui.command.session.export.title": "Exportar transcripción",
  "tui.command.session.parent.title": "Ir a la sesión padre",

  // Prompt commands
  "tui.command.prompt.clear.title": "Vaciar entrada",
  "tui.command.prompt.submit.title": "Enviar prompt",
  "tui.command.prompt.paste.title": "Pegar",
  "tui.command.session.interrupt.title": "Interrumpir sesión",
  "tui.command.prompt.editor.title": "Abrir editor",
  "tui.command.prompt.skills.title": "Habilidades",
  "tui.command.prompt.stash.title": "Guardar prompt",
  "tui.command.prompt.stash.pop.title": "Recuperar prompt",
  "tui.command.prompt.stash.list.title": "Lista de prompts guardados",

  // Tips toggle / Plugins
  "tui.command.plugins.list.title": "Plugins",
  "tui.command.plugins.install.title": "Instalar plugin",

  // Question i18n -- plan_exit

  // Session badges

  // Workspace trust
} satisfies Partial<Record<Keys, string>>
