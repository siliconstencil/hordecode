<p align="center">
  <a href="https://hordecode.com"><img src="assets/logo.svg" alt="Hordecode" width="96" height="96"></a>
</p>
<h1 align="center">Hordecode</h1>
<p align="center">AI-kodeagenten for arbeid som ikke får plass i én runde.</p>
<p align="center">
  <a href="https://hordecode.com">Nettsted</a> |
  <a href="https://hordecode.com/docs/">Dokumentasjon</a> |
  <a href="CHANGELOG.md">Endringslogg</a>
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
Dette er en oversettelse; den engelske [README](README.md) er referansen.

<p align="center"><img src="assets/screenshot.png" alt="Hordecode spør før en git push"></p>

## Hva er Hordecode?

Hordecode er en plattform med åpen kildekode for AI-kodeagenter, og den kjører i terminalen din. Du sier med vanlige ord hva du vil ha. Den leser prosjektet ditt, endrer filer, kjører kommandoer og tester, og viser deg hvert steg.

Hordecode er laget for arbeidet rundt en enkelt forespørsel: arbeid som tar dager, beslutninger som ikke må glemmes, deler som kan kjøre side om side, og handlinger som trenger ditt ja. En språkmodell starter hver økt fra null. Hordecode er laget rundt modellen som husker, planlegger, delegerer, sjekker og spør.

Navnet sier hvordan det fungerer: en horde av agenter som jobber sammen, med en supervisor som holder oversikt over dem alle.

| Du trenger | Hordecode gir deg |
| --- | --- |
| Arbeid som varer i dager | Sjekkpunkter, gjenoppbygging etter full kontekst, gjenopptak etter stopp eller krasj |
| En agent som kjenner prosjektet ditt | Prosjektminne, søk i alle tidligere økter, `/dream` og `/distill` |
| Mange ting samtidig | Underagenter, barneøkter i sitt eget git worktree, en live oversikt over alle |
| Arbeid gjort etter en standard | Harness- og research-pipelines, workflows, `/goal`, `/contract` |
| Oppgaver som gjentar seg | Planlagte jobber og løkker |
| Kontroll | Spørsmål om tillatelser, prosjekttillit, en logg over svarene dine |
| Kjente kostnader | Forbruksgrenser, live kostnad, målere for leverandørbruk |
| Dine egne verktøy | Mer enn 200 leverandører, lokale modeller, MCP-servere, plugins, skills |

Bruk det til arbeid som strekker seg over mange økter eller mange agenter, og til de små endringene innimellom.

## Installer

```bash
# macOS, Linux, Windows
npm install -g hordecode

# macOS, Linux
curl -fsSL https://hordecode.com/install | bash
```

Åpne deretter prosjektmappen din og start den:

```bash
cd my-project
horde
```

Ved første oppstart skriver du `/connect` og velger en leverandør: en API-nøkkel, ChatGPT Plus/Pro, GitHub Copilot, en OpenCode-plan eller en lokal modell. Det finnes mer enn 200 leverandører i katalogen. Hordecode er gratis; du betaler bare modell-leverandøren din.

## Hva den kan gjøre

### Langvarig arbeid

- **Sjekkpunkter.** Mens du jobber, lagrer Hordecode tilstanden til økten: målet, beslutninger, regler, filer og neste steg.
- **Gjenoppbygging.** Når konteksten er full, fortsetter økten fra sjekkpunktet. `/rebuild` gjør det når du vil.
- **Gjenoppretting.** Etter et krasj kan du åpne økten igjen og fortsette; `/recover` fortsetter en avbrutt tur. Hvis tilkoblingen brytes midt i et svar, fortsetter svaret der det stoppet.
- **Mål og kontrakter.** `/goal` lar agenten jobbe videre til en dommermodell sier at målet er nådd. `/contract` godtar arbeidet bare når sjekk-kommandoene dine består.
- **Kort oppsummering ved retur.** Kom tilbake etter en pause, og et kort notat forteller deg hvor ting står.

