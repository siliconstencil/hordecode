<p align="center">
  <a href="https://hordecode.com"><img src="assets/logo.svg" alt="Hordecode" width="96" height="96"></a>
</p>
<h1 align="center">Hordecode</h1>
<p align="center">Agent kodujący AI do pracy, która nie mieści się w jednej turze.</p>
<p align="center">
  <a href="https://hordecode.com">Strona</a> |
  <a href="https://hordecode.com/docs/">Dokumentacja</a> |
  <a href="CHANGELOG.md">Dziennik zmian</a>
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
To jest tłumaczenie; dokumentem odniesienia jest angielski [README](README.md).

<p align="center"><img src="assets/screenshot.png" alt="Hordecode pyta przed git push"></p>

## Czym jest Hordecode?

Hordecode to otwartoźródłowa platforma agentów kodujących AI, która działa w terminalu. Opisujesz zwykłymi słowami, czego potrzebujesz. Odczytuje Twój projekt, zmienia pliki, uruchamia polecenia i testy oraz pokazuje każdy krok.

Hordecode powstał z myślą o pracy wykraczającej poza jedno polecenie: o zadaniach trwających dniami, decyzjach, których nie wolno zapomnieć, elementach, które mogą być wykonywane równolegle, oraz działaniach wymagających Twojej zgody. Model językowy zaczyna każdą sesję od zera. Hordecode to warstwa wokół modelu, która pamięta, planuje, deleguje, sprawdza i pyta.

Nazwa oddaje sposób działania: horda agentów pracujących razem oraz nadzorca, który ma ich wszystkich na oku.

| Czego potrzebujesz | Co daje Hordecode |
| --- | --- |
| Pracy trwającej dniami | Punkty kontrolne, odbudowa po pełnym kontekście, wznowienie po zatrzymaniu lub awarii |
| Agenta, który zna Twój projekt | Pamięć projektu, wyszukiwanie we wszystkich wcześniejszych sesjach, `/dream` i `/distill` |
| Wielu rzeczy naraz | Subagenci, sesje podrzędne we własnym git worktree, podgląd wszystkich na żywo |
| Pracy wykonanej według standardu | Pipeline'y harness i research, workflows, `/goal`, `/contract` |
| Zadań, które się powtarzają | Zaplanowane zadania i pętle |
| Kontroli | Pytania o uprawnienia, zaufanie do projektu, zapis Twoich odpowiedzi |
| Znanych kosztów | Limity wydatków, koszt na żywo, liczniki użycia dostawcy |
| Własnych narzędzi | Ponad 200 dostawców, modele lokalne, serwery MCP, wtyczki, umiejętności |

Używaj go do pracy obejmującej wiele sesji lub wielu agentów, a także do małych zmian pomiędzy nimi.

## Instalacja

```bash
# macOS, Linux, Windows
npm install -g hordecode

# macOS, Linux
curl -fsSL https://hordecode.com/install | bash
```

Następnie otwórz folder projektu i uruchom:

```bash
cd my-project
horde
```

Przy pierwszym uruchomieniu wpisz `/connect` i wybierz dostawcę: klucz API, ChatGPT Plus/Pro, GitHub Copilot, plan OpenCode lub model lokalny. W katalogu jest ponad 200 dostawców. Hordecode jest darmowy; płacisz tylko swojemu dostawcy modelu.

## Co potrafi

### Długa praca

- **Punkty kontrolne.** Podczas pracy Hordecode zapisuje stan sesji: cel, decyzje, zasady, pliki i następny krok.
- **Odbudowa.** Gdy kontekst się zapełni, sesja trwa dalej od punktu kontrolnego. `/rebuild` robi to, kiedy chcesz.
- **Odzyskiwanie.** Po awarii otwórz sesję ponownie i kontynuuj; `/recover` wznawia przerwaną turę. Gdy połączenie urwie się w trakcie odpowiedzi, odpowiedź jest kontynuowana od miejsca przerwania.
- **Cele i kontrakty.** `/goal` pozwala agentowi pracować, aż model oceniający uzna cel za osiągnięty. `/contract` akceptuje pracę dopiero wtedy, gdy Twoje polecenia sprawdzające przejdą.
- **Podsumowanie po powrocie.** Wróć po przerwie, a krótka notatka pokaże, na czym stanęły sprawy.

