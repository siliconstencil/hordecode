<p align="center">
  <a href="https://hordecode.com"><img src="assets/logo.svg" alt="Hordecode" width="96" height="96"></a>
</p>
<h1 align="center">Hordecode</h1>
<p align="center">AI agent za kodiranje za posao koji ne stane u jedan potez.</p>
<p align="center">
  <a href="https://hordecode.com">Web stranica</a> |
  <a href="https://hordecode.com/docs/">Dokumentacija</a> |
  <a href="CHANGELOG.md">Dnevnik promjena</a>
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
Ovo je prijevod; referenca je engleski [README](README.md).

<p align="center"><img src="assets/screenshot.png" alt="Hordecode pita prije git push"></p>

## Šta je Hordecode?

Hordecode je platforma otvorenog koda za AI agente za kodiranje koja radi u vašem terminalu. Kažete običnim riječima šta želite. On čita vaš projekat, mijenja fajlove, pokreće komande i testove i pokazuje vam svaki korak.

Hordecode je napravljen za posao koji ide dalje od jednog zahtjeva: za posao koji traje danima, odluke koje se ne smiju zaboraviti, dijelove koji mogu ići uporedo i radnje za koje treba vaše "da". Jezički model svaku sesiju počinje od nule. Hordecode je dio oko modela koji pamti, planira, delegira, provjerava i pita.

Ime govori kako radi: horda agenata koji rade zajedno, uz supervizora koji vodi računa o svima njima.

| Šta vam treba | Hordecode vam daje |
| --- | --- |
| Posao koji traje danima | Kontrolne tačke, obnova nakon punog konteksta, nastavak nakon zaustavljanja ili pada |
| Agent koji poznaje vaš projekat | Projektna memorija, pretraga kroz sve ranije sesije, `/dream` i `/distill` |
| Više stvari istovremeno | Podagenti, podređene sesije u vlastitom git worktree, uživo pregled svih njih |
| Posao urađen po standardu | harness i research pipeline-i, workflows, `/goal`, `/contract` |
| Poslovi koji se ponavljaju | Zakazani poslovi i petlje |
| Kontrola | Pitanja o dozvolama, povjerenje u projekat, zapis vaših odgovora |
| Poznati troškovi | Limiti potrošnje, trošak uživo, mjerači korištenja provajdera |
| Vaši alati | Više od 200 provajdera, lokalni modeli, MCP serveri, plugini, vještine |

Koristite ga za posao koji se proteže kroz mnogo sesija ili mnogo agenata, kao i za male izmjene između njih.

## Instalacija

```bash
# macOS, Linux, Windows
npm install -g hordecode

# macOS, Linux
curl -fsSL https://hordecode.com/install | bash
```

Zatim otvorite folder projekta i pokrenite ga:

```bash
cd my-project
horde
```

Pri prvom pokretanju upišite `/connect` i odaberite provajdera: API ključ, ChatGPT Plus/Pro, GitHub Copilot, OpenCode plan ili lokalni model. U katalogu je više od 200 provajdera. Hordecode je besplatan; plaćate samo svom provajderu modela.

## Šta može

### Dugotrajan posao

- **Kontrolne tačke.** Dok radite, Hordecode čuva stanje sesije: cilj, odluke, pravila, fajlove i sljedeći korak.
- **Obnova.** Kada se kontekst napuni, sesija se nastavlja od kontrolne tačke. `/rebuild` to radi kad vi želite.
- **Oporavak.** Nakon pada ponovo otvorite sesiju i nastavite; `/recover` nastavlja prekinuti potez. Kad se veza prekine usred odgovora, odgovor se nastavlja od mjesta gdje je stao.
- **Ciljevi i ugovori.** `/goal` pušta agenta da radi dok model sudija ne kaže da je cilj ispunjen. `/contract` prihvata posao tek kada vaše provjerne komande prođu.
- **Kratki podsjetnik po povratku.** Vratite se nakon pauze i kratka bilješka vam kaže gdje stvari stoje.

