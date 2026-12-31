<p align="center">
  <a href="https://hordecode.com"><img src="assets/logo.svg" alt="Hordecode" width="96" height="96"></a>
</p>
<h1 align="center">Hordecode</h1>
<p align="center">한 번의 요청으로 끝나지 않는 작업을 위한 AI 코딩 에이전트.</p>
<p align="center">
  <a href="https://hordecode.com">웹사이트</a> |
  <a href="https://hordecode.com/docs/">문서</a> |
  <a href="CHANGELOG.md">변경 내역</a>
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

<p align="center">이 문서는 번역본입니다. 기준이 되는 문서는 영어 <a href="README.md">README</a>입니다.</p>

<p align="center"><img src="assets/screenshot.png" alt="Hordecode가 git push 전에 확인을 요청하는 화면"></p>

## Hordecode는 무엇인가요?

Hordecode는 AI 코딩 에이전트를 위한 오픈 소스 플랫폼이며 터미널에서 실행됩니다. 원하는 것을 평범한 말로 설명하면, 프로젝트를 읽고 파일을 수정하고 명령과 테스트를 실행하며 모든 과정을 보여줍니다.

Hordecode는 하나의 요청 주변에 있는 작업을 위해 만들어졌습니다. 며칠이 걸리는 작업, 잊히면 안 되는 결정, 나란히 진행할 수 있는 부분, 그리고 사용자의 승인이 필요한 행동이 여기에 포함됩니다. 언어 모델은 매 세션을 0에서 시작합니다. Hordecode는 그 모델 주변에서 기억하고, 계획하고, 위임하고, 확인하고, 질문하는 부분입니다.

이름이 작동 방식을 말해 줍니다. 함께 일하는 에이전트 무리(horde)와, 그 모두를 추적하는 슈퍼바이저입니다.

| 필요한 것 | Hordecode가 제공하는 것 |
| --- | --- |
| 며칠 동안 이어지는 작업 | 체크포인트, 컨텍스트가 가득 찬 뒤의 재구성, 중단이나 충돌 후 복구 |
| 프로젝트를 아는 에이전트 | 프로젝트 메모리, 이전 모든 세션 검색, `/dream`과 `/distill` |
| 동시에 진행되는 여러 작업 | 서브에이전트, 각자 자신의 git worktree에서 실행되는 자식 세션, 전체 실시간 보기 |
| 기준에 맞게 끝나는 작업 | Harness와 research 파이프라인, 워크플로, `/goal`, `/contract` |
| 반복되는 작업 | 예약 작업과 루프 |
| 제어 | 권한 질문, 프로젝트 신뢰, 답변 기록 |
| 예측 가능한 비용 | 지출 한도, 실시간 비용, 제공자 사용량 미터 |
| 나만의 도구 | 200개 이상의 제공자, 로컬 모델, MCP 서버, 플러그인, 스킬 |

여러 세션이나 여러 에이전트에 걸친 작업은 물론, 그 사이의 작은 변경에도 사용할 수 있습니다.

## 설치

```bash
# macOS, Linux, Windows
npm install -g hordecode

# macOS, Linux
curl -fsSL https://hordecode.com/install | bash
```

그다음 프로젝트 폴더를 열고 시작하세요.

```bash
cd my-project
horde
```

처음 시작할 때 `/connect`를 입력하고 제공자를 선택하세요. API 키, ChatGPT Plus/Pro, GitHub Copilot, OpenCode 플랜 또는 로컬 모델을 선택할 수 있습니다. 카탈로그에는 200개 이상의 제공자가 있습니다. Hordecode는 무료이며, 비용은 선택한 모델 제공자에만 지불하면 됩니다.

## 할 수 있는 일

### 긴 작업

