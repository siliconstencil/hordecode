<p align="center">
  <a href="https://hordecode.com"><img src="assets/logo.svg" alt="Hordecode" width="96" height="96"></a>
</p>
<h1 align="center">Hordecode</h1>
<p align="center">為無法在一次對話中完成的工作打造的 AI 編碼代理。</p>
<p align="center">
  <a href="https://hordecode.com">網站</a> |
  <a href="https://hordecode.com/docs/">文件</a> |
  <a href="CHANGELOG.md">更新日誌</a>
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

<p align="center">這是翻譯版本；以英文版 <a href="README.md">README</a> 為準。</p>

<p align="center"><img src="assets/screenshot.png" alt="Hordecode 在執行 git push 前要求確認"></p>

## Hordecode 是什麼？

Hordecode 是一個面向 AI 編碼代理的開源平台，在你的終端機中運行。你用日常語言說出想做的事，它會閱讀你的專案、修改檔案、執行指令和測試，並把每一步都展示給你。

Hordecode 是為單次請求之外的工作而打造的：持續數天的工作、不能遺忘的決策、可以並行推進的部分，以及需要你同意的操作。語言模型每次工作階段都從零開始。Hordecode 是模型周圍負責記憶、規劃、委派、檢查和提問的那一部分。

名稱說明了它的運作方式：一群協同工作的代理（horde），以及一位掌握全局的監督者。

| 你的需求 | Hordecode 提供 |
| --- | --- |
| 持續數天的工作 | 檢查點、上下文滿後的重建、停止或當機後的恢復 |
| 了解你專案的代理 | 專案記憶、跨所有歷史工作階段搜尋、`/dream` 和 `/distill` |
| 同時處理多件事 | 子代理、在各自 git worktree 中執行的子工作階段、全域即時檢視 |
| 達到標準的成果 | Harness 和 research 流程、工作流程、`/goal`、`/contract` |
| 重複執行的工作 | 排程工作和迴圈 |
| 掌控權 | 權限詢問、專案信任、你的回覆紀錄 |
| 可掌握的成本 | 支出上限、即時成本、供應商用量計量 |
| 你自己的工具 | 超過 200 個供應商、本機模型、MCP 伺服器、外掛程式、技能 |

無論是跨多個工作階段或多個代理的工作，還是中間的小改動，都可以使用它。

## 安裝

```bash
# macOS, Linux, Windows
npm install -g hordecode

# macOS, Linux
curl -fsSL https://hordecode.com/install | bash
```

接著打開你的專案資料夾並啟動：

```bash
cd my-project
horde
```

第一次啟動時，輸入 `/connect` 並選擇一個供應商：API 金鑰、ChatGPT Plus/Pro、GitHub Copilot、OpenCode 方案或本機模型。目錄中有超過 200 個供應商。Hordecode 免費，你只需支付所選模型供應商的費用。

## 它能做什麼

### 長時間工作

- **檢查點。** 工作過程中，Hordecode 會保存工作階段的狀態：目標、決策、規則、檔案和下一步。
- **重建。** 當上下文滿了，工作階段會從檢查點繼續。你也可以隨時用 `/rebuild` 執行。
- **恢復。** 當機後重新打開工作階段即可繼續；`/recover` 可以繼續被中斷的回合。如果回答途中連線中斷，回答會從中斷的地方繼續。
- **目標與契約。** `/goal` 讓代理持續工作，直到評審模型認為目標已達成。`/contract` 只有在你的檢查指令通過時才接受結果。
- **回來時的摘要。** 離開一段時間後回來，一段簡短的說明會告訴你目前進度。