Više: [kontinuitet dugotrajnog rada](docs/FEATURE-REFERENCE.md#2-long-work-continuity).

### Memorija

- **Projektna memorija.** Kažite "zapamti da ..." i kasnija sesija će to znati. Najvažnija pravila i odluke učitavaju se na početku sesije.
- **Pretraga po riječima i po značenju.** Pretraga po riječima radi odmah. Pretraga po značenju i drugi korak rangiranja rade na vašem računaru; uključujete ih kada želite.
- **Puna historija.** Agent može pronaći tačne riječi, komande i rezultate iz ranijih sesija.
- **Memorija koja se poboljšava.** `/dream` objedini razbacane bilješke. `/distill` pretvara posao koji ponavljate u vještine, agente ili komande.

Memorija se čuva kao obični Markdown fajlovi na vašem računaru. Brisanje unosa uvijek traži vaše "da".

Više: [memorija i podsjećanje](docs/FEATURE-REFERENCE.md#1-memory-and-recall).

### Horda agenata

- **Podagenti.** Glavni agent daje istraživanje, pregled ili implementaciju podagentima i nastavlja rad. Podrazumijevano istovremeno radi do 8, a podagent može imati i svoje pomagače.
- **Bilo koji model za bilo kojeg agenta.** Jak model može planirati, dok jeftiniji ili lokalni radi jednostavne dijelove.
- **Podređene sesije.** Nezavisni zadaci rade kao pune sesije, po želji svaka u svom git worktree, i spajaju se kada se složite.
- **Pregled uživo.** Bočna traka prikazuje svakog agenta, šta radi i koliko dugo radi. Kliknite na njega da otvorite njegovu sesiju.
- **Poruke.** Agenti i sesije šalju jedni drugima poruke. Prozori Hordecode na istom računaru to također mogu, kada to uključite.
- **Zajednička tabla zadataka.** Zadaci ostaju vidljivi svim agentima dok se ne zatvore.
- **Advisor.** Drugi model može nadgledati rizičan posao i dodavati kratke bilješke. Uključujete ga sa `/advisor`.

Više: [agenti i delegiranje](docs/FEATURE-REFERENCE.md#3-agents-and-delegation).

### Pipeline-i i automatizacija

- **Harness.** Režim sa 16 vještina za pažljivo građenje: brainstorm, planiranje, prvo testovi, otklanjanje grešaka, pregled, provjera i još.
- **Research.** Režim sa devet koraka, od pitanja do pisane odluke. `/deep-research` šalje nekoliko agenata da pretražuju i piše jedan izvještaj.
- **Workflows.** Skripte koje pokreću mnogo agenata u utvrđenom redoslijedu, paralelno ili jedan za drugim. Četiri su ugrađena, a svoje možete napisati sami. Prekinuti workflow može se nastaviti.
- **Zakazani poslovi.** "Provjeri build svakog radnog dana u 9." Poslovi se izvršavaju dok je Hordecode otvoren, a jedno propušteno pokretanje se nadoknadi kasnije. Shell komande u njima traže vaše odobrenje.
- **Vještine.** Uključene su 23 vještine, na primjer za PDF fajlove i naučne radove. Dodajte svoju jednim Markdown fajlom.

Više: [pipeline-i i automatizacija](docs/FEATURE-REFERENCE.md#4-pipelines-and-automation), [vještine](docs/FEATURE-REFERENCE.md#5-skills).

### Kontrola i sigurnost

- **Pitanja prije rizičnih radnji.** Brisanje, mijenjanje sistema i objavljivanje komandama kao što su `git push` ili `npm publish` traže potvrdu svaki put, i u automatskom režimu.
- **Tri nivoa.** `careful` pita prije svake izmjene, `normal` prati vaša pravila, `auto` radi samostalno i ipak pita za gore navedene radnje.
- **Povjerenje u projekat.** Projekat kojem ne vjerujete ne može pokretati vlastiti kod, popuštati vaša pravila niti slati vaše ključeve na drugu adresu.
- **Zapis.** `/approvals` pokazuje šta je traženo i kako ste odgovorili, te povlači dozvolu.
- **Sigurne izmjene.** Agent mora pročitati fajl prije nego što ga promijeni i vidi kada ga je neko drugi izmijenio.
- **Više kada zatreba.** Eksperimentalni shell sandbox za Linux i dnevnik dozvola otporan na neovlaštene izmjene mogu se uključiti.

Više: [advisor i zaštite](docs/FEATURE-REFERENCE.md#8-guardrails-and-safety), [dozvole, povjerenje i odobrenja](docs/FEATURE-REFERENCE.md#85-permissions-trust-and-approvals).

### Trošak

- **Trošak uživo.** Bočna traka prikazuje trošak, tokene i kontekst, uključujući sve podagente.
- **Limiti potrošnje.** Postavite limit za sesiju sa svim njenim podagentima ili za dan. Na limitu otvorena sesija pita vas, a posao u pozadini se zaustavlja.
- **Mjerači korištenja.** Za pretplate koje to podržavaju vidite koliko je dozvole ostalo i kada se resetuje.

Više: [budžet i korištenje](docs/FEATURE-REFERENCE.md#6-budget-usage-and-notices).

### Vaši podaci

- **Sve lokalno.** Sesije i memorija ostaju u bazi podataka i u fajlovima na vašem računaru.
- **Uredno čuvanje.** Stare sesije prelaze u komprimirane mjesečne arhive, s provjerenim rezervnim kopijama, i ponovo se otvaraju kada vam zatrebaju. Podesite nakon koliko dana pomoću `db.cold_after_days`.
- **Ponesite svoje sesije.** Uvezite ranije Claude Code, Codex i opencode sesije pomoću `horde session import-claude`, `import-codex` i `import-opencode`.

Više: [pohrana i arhive](docs/FEATURE-REFERENCE.md#10-storage-and-operations).

## Prvi koraci

Upišite ovo kao obične poruke:

| Recite ovo | Šta će se desiti |
| --- | --- |
| "Objasni mi ovaj projekat." | Pročitaće kod i odgovoriti. |
| "Zapamti da ovaj projekat koristi Bun." | Kasnija sesija će to znati. |
| "Pregledaj otvorene promjene u pozadini." | Podagent će raditi u svojoj sesiji i javiti rezultat. |
| "Provjeri build svakog radnog dana u 9." | Biće kreiran zakazani posao; izvršavaće se dok je Hordecode otvoren. |

Komande počinju sa `/`. Upišite `/` da vidite sve sa kratkim opisom. One koje prvo treba znati:

| Za šta | Komande |
| --- | --- |
| Dugotrajan posao | `/goal`, `/contract`, `/rebuild`, `/recover` |
| Agenti i posao u pozadini | `/btw`, `/workflows`, `/loops`, `/peers`, `/advisor` |
| Istraživanje i pregled | `/deep-research`, `/review`, `/diff` |
| Memorija | `/dream`, `/distill` |
| Kontrola | `/approvals`, `/usage`, `/undo`, `/connect`, `/models` |

Šta svaka radi: [Vodič](docs/GUIDE.md#commands).

## Režimi

Pritisnite `Tab` za prebacivanje.

- **build**: podrazumijevani, za direktne izmjene.
- **plan**: gleda i planira bez mijenjanja vašeg koda.
- **harness**: posao u fiksnim koracima: plan, prvo testovi, implementacija, pregled, provjera.
- **research**: pitanja koja traže izvore, dokaze i odluku.

Dva eksperimentalna režima su isključena dok ih ne uključite u konfiguraciji; pogledajte [referencu funkcija](docs/FEATURE-REFERENCE.md#31-modes-tab-switches):

- **max**: za svaki korak napravi se nekoliko kandidatskih odgovora, sudija izabere jedan i izvrši se samo taj. Koristi više poziva modela, pa košta više.
- **orchestrator**: sav posao daje podređenim sesijama i koordinira ih, i preko više projekata.

## Sigurnost i privatnost

- Hordecode pita prije nego što obriše fajlove, nešto objavi ili promijeni vaš sistem, a projekat kojem niste dali povjerenje ne može popuštati pravila.
- Sesije i memorija čuvaju se na vašem računaru. Ono što modelu treba za odgovor šalje se provajderu kojeg ste odabrali.
- Nema telemetrije proizvoda. [Svaka mrežna veza](docs/NETWORK.md) je navedena, zajedno s uputom kako je isključiti.
- Pitanja o dozvolama nisu sandbox. Za potpunu izolaciju koristite kontejner ili virtuelnu mašinu; pogledajte
  [SECURITY.md](SECURITY.md).

> [!WARNING]
> Hordecode je u aktivnom razvoju (0.1.x). Napravite rezervnu kopiju foldera s podacima prije nadogradnje; `horde debug paths` pokazuje gdje se nalazi (`data`).

## Saznajte više

- [Dokumentacija](https://hordecode.com/docs/)
- [Vodič](docs/GUIDE.md): kako sve radi, primjeri upotrebe, svi alati, naša mjerenja
- [Konfiguracija](docs/CONFIGURATION.md) i [referenca funkcija](docs/FEATURE-REFERENCE.md)
- [Rješavanje problema](https://hordecode.com/docs/troubleshooting/)
- [Poznata ograničenja](CHANGELOG.md#known-limitations) i [sigurnosna politika](SECURITY.md)
- [Doprinos](CONTRIBUTING.md) i [plan razvoja](ROADMAP.md)

## Porijeklo i licenca

Hordecode razvija i održava [Silicon Stencil](https://siliconstencil.com) pod [MIT licencom](LICENSE).
Počeo je od [opencode](https://github.com/anomalyco/opencode); njegov supervisor i harness zasnovani su na dizajnima iz
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code). Danas se razvija nezavisno i nije povezan niti
odobren od bilo kojeg od ta dva projekta. Postojeći konfiguracijski fajlovi opencode, plugini i MCP serveri i dalje rade.

MiMo Code je objavljen pod MIT licencom zajedno sa Xiaomi [Use Restrictions](USE_RESTRICTIONS.md), koje se primjenjuju
na MiMo Code i njegove izvedenice; taj fajl je uključen neizmijenjen.

<!-- translated from README.md 6b581d71e468 -->