- **체크포인트.** 작업하는 동안 Hordecode는 세션 상태를 저장합니다. 목표, 결정, 규칙, 파일, 다음 단계가 포함됩니다.
- **재구성.** 컨텍스트가 가득 차면 세션은 체크포인트에서 이어집니다. 원할 때 `/rebuild`로 실행할 수 있습니다.
- **복구.** 충돌 후 세션을 다시 열어 계속할 수 있습니다. `/recover`는 중단된 턴을 이어서 진행합니다. 답변 도중 연결이 끊겨도 멈춘 지점부터 이어집니다.
- **목표와 계약.** `/goal`은 판정 모델이 목표가 달성되었다고 말할 때까지 에이전트가 작업하도록 합니다. `/contract`는 지정한 검사 명령이 통과할 때만 작업을 받아들입니다.
- **복귀 요약.** 잠시 자리를 비운 뒤 돌아오면 짧은 메모로 현재 상황을 알려줍니다.

더 보기: [long-work continuity](docs/FEATURE-REFERENCE.md#2-long-work-continuity).

### 메모리

- **프로젝트 메모리.** "이것을 기억해..."라고 말하면 이후 세션에서도 알 수 있습니다. 가장 중요한 규칙과 결정은 세션 시작 시 불러옵니다.
- **단어 검색과 의미 검색.** 단어 검색은 바로 동작합니다. 의미 검색과 2단계 순위 매기기는 사용자의 컴퓨터에서 실행되며, 원할 때 켤 수 있습니다.
- **전체 기록.** 에이전트는 이전 세션의 정확한 문장, 명령, 결과를 찾을 수 있습니다.
- **더 나아지는 메모리.** `/dream`은 흩어진 메모를 정리합니다. `/distill`은 반복하는 작업을 스킬, 에이전트 또는 명령으로 바꿉니다.

메모리는 사용자의 컴퓨터에 일반 Markdown 파일로 저장됩니다. 항목 삭제에는 항상 사용자의 승인이 필요합니다.

더 보기: [memory and recall](docs/FEATURE-REFERENCE.md#1-memory-and-recall).

### 에이전트 무리

- **서브에이전트.** 메인 에이전트는 조사, 리뷰, 구현을 서브에이전트에 맡기고 계속 작업합니다. 기본적으로 최대 8개가 동시에 실행되며, 서브에이전트도 자신의 보조 에이전트를 가질 수 있습니다.
- **에이전트마다 다른 모델.** 강력한 모델이 계획을 세우고, 더 저렴하거나 로컬 모델이 단순한 부분을 처리할 수 있습니다.
- **자식 세션.** 독립적인 작업은 완전한 세션으로 실행되며, 원하면 각각 자신의 git worktree에서 실행되고, 사용자가 동의하면 병합됩니다.
- **실시간 보기.** 사이드바에 모든 에이전트, 현재 작업, 실행 시간이 표시됩니다. 클릭하면 해당 세션을 열 수 있습니다.
- **메시지.** 에이전트와 세션은 서로 메시지를 보낼 수 있습니다. 같은 컴퓨터의 Hordecode 창도 켜 두면 가능합니다.
- **공유 작업 보드.** 작업은 완료될 때까지 모든 에이전트에게 보입니다.
- **어드바이저.** 두 번째 모델이 위험한 작업을 살펴보고 짧은 메모를 남길 수 있습니다. `/advisor`로 켤 수 있습니다.

더 보기: [agents and delegation](docs/FEATURE-REFERENCE.md#3-agents-and-delegation).

### 파이프라인과 자동화

- **Harness.** 신중한 개발을 위한 16개 스킬이 있는 모드입니다. 브레인스토밍, 계획, 테스트 우선, 디버그, 리뷰, 검증 등이 포함됩니다.
- **Research.** 질문에서 문서화된 결정까지 9단계로 진행하는 모드입니다. `/deep-research`는 여러 에이전트를 보내 검색하고 하나의 보고서를 작성합니다.
- **워크플로.** 여러 에이전트를 정해진 순서로, 병렬 또는 순차적으로 실행하는 스크립트입니다. 4개가 기본 제공되며 직접 작성할 수도 있습니다. 중단된 워크플로는 다시 이어서 실행할 수 있습니다.
- **예약 작업.** "평일 오전 9시에 빌드를 확인해."와 같이 지정할 수 있습니다. 작업은 Hordecode가 열려 있는 동안 실행되며, 놓친 실행 1회는 나중에 보완됩니다. 그 안의 셸 명령에는 사용자의 승인이 필요합니다.
- **스킬.** PDF 파일과 과학 논문용 등 23개 스킬이 포함되어 있습니다. Markdown 파일 하나로 직접 추가할 수도 있습니다.

더 보기: [pipelines and automation](docs/FEATURE-REFERENCE.md#4-pipelines-and-automation), [skills](docs/FEATURE-REFERENCE.md#5-skills).

### 제어와 안전

- **위험한 작업 전 확인.** 삭제, 시스템 변경, `git push`나 `npm publish` 같은 명령으로 공개하는 작업은 자동 모드에서도 매번 확인합니다.
- **세 가지 수준.** `careful`은 모든 변경 전에 묻고, `normal`은 사용자의 규칙을 따르며, `auto`는 스스로 작업하되 위의 작업에서는 여전히 확인을 요청합니다.
- **프로젝트 신뢰.** 신뢰하지 않는 프로젝트는 자체 코드를 실행하거나 규칙을 느슨하게 하거나 키를 다른 주소로 보낼 수 없습니다.
- **기록.** `/approvals`는 무엇을 물었고 어떻게 답했는지 보여 주며, 권한을 되돌릴 수도 있습니다.
- **안전한 편집.** 에이전트는 파일을 변경하기 전에 반드시 읽어야 하며, 다른 사람이 파일을 바꿨는지도 감지합니다.
- **필요할 때 더 강한 보호.** Linux용 experimental 셸 샌드박스와 변조 감지 가능한 권한 로그를 켤 수 있습니다.

더 보기: [advisor and guards](docs/FEATURE-REFERENCE.md#8-guardrails-and-safety), [permissions, trust and approvals](docs/FEATURE-REFERENCE.md#85-permissions-trust-and-approvals).

### 비용

- **실시간 비용.** 사이드바에 비용, 토큰, 컨텍스트가 표시되며 모든 서브에이전트가 포함됩니다.
- **지출 한도.** 세션 전체(모든 서브에이전트 포함) 또는 하루 기준으로 한도를 설정할 수 있습니다. 한도에 도달하면 열린 세션은 사용자에게 묻고 백그라운드 작업은 멈춥니다.
- **사용량 미터.** 이를 지원하는 구독에서는 남은 사용량과 초기화 시점을 볼 수 있습니다.

더 보기: [budget and usage](docs/FEATURE-REFERENCE.md#6-budget-usage-and-notices).

### 내 데이터

- **모두 로컬.** 세션과 메모리는 사용자의 컴퓨터에 있는 데이터베이스와 파일에 저장됩니다.
- **정리된 보관.** 오래된 세션은 검증된 백업과 함께 압축된 월별 아카이브로 이동하며, 필요할 때 다시 열 수 있습니다. `db.cold_after_days`로 일수를 설정하세요.
- **세션 가져오기.** `horde session import-claude`, `import-codex`, `import-opencode`로 이전 Claude Code, Codex, opencode 세션을 가져올 수 있습니다.

더 보기: [storage and archives](docs/FEATURE-REFERENCE.md#10-storage-and-operations).

## 첫 단계

아래처럼 일반 메시지로 입력해 보세요.

| 이렇게 말하면 | 이렇게 됩니다 |
| --- | --- |
| "이 프로젝트를 설명해 줘." | 코드를 읽고 설명합니다. |
| "이 프로젝트는 Bun을 쓴다는 걸 기억해 줘." | 이후 세션에서도 알게 됩니다. |
| "열려 있는 변경 사항을 백그라운드에서 리뷰해 줘." | 서브에이전트가 자신의 세션에서 작업하고 결과를 보고합니다. |
| "평일마다 9시에 빌드를 확인해 줘." | 예약 작업이 만들어지며 Hordecode가 열려 있는 동안 실행됩니다. |

명령은 `/`로 시작합니다. `/`를 입력하면 짧은 설명과 함께 전체 목록을 볼 수 있습니다. 먼저 알아두면 좋은 명령:

| 용도 | 명령 |
| --- | --- |
| 긴 작업 | `/goal`, `/contract`, `/rebuild`, `/recover` |
| 에이전트와 백그라운드 작업 | `/btw`, `/workflows`, `/loops`, `/peers`, `/advisor` |
| 조사와 리뷰 | `/deep-research`, `/review`, `/diff` |
| 메모리 | `/dream`, `/distill` |
| 제어 | `/approvals`, `/usage`, `/undo`, `/connect`, `/models` |

각 명령의 설명: [Guide](docs/GUIDE.md#commands).

## 모드

`Tab`을 눌러 전환합니다.

- **build**: 기본 모드로, 직접 변경할 때 사용합니다.
- **plan**: 코드를 바꾸지 않고 살펴보고 계획합니다.
- **harness**: 계획, 테스트 우선, 구현, 리뷰, 검증의 정해진 단계로 작업합니다.
- **research**: 근거와 출처, 결정이 필요한 질문에 적합합니다.

두 가지 experimental 모드는 설정에서 켜기 전까지 꺼져 있습니다. [feature reference](docs/FEATURE-REFERENCE.md#31-modes-tab-switches)를 참고하세요.

- **max**: 각 단계에서 여러 후보 답변을 만들고, 판정자가 하나를 고른 뒤 그 답변만 실행합니다. 모델 호출이 더 많아져 비용도 더 듭니다.
- **orchestrator**: 모든 작업을 자식 세션에 맡기고 조율합니다. 여러 프로젝트에 걸쳐서도 가능합니다.

## 안전과 개인정보

- Hordecode는 파일 삭제, 게시, 시스템 변경 전에 확인하며, 신뢰하지 않은 프로젝트는 규칙을 완화할 수 없습니다.
- 세션과 메모리는 사용자의 컴퓨터에 저장됩니다. 모델이 답변하는 데 필요한 내용은 선택한 제공자에게 전송됩니다.
- 제품 텔레메트리는 없습니다. [모든 네트워크 연결](docs/NETWORK.md)이 목록으로 제공되며, 끄는 방법도 안내합니다.
- 권한 질문은 샌드박스가 아닙니다. 완전한 격리가 필요하면 컨테이너나 가상 머신을 사용하세요. [SECURITY.md](SECURITY.md)를 참고하세요.

> [!WARNING]
> Hordecode는 활발히 개발 중입니다(0.1.x). 업그레이드 전에 데이터 폴더를 백업하세요. 위치는 `horde debug paths`로 확인할 수 있습니다(`data`).

## 더 알아보기

- [문서](https://hordecode.com/docs/)
- [가이드](docs/GUIDE.md): 작동 방식, 활용 사례, 모든 도구, 측정 결과
- [설정](docs/CONFIGURATION.md) 및 [기능 참조](docs/FEATURE-REFERENCE.md)
- [문제 해결](https://hordecode.com/docs/troubleshooting/)
- [알려진 제한 사항](CHANGELOG.md#known-limitations) 및 [보안 정책](SECURITY.md)
- [기여하기](CONTRIBUTING.md) 및 [로드맵](ROADMAP.md)

## 기원과 라이선스

Hordecode는 [Silicon Stencil](https://siliconstencil.com)이 [MIT license](LICENSE)에 따라 만들고 유지 관리합니다.
[opencode](https://github.com/anomalyco/opencode)에서 시작되었으며, 슈퍼바이저와 harness는
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code)의 설계를 바탕으로 합니다. 현재는 독립적으로 개발되며 두 프로젝트와 제휴하거나 승인을 받은 관계가 아닙니다. 기존 opencode 설정 파일, 플러그인, MCP 서버는 계속 동작합니다.

MiMo Code는 MIT license와 함께 Xiaomi의 [Use Restrictions](USE_RESTRICTIONS.md)에 따라 공개되며, 이는 MiMo Code와 그 파생물에 적용됩니다. 해당 파일은 변경 없이 포함되어 있습니다.

<!-- translated from README.md 6b581d71e468 -->
