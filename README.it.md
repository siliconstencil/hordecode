<p align="center">
  <a href="https://hordecode.com"><img src="assets/logo.svg" alt="Hordecode" width="96" height="96"></a>
</p>
<h1 align="center">Hordecode</h1>
<p align="center">L'agente di coding IA per il lavoro che non sta in un solo turno.</p>
<p align="center">
  <a href="https://hordecode.com">Sito web</a> |
  <a href="https://hordecode.com/docs/">Documentazione</a> |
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
<p align="center">Questa è una traduzione; il <a href="README.md">README</a> in inglese è il riferimento.</p>

<p align="center"><img src="assets/screenshot.png" alt="Hordecode chiede conferma prima di un git push"></p>

## Cos'è Hordecode?

Hordecode è una piattaforma open source per agenti di coding IA e gira nel tuo terminale. Dici quello che
vuoi con parole semplici. Legge il tuo progetto, modifica i file, esegue comandi e test e ti mostra ogni passaggio.

Hordecode è pensato per il lavoro che ruota attorno a una singola richiesta: il lavoro che richiede giorni, le decisioni che non devono essere
dimenticate, le parti che possono procedere in parallelo e le azioni che richiedono il tuo sì. Un modello linguistico riparte da zero a ogni sessione.
Hordecode è la parte attorno al modello che ricorda, pianifica, delega, controlla e chiede.

Il nome spiega come funziona: un'orda di agenti che lavorano insieme, con un supervisor che tiene traccia di tutti.

| Di cosa hai bisogno | Cosa ti offre Hordecode |
| --- | --- |
| Lavoro che dura giorni | Checkpoint, ricostruzione dopo un contesto pieno, ripresa dopo un arresto o un crash |
| Un agente che conosce il tuo progetto | Memoria del progetto, ricerca in tutte le sessioni precedenti, `/dream` e `/distill` |
| Molte cose nello stesso momento | Subagent, sessioni figlie nel proprio git worktree, una vista in tempo reale di tutte |
| Lavoro fatto secondo uno standard | Pipeline harness e research, workflow, `/goal`, `/contract` |
| Attività che si ripetono | Lavori pianificati e loop |
| Controllo | Domande di autorizzazione, fiducia nel progetto, un registro delle tue risposte |
| Costi chiari | Limiti di spesa, costo in tempo reale, contatori di utilizzo dei provider |
| I tuoi strumenti | Più di 200 provider, modelli locali, server MCP, plugin, skill |

Usalo per lavori che si estendono su molte sessioni o molti agenti, e per le piccole modifiche nel mezzo.

## Installazione

```bash
# macOS, Linux, Windows
npm install -g hordecode

# macOS, Linux
curl -fsSL https://hordecode.com/install | bash
```

Poi apri la cartella del tuo progetto e avvialo:

```bash
cd my-project
horde
```

Al primo avvio, digita `/connect` e scegli un provider: una chiave API, ChatGPT Plus/Pro, GitHub Copilot, un piano OpenCode
o un modello locale. Nel catalogo ci sono più di 200 provider. Hordecode è gratuito; paghi solo il tuo provider di modelli.

## Cosa può fare

### Lavoro lungo

- **Checkpoint.** Mentre lavori, Hordecode salva lo stato della sessione: obiettivo, decisioni, regole, file e prossimo passo.
- **Ricostruzione.** Quando il contesto è pieno, la sessione riprende dal checkpoint. `/rebuild` lo fa quando vuoi tu.
- **Ripresa.** Dopo un crash, riapri la sessione e continua; `/recover` riprende un turno interrotto. Quando una
  connessione cade nel mezzo di una risposta, la risposta continua da dove si era fermata.
- **Obiettivi e contratti.** `/goal` lascia lavorare l'agente finché un modello giudice dice che l'obiettivo è stato raggiunto. `/contract` accetta il
  lavoro solo quando i tuoi comandi di verifica passano.
- **Riepilogo al ritorno.** Se torni dopo una pausa, una breve nota ti dice a che punto siete.

