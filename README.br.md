<p align="center">
  <a href="https://hordecode.com"><img src="assets/logo.svg" alt="Hordecode" width="96" height="96"></a>
</p>
<h1 align="center">Hordecode</h1>
<p align="center">O agente de código com IA para trabalhos que não cabem em uma única rodada.</p>
<p align="center">
  <a href="https://hordecode.com">Site</a> |
  <a href="https://hordecode.com/docs/">Documentação</a> |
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
<p align="center">Esta é uma tradução; o <a href="README.md">README</a> em inglês é a referência.</p>

<p align="center"><img src="assets/screenshot.png" alt="O Hordecode pergunta antes de um git push"></p>

## O que é o Hordecode?

O Hordecode é uma plataforma de código aberto para agentes de código com IA e roda no seu terminal. Você diz o que
quer em palavras simples. Ele lê o seu projeto, altera arquivos, executa comandos e testes e mostra cada etapa.

O Hordecode foi feito para o trabalho em torno de um único pedido: o trabalho que leva dias, as decisões que não podem ser
esquecidas, as partes que podem rodar lado a lado e as ações que precisam do seu sim. Um modelo de linguagem começa cada sessão
do zero. O Hordecode é a parte ao redor do modelo que lembra, planeja, delega, confere e pergunta.

O nome explica como ele funciona: uma horda de agentes trabalhando juntos, com um supervisor que acompanha todos.

| O que você precisa | O que o Hordecode oferece |
| --- | --- |
| Trabalho que dura dias | Checkpoints, reconstrução após contexto cheio, recuperação depois de uma parada ou falha |
| Um agente que conhece seu projeto | Memória do projeto, busca em todas as sessões anteriores, `/dream` e `/distill` |
| Várias coisas ao mesmo tempo | Subagentes, sessões filhas no próprio git worktree, visão ao vivo de todas |
| Trabalho feito com padrão | Pipelines de harness e research, workflows, `/goal`, `/contract` |
| Tarefas que se repetem | Tarefas agendadas e loops |
| Controle | Perguntas de permissão, confiança no projeto, um registro das suas respostas |
| Custos conhecidos | Limites de gasto, custo ao vivo, medidores de uso dos provedores |
| Suas próprias ferramentas | Mais de 200 provedores, modelos locais, servidores MCP, plugins, skills |

Use para trabalhos que se estendem por várias sessões ou vários agentes, e também para a pequena mudança no meio do caminho.

## Instalação

```bash
# macOS, Linux, Windows
npm install -g hordecode

# macOS, Linux
curl -fsSL https://hordecode.com/install | bash
```

Depois abra a pasta do seu projeto e inicie:

```bash
cd my-project
horde
```

Na primeira vez, digite `/connect` e escolha um provedor: uma chave de API, ChatGPT Plus/Pro, GitHub Copilot, um plano OpenCode
ou um modelo local. Há mais de 200 provedores no catálogo. O Hordecode é gratuito; você paga apenas o seu provedor de modelos.

## O que ele pode fazer

### Trabalho longo

- **Checkpoints.** Enquanto você trabalha, o Hordecode salva o estado da sessão: o objetivo, as decisões, as regras, os arquivos e o próximo passo.
- **Reconstrução.** Quando o contexto fica cheio, a sessão continua a partir do checkpoint. `/rebuild` faz isso quando você quiser.
- **Recuperação.** Depois de uma falha, abra a sessão de novo e continue; `/recover` retoma um turno interrompido. Quando uma
  conexão cai no meio de uma resposta, a resposta continua de onde parou.
- **Objetivos e contratos.** `/goal` deixa o agente trabalhar até que um modelo juiz diga que o objetivo foi atingido. `/contract` só aceita o
  trabalho quando os seus comandos de verificação passam.
- **Resumo ao voltar.** Volte depois de uma pausa e uma nota curta mostra como as coisas estão.

