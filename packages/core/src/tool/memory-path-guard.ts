import * as os from "os"
import * as path from "path"
import type { ProjectID } from "@opencode-ai/project/schema"
import type { SessionID } from "../session/schema"
import { projectMemoryKey } from "../session/checkpoint-paths"
import { FSUtil } from "../fs-util"
import { PathCase } from "../util/path-case"
import { Global } from "../global"
import type { EffectFlock } from "../util/effect-flock"
import type { DreamMemoryScope } from "../session/dream-scope"

const VALID_SCOPES = ["global", "projects", "sessions"] as const

// CW1: contract from MiMo packages/cli/src/session/checkpoint.ts:447
// (read/write/edit/glob/grep/task). MiMo limits by instruction only; refusing
// non-contract tools at execution is the departure.
// apply_patch is in the contract as in MiMo 0.1.12
// packages/opencode/src/agent/prompt/checkpoint-writer.txt:154 ("Use Edit/Write on
// Claude models, apply_patch on GPT-5+ models"). GPT-5+ models get apply_patch
// instead of edit/write (opencode/src/tool/registry.ts usePatch), so without it the
// writer had no file tool on those models.
/** Tools the checkpoint-writer agent may execute. A fork:false writer request
 *  advertises exactly this set (ForkContext.toolSchema); this set is also
 *  enforced at execution for any call that still arrives. */
export const CHECKPOINT_WRITER_TOOLS: ReadonlySet<string> = new Set([
  "read",
  "write",
  "edit",
  "apply_patch",
  "glob",
  "grep",
  "task",
])

/** Agents that may write memory or the project's `.hordecode/` directory. The
 *  checkpoint writer has a stricter memory-only policy below. */
const WRITE_SANDBOXED_AGENTS: ReadonlySet<string> = new Set(["dream", "distill"])

/**
 * Refusal message when the checkpoint-writer calls a tool outside its contract.
 * Returns undefined for every other agent, and for contract tools. Execution-time
 * guard for calls that bypass the advertised schema (fork:true mirrors the parent).
 */
export function checkpointWriterToolRefusal(agentName: string, toolName: string): string | undefined {
  if (agentName !== "checkpoint-writer") return undefined
  if (CHECKPOINT_WRITER_TOOLS.has(toolName)) return undefined
  return (
    `The checkpoint-writer agent may only use read, write, edit, apply_patch, glob, grep, task.\n` +
    `Refused: the "${toolName}" tool is outside that contract.\n` +
    `Use write or edit (apply_patch on GPT-5+ models) for <MEMORY_PATH> and <CHECKPOINT_PATH>; use task for task state.`
  )
}

/**
 * Hard write-boundary for sandboxed system agents. checkpoint-writer is
 * memory-only; dream/distill may also write under `<worktree>/.hordecode/`.
 * Pure -- does not touch the filesystem.
 *
 * This is enforced in the single write gate (assertWriteAllowed), so it cannot
 * be bypassed by a widened `write`/`edit` permission or a new write tool: those
 * tools all funnel through the gate. `bash` is NOT covered here (a separate,
 * prompt-level discipline), matching the "trust the model, permission layer is
 * a backstop" stance -- this closes the biggest tool-mediated gap: arbitrary
 * source-file writes via write/edit/apply_patch/notebook_edit.
 */
