<p align="center">
  <a href="https://hordecode.com"><img src="assets/logo.svg" alt="Hordecode" width="96" height="96"></a>
</p>
<h1 align="center">Hordecode</h1>
<p align="center">Der KI-Coding-Agent für Arbeit, die nicht in eine einzige Runde passt.</p>
<p align="center">
  <a href="https://hordecode.com">Website</a> |
  <a href="https://hordecode.com/docs/">Doku</a> |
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
<p align="center">Dies ist eine Übersetzung; die englische <a href="README.md">README</a> ist die Referenz.</p>

<p align="center"><img src="assets/screenshot.png" alt="Hordecode fragt vor einem git push nach"></p>

## Was ist Hordecode?

Hordecode ist eine Open-Source-Plattform für KI-Coding-Agenten und läuft in deinem Terminal. Du sagst in einfachen Worten,
was du willst. Es liest dein Projekt, ändert Dateien, führt Befehle und Tests aus und zeigt dir jeden Schritt.

Hordecode ist für die Arbeit rund um eine einzelne Anfrage gebaut: für Arbeit, die Tage dauert, für Entscheidungen, die nicht
vergessen werden dürfen, für Teile, die nebeneinander laufen können, und für Aktionen, die dein Ja brauchen. Ein Sprachmodell
beginnt jede Sitzung bei null. Hordecode ist der Teil um das Modell herum, der sich erinnert, plant, delegiert, prüft und fragt.

Der Name beschreibt, wie es funktioniert: eine Horde von Agenten, die zusammenarbeiten, mit einem Supervisor, der alle im Blick behält.

| Was du brauchst | Was Hordecode dir gibt |
| --- | --- |
| Arbeit, die Tage dauert | Checkpoints, Wiederaufbau nach vollem Kontext, Wiederherstellung nach Stopp oder Absturz |
| Einen Agenten, der dein Projekt kennt | Projektgedächtnis, Suche in allen früheren Sitzungen, `/dream` und `/distill` |
| Viele Dinge gleichzeitig | Subagents, Kind-Sitzungen in ihrem eigenen git worktree, eine Live-Ansicht von allen |
| Arbeit nach einem Standard | Harness- und research-Pipelines, Workflows, `/goal`, `/contract` |
| Wiederkehrende Aufgaben | Geplante Jobs und Schleifen |
| Kontrolle | Rückfragen vor Aktionen, Projektvertrauen, ein Protokoll deiner Antworten |
| Planbare Kosten | Ausgabenlimits, Live-Kosten, Nutzungsanzeigen der Anbieter |
| Deine eigenen Werkzeuge | Mehr als 200 Anbieter, lokale Modelle, MCP-Server, Plugins, Skills |

Nutze es für Arbeit, die sich über viele Sitzungen oder viele Agenten erstreckt, und für die kleine Änderung zwischendurch.

## Installation

```bash
# macOS, Linux, Windows
npm install -g hordecode

# macOS, Linux
curl -fsSL https://hordecode.com/install | bash
```

Öffne dann deinen Projektordner und starte es:

```bash
cd my-project
horde
```

Beim ersten Start gibst du `/connect` ein und wählst einen Anbieter: einen API-Schlüssel, ChatGPT Plus/Pro, GitHub Copilot, einen OpenCode-
Plan oder ein lokales Modell. Mehr als 200 Anbieter stehen im Katalog. Hordecode ist kostenlos; du zahlst nur deinen Modellanbieter.

## Was es kann

### Lange Arbeit

- **Checkpoints.** Während du arbeitest, speichert Hordecode den Zustand der Sitzung: Ziel, Entscheidungen, Regeln, Dateien und den nächsten Schritt.
- **Wiederaufbau.** Wenn der Kontext voll ist, läuft die Sitzung vom Checkpoint aus weiter. `/rebuild` macht das, wenn du willst.
- **Wiederherstellung.** Nach einem Absturz öffnest du die Sitzung wieder und machst weiter; `/recover` setzt eine unterbrochene Runde fort. Wenn
  die Verbindung mitten in einer Antwort abbricht, geht die Antwort dort weiter, wo sie aufgehört hat.