Więcej: [ciągłość długiej pracy](docs/FEATURE-REFERENCE.md#2-long-work-continuity).

### Pamięć

- **Pamięć projektu.** Powiedz „zapamiętaj, że ...”, a późniejsza sesja będzie to wiedziała. Najważniejsze zasady i decyzje są ładowane na starcie sesji.
- **Wyszukiwanie po słowach i po znaczeniu.** Wyszukiwanie po słowach działa od razu. Wyszukiwanie po znaczeniu i drugi etap rankingu działają na Twoim komputerze; włączasz je, gdy chcesz.
- **Pełna historia.** Agent może znaleźć dokładne słowa, polecenia i wyniki z wcześniejszych sesji.
- **Pamięć, która się doskonali.** `/dream` porządkuje rozproszone notatki. `/distill` zamienia powtarzaną pracę w umiejętności, agentów lub polecenia.

Pamięć jest przechowywana jako zwykłe pliki Markdown na Twoim komputerze. Usunięcie wpisu zawsze wymaga Twojej zgody.

Więcej: [pamięć i wyszukiwanie](docs/FEATURE-REFERENCE.md#1-memory-and-recall).

### Horda agentów

- **Subagenci.** Główny agent zleca badanie, przegląd lub implementację subagentom i pracuje dalej. Domyślnie działa jednocześnie do 8, a subagent może mieć własnych pomocników.
- **Dowolny model dla dowolnego agenta.** Silny model może planować, a tańszy lub lokalny wykonywać proste części.
- **Sesje podrzędne.** Niezależne zadania działają jako pełne sesje, w razie potrzeby każda we własnym git worktree, i są scalane, gdy się zgodzisz.
- **Podgląd na żywo.** Pasek boczny pokazuje każdego agenta, to, co robi, i jak długo działa. Kliknij, aby otworzyć jego sesję.
- **Wiadomości.** Agenci i sesje wysyłają sobie wiadomości. Okna Hordecode na tym samym komputerze też mogą to robić, jeśli to włączysz.
- **Wspólna tablica zadań.** Zadania pozostają widoczne dla wszystkich agentów, dopóki nie zostaną zamknięte.
- **Advisor.** Drugi model może przyglądać się ryzykownej pracy i dodawać krótkie uwagi. Włączasz go poleceniem `/advisor`.

Więcej: [agenci i delegowanie](docs/FEATURE-REFERENCE.md#3-agents-and-delegation).

### Pipeline'y i automatyzacja

- **Harness.** Tryb z 16 umiejętnościami do starannego budowania: brainstorm, planowanie, najpierw testy, debugowanie, przegląd, weryfikacja i więcej.
- **Research.** Tryb z dziewięcioma krokami, od pytania do pisemnej decyzji. `/deep-research` wysyła kilku agentów na poszukiwania i pisze jeden raport.
- **Workflows.** Skrypty uruchamiające wielu agentów w ustalonej kolejności, równolegle lub jeden po drugim. Cztery są wbudowane, a własne możesz napisać samodzielnie. Przerwany workflow można wznowić.
- **Zaplanowane zadania.** „Sprawdzaj build w każdy dzień roboczy o 9”. Zadania działają, gdy Hordecode jest otwarty, a jedno pominięte uruchomienie jest uzupełniane później. Polecenia shell w nich wymagają Twojej zgody.
- **Umiejętności.** W zestawie są 23 umiejętności, na przykład do plików PDF i artykułów naukowych. Dodaj własną jednym plikiem Markdown.

Więcej: [pipeline'y i automatyzacja](docs/FEATURE-REFERENCE.md#4-pipelines-and-automation), [umiejętności](docs/FEATURE-REFERENCE.md#5-skills).

### Kontrola i bezpieczeństwo

- **Pytania przed ryzykownymi działaniami.** Usuwanie, zmiany w systemie i publikowanie poleceniami takimi jak `git push` czy `npm publish` są za każdym razem potwierdzane, także w trybie automatycznym.
- **Trzy poziomy.** `careful` pyta przed każdą zmianą, `normal` stosuje się do Twoich zasad, `auto` działa samodzielnie, ale nadal pyta o działania wymienione wyżej.
- **Zaufanie do projektu.** Projekt, któremu nie ufasz, nie może uruchamiać własnego kodu, luzować Twoich zasad ani wysyłać Twoich kluczy pod inny adres.
- **Zapis działań.** `/approvals` pokazuje, o co pytano i jak odpowiedziałeś, oraz pozwala cofnąć uprawnienie.
- **Bezpieczne edycje.** Agent musi przeczytać plik przed jego zmianą i widzi, gdy plik został zmieniony przez kogoś innego.
- **Więcej, gdy potrzebujesz.** Można włączyć eksperymentalną piaskownicę shell dla Linuksa oraz dziennik uprawnień odporny na manipulacje.

Więcej: [advisor i zabezpieczenia](docs/FEATURE-REFERENCE.md#8-guardrails-and-safety), [uprawnienia, zaufanie i zgody](docs/FEATURE-REFERENCE.md#85-permissions-trust-and-approvals).

### Koszt

- **Koszt na żywo.** Pasek boczny pokazuje koszt, tokeny i kontekst, łącznie ze wszystkimi subagentami.
- **Limity wydatków.** Ustaw limit dla sesji ze wszystkimi jej subagentami albo na dzień. Po osiągnięciu limitu otwarta sesja zapyta Cię, a praca w tle zostanie zatrzymana.
- **Liczniki użycia.** W przypadku subskrypcji, które to udostępniają, widzisz, ile limitu zostało i kiedy się odnowi.

Więcej: [budżet i użycie](docs/FEATURE-REFERENCE.md#6-budget-usage-and-notices).

### Twoje dane

- **Wszystko lokalnie.** Sesje i pamięć są przechowywane w bazie danych i w plikach na Twoim komputerze.
- **Uporządkowane przechowywanie.** Stare sesje trafiają do skompresowanych archiwów miesięcznych ze sprawdzonymi kopiami zapasowymi i otwierają się ponownie, gdy ich potrzebujesz. Ustaw czas przez `db.cold_after_days`.
- **Przenieś swoje sesje.** Zaimportuj wcześniejsze sesje Claude Code, Codex i opencode poleceniami `horde session import-claude`, `import-codex` i `import-opencode`.

Więcej: [przechowywanie i archiwa](docs/FEATURE-REFERENCE.md#10-storage-and-operations).

## Pierwsze kroki

Wpisz to jako zwykłe wiadomości:

| Powiedz tak | Co się stanie |
| --- | --- |
| "Wyjaśnij mi ten projekt." | Przeczyta kod i odpowie. |
| "Zapamiętaj, że ten projekt używa Bun." | Późniejsza sesja będzie to wiedziała. |
| "Sprawdź otwarte zmiany w tle." | Subagent będzie pracował we własnej sesji i przekaże wynik. |
| "Sprawdzaj build w każdy dzień roboczy o 9." | Zostanie utworzone zaplanowane zadanie; będzie działać, gdy Hordecode jest otwarty. |

Polecenia zaczynają się od `/`. Wpisz `/`, aby zobaczyć wszystkie z krótkim opisem. Od czego zacząć:

| Do czego | Polecenia |
| --- | --- |
| Długa praca | `/goal`, `/contract`, `/rebuild`, `/recover` |
| Agenci i praca w tle | `/btw`, `/workflows`, `/loops`, `/peers`, `/advisor` |
| Badania i przegląd | `/deep-research`, `/review`, `/diff` |
| Pamięć | `/dream`, `/distill` |
| Kontrola | `/approvals`, `/usage`, `/undo`, `/connect`, `/models` |

Co robi każde z nich: [Przewodnik](docs/GUIDE.md#commands).

## Tryby

Naciśnij `Tab`, aby przełączyć.

- **build**: domyślny tryb do bezpośrednich zmian.
- **plan**: analizuje i planuje bez zmieniania kodu.
- **harness**: praca w ustalonych krokach: plan, najpierw testy, implementacja, przegląd, weryfikacja.
- **research**: pytania wymagające źródeł, dowodów i decyzji.

Dwa tryby eksperymentalne są wyłączone, dopóki nie włączysz ich w konfiguracji; zobacz [opis funkcji](docs/FEATURE-REFERENCE.md#31-modes-tab-switches):

- **max**: dla każdego kroku powstaje kilka wariantów odpowiedzi, sędzia wybiera jeden i tylko ten jest wykonywany. Wymaga to więcej wywołań modelu, więc kosztuje więcej.
- **orchestrator**: przekazuje całą pracę sesjom podrzędnym i koordynuje je, także między kilkoma projektami.

## Bezpieczeństwo i prywatność

- Hordecode pyta przed usunięciem plików, publikacją lub zmianą systemu, a projekt, któremu nie ufasz, nie może poluzować zasad.
- Sesje i pamięć są przechowywane na Twoim komputerze. To, czego model potrzebuje do odpowiedzi, jest wysyłane do wybranego przez Ciebie dostawcy.
- Nie ma telemetrii produktu. [Każde połączenie sieciowe](docs/NETWORK.md) jest wymienione wraz ze sposobem wyłączenia.
- Pytania o uprawnienia nie są piaskownicą. Aby uzyskać pełną izolację, użyj kontenera lub maszyny wirtualnej; zobacz
  [SECURITY.md](SECURITY.md).

> [!WARNING]
> Hordecode jest w aktywnym rozwoju (0.1.x). Przed aktualizacją wykonaj kopię zapasową folderu danych; `horde debug paths` pokaże, gdzie się znajduje (`data`).

## Dowiedz się więcej

- [Dokumentacja](https://hordecode.com/docs/)
- [Przewodnik](docs/GUIDE.md): jak wszystko działa, przykłady użycia, wszystkie narzędzia, nasze pomiary
- [Konfiguracja](docs/CONFIGURATION.md) i [opis funkcji](docs/FEATURE-REFERENCE.md)
- [Rozwiązywanie problemów](https://hordecode.com/docs/troubleshooting/)
- [Znane ograniczenia](CHANGELOG.md#known-limitations) i [polityka bezpieczeństwa](SECURITY.md)
- [Współtworzenie](CONTRIBUTING.md) i [plan rozwoju](ROADMAP.md)

## Pochodzenie i licencja

Hordecode jest tworzony i utrzymywany przez [Silicon Stencil](https://siliconstencil.com) na [licencji MIT](LICENSE).
Powstał na bazie [opencode](https://github.com/anomalyco/opencode); jego supervisor i harness opierają się na projektach
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code). Obecnie rozwijany jest niezależnie i nie jest powiązany z tymi projektami ani
przez nie wspierany. Istniejące pliki konfiguracyjne opencode, wtyczki i serwery MCP nadal działają.

MiMo Code jest opublikowany na licencji MIT wraz z [Use Restrictions](USE_RESTRICTIONS.md) firmy Xiaomi, które mają zastosowanie
do MiMo Code i jego pochodnych; ten plik jest dołączony bez zmian.

<!-- translated from README.md 6b581d71e468 -->