Saiba mais: [continuidade em trabalhos longos](docs/FEATURE-REFERENCE.md#2-long-work-continuity).

### Memória

- **Memória do projeto.** Diga "lembre que ..." e uma sessão futura vai saber. As regras e decisões mais importantes são
  carregadas quando uma sessão começa.
- **Busca por palavra e por significado.** A busca por palavra funciona na hora. A busca por significado e uma segunda etapa de classificação rodam no seu próprio
  computador; você ativa quando quiser.
- **Histórico completo.** O agente consegue encontrar as palavras exatas, os comandos e os resultados de sessões anteriores.
- **Memória que melhora.** `/dream` reúne anotações espalhadas. `/distill` transforma o trabalho que você repete em skills, agentes ou
  comandos.

A memória fica guardada como arquivos Markdown simples no seu computador. Remover um registro sempre precisa do seu sim.

Saiba mais: [memória e recuperação](docs/FEATURE-REFERENCE.md#1-memory-and-recall).

### Uma horda de agentes

- **Subagentes.** O agente principal passa pesquisa, revisão ou implementação para subagentes e continua trabalhando. Até 8 rodam ao
  mesmo tempo por padrão, e um subagente pode ter seus próprios ajudantes.
- **Qualquer modelo para qualquer agente.** Um modelo forte pode planejar enquanto um mais barato ou local cuida das partes simples.
- **Sessões filhas.** Tarefas independentes rodam como sessões completas, cada uma no seu próprio git worktree se você quiser, e são mescladas quando
  você concorda.
- **Visão ao vivo.** A barra lateral mostra cada agente, o que ele faz e há quanto tempo está rodando. Clique em um para abrir a sessão dele.
- **Mensagens.** Agentes e sessões trocam mensagens entre si. Janelas do Hordecode no mesmo computador também podem fazer isso, quando você
  ativa.
- **Quadro de tarefas compartilhado.** As tarefas ficam visíveis para todos os agentes até serem fechadas.
- **Advisor.** Um segundo modelo pode revisar trabalhos arriscados e adicionar notas curtas. Você ativa com `/advisor`.

Saiba mais: [agentes e delegação](docs/FEATURE-REFERENCE.md#3-agents-and-delegation).

### Pipelines e automação

- **Harness.** Um modo com 16 skills para construir com cuidado: brainstorm, planejar, testar primeiro, depurar, revisar, verificar e mais.
- **Research.** Um modo com nove etapas, da pergunta a uma decisão escrita. `/deep-research` envia vários agentes para
  pesquisar e escreve um único relatório.
- **Workflows.** Scripts que executam muitos agentes em uma ordem fixa, em paralelo ou um após o outro. Quatro já vêm prontos e
  você pode escrever os seus. Um workflow que foi interrompido pode ser retomado.
- **Tarefas agendadas.** "Verifique o build todo dia útil às 9." As tarefas rodam enquanto o Hordecode está aberto, e uma execução perdida é compensada
  depois. Comandos de shell nelas precisam da sua aprovação.
- **Skills.** 23 skills estão incluídas, por exemplo para arquivos PDF e artigos científicos. Adicione as suas com um único arquivo Markdown.

Saiba mais: [pipelines e automação](docs/FEATURE-REFERENCE.md#4-pipelines-and-automation), [skills](docs/FEATURE-REFERENCE.md#5-skills).

### Controle e segurança

- **Perguntas antes de ações arriscadas.** Apagar, alterar o seu sistema e publicar com comandos como `git push` ou
  `npm publish` pedem confirmação toda vez, inclusive no modo automático.
- **Três níveis.** `careful` pergunta antes de cada mudança, `normal` segue as suas regras, `auto` trabalha por conta própria e ainda assim pergunta
  sobre as ações acima.
- **Confiança no projeto.** Um projeto que você não conhece não pode executar o próprio código, afrouxar as suas regras nem enviar as suas chaves para outro
  endereço.
- **Um registro.** `/approvals` mostra o que foi perguntado e o que você respondeu, e permite retirar uma permissão.
- **Edições seguras.** O agente precisa ler um arquivo antes de alterá-lo e percebe quando o arquivo foi mudado por outra pessoa.
- **Mais quando você precisar.** Um sandbox de shell experimental para Linux e um registro de permissões à prova de adulteração podem
  ser ativados.

Saiba mais: [advisor e proteções](docs/FEATURE-REFERENCE.md#8-guardrails-and-safety), [permissões, confiança e aprovações](docs/FEATURE-REFERENCE.md#85-permissions-trust-and-approvals).

### Custo

- **Custo ao vivo.** A barra lateral mostra custo, tokens e contexto, com todos os subagentes incluídos.
- **Limites de gasto.** Defina um limite para uma sessão com todos os seus subagentes ou para um dia. Ao atingir o limite, uma sessão aberta pergunta para você
  e o trabalho em segundo plano para.
- **Medidores de uso.** Para assinaturas que informam isso, você vê quanto da sua cota ainda resta e quando ela reinicia.

Saiba mais: [orçamento e uso](docs/FEATURE-REFERENCE.md#6-budget-usage-and-notices).

### Seus dados

- **Tudo local.** Sessões e memória ficam em um banco de dados e em arquivos no seu computador.
- **Mantido em ordem.** Sessões antigas vão para arquivos mensais compactados, com backups verificados, e reabrem quando você precisa delas.
  Defina depois de quantos dias com `db.cold_after_days`.
- **Traga suas sessões.** Importe sessões anteriores do Claude Code, do Codex e do opencode com `horde session import-claude`,
  `import-codex` e `import-opencode`.

Saiba mais: [armazenamento e arquivos](docs/FEATURE-REFERENCE.md#10-storage-and-operations).

## Primeiros passos

Digite isto como mensagens normais:

| Diga isto | O que acontece |
| --- | --- |
| "Explique este projeto para mim." | Ele lê o código e responde. |
| "Lembre que este projeto usa Bun." | Uma sessão futura vai saber. |
| "Revise as mudanças abertas em segundo plano." | Um subagente trabalha na própria sessão e dá um retorno. |
| "Verifique o build todo dia útil às 9." | Uma tarefa agendada é criada; ela roda enquanto o Hordecode estiver aberto. |

Os comandos começam com `/`. Digite `/` para ver todos com uma breve descrição. Os primeiros que vale conhecer:

| Para | Comandos |
| --- | --- |
| Trabalho longo | `/goal`, `/contract`, `/rebuild`, `/recover` |
| Agentes e trabalho em segundo plano | `/btw`, `/workflows`, `/loops`, `/peers`, `/advisor` |
| Pesquisa e revisão | `/deep-research`, `/review`, `/diff` |
| Memória | `/dream`, `/distill` |
| Controle | `/approvals`, `/usage`, `/undo`, `/connect`, `/models` |

O que cada um faz: [Guia](docs/GUIDE.md#commands).

## Modos

Pressione `Tab` para alternar.

- **build**: o padrão, para mudanças diretas.
- **plan**: analisa e planeja sem alterar o seu código.
- **harness**: trabalho de construção em etapas fixas: planejar, testar primeiro, implementar, revisar, verificar.
- **research**: perguntas que precisam de fontes, evidências e uma decisão.

Dois modos experimentais ficam desligados até você ativá-los na configuração; veja a [referência de recursos](docs/FEATURE-REFERENCE.md#31-modes-tab-switches):

- **max**: várias respostas candidatas são geradas em cada etapa, um juiz escolhe uma e só essa é executada. Usa mais
  chamadas de modelo, então custa mais.
- **orchestrator**: entrega todo o trabalho para sessões filhas e as coordena, inclusive entre vários projetos.

## Segurança e privacidade

- O Hordecode pergunta antes de apagar arquivos, publicar algo ou alterar o seu sistema, e um projeto em que você não confia não pode afrouxar as regras.
- Sessões e memória ficam armazenadas no seu computador. O que um modelo precisa para responder é enviado ao provedor que você escolheu.
- Não há telemetria do produto. [Cada conexão de rede](docs/NETWORK.md) está listada, com instruções de como desativar.
- Perguntas de permissão não são um sandbox. Para isolamento total, use um contêiner ou uma máquina virtual; veja
  [SECURITY.md](SECURITY.md).

> [!WARNING]
> O Hordecode está em desenvolvimento ativo (0.1.x). Faça backup da sua pasta de dados antes de atualizar; `horde debug paths` mostra onde ela fica (`data`).

## Saiba mais

- [Documentação](https://hordecode.com/docs/)
- [Guia](docs/GUIDE.md): como tudo funciona, casos de uso, todas as ferramentas, nossas medições
- [Configuração](docs/CONFIGURATION.md) e [referência de recursos](docs/FEATURE-REFERENCE.md)
- [Solução de problemas](https://hordecode.com/docs/troubleshooting/)
- [Limitações conhecidas](CHANGELOG.md#known-limitations) e [política de segurança](SECURITY.md)
- [Como contribuir](CONTRIBUTING.md) e [roadmap](ROADMAP.md)

## Origem e licença

O Hordecode é desenvolvido e mantido pela [Silicon Stencil](https://siliconstencil.com) sob a [licença MIT](LICENSE).
Ele começou a partir do [opencode](https://github.com/anomalyco/opencode); seu supervisor e seu harness são baseados em projetos do
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code). Hoje ele é desenvolvido de forma independente e não é afiliado nem
endossado por nenhum desses projetos. Os arquivos de configuração, plugins e servidores MCP existentes do opencode continuam funcionando.

O MiMo Code é publicado sob a licença MIT junto com as [Use Restrictions](USE_RESTRICTIONS.md) da Xiaomi, que se aplicam
ao MiMo Code e a seus derivados; esse arquivo está incluído sem alterações.

<!-- translated from README.md 6b581d71e468 -->