export function assertAgentWriteSandbox(input: {
  target: string
  agentName: string
  memoryRoot: string
  worktree: string
  /** Exact instance directory. Required to resolve `.hordecode` when a non-git
   *  project reports the filesystem root as its worktree. */
  directory?: string
  /** True when the writing session descends from a checkpoint-writer session. */
  writerDescendant?: boolean
}): void {
  // Resolve here rather than trusting the caller: write.ts/edit.ts pass an
  // absolute file_path THROUGH unnormalized, so a target like
  // `<worktree>/.hordecode/../src/x.ts` would string-prefix-match `.hordecode`
  // yet land in src/. path.resolve folds `..` before comparison, closing that
  // escape. (apply_patch already resolves; this makes the guard robust for all
  // callers.) The roots are resolved too so the comparison is apples-to-apples.
  const target = path.resolve(input.target)
  const memoryRoot = path.resolve(input.memoryRoot)
  // CW1: MiMo memory-path-guard.ts:37 keys the sandbox on the agent name only;
  // extending it to writer-descendant sessions is the departure.
  if (input.agentName === "checkpoint-writer" || input.writerDescendant) {
    if (pathContains(memoryRoot, target)) return
    throw new Error(
      `Agent '${input.agentName}' may only write under the memory tree.\n` +
        `  memory: ${memoryRoot}\n` +
        `You attempted: ${input.target}.`,
    )
  }

  if (!WRITE_SANDBOXED_AGENTS.has(input.agentName)) return

  // DS1: non-git projects report worktree "/". Resolving `.hordecode` against
  // the filesystem root writes outside the project. Use the instance directory
  // when the worktree is only a root; without one, deny rather than write to
  // the filesystem-wide `/.hordecode`.
  if (input.worktree === path.parse(input.worktree).root && !input.directory) {
    throw new Error(
      `Agent '${input.agentName}' cannot resolve a project directory for .hordecode writes.\n` +
        `  worktree: ${input.worktree}\n` +
        `You attempted: ${input.target}.`,
    )
  }
  const configRoot =
    input.worktree === path.parse(input.worktree).root ? input.directory! : input.worktree
  const dotDir = path.resolve(configRoot, ".hordecode")
  if (pathContains(memoryRoot, target) || pathContains(dotDir, target)) return

  throw new Error(
    `Agent '${input.agentName}' may only write under the memory tree or ${dotDir}.\n` +
      `  memory: ${memoryRoot}\n` +
      `  config: ${dotDir}\n` +
      `You attempted: ${input.target}.`,
  )
}

/** True when `child` is `root` itself or nested under it. Normalizes a trailing
 *  separator so `/a/memory` does not match `/a/memory-other`. */
// Hordecode-own: case folds on Windows and macOS (util/path-case.ts), as the external_directory check does.
function pathContains(root: string, child: string): boolean {
  return PathCase.within(root, child)
}

const TASK_ID_RE = /^T\d+(\.\d+)*$/

/**
 * Returns true when the relative path under <root>/memory/ is one of the
 * precise paths the checkpoint-writer subagent is permitted to write:
 *   projects/<pid>/memory.md          (or memory-<topic>.md spillover)
 *   sessions/<sid>/checkpoint.md      (or checkpoint-<topic>.md spillover)
 *   sessions/<sid>/notes.md
 *   sessions/<sid>/tasks/<task_id>/*.md
 *
 * Rejects anything else. Catches writer drift like
 * `<pid>/pinned.md` (v4 name) at write time.
 */
function isCheckpointWriterAllowed(parts: string[]): boolean {
  if (parts.length < 3) return false

  if (parts[0] === "projects") {
    if (parts.length !== 3) return false
    const file = parts[2]
    if (!file.endsWith(".md")) return false
    const lower = file.toLowerCase()
    return lower === "memory.md" || lower.startsWith("memory-")
  }

  if (parts[0] === "sessions") {
    const rest = parts.slice(2)
    if (rest.length === 1) {
      const file = rest[0]
      if (!file.endsWith(".md")) return false
      return file === "checkpoint.md" || file === "notes.md" || file.startsWith("checkpoint-")
    }
    if (rest.length === 3 && rest[0] === "tasks") {
      return TASK_ID_RE.test(PathCase.insensitive() ? rest[1].toUpperCase() : rest[1]) && rest[2].endsWith(".md")
    }
    return false
  }

  return false
}

/**
 * Format the multi-line "where to write memory" hint shown to main agent
 * when it attempts a path with no scope dir or an invalid scope. Both throws
 * use byte-identical bodies -- the corrective action is the same.
 */
function formatMainAgentHelp(memoryFile: string, notesFile: string, target: string): string {
  return (
    `Memory writes go under <memoryRoot>/<scope>/<scope_id>/<key>.md (scope: global | projects | sessions). You attempted: ${target}.\n` +
    `\n` +
    `Canonical main-agent paths (copy verbatim):\n` +
    `  ${memoryFile}\n` +
    `    Edit ## Rules / ## Architecture decisions / ## Discovered durable knowledge.\n` +
    `  ${notesFile}\n` +
    `    Append \`## [turn N · ISO-Z]\` entries for free-form scratch.\n` +
    `\n` +
    `Other free-form <key>.md under a valid scope dir are also allowed.\n` +
    `checkpoint.md, task progress, and memory-/checkpoint-<topic>.md spillovers are checkpoint-writer's domain.`
  )
}