了解更多：[long-work continuity](docs/FEATURE-REFERENCE.md#2-long-work-continuity)。

### 記憶

- **專案記憶。** 說一句「記住……」，之後的工作階段就會知道。最重要的規則和決策會在工作階段開始時載入。
- **依詞語與依語意搜尋。** 關鍵字搜尋立即可用。語意搜尋和第二階段排序在你的電腦上執行，需要時再開啟。
- **完整歷史。** 代理可以找到早期工作階段中的原話、指令和結果。
- **會持續改進的記憶。** `/dream` 會整理零散的筆記。`/distill` 會把你重複做的工作變成技能、代理或指令。

記憶以純 Markdown 檔案的形式保存在你的電腦上。刪除項目始終需要你的確認。

了解更多：[memory and recall](docs/FEATURE-REFERENCE.md#1-memory-and-recall)。

### 代理群

- **子代理。** 主代理把研究、審查或實作交給子代理，自己繼續工作。預設最多 8 個同時執行，子代理也可以有自己的助手。
- **每個代理可用不同模型。** 強大的模型負責規劃，更便宜或本機的模型處理簡單部分。
- **子工作階段。** 獨立任務以完整工作階段執行，如有需要可各自在自己的 git worktree 中進行，並在你同意後合併。
- **即時檢視。** 側邊欄顯示每個代理、它在做什麼以及執行了多久。點擊即可開啟對應的工作階段。
- **訊息。** 代理和工作階段之間可以互傳訊息。同一台電腦上的 Hordecode 視窗在你開啟後也可以互通。
- **共享任務看板。** 任務在關閉前對所有代理可見。
- **顧問。** 第二個模型可以檢視有風險的工作並新增簡短備註。用 `/advisor` 開啟。

了解更多：[agents and delegation](docs/FEATURE-REFERENCE.md#3-agents-and-delegation)。

### 流程與自動化

- **Harness。** 一個包含 16 個技能的模式，用於嚴謹建構：腦力激盪、規劃、先寫測試、除錯、審查、驗證等。
- **Research。** 一個包含九個步驟的模式，從問題走到書面決策。`/deep-research` 會派出多個代理搜尋並寫出一份報告。
- **工作流程。** 以固定順序、平行或依序執行多個代理的腳本。內建四個，你也可以自己編寫。中斷的工作流程可以恢復。
- **排程工作。** 例如「每個工作日 9 點檢查建置」。工作在 Hordecode 開啟時執行，錯過的一次會在之後補上。其中的 shell 指令需要你的批准。
- **技能。** 內建 23 個技能，例如用於 PDF 檔案和科學論文。用一個 Markdown 檔案就能新增你自己的技能。

了解更多：[pipelines and automation](docs/FEATURE-REFERENCE.md#4-pipelines-and-automation)、[skills](docs/FEATURE-REFERENCE.md#5-skills)。

### 控制與安全

- **危險操作前先詢問。** 刪除、修改系統，以及使用 `git push` 或 `npm publish` 等指令發布內容時，即使在自動模式下也會每次詢問。
- **三個層級。** `careful` 在每次變更前詢問，`normal` 遵循你的規則，`auto` 自主工作，但仍會就上述操作詢問。
- **專案信任。** 你不信任的專案不能執行自己的程式碼、放寬你的規則或把你的金鑰傳送到其他位址。
- **紀錄。** `/approvals` 顯示詢問過什麼、你如何回答，並可以撤回某項權限。
- **安全編輯。** 代理在修改檔案前必須先讀取，並能發現檔案被他人修改的情況。
- **按需加強。** 可以開啟 Linux 的 experimental shell 沙箱和可偵測竄改的權限日誌。

了解更多：[advisor and guards](docs/FEATURE-REFERENCE.md#8-guardrails-and-safety)、[permissions, trust and approvals](docs/FEATURE-REFERENCE.md#85-permissions-trust-and-approvals)。

### 成本

- **即時成本。** 側邊欄顯示成本、token 和上下文，並包含所有子代理。
- **支出上限。** 可以為一個工作階段（含其所有子代理）或一天設定上限。達到上限時，開啟的工作階段會詢問你，背景工作會停止。
- **用量計量。** 對於支援回報的訂閱，你可以看到剩餘額度以及何時重置。

了解更多：[budget and usage](docs/FEATURE-REFERENCE.md#6-budget-usage-and-notices)。

### 你的資料

- **全部在本機。** 工作階段和記憶保存在你電腦上的資料庫和檔案中。
- **有序保存。** 舊工作階段會移入帶校驗備份的壓縮月度封存，需要時可以再次開啟。用 `db.cold_after_days` 設定天數。
- **帶上你的工作階段。** 使用 `horde session import-claude`、`import-codex` 和 `import-opencode` 匯入以前的 Claude Code、Codex 和 opencode 工作階段。

了解更多：[storage and archives](docs/FEATURE-REFERENCE.md#10-storage-and-operations)。

## 第一步

像一般訊息一樣輸入這些內容：

| 這樣說 | 會發生什麼 |
| --- | --- |
| "跟我說明這個專案。" | 它會閱讀程式碼並給出說明。 |
| "記住這個專案使用 Bun。" | 之後的工作階段會記得。 |
| "在背景審查未提交的變更。" | 一個子代理會在自己的工作階段中處理並回報結果。 |
| "每個工作日 9 點檢查建置。" | 會建立一個排程工作；它在 Hordecode 開啟時執行。 |

指令以 `/` 開頭。輸入 `/` 可以看到全部指令及簡短說明。首先值得了解的指令：

| 用途 | 指令 |
| --- | --- |
| 長時間工作 | `/goal`, `/contract`, `/rebuild`, `/recover` |
| 代理與背景工作 | `/btw`, `/workflows`, `/loops`, `/peers`, `/advisor` |
| 研究與審查 | `/deep-research`, `/review`, `/diff` |
| 記憶 | `/dream`, `/distill` |
| 控制 | `/approvals`, `/usage`, `/undo`, `/connect`, `/models` |

每個指令的說明：[Guide](docs/GUIDE.md#commands)。

## 模式

按 `Tab` 切換。

- **build**：預設模式，用於直接修改。
- **plan**：查看和規劃，但不修改你的程式碼。
- **harness**：按固定步驟進行建構：規劃、先寫測試、實作、審查、驗證。
- **research**：用於需要來源、證據和決策的問題。

兩個 experimental 模式在你於設定中開啟之前保持關閉；參見 [feature reference](docs/FEATURE-REFERENCE.md#31-modes-tab-switches)：

- **max**：每一步產生多個候選答案，由評審選出一個，並且只執行這一個。它會使用更多模型呼叫，因此成本更高。
- **orchestrator**：把所有工作交給子工作階段並進行協調，也可以跨多個專案。

## 安全與隱私

- Hordecode 在刪除檔案、發布內容或修改系統前會先詢問，你未信任的專案不能放寬規則。
- 工作階段和記憶保存在你的電腦上。模型回答所需的內容會傳送給你選擇的供應商。
- 沒有產品遙測。[每一個網路連線](docs/NETWORK.md)都已列出，並說明了如何關閉。
- 權限詢問不是沙箱。要獲得完全隔離，請使用容器或虛擬機器；參見 [SECURITY.md](SECURITY.md)。

> [!WARNING]
> Hordecode 正在積極開發中（0.1.x）。升級前請備份你的數據資料夾；`horde debug paths` 可顯示其位置（`data`）。

## 了解更多

- [文件](https://hordecode.com/docs/)
- [指南](docs/GUIDE.md)：運作原理、使用情境、全部工具、我們的測量結果
- [設定](docs/CONFIGURATION.md) 和 [功能參考](docs/FEATURE-REFERENCE.md)
- [疑難排解](https://hordecode.com/docs/troubleshooting/)
- [已知限制](CHANGELOG.md#known-limitations) 和 [安全政策](SECURITY.md)
- [參與貢獻](CONTRIBUTING.md) 和 [路線圖](ROADMAP.md)

## 起源與授權

Hordecode 由 [Silicon Stencil](https://siliconstencil.com) 在 [MIT license](LICENSE) 下建構和維護。
它起源於 [opencode](https://github.com/anomalyco/opencode)；其監督者和 harness 基於
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code) 的設計。如今它獨立開發，與上述任一專案均無關聯，也未獲其認可。現有的 opencode 設定檔、外掛程式和 MCP 伺服器仍可繼續使用。

MiMo Code 在 MIT license 下發布，同時受 Xiaomi 的 [Use Restrictions](USE_RESTRICTIONS.md) 約束，該限制適用於 MiMo Code 及其衍生專案；該檔案原樣包含在內。

<!-- translated from README.md 6b581d71e468 -->