Altro: [continuità del lavoro lungo](docs/FEATURE-REFERENCE.md#2-long-work-continuity).

### Memoria

- **Memoria del progetto.** Di' "ricorda che ..." e una sessione successiva lo saprà. Le regole e le decisioni più importanti vengono
  caricate all'avvio di una sessione.
- **Ricerca per parola e per significato.** La ricerca per parola funziona subito. La ricerca per significato e un secondo passaggio di ordinamento girano sul tuo
  computer; li attivi tu quando vuoi.
- **Cronologia completa.** L'agente può trovare le parole esatte, i comandi e i risultati delle sessioni precedenti.
- **Memoria che migliora.** `/dream` mette insieme appunti sparsi. `/distill` trasforma il lavoro che ripeti in skill, agenti o
  comandi.

La memoria è salvata come semplici file Markdown sul tuo computer. Rimuovere una voce richiede sempre il tuo sì.

Altro: [memoria e richiamo](docs/FEATURE-REFERENCE.md#1-memory-and-recall).

### Un'orda di agenti

- **Subagent.** L'agente principale affida ricerca, revisione o implementazione ai subagent e continua a lavorare. Fino a 8 girano
  contemporaneamente per impostazione predefinita, e un subagent può avere i propri aiutanti.
- **Qualsiasi modello per qualsiasi agente.** Un modello potente può pianificare mentre uno più economico o locale si occupa delle parti semplici.
- **Sessioni figlie.** Le attività indipendenti girano come sessioni complete, ciascuna nel proprio git worktree se vuoi, e vengono unite quando
  dai il tuo consenso.
- **Vista in tempo reale.** La barra laterale mostra ogni agente, cosa sta facendo e da quanto tempo è in esecuzione. Fai clic su uno per aprire la sua sessione.
- **Messaggi.** Agenti e sessioni si scambiano messaggi. Anche le finestre di Hordecode sullo stesso computer possono farlo, quando
  lo attivi.
- **Bacheca attività condivisa.** Le attività restano visibili a tutti gli agenti finché non vengono chiuse.
- **Advisor.** Un secondo modello può esaminare il lavoro rischioso e aggiungere brevi note. Lo attivi con `/advisor`.

Altro: [agenti e delega](docs/FEATURE-REFERENCE.md#3-agents-and-delegation).

### Pipeline e automazione

- **Harness.** Una modalità con 16 skill per costruire con attenzione: brainstorming, pianificazione, test prima, debug, revisione, verifica e altro.
- **Research.** Una modalità con nove passaggi, dalla domanda a una decisione scritta. `/deep-research` invia diversi agenti a
  cercare e scrive un unico report.
- **Workflow.** Script che eseguono molti agenti in un ordine fisso, in parallelo o uno dopo l'altro. Quattro sono inclusi e
  puoi scrivere i tuoi. Un workflow interrotto può essere ripreso.
- **Lavori pianificati.** "Controlla il build ogni giorno feriale alle 9." I lavori vengono eseguiti mentre Hordecode è aperto, e un'esecuzione mancata viene recuperata
  più tardi. I comandi shell al loro interno richiedono la tua approvazione.
- **Skill.** Sono incluse 23 skill, ad esempio per file PDF e articoli scientifici. Aggiungi le tue con un solo file Markdown.

Altro: [pipeline e automazione](docs/FEATURE-REFERENCE.md#4-pipelines-and-automation), [skill](docs/FEATURE-REFERENCE.md#5-skills).

### Controllo e sicurezza

- **Domande prima delle azioni rischiose.** Eliminare, modificare il tuo sistema e pubblicare con comandi come `git push` o
  `npm publish` richiede conferma ogni volta, anche in modalità automatica.
- **Tre livelli.** `careful` chiede prima di ogni modifica, `normal` segue le tue regole, `auto` lavora in autonomia e chiede comunque
  per le azioni sopra.
- **Fiducia nel progetto.** Un progetto che non conosci non può eseguire il proprio codice, allentare le tue regole né inviare le tue chiavi a un altro
  indirizzo.
- **Un registro.** `/approvals` mostra cosa è stato chiesto e cosa hai risposto, e permette di revocare un'autorizzazione.
- **Modifiche sicure.** L'agente deve leggere un file prima di modificarlo e si accorge se il file è stato cambiato da qualcun altro.
- **Di più quando serve.** Si possono attivare una sandbox shell sperimentale per Linux e un registro delle autorizzazioni a prova di manomissione.

Altro: [advisor e protezioni](docs/FEATURE-REFERENCE.md#8-guardrails-and-safety), [autorizzazioni, fiducia e approvazioni](docs/FEATURE-REFERENCE.md#85-permissions-trust-and-approvals).

### Costi

- **Costo in tempo reale.** La barra laterale mostra costo, token e contesto, con tutti i subagent inclusi.
- **Limiti di spesa.** Imposta un limite per una sessione con tutti i suoi subagent o per un giorno. Al limite una sessione aperta te lo chiede
  e il lavoro in background si ferma.
- **Contatori di utilizzo.** Per gli abbonamenti che lo riportano, vedi quanto resta della tua quota e quando si azzera.

Altro: [budget e utilizzo](docs/FEATURE-REFERENCE.md#6-budget-usage-and-notices).

### I tuoi dati

- **Tutto in locale.** Sessioni e memoria restano in un database e in file sul tuo computer.
- **Tenuto in ordine.** Le vecchie sessioni passano in archivi mensili compressi, con backup verificati, e si riaprono quando ne hai bisogno.
  Imposta dopo quanti giorni con `db.cold_after_days`.
- **Porta le tue sessioni.** Importa le sessioni precedenti di Claude Code, Codex e opencode con `horde session import-claude`,
  `import-codex` e `import-opencode`.

Altro: [archiviazione e archivi](docs/FEATURE-REFERENCE.md#10-storage-and-operations).

## Primi passi

Scrivi questi come messaggi normali:

| Di' questo | Cosa succede |
| --- | --- |
| "Spiegami questo progetto." | Legge il codice e risponde. |
| "Ricorda che questo progetto usa Bun." | Una sessione successiva lo saprà. |
| "Controlla le modifiche aperte in background." | Un subagent lavora nella propria sessione e ti fa rapporto. |
| "Controlla il build ogni giorno feriale alle 9." | Viene creato un lavoro pianificato; viene eseguito mentre Hordecode è aperto. |

I comandi iniziano con `/`. Digita `/` per vederli tutti con una breve descrizione. Quelli da conoscere per primi:

| Per | Comandi |
| --- | --- |
| Lavoro lungo | `/goal`, `/contract`, `/rebuild`, `/recover` |
| Agenti e lavoro in background | `/btw`, `/workflows`, `/loops`, `/peers`, `/advisor` |
| Ricerca e revisione | `/deep-research`, `/review`, `/diff` |
| Memoria | `/dream`, `/distill` |
| Controllo | `/approvals`, `/usage`, `/undo`, `/connect`, `/models` |

Cosa fa ciascuno: [Guida](docs/GUIDE.md#commands).

## Modalità

Premi `Tab` per cambiare.

- **build**: la modalità predefinita, per modifiche dirette.
- **plan**: osserva e pianifica senza modificare il tuo codice.
- **harness**: lavoro di costruzione a passi fissi: pianifica, testa prima, implementa, rivedi, verifica.
- **research**: domande che richiedono fonti, prove e una decisione.

Due modalità sperimentali sono disattivate finché non le attivi nella configurazione; vedi il [riferimento delle funzionalità](docs/FEATURE-REFERENCE.md#31-modes-tab-switches):

- **max**: per ogni passaggio vengono generate più risposte candidate, un giudice ne sceglie una e solo quella viene eseguita. Usa più
  chiamate al modello, quindi costa di più.
- **orchestrator**: affida tutto il lavoro a sessioni figlie e le coordina, anche tra più progetti.

## Sicurezza e privacy

- Hordecode chiede prima di eliminare file, pubblicare qualcosa o modificare il tuo sistema, e un progetto di cui non ti fidi non può allentare le regole.
- Sessioni e memoria sono salvate sul tuo computer. Ciò che serve a un modello per rispondere viene inviato al provider che hai scelto.
- Non c'è telemetria di prodotto. [Ogni connessione di rete](docs/NETWORK.md) è elencata, con le istruzioni per disattivarla.
- Le richieste di autorizzazione non sono una sandbox. Per un isolamento completo usa un container o una macchina virtuale; vedi
  [SECURITY.md](SECURITY.md).

> [!WARNING]
> Hordecode è in sviluppo attivo (0.1.x). Fai un backup della cartella dei dati prima di un aggiornamento; `horde debug paths` mostra dove si trova (`data`).

## Per saperne di più

- [Documentazione](https://hordecode.com/docs/)
- [Guida](docs/GUIDE.md): come funziona tutto, casi d'uso, tutti gli strumenti, le nostre misurazioni
- [Configurazione](docs/CONFIGURATION.md) e [riferimento delle funzionalità](docs/FEATURE-REFERENCE.md)
- [Risoluzione dei problemi](https://hordecode.com/docs/troubleshooting/)
- [Limitazioni note](CHANGELOG.md#known-limitations) e [informativa sulla sicurezza](SECURITY.md)
- [Contribuire](CONTRIBUTING.md) e [roadmap](ROADMAP.md)

## Origini e licenza

Hordecode è sviluppato e mantenuto da [Silicon Stencil](https://siliconstencil.com) sotto la [licenza MIT](LICENSE).
È nato da [opencode](https://github.com/anomalyco/opencode); il suo supervisor e il suo harness si basano su progetti di
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code). Oggi è sviluppato in modo indipendente e non è affiliato né
approvato da nessuno dei due progetti. I file di configurazione, i plugin e i server MCP di opencode esistenti continuano a funzionare.

MiMo Code è pubblicato sotto la licenza MIT insieme alle [Use Restrictions](USE_RESTRICTIONS.md) di Xiaomi, che si applicano
a MiMo Code e ai suoi derivati; quel file è incluso senza modifiche.

<!-- translated from README.md 6b581d71e468 -->