/**
 * Returns true when the path is reserved-by-pattern for the checkpoint-writer
 * subagent -- main agent must not write it directly.
 *
 * In v5 only the writer-managed task directory remains reserved-by-pattern.
 * Main agent CAN write <pid>/MEMORY.md and <sid>/checkpoint.md (system prompt
 * teaches it the rules).
 */
function isReservedForCheckpointWriter(parts: string[]): boolean {
  if (parts[0] !== "sessions" || parts.length < 4) return false
  // Anything under <sid>/tasks/ is writer-managed (use task tool revise action).
  if (parts[2] === "tasks") return true
  return false
}

/**
 * Throws if the target write would violate memory-scope or reserved-path
 * rules. Pure function -- does not touch the filesystem.
 *
 * Two policies:
 *   - For checkpoint-writer subagent: must be in the precise allowlist above
 *     (<pid>/MEMORY.md, <sid>/checkpoint.md, <sid>/tasks/<id>/*.md, plus
 *     memory-/checkpoint- spillover variants).
 *   - For all other agents: cannot write <sid>/tasks/* -- that's
 *     checkpoint-writer-only.
 *
 * Both policies sit behind the memory write switch: when the caller passes
 * `writeEnabled: false`, every write inside the memory tree is refused
 * regardless of agent or path. Purity is preserved by taking the flag as a
 * parameter -- this module never reads config itself.
 *
 * Non-memory paths and free keys under valid scopes pass through unmodified.
 */
