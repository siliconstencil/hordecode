<p align="center">
  <a href="https://hordecode.com"><img src="assets/logo.svg" alt="Hordecode" width="96" height="96"></a>
</p>
<h1 align="center">Hordecode</h1>
<p align="center">AI-kodeagenten til arbejde, der ikke kan klares i én omgang.</p>
<p align="center">
  <a href="https://hordecode.com">Website</a> |
  <a href="https://hordecode.com/docs/">Dokumentation</a> |
  <a href="CHANGELOG.md">Ændringslog</a>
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
Dette er en oversættelse; den engelske [README](README.md) er referencen.

<p align="center"><img src="assets/screenshot.png" alt="Hordecode spørger før et git push"></p>

## Hvad er Hordecode?

Hordecode er en open source-platform til AI-kodeagenter, og den kører i din terminal. Du fortæller med almindelige ord, hvad du vil have. Den læser dit projekt, ændrer filer, kører kommandoer og tests og viser dig hvert trin.

Hordecode er bygget til det arbejde, der ligger omkring en enkelt forespørgsel: arbejde der tager dage, beslutninger der ikke må glemmes, dele der kan køre side om side, og handlinger der kræver dit ja. En sprogmodel starter hver session fra nul. Hordecode er det lag omkring modellen, der husker, planlægger, uddelegerer, tjekker og spørger.

Navnet fortæller, hvordan det virker: en horde af agenter, der arbejder sammen, med en supervisor der holder styr på dem alle.

| Du har brug for | Hordecode giver dig |
| --- | --- |
| Arbejde, der varer i dage | Kontrolpunkter, genopbygning efter fuld kontekst, genoptagelse efter stop eller nedbrud |
| En agent, der kender dit projekt | Projekt-hukommelse, søgning i alle tidligere sessioner, `/dream` og `/distill` |
| Mange ting på samme tid | Subagenter, børnesessioner i deres eget git worktree, et live-overblik over dem alle |
| Arbejde udført efter en standard | Harness- og research-pipelines, workflows, `/goal`, `/contract` |
| Opgaver der gentager sig | Planlagte opgaver og loops |
| Kontrol | Spørgsmål om tilladelser, projekttillid, en log over dine svar |
| Kendte omkostninger | Forbrugsgrænser, live-omkostning, målere for udbyderforbrug |
| Dine egne værktøjer | Mere end 200 udbydere, lokale modeller, MCP-servere, plugins, skills |

Brug det til arbejde, der strækker sig over mange sessioner eller mange agenter, og til den lille ændring indimellem.

## Installation

```bash
# macOS, Linux, Windows
npm install -g hordecode

# macOS, Linux
curl -fsSL https://hordecode.com/install | bash
```

Åbn derefter din projektmappe og start den:

```bash
cd my-project
horde
```

Ved første start skal du skrive `/connect` og vælge en udbyder: en API-nøgle, ChatGPT Plus/Pro, GitHub Copilot, en OpenCode-plan eller en lokal model. Der er mere end 200 udbydere i kataloget. Hordecode er gratis; du betaler kun din modeludbyder.

## Hvad den kan

### Langvarigt arbejde

- **Kontrolpunkter.** Mens du arbejder, gemmer Hordecode sessionens tilstand: målet, beslutninger, regler, filer og næste trin.
- **Genopbygning.** Når konteksten er fuld, fortsætter sessionen fra kontrolpunktet. `/rebuild` gør det, når du vil.
- **Genoptagelse.** Efter et nedbrud kan du åbne sessionen igen og fortsætte; `/recover` fortsætter en afbrudt tur. Hvis forbindelsen ryger midt i et svar, fortsætter svaret, hvor det stoppede.
- **Mål og kontrakter.** `/goal` lader agenten arbejde videre, indtil en dommermodel vurderer, at målet er nået. `/contract` accepterer først arbejdet, når dine tjekkommandoer består.
- **Kort opsummering ved tilbagekomst.** Kom tilbage efter en pause, og en kort note fortæller dig, hvor tingene står.

