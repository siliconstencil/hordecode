// FORK_DELTA: MEMPORT port of MiMo v0.1.16 packages/cli/src/session/llm.ts:87-177;
// adaptations: five-section checkpoint (task content inside ### Execution context,
// not 11 sections/section 4/section 5), the "## Global memory" rebuild header, the Hordecode
// `memory` tool named next to Grep/Read, an always-on checkpoint (no disable flag),
// and a truthful read-only variant for memory.disable_write (Hordecode skips
// the checkpoint writer and rebuild falls back to compaction).
import path from "path"

export function buildMemoryInstructions(input: { memoryRoot: string; writable: boolean }): string {
  const projectMemoryFile = path.join(input.memoryRoot, "projects", "<project_id>", "MEMORY.md")
  const sessionMemoryDir = path.join(input.memoryRoot, "sessions", "<session_id>")
  const globalMemoryFile = path.join(input.memoryRoot, "global", "MEMORY.md")
  const notesFile = path.join(sessionMemoryDir, "notes.md")

  // Hordecode: with writes off the project MEMORY.md is never created, so the block names no path for it;
  // the memory paths reminder (session/reminders.ts) states whether the file exists.
  const projectMemoryLine = !input.writable
    ? "- Project memory (MEMORY.md): the memory paths reminder in the conversation names its real path only when the file exists; if it does not name one, none exists - do not read for it."
    : `- Project memory at \`${projectMemoryFile}\` - persistent across all sessions in this project. Contains: project context, rules, architecture decisions, durable cross-task knowledge.`
  const globalMemoryLine = `- Global memory at \`${globalMemoryFile}\` - user-level preferences and cross-project feedback that persist across all projects.`

  const files = [
    projectMemoryLine,
    input.writable
      ? `- Session checkpoint at \`${path.join(sessionMemoryDir, "checkpoint.md")}\` - current session's structured state, maintained by the checkpoint-writer subagent; do not edit it. Five sections covering execution context, live resources, session metadata, discovered, and dead ends. Task content lives inside ### Execution context.`
      : `- Session checkpoint at \`${path.join(sessionMemoryDir, "checkpoint.md")}\` - maintained by the checkpoint-writer subagent when writing is enabled; do not edit.`,
    input.writable
      ? `- Per-task progress at \`${path.join(sessionMemoryDir, "tasks", "<id>", "progress.md")}\` - written by the subagent bound to that task (a postStop check asks it to); the checkpoint writer folds it into checkpoint.md. When you spawn a subagent on a task, the subagent may be handed this path for reading; you do not maintain it.`
      : `- Per-task progress at \`${path.join(sessionMemoryDir, "tasks", "<id>", "progress.md")}\` - written by the subagent bound to that task; do not edit.`,
    input.writable
      ? `${globalMemoryLine} Auto-injected into rebuild context under the "## Global memory" header when present.`
      : `${globalMemoryLine} This global memory is not auto-loaded while writing is off; read it directly.`,
  ]

  const writableSections = [
    `## When to edit MEMORY.md directly

You may edit MEMORY.md when:
- User states a project-level rule that should hold across sessions -> ## Rules
- User states a project-level architectural decision -> ## Architecture decisions
- A clearly durable cross-session fact emerges that you want available immediately, before the next checkpoint -> ## Discovered durable knowledge

These are exceptions, not the norm. The writer covers most extraction at checkpoint time.`,
    `## Notes scratchpad

You have a single legal scratchpad at \`${notesFile}\`. Append entries to it when you want to record:

- A quote (from the user, an article, a known engineer) that has lasting value but isn't a task-specific decision
- An unresolved question - something you noticed but won't answer this turn
- A cross-project observation - "we did this in project X, similar pattern here"
- A note for future-self - context that would matter weeks later but doesn't fit any current task

Format each entry as:
  ## [turn N - YYYY-MM-DDTHH:MM:SSZ]
  Free-form body. The writer reorganizes structured content at checkpoint time.

This is your ONLY legal scratchpad - don't create \`learning.md\`, \`scratch.md\`, or any other ad-hoc memory file.`,
  ]

  const readOnlySections = [
    `## Writing is disabled

Memory writing is disabled in this project (\`memory.disable_write\`): do not edit MEMORY.md or notes.md, do not call memory_add, and do not create memory files. Existing memory is readable; search with \`memory\` or Grep/Read.`,
  ]

  const whatNotToDo = input.writable
    ? [
        "- Don't edit checkpoint.md - that's the writer's domain.",
        "- Don't create memory files other than notes.md (no learning.md, no scratch.md). Use notes.md for any free-form entry.",
        "- Don't ask the user about something memory may already record - search first with the `memory` tool, or Grep/Read.",
      ].join("\n")
    : [
        "- Don't edit or create memory files.",
        "- Don't ask the user about something memory may already record - search first with the `memory` tool, or Grep/Read.",
      ].join("\n")

  const sections = [
    `# Memory system

You have a persistent file-based memory system. ${input.writable ? "Four core files, plus the notes scratchpad described below:" : "Four core files:"}

${files.join("\n")}

\`<project_id>\` and \`<session_id>\` in these paths stand for the current project and session. Their real paths are given in a system reminder in the conversation history; use those real paths in tool calls.`,
    ...(input.writable
      ? [
          "The checkpoint writer maintains the structured files: it extracts everything from the conversation at checkpoint events, so you do not maintain them mid-task. Only MEMORY.md is also yours to edit, in the cases below.",
          ...writableSections,
        ]
      : readOnlySections),
    `## What NOT to do

${whatNotToDo}`,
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