export function assertMemoryWriteAllowed(input: {
  target: string
  agentName: string
  memoryRoot: string
  projectID: ProjectID
  /** Exact working directory; resolves the non-git project memory key. */
  directory?: string
  sessionID: SessionID
  taskId?: string
  /** Whether memory writing is enabled. Omitted -> enabled (the default). */
  writeEnabled?: boolean
}): void {
  const { target, agentName, memoryRoot, projectID, sessionID } = input
  // The hint and allowlist must name the same key the
  // checkpoint writer uses. MiMo 0.1.16 packages/cli/src/session/checkpoint-paths.ts:29-30
  // keys by project id only; the directory-derived non-git key is the departure.
  // Core external-directory.ts:110-116 previously passed only the raw project id.
  const projectKey = input.directory ? projectMemoryKey({ projectID, directory: input.directory }) : projectID
  const memoryFile = path.join(memoryRoot, "projects", projectKey, "MEMORY.md")
  const notesFile = path.join(memoryRoot, "sessions", sessionID, "notes.md")
  const checkpointFile = path.join(memoryRoot, "sessions", sessionID, "checkpoint.md")
  const taskMemDir = path.join(memoryRoot, "sessions", sessionID, "tasks")
  if (!pathContains(memoryRoot, target)) return

  // Memory write switch. Deliberately worded so the refusal cannot be mistaken
  // for a path/permission problem -- a model that reads "not allowed here" tends to
  // retry a different memory path, which would just loop. Says WRITING is off, not
  // that memory is off: existing memory is still readable. But it must not promise
  // AUTOMATIC availability -- while writing is off, checkpoint rebuild short-circuits
  // to compaction, and the memory dumps only a rebuild produces never appear. So the
  // reader is told to go get it, not that it will arrive. English only, like every
  // other message this module throws: it has no locale to consult, and the consuming
  // client that surfaces it carries its own translations.
  if (input.writeEnabled === false) {
    throw new Error(
      `Memory WRITING is disabled: config \`memory.disable_write\` is true, so no new memory may be written.\n` +
        `Refused: ${target}.\n` +
        `Do NOT retry with another memory path — every path under ${memoryRoot} is refused while writing is off.\n` +
        `Existing memory is still READABLE: the \`memory\` search tool works and you can read files under ${memoryRoot} directly.\n` +
        `It is NOT loaded for you automatically while writing is off — checkpoint rebuild falls back to compaction, so search or read it explicitly when you need it.\n` +
        `To re-enable, set \`memory.disable_write: false\` in config.`,
    )
  }

  const rel = PathCase.below(memoryRoot, target) ?? path.relative(memoryRoot, target)
  // Segment names compare case-folded where the filesystem folds case; ids keep their spelling.
  const parts = rel.split(path.sep).map((part) => PathCase.fold(part))

  if (parts.length < 2) {
    throw new Error(formatMainAgentHelp(memoryFile, notesFile, target))
  }
  const scope = parts[0]
  if (!VALID_SCOPES.includes(scope as (typeof VALID_SCOPES)[number])) {
    throw new Error(formatMainAgentHelp(memoryFile, notesFile, target))
  }

  if (agentName === "checkpoint-writer") {
    if (!isCheckpointWriterAllowed(parts)) {
      throw new Error(
        `Path '${rel}' is not in the checkpoint-writer allowlist.\n` +
          `Writer may only write to:\n` +
          `  ${memoryFile}                           — project memory (or memory-<topic>.md spillover)\n` +
          `  ${checkpointFile}                       — session checkpoint (or checkpoint-<topic>.md spillover)\n` +
          `  ${taskMemDir}/<task_id>/*.md            -- per-task narratives (any .md filename)\n` +
          `You attempted: ${target}.`,
      )
    }
    return
  }

  if (isReservedForCheckpointWriter(parts)) {
    // Spec 2 follow-up: subagent bound to a specific TID may write anywhere
    // under ITS OWN tasks/<TID>/ subtree. Cross-task writes still rejected.
    // parts shape under tasks: ["sessions", sid, "tasks", "<TID>", "<file>.md", ...]
    // NOTE: `parts.length >= 5` is deliberately looser than the checkpoint-writer
    // path (which requires exactly tasks/<TID>/<file>.md). A subagent may nest
    // its own workspace (tasks/<TID>/sub/foo.md); the `parts[3] === input.taskId`
    // guard still confines it to its own task, so the extra depth is safe.
    if (
      input.taskId &&
      parts[2] === "tasks" &&
      parts[3] === PathCase.fold(input.taskId) &&
      parts.length >= 5 &&
      parts[parts.length - 1].endsWith(".md")
    ) {
      return
    }
    throw new Error(
      `Path '${rel}' is reserved for the checkpoint-writer subagent.\n` +
        `Main agent writes to:\n` +
        `  ${memoryFile}\n` +
        `  ${notesFile}\n` +
        `Subagent bound to task <TID> may write to tasks/<TID>/*.md (pass task_id when spawning).\n` +
        `You attempted: ${target}.`,
    )
  }
}

/**
 * Read/write scope for a dream or distill run, enforced at the tool layer.
 *
 * The prompt already carries the scope, but read/glob/grep/write/edit must not
 * be able to leave it: another directory's project memory or session checkpoint
 * is refused here. Reads outside the memory tree are unaffected, as are
 * `<worktree>/.hordecode/` writes (assertAgentWriteSandbox owns those).
 *
 * Symlinks are canonicalized before comparison, so a symlinked spelling of the
 * run's own project memory is admitted. A writer target may not exist yet, so
 * an unresolved path is canonicalized through its parent directory.
 */
export function assertDreamMemoryPath(input: {
  target: string
  agentName: string
  mode: "read" | "write"
  memoryRoot: string
  scope: DreamMemoryScope
}): void {
  if (input.agentName !== "dream" && input.agentName !== "distill") return

  const memoryRoot = canonical(input.memoryRoot)
  const target = canonical(input.target)
  if (!pathContains(memoryRoot, target)) return

  if (dreamMemoryPathAllowed({ target: input.target, mode: input.mode, scope: input.scope })) return

  throw new Error(
    dreamMemoryScopeRefusal({
      agentName: input.agentName,
      mode: input.mode,
      scope: input.scope,
      attempted: input.target,
    }),
  )
}

/**
 * The same scope rule as a predicate, so the memory tools can filter their own
 * results with the rule the path guard enforces for read/glob/grep.
 */