Mere: [kontinuitet i langvarigt arbejde](docs/FEATURE-REFERENCE.md#2-long-work-continuity).

### Hukommelse

- **Projekt-hukommelse.** Sig "husk at ..." og en senere session ved det. De vigtigste regler og beslutninger indlæses, når en session starter.
- **Søgning på ord og på betydning.** Ordsøgning virker med det samme. Betydningssøgning og et andet rangerings-trin kører på din egen computer; du slår dem til, når du vil.
- **Fuld historik.** Agenten kan finde de præcise ord, kommandoer og resultater fra tidligere sessioner.
- **Hukommelse der bliver bedre.** `/dream` samler spredte noter. `/distill` gør arbejde, du gentager, til skills, agenter eller kommandoer.

Hukommelsen gemmes som almindelige Markdown-filer på din computer. At fjerne en post kræver altid dit ja.

Mere: [hukommelse og genkaldelse](docs/FEATURE-REFERENCE.md#1-memory-and-recall).

### En horde af agenter

- **Subagenter.** Hovedagenten giver research, gennemgang eller implementering til subagenter og fortsætter med at arbejde. Op til 8 kører samtidig som standard, og en subagent kan have sine egne hjælpere.
- **Enhver model til enhver agent.** En stærk model kan planlægge, mens en billigere eller lokal model tager de enkle dele.
- **Børnesessioner.** Uafhængige opgaver kører som fulde sessioner, hver i sit eget git worktree hvis du vil, og flettes sammen, når du accepterer.
- **Live-overblik.** Sidepanelet viser hver agent, hvad den laver, og hvor længe den har kørt. Klik på en for at åbne dens session.
- **Beskeder.** Agenter og sessioner sender beskeder til hinanden. Hordecode-vinduer på samme computer kan også gøre det, når du slår det til.
- **Fælles opgavetavle.** Opgaver forbliver synlige for alle agenter, indtil de lukkes.
- **Advisor.** En anden model kan holde øje med risikabelt arbejde og tilføje korte noter. Du slår det til med `/advisor`.

Mere: [agenter og delegering](docs/FEATURE-REFERENCE.md#3-agents-and-delegation).

### Pipelines og automatisering

- **Harness.** En tilstand med 16 skills til omhyggeligt byggeri: brainstorm, planlægning, test først, debugging, gennemgang, verificering med mere.
- **Research.** En tilstand med ni trin, fra spørgsmålet til en skriftlig beslutning. `/deep-research` sender flere agenter ud for at søge og skriver én rapport.
- **Workflows.** Scripts der kører mange agenter i en fast rækkefølge, parallelt eller efter hinanden. Fire er indbygget, og du kan skrive dine egne. Et workflow, der blev afbrudt, kan genoptages.
- **Planlagte opgaver.** "Tjek buildet hver hverdag kl. 9." Opgaver kører, mens Hordecode er åbent, og én oversprungen kørsel indhentes senere. Shell-kommandoer i dem kræver din godkendelse.
- **Skills.** 23 skills er inkluderet, for eksempel til PDF-filer og videnskabelige artikler. Tilføj din egen med én Markdown-fil.

Mere: [pipelines og automatisering](docs/FEATURE-REFERENCE.md#4-pipelines-and-automation), [skills](docs/FEATURE-REFERENCE.md#5-skills).

### Kontrol og sikkerhed

- **Spørgsmål før risikable handlinger.** Sletning, ændring af dit system og publicering med kommandoer som `git push` eller `npm publish` bliver spurgt om hver gang, også i automatisk tilstand.
- **Tre niveauer.** `careful` spørger før hver ændring, `normal` følger dine regler, `auto` arbejder selvstændigt og spørger stadig om handlingerne ovenfor.
- **Projekttillid.** Et projekt, du ikke stoler på, kan ikke køre sin egen kode, lempe dine regler eller sende dine nøgler til en anden adresse.
- **En log.** `/approvals` viser, hvad der blev spurgt om, og hvad du svarede, og kan trække en tilladelse tilbage.
- **Sikre redigeringer.** Agenten skal læse en fil, før den ændrer den, og kan se, når filen er blevet ændret af en anden.
- **Mere når du har brug for det.** En eksperimentel shell-sandbox til Linux og en manipulationssikker tilladelseslog kan slås til.

Mere: [advisor og sikkerhedsforanstaltninger](docs/FEATURE-REFERENCE.md#8-guardrails-and-safety), [tilladelser, tillid og godkendelser](docs/FEATURE-REFERENCE.md#85-permissions-trust-and-approvals).

### Omkostninger

- **Live-omkostning.** Sidepanelet viser omkostning, tokens og kontekst, inklusive alle subagenter.
- **Forbrugsgrænser.** Sæt en grænse for en session med alle dens subagenter eller for en dag. Ved grænsen spørger en åben session dig, og baggrundsarbejde stopper.
- **Forbrugsmålere.** For abonnementer, der understøtter det, kan du se, hvor meget af din kvote der er tilbage, og hvornår den nulstilles.

Mere: [budget og forbrug](docs/FEATURE-REFERENCE.md#6-budget-usage-and-notices).

### Dine data

- **Alt lokalt.** Sessioner og hukommelse bliver i en database og i filer på din computer.
- **Holdt i orden.** Gamle sessioner flyttes til komprimerede månedlige arkiver med kontrollerede sikkerhedskopier og åbnes igen, når du har brug for dem. Indstil efter hvor mange dage med `db.cold_after_days`.
- **Tag dine sessioner med.** Importer tidligere Claude Code-, Codex- og opencode-sessioner med `horde session import-claude`, `import-codex` og `import-opencode`.

Mere: [lagring og arkiver](docs/FEATURE-REFERENCE.md#10-storage-and-operations).

## Første skridt

Skriv dette som almindelige beskeder:

| Sig dette | Hvad der sker |
| --- | --- |
| "Forklar mig dette projekt." | Den læser koden og svarer. |
| "Husk at dette projekt bruger Bun." | En senere session ved det. |
| "Gennemgå de åbne ændringer i baggrunden." | En subagent arbejder i sin egen session og rapporterer tilbage. |
| "Tjek buildet hver hverdag kl. 9." | Der oprettes en planlagt opgave; den kører, mens Hordecode er åbent. |

Kommandoer starter med `/`. Skriv `/` for at se dem alle med en kort beskrivelse. Dem du bør kende først:

| Til | Kommandoer |
| --- | --- |
| Langvarigt arbejde | `/goal`, `/contract`, `/rebuild`, `/recover` |
| Agenter og baggrundsarbejde | `/btw`, `/workflows`, `/loops`, `/peers`, `/advisor` |
| Research og gennemgang | `/deep-research`, `/review`, `/diff` |
| Hukommelse | `/dream`, `/distill` |
| Kontrol | `/approvals`, `/usage`, `/undo`, `/connect`, `/models` |

Hvad hver enkelt gør: [Guide](docs/GUIDE.md#commands).

## Tilstande

Tryk på `Tab` for at skifte.

- **build**: standardtilstanden til direkte ændringer.
- **plan**: undersøger og planlægger uden at ændre din kode.
- **harness**: byggearbejde i faste trin: plan, test først, implementering, gennemgang, verificering.
- **research**: spørgsmål der kræver kilder, evidens og en beslutning.

To eksperimentelle tilstande er slået fra, indtil du slår dem til i konfigurationen; se [funktionsoversigten](docs/FEATURE-REFERENCE.md#31-modes-tab-switches):

- **max**: der laves flere kandidat-svar for hvert trin, en dommer vælger ét, og kun det ene køres. Det bruger flere modelkald, så det koster mere.
- **orchestrator**: giver alt arbejdet til børnesessioner og koordinerer dem, også på tværs af flere projekter.

## Sikkerhed og privatliv

- Hordecode spørger, før den sletter filer, publicerer noget eller ændrer dit system, og et projekt du ikke har givet tillid til kan ikke lempe reglerne.
- Sessioner og hukommelse gemmes på din computer. Det, en model har brug for for at svare, sendes til den udbyder, du har valgt.
- Der er ingen produkttelemetri. [Hver netværksforbindelse](docs/NETWORK.md) er opført sammen med hvordan du slår den fra.
- Spørgsmål om tilladelser er ikke en sandbox. Brug en container eller en virtuel maskine for fuld isolation; se
  [SECURITY.md](SECURITY.md).

> [!WARNING]
> Hordecode er under aktiv udvikling (0.1.x). Tag en sikkerhedskopi af din datamappe før en opgradering; `horde debug paths` viser, hvor den ligger (`data`).

## Læs mere

- [Dokumentation](https://hordecode.com/docs/)
- [Guide](docs/GUIDE.md): hvordan det hele virker, eksempler på brug, alle værktøjer, vores målinger
- [Konfiguration](docs/CONFIGURATION.md) og [funktionsoversigt](docs/FEATURE-REFERENCE.md)
- [Fejlfinding](https://hordecode.com/docs/troubleshooting/)
- [Kendte begrænsninger](CHANGELOG.md#known-limitations) og [sikkerhedspolitik](SECURITY.md)
- [Bidrag](CONTRIBUTING.md) og [roadmap](ROADMAP.md)

## Oprindelse og licens

Hordecode bygges og vedligeholdes af [Silicon Stencil](https://siliconstencil.com) under [MIT-licensen](LICENSE).
Det startede fra [opencode](https://github.com/anomalyco/opencode); dets supervisor og harness er baseret på design fra
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code). I dag udvikles det selvstændigt og er ikke tilknyttet eller
godkendt af nogen af de to projekter. Eksisterende opencode-konfigurationsfiler, plugins og MCP-servere fortsætter med at virke.

MiMo Code er udgivet under MIT-licensen sammen med Xiaomis [Use Restrictions](USE_RESTRICTIONS.md), som gælder
for MiMo Code og dets afledte værker; den fil er inkluderet uændret.

<!-- translated from README.md 6b581d71e468 -->