Mer: [kontinuitet i langvarig arbeid](docs/FEATURE-REFERENCE.md#2-long-work-continuity).

### Minne

- **Prosjektminne.** Si "husk at ..." og en senere økt vet det. De viktigste reglene og beslutningene lastes inn når en økt starter.
- **Søk på ord og på betydning.** Ordsøk fungerer med en gang. Betydningssøk og et andre rangeringssteg kjører på din egen datamaskin; du slår dem på når du vil.
- **Full historikk.** Agenten kan finne de nøyaktige ordene, kommandoene og resultatene fra tidligere økter.
- **Minne som blir bedre.** `/dream` samler spredte notater. `/distill` gjør arbeid du gjentar om til skills, agenter eller kommandoer.

Minnet lagres som vanlige Markdown-filer på datamaskinen din. Å fjerne en oppføring krever alltid ditt ja.

Mer: [minne og gjenkalling](docs/FEATURE-REFERENCE.md#1-memory-and-recall).

### En horde av agenter

- **Underagenter.** Hovedagenten gir research, gjennomgang eller implementering til underagenter og fortsetter å jobbe. Opptil 8 kjører samtidig som standard, og en underagent kan ha sine egne hjelpere.
- **Hvilken som helst modell til hvilken som helst agent.** En sterk modell kan planlegge, mens en billigere eller lokal modell tar de enkle delene.
- **Barneøkter.** Uavhengige oppgaver kjører som fulle økter, hver i sitt eget git worktree hvis du vil, og slås sammen når du godtar det.
- **Live oversikt.** Sidepanelet viser hver agent, hva den gjør og hvor lenge den har kjørt. Klikk på en for å åpne økten dens.
- **Meldinger.** Agenter og økter sender meldinger til hverandre. Hordecode-vinduer på samme datamaskin kan også gjøre det når du slår det på.
- **Felles oppgavetavle.** Oppgaver forblir synlige for alle agenter til de lukkes.
- **Advisor.** En annen modell kan følge med på risikabelt arbeid og legge til korte notater. Du slår det på med `/advisor`.

Mer: [agenter og delegering](docs/FEATURE-REFERENCE.md#3-agents-and-delegation).

### Pipelines og automatisering

- **Harness.** En modus med 16 skills for nøye bygging: brainstorm, planlegging, test først, feilsøking, gjennomgang, verifisering og mer.
- **Research.** En modus med ni steg, fra spørsmål til en skriftlig beslutning. `/deep-research` sender flere agenter ut for å søke og skriver én rapport.
- **Workflows.** Skript som kjører mange agenter i en fast rekkefølge, parallelt eller etter hverandre. Fire er innebygd, og du kan skrive dine egne. Et workflow som ble avbrutt kan gjenopptas.
- **Planlagte jobber.** "Sjekk builden hver hverdag kl. 9." Jobber kjører mens Hordecode er åpent, og én oversett kjøring tas igjen senere. Shell-kommandoer i dem krever din godkjenning.
- **Skills.** 23 skills er inkludert, for eksempel for PDF-filer og vitenskapelige artikler. Legg til din egen med én Markdown-fil.

Mer: [pipelines og automatisering](docs/FEATURE-REFERENCE.md#4-pipelines-and-automation), [skills](docs/FEATURE-REFERENCE.md#5-skills).

### Kontroll og sikkerhet

- **Spørsmål før risikable handlinger.** Sletting, endring av systemet ditt og publisering med kommandoer som `git push` eller `npm publish` blir spurt om hver gang, også i automatisk modus.
- **Tre nivåer.** `careful` spør før hver endring, `normal` følger reglene dine, `auto` jobber på egen hånd og spør fortsatt om handlingene ovenfor.
- **Prosjekttillit.** Et prosjekt du ikke stoler på, kan ikke kjøre sin egen kode, lempe på reglene dine eller sende nøklene dine til en annen adresse.
- **En logg.** `/approvals` viser hva som ble spurt om og hva du svarte, og kan trekke tilbake en tillatelse.
- **Trygge endringer.** Agenten må lese en fil før den endrer den, og ser når filen er endret av noen andre.
- **Mer når du trenger det.** En eksperimentell shell-sandbox for Linux og en manipulasjonssikker tillatelseslogg kan slås på.

Mer: [advisor og sikkerhetstiltak](docs/FEATURE-REFERENCE.md#8-guardrails-and-safety), [tillatelser, tillit og godkjenninger](docs/FEATURE-REFERENCE.md#85-permissions-trust-and-approvals).

### Kostnad

- **Live kostnad.** Sidepanelet viser kostnad, tokens og kontekst, inkludert alle underagenter.
- **Forbruksgrenser.** Sett en grense for en økt med alle underagentene, eller for en dag. Ved grensen spør en åpen økt deg, og bakgrunnsarbeid stopper.
- **Forbruksmålere.** For abonnementer som støtter det, ser du hvor mye av kvoten som er igjen og når den nullstilles.

Mer: [budsjett og forbruk](docs/FEATURE-REFERENCE.md#6-budget-usage-and-notices).

### Dine data

- **Alt lokalt.** Økter og minne ligger i en database og i filer på datamaskinen din.
- **Holdt i orden.** Gamle økter flyttes til komprimerte månedlige arkiver med kontrollerte sikkerhetskopier, og åpnes igjen når du trenger dem. Angi etter hvor mange dager med `db.cold_after_days`.
- **Ta med øktene dine.** Importer tidligere Claude Code-, Codex- og opencode-økter med `horde session import-claude`, `import-codex` og `import-opencode`.

Mer: [lagring og arkiver](docs/FEATURE-REFERENCE.md#10-storage-and-operations).

## Første steg

Skriv dette som vanlige meldinger:

| Si dette | Hva som skjer |
| --- | --- |
| "Forklar dette prosjektet for meg." | Den leser koden og svarer. |
| "Husk at dette prosjektet bruker Bun." | En senere økt vet det. |
| "Gjennomgå de åpne endringene i bakgrunnen." | En underagent jobber i sin egen økt og rapporterer tilbake. |
| "Sjekk builden hver hverdag kl. 9." | En planlagt jobb opprettes; den kjører mens Hordecode er åpent. |

Kommandoer starter med `/`. Skriv `/` for å se alle med en kort beskrivelse. De du bør kjenne til først:

| Til | Kommandoer |
| --- | --- |
| Langvarig arbeid | `/goal`, `/contract`, `/rebuild`, `/recover` |
| Agenter og bakgrunnsarbeid | `/btw`, `/workflows`, `/loops`, `/peers`, `/advisor` |
| Research og gjennomgang | `/deep-research`, `/review`, `/diff` |
| Minne | `/dream`, `/distill` |
| Kontroll | `/approvals`, `/usage`, `/undo`, `/connect`, `/models` |

Hva hver enkelt gjør: [Guide](docs/GUIDE.md#commands).

## Moduser

Trykk `Tab` for å bytte.

- **build**: standard, for direkte endringer.
- **plan**: ser og planlegger uten å endre koden din.
- **harness**: byggearbeid i faste steg: plan, test først, implementering, gjennomgang, verifisering.
- **research**: spørsmål som trenger kilder, bevis og en beslutning.

To eksperimentelle moduser er avslått til du slår dem på i konfigurasjonen; se [funksjonsoversikten](docs/FEATURE-REFERENCE.md#31-modes-tab-switches):

- **max**: det lages flere kandidat-svar for hvert steg, en dommer velger ett, og bare det ene kjøres. Det bruker flere modellkall, så det koster mer.
- **orchestrator**: gir alt arbeidet til barneøkter og koordinerer dem, også på tvers av flere prosjekter.

## Sikkerhet og personvern

- Hordecode spør før den sletter filer, publiserer noe eller endrer systemet ditt, og et prosjekt du ikke har gitt tillit til kan ikke lempe på reglene.
- Økter og minne lagres på datamaskinen din. Det en modell trenger for å svare, sendes til leverandøren du valgte.
- Det finnes ingen produkttelemetri. [Hver nettverkstilkobling](docs/NETWORK.md) er oppført, med hvordan du slår den av.
- Spørsmål om tillatelser er ikke en sandbox. For full isolasjon bruk en container eller en virtuell maskin; se
  [SECURITY.md](SECURITY.md).

> [!WARNING]
> Hordecode er under aktiv utvikling (0.1.x). Ta en sikkerhetskopi av datamappen din før en oppgradering; `horde debug paths` viser hvor den ligger (`data`).

## Lær mer

- [Dokumentasjon](https://hordecode.com/docs/)
- [Guide](docs/GUIDE.md): hvordan alt fungerer, brukseksempler, alle verktøy, våre målinger
- [Konfigurasjon](docs/CONFIGURATION.md) og [funksjonsoversikt](docs/FEATURE-REFERENCE.md)
- [Feilsøking](https://hordecode.com/docs/troubleshooting/)
- [Kjente begrensninger](CHANGELOG.md#known-limitations) og [sikkerhetspolicy](SECURITY.md)
- [Bidra](CONTRIBUTING.md) og [veikart](ROADMAP.md)

## Opprinnelse og lisens

Hordecode bygges og vedlikeholdes av [Silicon Stencil](https://siliconstencil.com) under [MIT-lisensen](LICENSE).
Det startet fra [opencode](https://github.com/anomalyco/opencode); supervisor og harness er basert på design fra
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code). I dag utvikles det uavhengig og er ikke tilknyttet eller
godkjent av noen av de to prosjektene. Eksisterende opencode-konfigurasjonsfiler, plugins og MCP-servere fortsetter å fungere.

MiMo Code er publisert under MIT-lisensen sammen med Xiaomis [Use Restrictions](USE_RESTRICTIONS.md), som gjelder
for MiMo Code og dets avledede verk; den filen er inkludert uendret.

<!-- translated from README.md 6b581d71e468 -->