export function dreamMemoryPathAllowed(input: {
  target: string
  mode: "read" | "write"
  scope: DreamMemoryScope
}): boolean {
  const target = canonical(input.target)
  const projectDir = canonical(input.scope.projectDir)
  const globalFile = canonical(input.scope.globalFile)
  const scopedFiles = [...input.scope.checkpointFiles, ...input.scope.notesFiles].map(canonical)
  return (
    pathContains(projectDir, target) ||
    (input.mode === "read" && (PathCase.equal(target, globalFile) || scopedFiles.some((file) => PathCase.equal(file, target))))
  )
}

/**
 * One refusal message for the scope, shared by the path guard and the memory
 * tools.
 */
export function dreamMemoryScopeRefusal(input: {
  agentName: string
  mode: "read" | "write"
  scope: DreamMemoryScope
  attempted: string
}): string {
  const projectDir = canonical(input.scope.projectDir)
  const globalFile = canonical(input.scope.globalFile)
  const scopedFiles = [...input.scope.checkpointFiles, ...input.scope.notesFiles].map(canonical)
  if (input.mode === "write") {
    return (
      `The ${input.agentName} agent may only write its project memory during this run.\n` +
      `  project memory: ${projectDir}\n` +
      `You attempted: ${input.attempted}.\n` +
      `Other projects and session checkpoints are outside the dream/distill scope.`
    )
  }
  return (
    `The ${input.agentName} agent may only read the memory files in this run's scope.\n` +
    `  project memory: ${projectDir}\n` +
    `  global memory: ${globalFile}\n` +
    `  scoped session files: ${scopedFiles.join(", ") || "(none)"}\n` +
    `You attempted: ${input.attempted}.\n` +
    `Other directories' project memory and sessions are outside this dream/distill run.`
  )
}

function canonical(p: string): string {
  const resolved = FSUtil.resolve(p)
  if (resolved !== path.resolve(p)) return resolved
  const parent = FSUtil.resolve(path.dirname(p))
  return path.join(parent, path.basename(p))
}

export const MEMORY_LOCK_TIMEOUT_MS = 10_000

export function isMemoryPath(target: string, root = Global.Path.memory): boolean {
  return pathContains(canonical(root), canonical(target))
}

export function memoryLockKey(target: string): string {
  // Two spellings of one file on a case-insensitive filesystem share one lock.
  return PathCase.fold(canonical(target))
}

export function memoryLockMessage(tool: string, target: string, error: EffectFlock.LockError): string {
  if (error._tag === "LockTimeoutError") {
    return `${tool}: timed out after ${MEMORY_LOCK_TIMEOUT_MS / 1000}s waiting for the memory file lock on ${target}; another writer is active. Retry.`
  }
  return `${tool}: memory file lock on ${target} is compromised (${error.detail}); retry.`
}

// Hordecode-own; extends the file-tool memory lock to shell.
/** Key of the root lock: shell commands that touch memory hold it exclusive, file
 *  tools and the memory service hold it shared (then their per-file key). */
export function memoryRootLockKey(root = Global.Path.memory): string {
  return memoryLockKey(root)
}

// Hordecode-own; extends the file-tool memory lock to shell.
/**
 * True when a shell command may touch memory: its text names the memory root in
 * any spelling (absolute, `~`, `$HOME`, `${HOME}`, or the trailing two path
 * components such as `hordecode/memory` that env-built paths still spell out),
 * or its working directory is inside the root. One substring pass; false for
 * ordinary commands. Over-matching only costs a lock, never correctness.
 */
export function commandTouchesMemory(
  command: string,
  cwd: string | undefined,
  root = Global.Path.memory,
  home = os.homedir(),
): boolean {
  const abs = PathCase.fold(path.resolve(root))
  if (cwd && pathContains(abs, path.resolve(cwd))) return true
  command = PathCase.fold(command)
  home = PathCase.fold(home)
  if (command.includes(abs)) return true
  const tail = path.basename(path.dirname(abs)) + "/" + path.basename(abs)
  if (command.includes(tail)) return true
  if (home && pathContains(path.resolve(home), abs)) {
    const rel = abs.slice(path.resolve(home).length)
    if (command.includes("~" + rel) || command.includes("$HOME" + rel) || command.includes("${HOME}" + rel)) return true
  }
  return false
}
