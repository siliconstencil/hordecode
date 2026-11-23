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
  "tui.home.agreement.prefix": "En utilisant Hordecode, vous acceptez nos ",
  "tui.home.agreement.terms": "Conditions d'utilisation",
  "tui.home.agreement.separator": " et notre ",
  "tui.home.agreement.privacy": "Politique de confidentialité",
  "tui.home.agreement.suffix": "",

  // Prompt bottom hints (trigger characters)

  // Tips

  // Command palette UI
  "tui.command.palette.title": "Commandes",
  "tui.command.palette.suggested": "Suggérées",

  // Command categories
  "tui.command.category.session": "Session",
  "tui.command.category.agent": "Agent",
  "tui.command.category.provider": "Fournisseur",
  "tui.command.category.system": "Système",
  "tui.command.category.prompt": "Invite",
  "tui.command.category.internal": "Interne",
  "tui.command.category.external": "Externe",

  // Built-in slash command descriptions

  // Built-in bundled skill descriptions (user-facing, decoupled from SKILL.md description which targets the LLM)
  "tui.skill.docx-official.description": "Créer, modifier et lire des fichiers Microsoft Word (.docx)",
  "tui.skill.xlsx-official.description": "Créer, modifier et lire des classeurs Microsoft Excel (.xlsx)",
  "tui.skill.pdf-official.description": "Créer, modifier, transformer et lire des fichiers PDF",
  "tui.skill.pptx-official.description": "Créer, modifier et lire des présentations Microsoft PowerPoint (.pptx)",
  "tui.skill.hordecode.description": "Documentation intégrée des fonctionnalités, config et commandes Hordecode",
  "tui.skill.evolve.description": "Réécrivez chaque couche de vous-même — outils, hooks, connaissances, workflows, même l'UI",
  "tui.skill.frontend-design.description": "Conseils pour un design d'interface visuel distinctif et intentionnel",
  "tui.skill.loop.description": "Planifier l'exécution récurrente d'un prompt",
  "tui.skill.html-to-video-pipeline.description": "L'arme ultime pour vidéos courtes — créez des vidéos courtes avec du HTML",
  "tui.skill.arxiv.description": "Rechercher, citer, télécharger et suivre des articles arXiv",
  "tui.skill.skill-creator.description": "Créer, réviser et améliorer des skills d'agent",
  "tui.skill.research-paper-writing.description": "Rédiger, polir et critiquer des articles académiques avec l'œil d'un relecteur",
  "tui.skill.codex.description": "Exécuter Codex CLI de façon autonome dans les scripts, la CI, Docker et Kubernetes",
  "tui.skill.claude-code.description": "Déléguer des tâches de programmation à Claude Code CLI",
  "tui.skill.design-blueprint.description":
    "Produire un plan de design (DESIGN.md + Decision Trace) avant tout mockup",
  "tui.skill.super-research.description":
    "Recherche autonome — expériences, revues, analyse quantitative, benchmarks, RCA, ablation, reproduction & rédaction d'articles",
  "tui.skill.deep-research.description":
    "Investigation multi-sources approfondie avec rapport cité et vérifié",
  "tui.skill.modern-python-toolchain.description":
    "Configuration de projet Python moderne avec uv, ruff et pyright",
  "tui.skill.data-analytics.description":
    "Analyser les données produit et métier, définir des KPI et créer des tableaux de bord et rapports",
  "tui.skill.product-design.description": "Rechercher, auditer, prototyper et valider des designs produit et UX",
  "tui.skill.sales.description":
    "Préparer les rendez-vous, étudier les comptes, planifier les ventes et utiliser les outils commerciaux",
  "tui.skill.hordecode:ask.description": "Demander une décision ou clarification à l'utilisateur",
  "tui.skill.hordecode:brainstorm.description": "Explorer les besoins et la conception avant l'implémentation",
  "tui.skill.hordecode:debug.description": "Débogage systématique avant de proposer un correctif",
  "tui.skill.hordecode:execute.description": "Exécuter un plan d'implémentation avec points de revue",
  "tui.skill.hordecode:feedback.description": "Traiter les retours de revue de code avec rigueur technique",
  "tui.skill.hordecode:merge.description": "Intégrer le travail terminé — merge, PR ou nettoyage",
  "tui.skill.hordecode:parallel.description": "Exécuter des tâches indépendantes en parallèle",
  "tui.skill.hordecode:plan.description": "Créer un plan d'implémentation étape par étape",
  "tui.skill.hordecode:report.description": "Consolider l'implémentation en rapport final",
  "tui.skill.hordecode:review.description": "Vérifier la conformité aux exigences avant merge",
  "tui.skill.hordecode:subagent.description": "Déléguer des tâches indépendantes à des sous-agents",
  "tui.skill.hordecode:tdd.description": "Développement piloté par les tests — tests avant le code",
  "tui.skill.hordecode:verify.description": "Lancer la vérification et confirmer la réussite",
  "tui.skill.hordecode:worktree.description": "Créer un espace de travail isolé pour le développement",

  // Language switching
  "tui.command.language.switch.title": "Changer de langue",
  "tui.command.language.switch.description": "Modifier la langue d'affichage",

  // App-level commands
  "tui.command.session.list.title": "Changer de session",
  "tui.command.session.new.title": "Nouvelle session",
  "tui.command.workflow.list.title": "Workflows",
  "tui.command.model.list.title": "Changer de modèle",
  "tui.command.model.cycle_recent.title": "Modèles récents",
  "tui.command.model.cycle_recent_reverse.title": "Modèles récents (inverse)",
  "tui.command.model.cycle_favorite.title": "Favoris",
  "tui.command.model.cycle_favorite_reverse.title": "Favoris (inverse)",
  "tui.command.agent.list.title": "Changer d'agent",
  "tui.command.mcp.list.title": "Activer/désactiver MCP",
  "tui.command.agent.cycle.title": "Cycle d'agents",
  "tui.command.variant.cycle.title": "Cycle de variantes",
  "tui.command.variant.list.title": "Changer de variante de modèle",
  "tui.command.agent.cycle.reverse.title": "Cycle d'agents (inverse)",
  "tui.command.provider.connect.title": "Connecter un fournisseur",
  "tui.command.console.org.switch.title": "Changer d'organisation",
  "tui.command.opencode.status.title": "Voir l'état",
  "tui.command.theme.switch.title": "Changer de thème",
  "tui.command.help.show.title": "Aide",
  "tui.dialog.help.close_hint": "esc/enter",
  "tui.dialog.help.command_list":
    "Appuyez sur {{keybind}} pour voir toutes les actions et commandes disponibles dans n'importe quel contexte.",
  "tui.dialog.help.ok": "OK",
  "tui.dialog.close_hint": "esc",
  "tui.dialog.ok": "OK",
  "tui.dialog.confirm.cancel": "Annuler",
  "tui.dialog.agreement.title": "Conditions et confidentialité",
  "tui.dialog.agreement.message": "Veuillez les lire et les accepter pour continuer.",
  "tui.dialog.agreement.confirm": "Accepter et continuer",
  "tui.dialog.export.title": "Options d'export",
  "tui.dialog.export.filename": "Nom du fichier :",
  "tui.dialog.export.filename_placeholder": "Saisir le nom du fichier",
  "tui.dialog.export.include_thinking": "Inclure la réflexion",
  "tui.dialog.export.include_tool_details": "Inclure les détails des outils",
  "tui.dialog.export.include_assistant_metadata": "Inclure les métadonnées de l'assistant",
  "tui.dialog.export.open_without_saving": "Ouvrir sans enregistrer",
  "tui.dialog.export.hint.toggle_prefix": "Appuyez sur",
  "tui.dialog.export.hint.toggle_action": "pour basculer",
  "tui.dialog.export.hint.confirm_action": "pour confirmer",
  "tui.dialog.export.hint.options_action": "pour les options",
  "tui.toast.unknown_error": "Une erreur inconnue s'est produite",
  "tui.command.docs.open.title": "Ouvrir la documentation",
  "tui.command.app.exit.title": "Quitter l'application",
  "tui.command.app.debug.title": "Basculer le panneau de débogage",
  "tui.command.app.console.title": "Basculer la console",
  "tui.command.app.heap_snapshot.title": "Exporter le snapshot du tas",
  "tui.command.terminal.suspend.title": "Suspendre le terminal",

  // Session-level commands
  "tui.command.session.rename.title": "Renommer la session",
  "tui.command.session.timeline.title": "Aller à un message",
  "tui.command.session.fork.title": "Dupliquer la session",
  "tui.command.session.compact.title": "Compacter la session",
  "tui.command.session.ask.title": "Poser une question annexe",
  "tui.command.session.ask.description": "Posez une question à la session actuelle sans la perturber",
  "tui.command.session.undo.title": "Annuler le message précédent",
  "tui.command.session.redo.title": "Rétablir",
  "tui.command.session.first.title": "Premier message",
  "tui.command.session.last.title": "Dernier message",
  "tui.command.messages.copy.title": "Copier le dernier message de l'assistant",
  "tui.command.session.copy.title": "Copier la transcription",
  "tui.command.session.export.title": "Exporter la transcription",
  "tui.command.session.parent.title": "Aller à la session parente",

  // Prompt commands
  "tui.command.prompt.clear.title": "Vider l'invite",
  "tui.command.prompt.submit.title": "Envoyer l'invite",
  "tui.command.prompt.paste.title": "Coller",
  "tui.command.session.interrupt.title": "Interrompre la session",
  "tui.command.prompt.editor.title": "Ouvrir l'éditeur",
  "tui.command.prompt.skills.title": "Compétences",
  "tui.command.prompt.stash.title": "Mettre l'invite de côté",
  "tui.command.prompt.stash.pop.title": "Récupérer l'invite",
  "tui.command.prompt.stash.list.title": "Liste des invites mises de côté",

  // Tips toggle / Plugins
  "tui.command.plugins.list.title": "Plugins",
  "tui.command.plugins.install.title": "Installer un plugin",

  // Hordecode login dialog

  // Question i18n -- plan_exit

  // Session badges

  // Workspace trust
} satisfies Partial<Record<Keys, string>>
