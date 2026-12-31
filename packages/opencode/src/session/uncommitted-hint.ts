import { Log } from "@opencode-ai/core/util"
import { safeGitArgs } from "@opencode-ai/core/git-safe"

const log = Log.create({ service: "session.uncommitted-hint" })

export const UNCOMMITTED_HINT_PROMPT = [
  "There are uncommitted git changes in this session workspace.",
  "Before committing:",
  "1. Review the status below. If any paths should not be tracked (build output, secrets, local caches, editor state, env files), update .gitignore first.",
  "2. Stage the intended files and commit them with a descriptive commit message.",
  "3. If you intentionally left changes uncommitted, briefly say why.",
  "Do not commit secrets or files that belong in .gitignore.",
].join("\n")

export const UNCOMMITTED_HINT_GIT_TIMEOUT_MS = 2000

export type UncommittedHintDecisionInput = {
  enabled: boolean
  outcome: string
  agentID: string
  hasDirectory: boolean
  isGitRepo: boolean
  dirty: boolean
  turnSource?: string
}

export type UncommittedHintDecision =
  | { action: "inject"; reason: "dirty" }
  | { action: "skip"; reason: string }

// FORK_DELTA: MiMo v0.1.16 session/prompt/uncommitted-hint.ts:109-121
export function decideUncommittedHint(input: UncommittedHintDecisionInput): UncommittedHintDecision {
  if (!input.enabled) return { action: "skip", reason: "disabled" }
  if (input.outcome !== "completed") return { action: "skip", reason: "bad_outcome" }
  if (input.agentID !== "main") return { action: "skip", reason: "not_main" }
  if (input.turnSource !== "user") return { action: "skip", reason: "non_user_source" }
  if (!input.hasDirectory) return { action: "skip", reason: "no_directory" }
  if (!input.isGitRepo) return { action: "skip", reason: "not_repo" }
  if (!input.dirty) return { action: "skip", reason: "clean" }
  return { action: "inject", reason: "dirty" }
}

export function normalizePorcelain(statusOut: string | null | undefined): string {
  return (statusOut ?? "").replace(/\r\n/g, "\n").replace(/\s+$/, "")
}

export function isWorkingTreeDirty(statusOut: string | null | undefined): boolean {
  if (!statusOut || typeof statusOut !== "string") return false
  return statusOut.split(/\r?\n/).some((line) => line.trim().length > 0)
}

export type UncommittedGitProbe = { isRepo: boolean; status: string }

type GitProbeChild = {
  exited: Promise<number>
  stdout: ReadableStream<Uint8Array>
  kill: () => void
}

type GitProbeSpawn = (
  cmd: string[],
  opts: { cwd: string; stdout: "pipe"; stderr: "ignore" },
) => GitProbeChild

let missingGitLogged = false

const skipProbe = (): UncommittedGitProbe => ({ isRepo: false, status: "" })

const isMissingExecutable = (error: unknown): boolean =>
  (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT") ||
  (error instanceof Error && /executable not found/i.test(error.message))

// REV1 I5: the git probe is an optional turn decoration. A missing git, a
// spawn error, or a hung git must skip the hint, never reject the turn or leak
// a child. The timeout kills every child and always clears its timer.
export async function probeUncommittedGitStatus(input: {
  cwd: string
  timeoutMs?: number
  spawn?: GitProbeSpawn
}): Promise<UncommittedGitProbe> {
  const spawn = input.spawn ?? ((cmd, opts) => Bun.spawn(cmd, opts) as unknown as GitProbeChild)
  const children: GitProbeChild[] = []
  let timer: ReturnType<typeof setTimeout> | undefined

  const run = async (): Promise<UncommittedGitProbe> => {
    const opts = { cwd: input.cwd, stdout: "pipe" as const, stderr: "ignore" as const }
    // Hordecode R6: safe git config (no repo fsmonitor/hooks); departs from opencode session/uncommitted-hint.ts.
    const repo = spawn(["git", ...safeGitArgs(["rev-parse", "--is-inside-work-tree"])], opts)
    children.push(repo)
    if ((await repo.exited) !== 0) return skipProbe()
    const status = spawn(["git", ...safeGitArgs(["status", "--porcelain"])], opts)
    children.push(status)
    const text = await new Response(status.stdout).text()
    return { isRepo: true, status: (await status.exited) === 0 ? text : "" }
  }

  try {
    const attempt = run().catch((error) => {
      if (isMissingExecutable(error) && !missingGitLogged) {
        missingGitLogged = true
        log.warn("git executable not found; uncommitted hint disabled")
      }
      return skipProbe()
    })
    const timeout = new Promise<UncommittedGitProbe>((resolve) => {
      timer = setTimeout(() => resolve(skipProbe()), input.timeoutMs ?? UNCOMMITTED_HINT_GIT_TIMEOUT_MS)
    })
    return await Promise.race([attempt, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    for (const child of children) {
      try {
        child.kill()
      } catch {
        // The child already exited; nothing to reap.
      }
    }
  }
}

// FORK_DELTA: MiMo v0.1.16 session/prompt/uncommitted-hint.ts:348-352
export function buildHintText(statusOut: string): string {
  const status = normalizePorcelain(statusOut)
  if (!status) return UNCOMMITTED_HINT_PROMPT
  return `${UNCOMMITTED_HINT_PROMPT}\n\nCurrent git status --porcelain:\n${status}`
}

export * as UncommittedHint from "./uncommitted-hint"