- **Ziele und Verträge.** `/goal` lässt den Agenten weiterarbeiten, bis ein Richtermodell sagt, dass das Ziel erreicht ist. `/contract` akzeptiert die
  Arbeit nur, wenn deine Prüfkommandos erfolgreich durchlaufen.
- **Rückkehr-Zusammenfassung.** Kommst du nach einer Pause zurück, sagt dir eine kurze Notiz, wo die Dinge stehen.

Mehr dazu: [Kontinuität bei langer Arbeit](docs/FEATURE-REFERENCE.md#2-long-work-continuity).

### Gedächtnis

- **Projektgedächtnis.** Sag "Merk dir, dass ...", und eine spätere Sitzung weiß es. Die wichtigsten Regeln und Entscheidungen werden
  beim Start einer Sitzung geladen.
- **Suche nach Wörtern und nach Bedeutung.** Die Wortsuche funktioniert sofort. Die Suche nach Bedeutung und ein zweiter Ranking-Schritt laufen auf deinem eigenen
  Computer; du schaltest sie ein, wenn du willst.
- **Vollständiger Verlauf.** Der Agent kann die genauen Worte, Befehle und Ergebnisse früherer Sitzungen finden.
- **Gedächtnis, das besser wird.** `/dream` bringt verstreute Notizen zusammen. `/distill` macht aus wiederkehrender Arbeit Skills, Agenten oder
  Befehle.

Das Gedächtnis wird als einfache Markdown-Dateien auf deinem Computer gespeichert. Das Entfernen eines Eintrags braucht immer dein Ja.

Mehr dazu: [Gedächtnis und Abruf](docs/FEATURE-REFERENCE.md#1-memory-and-recall).

### Eine Horde von Agenten

- **Subagents.** Der Hauptagent gibt Recherche, Review oder Umsetzung an Subagents ab und arbeitet weiter. Standardmäßig laufen bis zu 8
  gleichzeitig, und ein Subagent kann eigene Helfer haben.
- **Jedes Modell für jeden Agenten.** Ein starkes Modell kann planen, während ein günstigeres oder lokales die einfachen Teile erledigt.
- **Kind-Sitzungen.** Unabhängige Aufgaben laufen als vollständige Sitzungen, jede bei Bedarf in ihrem eigenen git worktree, und werden zusammengeführt, wenn
  du zustimmst.
- **Live-Ansicht.** Die Seitenleiste zeigt jeden Agenten, was er tut und wie lange er schon läuft. Klicke auf einen, um seine Sitzung zu öffnen.
- **Nachrichten.** Agenten und Sitzungen senden sich gegenseitig Nachrichten. Hordecode-Fenster auf demselben Computer können das auch, wenn du
  es einschaltest.
- **Gemeinsames Aufgabenboard.** Aufgaben bleiben für alle Agenten sichtbar, bis sie geschlossen sind.
- **Advisor.** Ein zweites Modell kann riskante Arbeit prüfen und kurze Hinweise geben. Du schaltest es mit `/advisor` ein.

Mehr dazu: [Agenten und Delegation](docs/FEATURE-REFERENCE.md#3-agents-and-delegation).

### Pipelines und Automatisierung

- **Harness.** Ein Modus mit 16 Skills für sorgfältiges Bauen: Brainstorming, Planung, erst testen, debuggen, Review, Verifizieren und mehr.
- **Research.** Ein Modus mit neun Schritten, von der Frage bis zur schriftlichen Entscheidung. `/deep-research` schickt mehrere Agenten zum
  Suchen los und schreibt einen Bericht.
- **Workflows.** Skripte, die viele Agenten in fester Reihenfolge, parallel oder nacheinander ausführen. Vier sind eingebaut, und
  du kannst eigene schreiben. Ein unterbrochener Workflow kann fortgesetzt werden.
- **Geplante Jobs.** "Prüfe den Build jeden Werktag um 9 Uhr." Jobs laufen, während Hordecode geöffnet ist, und ein verpasster Lauf wird
  später nachgeholt. Shell-Befehle darin brauchen deine Zustimmung.
- **Skills.** 23 Skills sind enthalten, zum Beispiel für PDF-Dateien und wissenschaftliche Arbeiten. Füge deine eigenen mit einer Markdown-Datei hinzu.

Mehr dazu: [Pipelines und Automatisierung](docs/FEATURE-REFERENCE.md#4-pipelines-and-automation), [Skills](docs/FEATURE-REFERENCE.md#5-skills).

### Kontrolle und Sicherheit

- **Rückfragen vor riskanten Aktionen.** Löschen, Änderungen an deinem System und Veröffentlichungen mit Befehlen wie `git push` oder
  `npm publish` werden jedes Mal abgefragt, auch im automatischen Modus.
- **Drei Stufen.** `careful` fragt vor jeder Änderung, `normal` folgt deinen Regeln, `auto` arbeitet selbstständig und fragt trotzdem
  bei den oben genannten Aktionen.
- **Projektvertrauen.** Ein Projekt, das du nicht kennst, kann keinen eigenen Code ausführen, deine Regeln nicht lockern und deine Schlüssel nicht an eine andere
  Adresse senden.
- **Ein Protokoll.** `/approvals` zeigt, was gefragt wurde und was du geantwortet hast, und zieht eine Berechtigung zurück.
- **Sichere Bearbeitungen.** Der Agent muss eine Datei lesen, bevor er sie ändert, und merkt, wenn die Datei von jemand anderem geändert wurde.
- **Mehr bei Bedarf.** Eine experimentelle Shell-Sandbox für Linux und ein manipulationssicheres Berechtigungsprotokoll können
  eingeschaltet werden.

Mehr dazu: [Advisor und Schutzmaßnahmen](docs/FEATURE-REFERENCE.md#8-guardrails-and-safety), [Berechtigungen, Vertrauen und Freigaben](docs/FEATURE-REFERENCE.md#85-permissions-trust-and-approvals).

### Kosten

- **Live-Kosten.** Die Seitenleiste zeigt Kosten, Tokens und Kontext, alle Subagents eingeschlossen.
- **Ausgabenlimits.** Lege ein Limit für eine Sitzung mit all ihren Subagents oder für einen Tag fest. Am Limit fragt dich eine offene Sitzung,
  und Hintergrundarbeit stoppt.
- **Nutzungsanzeigen.** Bei Abos, die das melden, siehst du, wie viel von deinem Kontingent übrig ist und wann es zurückgesetzt wird.

Mehr dazu: [Budget und Nutzung](docs/FEATURE-REFERENCE.md#6-budget-usage-and-notices).

### Deine Daten

- **Alles lokal.** Sitzungen und Gedächtnis bleiben in einer Datenbank und in Dateien auf deinem Computer.
- **Geordnet aufbewahrt.** Alte Sitzungen wandern in komprimierte Monatsarchive mit geprüften Backups und öffnen sich wieder, wenn du sie brauchst.
  Lege mit `db.cold_after_days` fest, nach wie vielen Tagen.
- **Bring deine Sitzungen mit.** Importiere frühere Claude Code-, Codex- und opencode-Sitzungen mit `horde session import-claude`,
  `import-codex` und `import-opencode`.

Mehr dazu: [Speicher und Archive](docs/FEATURE-REFERENCE.md#10-storage-and-operations).

## Erste Schritte

Tippe diese als normale Nachrichten:

| Sag das | Was passiert |
| --- | --- |
| "Erkläre mir dieses Projekt." | Es liest den Code und antwortet. |
| "Merk dir, dass dieses Projekt Bun verwendet." | Eine spätere Sitzung weiß es. |
| "Prüfe die offenen Änderungen im Hintergrund." | Ein Subagent arbeitet in seiner eigenen Sitzung und meldet sich zurück. |
| "Prüfe den Build jeden Werktag um 9 Uhr." | Ein geplanter Job wird erstellt; er läuft, solange Hordecode geöffnet ist. |

Befehle beginnen mit `/`. Tippe `/`, um alle mit einer kurzen Beschreibung zu sehen. Diese solltest du zuerst kennen:

| Wofür | Befehle |
| --- | --- |
| Lange Arbeit | `/goal`, `/contract`, `/rebuild`, `/recover` |
| Agenten und Hintergrundarbeit | `/btw`, `/workflows`, `/loops`, `/peers`, `/advisor` |
| Recherche und Review | `/deep-research`, `/review`, `/diff` |
| Gedächtnis | `/dream`, `/distill` |
| Kontrolle | `/approvals`, `/usage`, `/undo`, `/connect`, `/models` |

Was jeder Befehl macht: [Guide](docs/GUIDE.md#commands).

## Modi

Drücke `Tab`, um zu wechseln.

- **build**: der Standard, für direkte Änderungen.
- **plan**: schaut und plant, ohne deinen Code zu ändern.
- **harness**: Bauarbeit in festen Schritten: planen, erst testen, umsetzen, prüfen, verifizieren.
- **research**: Fragen, die Quellen, Belege und eine Entscheidung brauchen.

Zwei experimentelle Modi sind aus, bis du sie in der Konfiguration einschaltest; siehe die [Funktionsreferenz](docs/FEATURE-REFERENCE.md#31-modes-tab-switches):

- **max**: Für jeden Schritt werden mehrere Kandidatenantworten erzeugt, ein Richter wählt eine aus und nur diese wird ausgeführt. Es verbraucht mehr
  Modellaufrufe und kostet deshalb mehr.
- **orchestrator**: Gibt die gesamte Arbeit an Kind-Sitzungen ab und koordiniert sie, auch über mehrere Projekte hinweg.

## Sicherheit und Datenschutz

- Hordecode fragt, bevor es Dateien löscht, etwas veröffentlicht oder dein System ändert, und ein Projekt, dem du nicht vertraust, kann die Regeln nicht lockern.
- Sitzungen und Gedächtnis werden auf deinem Computer gespeichert. Was ein Modell für eine Antwort braucht, wird an den von dir gewählten Anbieter gesendet.
- Es gibt keine Produkttelemetrie. [Jede Netzwerkverbindung](docs/NETWORK.md) ist aufgeführt, zusammen mit der Möglichkeit, sie abzuschalten.
- Berechtigungsabfragen sind keine Sandbox. Für vollständige Isolation nutze einen Container oder eine virtuelle Maschine; siehe
  [SECURITY.md](SECURITY.md).

> [!WARNING]
> Hordecode befindet sich in aktiver Entwicklung (0.1.x). Sichere deinen Datenordner vor einem Upgrade; `horde debug paths` zeigt, wo er liegt (`data`).

## Mehr erfahren

- [Dokumentation](https://hordecode.com/docs/)
- [Guide](docs/GUIDE.md): wie alles funktioniert, Anwendungsfälle, alle Werkzeuge, unsere Messungen
- [Konfiguration](docs/CONFIGURATION.md) und [Funktionsreferenz](docs/FEATURE-REFERENCE.md)
- [Fehlerbehebung](https://hordecode.com/docs/troubleshooting/)
- [Bekannte Einschränkungen](CHANGELOG.md#known-limitations) und [Sicherheitsrichtlinie](SECURITY.md)
- [Mitwirken](CONTRIBUTING.md) und [Roadmap](ROADMAP.md)

## Ursprung und Lizenz

Hordecode wird von [Silicon Stencil](https://siliconstencil.com) unter der [MIT-Lizenz](LICENSE) entwickelt und gepflegt.
Es entstand aus [opencode](https://github.com/anomalyco/opencode); sein Supervisor und sein harness basieren auf Entwürfen aus
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code). Heute wird es unabhängig weiterentwickelt und ist mit keinem der beiden Projekte verbunden
oder von ihnen unterstützt. Bestehende opencode-Konfigurationsdateien, Plugins und MCP-Server funktionieren weiterhin.

MiMo Code wird unter der MIT-Lizenz zusammen mit Xiaomis [Use Restrictions](USE_RESTRICTIONS.md) veröffentlicht; diese gelten
für MiMo Code und seine Ableitungen; diese Datei ist unverändert enthalten.

<!-- translated from README.md 6b581d71e468 -->
