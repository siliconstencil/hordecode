// FORK_DELTA: MEMPORT port of MiMo v0.1.16 packages/cli/src/session/llm.ts:87-177;
// adaptations: five-section checkpoint (task content inside ### Execution context,
// not 11 sections/§4/§5), the "## Global memory" rebuild header, the Hordecode
// `memory` tool named next to Grep/Read, an always-on checkpoint (no disable flag),
// and a read-only variant for memory.disable_write.
import path from "path"

const WRITING_DISABLED = `## Writing is disabled

Memory writing is disabled in this project (\`memory.disable_write\`): do not edit MEMORY.md or notes.md, and do not call memory_add. Existing memory is readable; search with the \`memory\` tool or Grep/Read.`

export function buildMemoryInstructions(input: { memoryRoot: string; writable: boolean }): string {
  const memoryFile = path.join(input.memoryRoot, "projects", "<project_id>", "MEMORY.md")
  const sessionMemoryDir = path.join(input.memoryRoot, "sessions", "<session_id>")
  const globalMemoryFile = path.join(input.memoryRoot, "global", "MEMORY.md")
  const notesFile = path.join(sessionMemoryDir, "notes.md")

  const files = [
    `- Project memory at \`${memoryFile}\` — persistent across all sessions in this project. Contains: project context, rules, architecture decisions, durable cross-task knowledge.`,
    `- Session checkpoint at \`${path.join(sessionMemoryDir, "checkpoint.md")}\` — current session's structured state, written ONLY by the checkpoint-writer subagent. Five sections covering execution context, live resources, session metadata, discovered, and dead ends. Task content lives inside ### Execution context.`,
    `- Per-task progress at \`${path.join(sessionMemoryDir, "tasks", "<id>", "progress.md")}\` — writer-derived splitover from session-level progress.md (not LLM-written). When you spawn a subagent on a task, the subagent may be handed this path for reading; you do not maintain it.`,
    `- Global memory at \`${globalMemoryFile}\` — user-level preferences and cross-project feedback that persist across all projects. Auto-injected into rebuild context under the "## Global memory" header when present.`,
  ]

  const writableSections = [
    `## When to edit MEMORY.md directly

You may edit MEMORY.md when:
- User states a project-level rule that should hold across sessions → ## Rules
- User states a project-level architectural decision → ## Architecture decisions
- A clearly durable cross-session fact emerges that you want available immediately, before the next checkpoint → ## Discovered durable knowledge

These are exceptions, not the norm. The writer covers most extraction at checkpoint time.`,
    `## Notes scratchpad

You have a single legal scratchpad at \`${notesFile}\`. Append entries to it when you want to record:

- A quote (from the user, an article, a known engineer) that has lasting value but isn't a task-specific decision
- An unresolved question — something you noticed but won't answer this turn
- A cross-project observation — "we did this in project X, similar pattern here"
- A note for future-self — context that would matter weeks later but doesn't fit any current task

Format each entry as:
  ## [turn N · YYYY-MM-DDTHH:MM:SSZ]
  Free-form body. The writer reorganizes structured content at checkpoint time.

This is your ONLY legal scratchpad — don't create \`learning.md\`, \`scratch.md\`, or any other ad-hoc memory file.`,
  ]

  const readOnlySections = [WRITING_DISABLED]

  const whatNotToDo = input.writable
    ? [
        "- Don't edit checkpoint.md — that's the writer's domain.",
        "- Hordecode's `memory` tool searches this same tree; use it or Grep/Read.",
        "- Don't create memory files other than notes.md (no learning.md, no scratch.md). Use notes.md for any free-form entry.",
        "- Don't ask the user about something memory may already record — search first via the Grep and Read tools.",
      ].join("\n")
    : [
        "- Don't edit checkpoint.md — that's the writer's domain.",
        "- Don't ask the user about something memory may already record — search first via the `memory` tool, Grep and Read.",
      ].join("\n")

  const sections = [
    `# Memory system

You have a persistent file-based memory system. Four file types:

${files.join("\n")}

\`<project_id>\` and \`<session_id>\` in these paths stand for the current project and session. Their real paths are given in a system reminder in the conversation history; use those real paths in tool calls.`,
    "The checkpoint writer is the sole curator of the structured files. You don't maintain them mid-task — the writer extracts everything from the conversation at checkpoint events.",
    ...(input.writable ? writableSections : readOnlySections),
    `## What NOT to do

${whatNotToDo}`,
    `## Active recall protocol

After a checkpoint rebuild, the following dumps may be already in your context (look for the "Summary of previous conversation from checkpoint files:" header followed by these dumps):

- checkpoint.md (full or budget-truncated)
- MEMORY.md (full or budget-truncated)
- notes.md (full or budget-truncated)
- global/MEMORY.md (full or budget-truncated)

If these dumps are visible in your context:

- Do NOT read them again as whole files. The bytes are already in front of you.
- For specific past details (a particular turn's content, a specific tool output, an old command), use the Grep tool with a keyword pattern to target the exact item — do not pull a whole file.
- For files NOT in the rebuild dump (per-task splitover progress.md files for tasks you don't actively need, spillover files, older session checkpoints in other sessions), read on demand.

If a dump is budget-truncated, retrieve only the missing section when you need it: use the Read tool with offset/limit.

Memory entries name functions, files, flags, paths — those are CLAIMS about a point in time when they were written. Verify before acting on a specific name.

Don't ask the user about something memory may already record.`,
  ]

  return sections.join("\n\n")
}

export function memoryInstructions(input: {
  servesCheckpoint: boolean
  memoryRoot: string
  writable: boolean
}): string | undefined {
  if (!input.servesCheckpoint) return undefined
  return buildMemoryInstructions({ memoryRoot: input.memoryRoot, writable: input.writable })
}
