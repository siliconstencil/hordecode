<p align="center">
  <a href="https://hordecode.com"><img src="assets/logo.svg" alt="Hordecode" width="96" height="96"></a>
</p>
<h1 align="center">Hordecode</h1>
<p align="center">L'agent de code IA pour les travaux qui ne tiennent pas en un seul tour.</p>
<p align="center">
  <a href="https://hordecode.com">Site web</a> |
  <a href="https://hordecode.com/docs/">Documentation</a> |
  <a href="CHANGELOG.md">Changelog</a>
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
<p align="center">Ceci est une traduction ; le <a href="README.md">README</a> anglais fait référence.</p>

<p align="center"><img src="assets/screenshot.png" alt="Hordecode demande avant un git push"></p>

## Qu'est-ce que Hordecode ?

Hordecode est une plateforme open source pour les agents de code IA, et elle s'exécute dans votre terminal. Vous dites ce que vous
voulez avec des mots simples. Il lit votre projet, modifie des fichiers, exécute des commandes et des tests, et vous montre chaque étape.

Hordecode est conçu pour le travail qui entoure une seule demande : le travail qui prend des jours, les décisions qui ne doivent pas être
oubliées, les parties qui peuvent avancer en parallèle, et les actions qui nécessitent votre accord. Un modèle de langage repart de zéro à chaque session.
Hordecode est la partie autour du modèle qui se souvient, planifie, délègue, vérifie et vous demande.

Son nom dit comment il fonctionne : une horde d'agents qui travaillent ensemble, avec un supervisor qui garde une vue d'ensemble sur tous.

| Ce dont vous avez besoin | Ce que Hordecode vous apporte |
| --- | --- |
| Un travail qui dure des jours | Des checkpoints, une reconstruction après un contexte plein, une reprise après un arrêt ou un plantage |
| Un agent qui connaît votre projet | Mémoire du projet, recherche dans toutes les sessions précédentes, `/dream` et `/distill` |
| Plusieurs choses en même temps | Subagents, sessions enfants dans leur propre git worktree, une vue en direct de l'ensemble |
| Un travail fait selon un standard | Pipelines harness et research, workflows, `/goal`, `/contract` |
| Des tâches qui se répètent | Tâches planifiées et boucles |
| Du contrôle | Questions d'autorisation, confiance de projet, un historique de vos réponses |
| Des coûts maîtrisés | Limites de dépenses, coût en direct, compteurs d'utilisation des fournisseurs |
| Vos propres outils | Plus de 200 fournisseurs, modèles locaux, serveurs MCP, plugins, skills |

Utilisez-le pour les travaux qui s'étendent sur plusieurs sessions ou plusieurs agents, et pour les petites modifications entre les deux.

## Installation

```bash
# macOS, Linux, Windows
npm install -g hordecode

# macOS, Linux
curl -fsSL https://hordecode.com/install | bash
```

Ensuite, ouvrez le dossier de votre projet et lancez-le :

```bash
cd my-project
horde
```

Au premier démarrage, tapez `/connect` et choisissez un fournisseur : une clé API, ChatGPT Plus/Pro, GitHub Copilot, une offre OpenCode
ou un modèle local. Plus de 200 fournisseurs sont disponibles dans le catalogue. Hordecode est gratuit ; vous ne payez que votre fournisseur de modèle.

## Ce qu'il peut faire

### Travail de longue durée

- **Checkpoints.** Pendant que vous travaillez, Hordecode enregistre l'état de la session : l'objectif, les décisions, les règles, les fichiers et la prochaine étape.
- **Reconstruction.** Quand le contexte est plein, la session reprend à partir du checkpoint. `/rebuild` le fait quand vous le voulez.
- **Reprise.** Après un plantage, rouvrez la session et continuez ; `/recover` reprend un tour interrompu. Quand une
  connexion tombe au milieu d'une réponse, la réponse reprend là où elle s'est arrêtée.
- **Objectifs et contrats.** `/goal` laisse l'agent travailler jusqu'à ce qu'un modèle juge indique que l'objectif est atteint. `/contract` n'accepte le
  travail que si vos commandes de vérification réussissent.
- **Récapitulatif au retour.** Revenez après une pause et une courte note vous dit où en sont les choses.

