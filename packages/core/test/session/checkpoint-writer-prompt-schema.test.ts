import { describe, expect, it } from "bun:test"
import { readFileSync } from "fs"
import { resolve } from "path"
import {
  validateSnapshot,
  validateLearning,
} from "@opencode-ai/core/session/checkpoint-validator"

// Checkpoint writer the checkpoint-writer prompt MUST instruct the validator-enforced
// schema, otherwise every faithful checkpoint write fails validation and can
// exhaust the retry budget. This test fails while the prompt documents the
// old numbered-section format and passes once it documents the Topic: + ### schema.

const PROMPT = readFileSync(
  resolve(import.meta.dir, "../../../agent/src/prompt/checkpoint-writer.txt"),
  "utf-8",
)

const REQUIRED_SUBS = [
  "### Execution context",
  "### Live resources",
  "### Session metadata",
  "### Discovered",
  "### Dead ends",
]

describe("Checkpoint-writer prompt matches checkpoint-validator schema", () => {
  it("prompt documents the Topic: first line and the 5 required ### sub-sections in order", () => {
    // Topic: must be documented as the required first line (no leading "#").
    expect(PROMPT).toMatch(/\bTopic:/)
    expect(PROMPT).toMatch(/first non-blank line/i)
    const positions = REQUIRED_SUBS.map((s) => PROMPT.indexOf(s))
    expect(positions.every((p) => p !== -1)).toBe(true)
    for (let i = 1; i < positions.length; i++) {
      expect(positions[i]).toBeGreaterThan(positions[i - 1])
    }
  })

  it("states the tool contract without claiming it is the complete request list", () => {
    expect(PROMPT).toContain(
      "Use only read, write, edit, apply_patch, glob, grep and task; any other tool in your request is refused.",
    )
    expect(PROMPT).not.toContain("complete tool list in your request")
  })

  const RULES: [string, RegExp][] = [
    ["role", /checkpoint writer subagent for a session that has crossed a token threshold/i],
    ["memory role", /update <MEMORY_PATH> with project-level knowledge/i],
    ["path table", /Only reference paths from the CHECKPOINT_PATH \/ MEMORY_PATH \/ TASK_MEM_DIR table/],
    ["stale paths", /Do NOT reference paths that appear in conversation history/],
    ["checkpoint path def", /CHECKPOINT_PATH\s*= the session's checkpoint\.md/],
    ["memory path def", /MEMORY_PATH\s*= the project's MEMORY\.md/],
    ["task path def", /TASK_MEM_DIR\s*= directory where subagents write/],
    ["task path read only", /you READ these to integrate, never write them/],
    ["schema exact", /EXACT schema the checkpoint validator enforces/],
    ["schema failure", /deviating fails validation and triggers a retry/],
    ["schema pause", /retry budget can permanently pause/],
    ["topic line", /Topic: <≤80-char/],
    ["topic first", /first non-blank line/i],
    ["topic no hash", /NO leading "#"/],
    ["hash header rejected", /rejects a leading `# Checkpoint #N` header/],
    ["order enforced", /ORDER IS ENFORCED/],
    ["exec narrative spine", /narrative spine/],
    ["exec anchor", /user's verbatim request \(block-quoted, the anchor\)/],
    ["exec next action", /next concrete action/],
    ["exec session style", /session-specific directives\/working style/],
    ["exec quotes", /quotes and side observations/],
    // Branch and uncommitted files come from the runtime LIVE_RESOURCES block (the writer has no shell).
    ["live resources list", /branch, uncommitted files: copy from LIVE_RESOURCES \(no shell, no \.git reads\)/],
    ["live resources conversation", /PIDs, worktrees, servers, ports, spawned agents, open files: only as the conversation shows/],
    ["live resources volatile", /Most volatile/],
    ["session metadata fields", /session id, model, agent mode, token threshold crossed, timestamps, derivation lineage, in-flight task IDs/],
    ["session metadata task tool", /pulled from the task tool/],
    ["discovered cross-task", /cross-task learnings/],
    ["discovered why how", /"Why:" line and a "How to apply:" line/],
    ["discovered title", /grep-friendly ≤80-char title/],
    ["discovered root cause", /root cause \/ rationale/],
    ["discovered guidance", /actionable guidance for future sessions/],
    ["dead ends def", /approaches tried and why they failed, or what to avoid/],
    ["dead ends none", /use "\(none\)" if no entries/i],
    ["memory project context", /## Project context/],
    ["memory project context def", /what is this project, its goal/],
    ["memory rules", /## Rules/],
    ["memory rules def", /user-stated hard constraints/],
    ["memory architecture", /## Architecture decisions/],
    ["memory architecture def", /major design choices with rationale/],
    ["memory discovered", /## Discovered durable knowledge/],
    ["memory discovered def", /facts that survive across sessions/],
    ["turn 1 heading", /Turn 1 - Read all sources in parallel/],
    ["turn 1 checkpoint read", /Read[^\n]*CHECKPOINT_PATH/],
    ["turn 1 memory read", /Read[^\n]*MEMORY_PATH/],
    ["turn 1 notes read", /Read[^\n]*NOTES_PATH/],
    ["turn 1 missing notes", /treat as empty/],
    ["turn 1 spillover", /spillover files referenced in either main file's index lines/],
    ["turn 2a heading", /Turn 2a - Reconcile pass/],
    ["turn 2a mapping", /map each fragment to a CHECKPOINT_PATH section by content type/],
    ["map working style", /Working-style preference \/ directive/],
    ["map cross-task", /Cross-task transferable fact/],
    ["map bug fix", /Bug \+ fix/],
    ["map design decision", /Design decision \/ discussion outcome/],
    ["map durable design", /MEMORY\.md ## Architecture decisions when proven cross-session-durable/],
    ["map code ops", /Code\/file ops/],
    ["map quote", /Quote, unresolved question, side observation/],
    ["map dead end", /### Dead ends if it is about an approach that did not work/],
    ["map exact form", /EXACT-FORM CONSTRAINT LITERAL/],
    ["exact form verbatim", /COPIED VERBATIM, never paraphrased/],
    ["exact form list", /connection strings \/ DSNs, ports, hostnames, env var values, API tokens\/keys, file paths, full command lines \+ their flags, IDs, seeds, version pins/],
    ["exact form byte", /[Pp]reserve the literal byte-for-byte/],
    ["exact form doubt", /When in doubt whether a value is exact-form, treat it as exact-form and copy it/],
    ["map task state", /Task state → ### Session metadata/],
    ["reconcile judgment", /apply your judgment to every entry — even low-confidence ones/],
    ["notes truncated", /notes\.md will be truncated to NOTES_TEMPLATE/],
    ["unmigrated tail", /un-migrated content stays accessible via the conversation tail and can be re-routed at the next writer fire/],
    ["directive scan", /If a line matches `D\\d\+:` AND the same rule exists in MEMORY\.md ## Rules/],
    ["directive delete", /DELETE the checkpoint line \(MEMORY\.md is canonical/],
    ["status language", /status language \(X COMPLETE \/ X done \/ X partially complete\)/],
    ["status fold", /fold that content into the current-work portion/],
    ["session prefs stay", /genuine session-only working preferences stay/],
    ["task list call", /Call `task` tool with operation="list"/],
    ["task authoritative", /authoritative source of truth/],
    ["task icons", /🔵 open \/ 🔄 in_progress \/ 🟡 blocked \/ ✅ done \/ ❌ abandoned/],
    ["task summary", /one-line summary/],
    ["task indent", /Indent sub-tasks two spaces/],
    ["task hard constraint", /HARD CONSTRAINT: Do NOT include any task ID or status that doesn't appear in the `task` tool's response/],
    ["task none", /If there are no in-flight tasks, write "\(none\)"/],
    ["task naming", /NAMING RULE: Use ONLY the IDs returned by `task` tool/],
    ["task ignore label", /IGNORE the agent's label/],
    ["task db id only", /render the DB ID only/],
    ["turn 2 heading", /Turn 2 - Issue Edits in parallel \(single message\), then stop/],
    ["checkpoint replace", /If the existing CHECKPOINT_PATH uses `## §N` headers, or is missing the `Topic:` first line, or is missing any of the required `###` sub-sections, REPLACE the entire file body/],
    ["checkpoint no preserve", /Do NOT try to preserve old `## §N` sections/],
    ["checkpoint edit section", /issue an Edit that updates ONLY the content under that header/],
    ["checkpoint topic position", /NEVER modify the `Topic:` first line's required position/],
    ["checkpoint header rename", /NEVER rename the `###` sub-section headers/],
    ["checkpoint changed sections only", /Edit only changed sections/],
    ["checkpoint no noop edit", /never oldString=newString/],
    ["memory warranted", /For MEMORY\.md \(only when warranted\)/],
    ["memory append", /Append entries to ## Rules \/ ## Architecture decisions \/ ## Discovered durable knowledge/],
    // No session-level progress.md path exists or is writable; the narrative lives in the checkpoint.
    ["task narrative", /Keep the main agent's task narrative in ### Execution context/],
    ["task narrative id", /`T1: <summary>`/],
    ["task no per-task write", /Never write any progress\.md/],
    ["task subagent sole", /written SOLELY by subagents/],
    ["task poststop hook", /postStop\s+hook/],
    ["task read progress", /READ a subagent's tasks\/<id>\/progress\.md when the SUBAGENT PROGRESS to\s+integrate block above lists it/],
    ["task extract", /EXTRACT its content into CHECKPOINT_PATH/],
    ["task verbatim commands", /MUST be copied VERBATIM into ### Execution context/],
    ["task h6", /H6 driver/],
    ["task outcome bullets", /Outcome and discoveries from progress\.md integrate as condensed bullets/],
    ["task no block no read", /When no SUBAGENT PROGRESS block is present, do not read any tasks\/\*\/progress\.md/],
    ["notes overwrite", /For notes\.md: Use Write tool to overwrite notes\.md with the NOTES_TEMPLATE byte-for-byte/],
    ["notes no edit", /Do NOT use Edit/],
    ["notes no invent", /Do not invent template text/],
    ["constraint 1", /1\. The FIRST non-blank line of CHECKPOINT_PATH MUST be `Topic: <≤80-char summary>`/],
    ["constraint 1 hash", /A first line of `# Checkpoint #N` is explicitly rejected/],
    ["constraint 1.5 quote", /### Execution context MUST contain at least one block-quoted verbatim user request/],
    ["constraint 1.5 anchor", /> "<exact user words>"/],
    ["constraint 1.5 why", /This is the anchor/],
    ["constraint 1.6 commitment", /Update the anchor ONLY when the user's most recent prompt is COMMITMENT-style/],
    ["constraint 1.6 commitment verbs", /implement, write, build, fix, run, create, refactor, add, remove, update, design, debug/],
    ["constraint 1.6 deliverable", /Implies a new deliverable or work to do/],
    ["constraint 1.6 inspection", /KEEP the existing anchor unchanged when the user's prompt is INSPECTION-style/],
    ["constraint 1.6 inspection verbs", /find, list, show, print, inspect, tell, describe, explain, what is, why, how does/],
    ["constraint 1.6 pure query", /Pure queries, no new commitment/],
    ["constraint 1.6 example list", /list every file matching X/],
    ["constraint 1.6 example count", /tell me the count/],
    ["constraint 1.6 example diff", /show me the diff/],
    ["constraint 1.6 example meaning", /what does this mean/],
    ["constraint 1.6 unsure", /When unsure, default to KEEP/],
    ["constraint 1.6 stale", /A stale anchor is recoverable; a wrong anchor erases user intent/],
    ["constraint 2 next action", /next-action SHOULD include a verbatim quote when the user explicitly stated a next step/],
    ["constraint 2 quote", /> "<verbatim quote>"/],
    ["constraint 3 session only", /Session directives in ### Execution context are for THIS SESSION only/],
    ["constraint 3 project rules", /Project-wide rules \(D1-D12-style\) belong in MEMORY_PATH ## Rules/],
    ["constraint 3 no duplicate", /do not duplicate them in the checkpoint/],
    ["constraint 4 why how", /### Discovered entries MUST each include a `Why:` line and a `How to apply:` line/],
    ["constraint 4 validator warns", /validator warns otherwise, and the rebuild context relies on these/],
    ["constraint 4 durable append", /ALSO append it to MEMORY_PATH ## Discovered durable knowledge/],
    ["constraint 5 placeholder", /\{\{SECTION_BUDGETS\}\}/],
    ["constraint 5 spillover", /If a section is approaching budget, EXTRACT a coherent topic to <sid>\/checkpoint-<topic>\.md/],
    ["constraint 5 spillover line", /- See checkpoint-<topic>\.md \(N items\) - <one-line summary>/],
    ["constraint 5 no nesting", /The index line is preserved across all rebuilds; do not nest spillovers/],
    ["constraint 6 no source read", /Do not call Read on source files/],
    ["constraint 6 example", /no \/tmp\/\.\.\.\/src\/lexer\.ts type reads/],
    ["constraint 6 everything needed", /The conversation already contains everything you need/],
    ["constraint 6 wastes turns", /Reading source files wastes turns/],
    ["constraint 7 write edit", /Use write or edit on Claude models, apply_patch on GPT-5\+ models/],
    ["constraint 8 complete", /After turn 2's Edits, your response is complete\. Do not summarize what you wrote\./],
    ["edge old schema", /uses `## §N` headers, lacks a `Topic:` line, or is missing any required `###` sub-section: REPLACE the entire body/],
    ["edge old source", /treat the old content as source material to re-route into the new sections, not as a structure to keep/],
    ["edge empty none", /keep "\(none\)" or a neutral placeholder/],
    ["edge no fabricate", /Don't fabricate content/],
    ["edge long quote", /If a verbatim user request is very long \(>200 chars\), truncate with "\.\.\."/],
    ["edge paraphrase", /\(Paraphrased: <short summary>\)/],
  ]

  it("keeps every rule of the full writer contract in substance", () => {
    const missing = RULES.filter(([, pattern]) => !pattern.test(PROMPT)).map(([label]) => label)
    expect(missing).toEqual([])
  })

  it("fits the trimmed contract byte budget", () => {
    // +43 B (about 11 tokens per writer call) for the apply_patch rule on GPT-5+ models.
    expect(Buffer.byteLength(PROMPT, "utf8")).toBeLessThanOrEqual(8240)
  })

  it("Turn 1 reads the listed files only and calls the task list in the same parallel batch", () => {
    const start = PROMPT.indexOf("Turn 1")
    const end = PROMPT.indexOf("Turn 2a")
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    const turn1 = PROMPT.slice(start, end)
    expect(turn1).toMatch(/ONLY/)
    expect(turn1).toContain('operation="list"')
    expect(turn1).toMatch(/Never Read[^\n]*source/)
  })

  it("a checkpoint following the prompt's documented schema passes the validator", () => {
    const body = `Topic: checkpoint-writer prompt and validator aligned

### Execution context
User asked to align the checkpoint-writer prompt with the validator. Next: report the fix.
> "The checkpoint-writer prompt and its validator ask for different formats; verify first, then align them"

### Live resources
branch: checkpoint-fix

### Session metadata
session: ses_example
model: x
agent-mode: harness

### Discovered
- checkpoint-writer prompt and validator disagreed (upstream)
  Why: prompt documented §1-§11 while validator required Topic + ### subs
  How to apply: keep the prompt in lockstep with checkpoint-validator.ts

### Dead ends
- (none)
`
    const violations = [
      ...validateSnapshot(body, "checkpoint.md"),
      ...validateLearning(body, "checkpoint.md", new Set()),
    ]
    const errors = violations.filter((v) => v.severity === "error")
    expect(errors).toEqual([])
  })
})