En savoir plus : [continuité du travail long](docs/FEATURE-REFERENCE.md#2-long-work-continuity).

### Mémoire

- **Mémoire du projet.** Dites « retiens que ... » et une session ultérieure le saura. Les règles et décisions les plus importantes sont
  chargées au démarrage d'une session.
- **Recherche par mots et par sens.** La recherche par mots fonctionne tout de suite. La recherche par sens et une deuxième étape de classement s'exécutent sur votre propre
  ordinateur ; vous les activez quand vous le souhaitez.
- **Historique complet.** L'agent peut retrouver les mots exacts, les commandes et les résultats des sessions précédentes.
- **Une mémoire qui s'améliore.** `/dream` rassemble les notes éparses. `/distill` transforme le travail que vous répétez en skills, agents ou
  commandes.

La mémoire est stockée sous forme de fichiers Markdown simples sur votre ordinateur. Supprimer une entrée nécessite toujours votre accord.

En savoir plus : [mémoire et rappel](docs/FEATURE-REFERENCE.md#1-memory-and-recall).

### Une horde d'agents

- **Subagents.** L'agent principal confie la recherche, la revue ou l'implémentation à des subagents et continue de travailler. Jusqu'à 8 s'exécutent en
  même temps par défaut, et un subagent peut avoir ses propres assistants.
- **N'importe quel modèle pour n'importe quel agent.** Un modèle puissant peut planifier pendant qu'un modèle moins cher ou local s'occupe des parties simples.
- **Sessions enfants.** Les tâches indépendantes s'exécutent comme des sessions complètes, chacune dans son propre git worktree si vous le souhaitez, et sont fusionnées quand
  vous donnez votre accord.
- **Vue en direct.** La barre latérale affiche chaque agent, ce qu'il fait et depuis combien de temps il tourne. Cliquez sur l'un d'eux pour ouvrir sa session.
- **Messages.** Les agents et les sessions s'envoient des messages. Les fenêtres Hordecode sur le même ordinateur peuvent aussi le faire, quand vous
  l'activez.
- **Tableau de tâches partagé.** Les tâches restent visibles pour tous les agents jusqu'à leur clôture.
- **Advisor.** Un second modèle peut examiner un travail risqué et ajouter de courtes notes. Vous l'activez avec `/advisor`.

En savoir plus : [agents et délégation](docs/FEATURE-REFERENCE.md#3-agents-and-delegation).

### Pipelines et automatisation

- **Harness.** Un mode avec 16 skills pour construire avec méthode : brainstorming, plan, test d'abord, débogage, revue, vérification et plus encore.
- **Research.** Un mode en neuf étapes, de la question à une décision écrite. `/deep-research` envoie plusieurs agents
  chercher des informations et rédige un seul rapport.
- **Workflows.** Des scripts qui exécutent de nombreux agents dans un ordre fixe, en parallèle ou l'un après l'autre. Quatre sont intégrés, et
  vous pouvez écrire les vôtres. Un workflow interrompu peut être repris.
- **Tâches planifiées.** « Vérifie le build tous les jours ouvrés à 9 h. » Les tâches s'exécutent pendant que Hordecode est ouvert, et une exécution manquée est rattrapée
  plus tard. Les commandes shell qu'elles contiennent nécessitent votre approbation.
- **Skills.** 23 skills sont inclus, par exemple pour les fichiers PDF et les articles scientifiques. Ajoutez les vôtres avec un seul fichier Markdown.

En savoir plus : [pipelines et automatisation](docs/FEATURE-REFERENCE.md#4-pipelines-and-automation), [skills](docs/FEATURE-REFERENCE.md#5-skills).

### Contrôle et sécurité

- **Questions avant les actions risquées.** La suppression, la modification de votre système et la publication avec des commandes comme `git push` ou
  `npm publish` sont demandées à chaque fois, même en mode automatique.
- **Trois niveaux.** `careful` demande avant chaque modification, `normal` suit vos règles, `auto` travaille de manière autonome et demande tout de même
  pour les actions ci-dessus.
- **Confiance du projet.** Un projet que vous ne connaissez pas ne peut pas exécuter son propre code, assouplir vos règles ni envoyer vos clés vers une autre
  adresse.
- **Un historique.** `/approvals` montre ce qui a été demandé et ce que vous avez répondu, et permet de retirer une autorisation.
- **Modifications sûres.** L'agent doit lire un fichier avant de le modifier, et il voit si le fichier a été changé par quelqu'un d'autre.
- **Plus si nécessaire.** Un bac à sable shell expérimental pour Linux et un journal d'autorisations infalsifiable peuvent
  être activés.

En savoir plus : [advisor et garde-fous](docs/FEATURE-REFERENCE.md#8-guardrails-and-safety), [autorisations, confiance et approbations](docs/FEATURE-REFERENCE.md#85-permissions-trust-and-approvals).

### Coût

- **Coût en direct.** La barre latérale affiche le coût, les tokens et le contexte, tous les subagents inclus.
- **Limites de dépenses.** Définissez une limite pour une session avec tous ses subagents, ou pour une journée. À la limite, une session ouverte vous le demande
  et le travail en arrière-plan s'arrête.
- **Compteurs d'utilisation.** Pour les abonnements qui le signalent, vous voyez combien il reste de votre quota et quand il se réinitialise.

En savoir plus : [budget et utilisation](docs/FEATURE-REFERENCE.md#6-budget-usage-and-notices).

### Vos données

- **Tout en local.** Les sessions et la mémoire restent dans une base de données et dans des fichiers sur votre ordinateur.
- **Bien rangé.** Les anciennes sessions passent dans des archives mensuelles compressées, avec des sauvegardes vérifiées, et se rouvrent quand vous en avez besoin.
  Définissez au bout de combien de jours avec `db.cold_after_days`.
- **Apportez vos sessions.** Importez vos anciennes sessions Claude Code, Codex et opencode avec `horde session import-claude`,
  `import-codex` et `import-opencode`.

En savoir plus : [stockage et archives](docs/FEATURE-REFERENCE.md#10-storage-and-operations).

## Premiers pas

Tapez ceci comme des messages normaux :

| Dites ceci | Ce qui se passe |
| --- | --- |
| « Explique-moi ce projet. » | Il lit le code et répond. |
| « Retiens que ce projet utilise Bun. » | Une session ultérieure le saura. |
| « Passe en revue les modifications en cours en arrière-plan. » | Un subagent travaille dans sa propre session et fait un retour. |
| « Vérifie le build tous les jours ouvrés à 9 h. » | Une tâche planifiée est créée ; elle s'exécute tant que Hordecode est ouvert. |

Les commandes commencent par `/`. Tapez `/` pour toutes les voir avec une courte description. Celles à connaître en premier :

| Pour | Commandes |
| --- | --- |
| Travail de longue durée | `/goal`, `/contract`, `/rebuild`, `/recover` |
| Agents et travail en arrière-plan | `/btw`, `/workflows`, `/loops`, `/peers`, `/advisor` |
| Recherche et revue | `/deep-research`, `/review`, `/diff` |
| Mémoire | `/dream`, `/distill` |
| Contrôle | `/approvals`, `/usage`, `/undo`, `/connect`, `/models` |

Ce que fait chaque commande : [Guide](docs/GUIDE.md#commands).

## Modes

Appuyez sur `Tab` pour changer.

- **build** : le mode par défaut, pour les modifications directes.
- **plan** : observe et planifie sans modifier votre code.
- **harness** : travail de construction en étapes fixes : planifier, tester d'abord, implémenter, relire, vérifier.
- **research** : questions qui demandent des sources, des preuves et une décision.

Deux modes expérimentaux sont désactivés jusqu'à ce que vous les activiez dans la configuration ; voir la [référence des fonctionnalités](docs/FEATURE-REFERENCE.md#31-modes-tab-switches) :

- **max** : plusieurs réponses candidates sont produites à chaque étape, un juge en choisit une et seule celle-ci est exécutée. Cela utilise plus
  d'appels au modèle, donc cela coûte plus cher.
- **orchestrator** : confie tout le travail à des sessions enfants et les coordonne, y compris entre plusieurs projets.

## Sécurité et confidentialité

- Hordecode demande avant de supprimer des fichiers, de publier quelque chose ou de modifier votre système, et un projet auquel vous ne faites pas confiance ne peut pas assouplir les règles.
- Les sessions et la mémoire sont stockées sur votre ordinateur. Ce dont un modèle a besoin pour répondre est envoyé au fournisseur que vous avez choisi.
- Il n'y a pas de télémétrie produit. [Chaque connexion réseau](docs/NETWORK.md) est listée, avec la manière de la désactiver.
- Les demandes d'autorisation ne sont pas un bac à sable. Pour une isolation complète, utilisez un conteneur ou une machine virtuelle ; voir
  [SECURITY.md](SECURITY.md).

> [!WARNING]
> Hordecode est en développement actif (0.1.x). Sauvegardez votre dossier de données avant une mise à niveau ; `horde debug paths` indique où il se trouve (`data`).

## En savoir plus

- [Documentation](https://hordecode.com/docs/)
- [Guide](docs/GUIDE.md) : comment tout fonctionne, cas d'usage, tous les outils, nos mesures
- [Configuration](docs/CONFIGURATION.md) et [référence des fonctionnalités](docs/FEATURE-REFERENCE.md)
- [Dépannage](https://hordecode.com/docs/troubleshooting/)
- [Limites connues](CHANGELOG.md#known-limitations) et [politique de sécurité](SECURITY.md)
- [Contribuer](CONTRIBUTING.md) et [feuille de route](ROADMAP.md)

## Origines et licence

Hordecode est développé et maintenu par [Silicon Stencil](https://siliconstencil.com) sous la [licence MIT](LICENSE).
Il est né de [opencode](https://github.com/anomalyco/opencode) ; son supervisor et son harness sont basés sur des conceptions de
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code). Aujourd'hui, il est développé de manière indépendante et n'est ni affilié ni
approuvé par l'un ou l'autre de ces projets. Les fichiers de configuration, plugins et serveurs MCP opencode existants continuent de fonctionner.

MiMo Code est publié sous la licence MIT avec les [Use Restrictions](USE_RESTRICTIONS.md) de Xiaomi, qui s'appliquent
à MiMo Code et à ses dérivés ; ce fichier est inclus sans modification.

<!-- translated from README.md 6b581d71e468 -->
