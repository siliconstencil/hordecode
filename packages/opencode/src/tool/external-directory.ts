import { PathCase } from "@opencode-ai/core/util/path-case"
import path from "path"
import { Effect, Option } from "effect"
import { InstanceState } from "@/effect/instance-state"
import type * as Tool from "./tool"
import { containsPath, containsReal, containsRealPath, realpathBestEffort } from "../project/instance-context"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Global } from "@opencode-ai/core/global"
import { HarnessEnv } from "@opencode-ai/core/session/harness-env"
import { ProtectedPath } from "@/permission/protected-path"
// F7: the single write gate is where the installed-skill lock runs.
import { InstalledSkill } from "@/permission/installed-skill"
import { Config } from "@/config/config"
import { isMemoryWriteEnabled } from "@/memory/write-gate"
import { isPeerOrigin } from "@/peer/origin"
import { PeerSecrets } from "@/peer/secrets"
import { isAuthorityPath } from "@/peer/authority"
import {
  assertAgentWriteSandbox,
  assertDreamMemoryPath,
  assertMemoryWriteAllowed,
} from "@opencode-ai/core/tool/memory-path-guard"
import { memoryScopeFor } from "@opencode-ai/core/session/dream-scope"
import { Database, eq } from "@opencode-ai/core/storage"
import { SessionTable } from "@opencode-ai/core/session/sql"
import type { SessionID } from "../session/schema"

type Kind = "file" | "directory"

type Options = {
  bypass?: boolean
  kind?: Kind
}

// CW1: MiMo external-directory.ts:145 passes only taskId; walking the parent
// chain so writer-spawned children inherit the memory-only sandbox is the departure.
/**
 * True when this session, or a bounded parent chain above it, belongs to the
 * checkpoint writer. A child the writer spawns inherits the writer's
 * memory-only write boundary even though its own agent name is `general`.
 */
function isWriterDescendant(sessionID: SessionID): boolean {
  try {
    let id: SessionID | undefined = sessionID
    for (let depth = 0; depth < 8 && id; depth++) {
      const row = Database.use((db) =>
        db
          .select({ agent: SessionTable.agent, parent: SessionTable.parent_id })
          .from(SessionTable)
          .where(eq(SessionTable.id, id!))
          .get(),
      )
      if (!row) return false
      if (row.agent === "checkpoint-writer") return true
      id = row.parent ?? undefined
    }
  } catch {
    return false
  }
  return false
}

export const assertExternalDirectoryEffect = Effect.fn("Tool.assertExternalDirectory")(function* (
  ctx: Tool.Context,
  target?: string,
  options?: Options,
) {
  if (!target) return false

  // Credential files are denied before every exemption below, bypass included.
  yield* ProtectedPath.assert(ctx, [target])
  // Hordecode-own: a turn answering another session never touches credential, key or env files.
  if (PeerSecrets.isSecretPath(target) && isPeerOrigin(ctx.sessionID, ctx.messageID))
    yield* Effect.die(new Error(PeerSecrets.REFUSAL))

  if (options?.bypass) return false

  const ins = yield* InstanceState.context
  const full = process.platform === "win32" ? FSUtil.normalizePath(target) : target
  // Hordecode R7: real-path containment (symlinks resolved) for the project and every exemption below.
  if (containsRealPath(full, ins)) return false

  // Memory tree has its own finer authority (memory-path-guard), which the
  // write tools invoke right after this call. Defer to it: asking
  // external_directory here is redundant and, in headless run mode (no
  // permission replier), deadlocks on a never-resolved Deferred.
  if (containsReal(Global.Path.memory, full)) return false

  // Harness evidence of this session (and of the sessions created under it): with a custom harness.docs the
  // evidence directory is <state>/harness-evidence/<hash>, outside the worktree, and the skills read and write
  // it with the file tools on every gate. Granting it here, scoped to the resolved directory of the harness
  // session's own mapping, avoids an ask per access (and a deadlock without a permission replier in headless
  // runs). Nothing else under the state dir is exempted. Fork-only: upstream v1.19.5
  // packages/opencode/src/tool/external-directory.ts:26 (containsPath) and :36 (the ask) have no exemptions;
  // MiMo Code v0.1.11 packages/opencode/src/tool/external-directory.ts:34 has the memory-tree exemption only.
  const evidenceRoot = HarnessEnv.get(ctx.sessionID)?.HORDECODE_HARNESS_EVIDENCE
  if (evidenceRoot && containsReal(evidenceRoot, full)) return false

  // Orchestrator-created worktrees live under <data>/worktree/<projectID>/<name>.
  // A worktree child is app-managed and trusted to work there freely. But the
  // child's Instance boundary (directory/worktree) does not always contain the
  // worktree path — an isolated peer whose worktree boot failed, or a background
  // child inheriting the spawner's main-checkout context, sees the worktree as
  // external. Asking external_directory there is redundant and, with no
  // permission replier on a background child, deadlocks. Trust the app-managed
  // worktree base exactly as the memory tree above; genuinely external user
  // paths are unaffected and still prompt.
  if (containsReal(path.join(Global.Path.data, "worktree"), full)) return false

  const kind = options?.kind ?? "file"
  // Hordecode R7: a path that is lexically inside the project but resolves outside asks on its real
  // target (the in-project spelling would match nothing the user granted). A path already outside keeps
  // its own spelling, so rules written for an alias still match (upstream behavior).
  const real = containsPath(full, ins) ? realpathBestEffort(full) : full
  const dir = kind === "directory" ? real : path.dirname(real)
  const glob =
    process.platform === "win32"
      ? FSUtil.normalizePathPattern(path.join(dir, "*"))
      : path.join(dir, "*").replaceAll("\\", "/")

  yield* ctx.ask({
    permission: "external_directory",
    patterns: [glob],
    always: [glob],
    metadata: {
      filepath: full,
      parentDir: dir,
    },
  })
  return true
})

export async function assertExternalDirectory(ctx: Tool.Context, target?: string, options?: Options) {
  return Effect.runPromise(assertExternalDirectoryEffect(ctx, target, options))
}

// Fork: opencode 1.19.6 tool/external-directory.ts:15-48 has no dream read scope; MiMo 0.1.12 memory-path-guard is write-only.
const DREAM_AGENTS: ReadonlySet<string> = new Set(["dream", "distill"])

/**
 * Read-side twin of the dream/distill write scope. The prompt carries the
 * scope today; this makes read/glob/grep obey it. Only paths under the memory
 * tree are checked -- the run still reads its worktree.
 */
export const assertDreamReadScope = Effect.fn("Tool.assertDreamReadScope")(function* (
  ctx: Tool.Context,
  target?: string,
) {
  if (!target || !DREAM_AGENTS.has(ctx.agent)) return
  const full = FSUtil.resolve(target)
  if (!FSUtil.contains(Global.Path.memory, full) && !PathCase.within(Global.Path.memory, full)) return
  const ins = yield* InstanceState.context
  const scope = yield* memoryScopeFor({
    directory: ins.directory,
    projectID: ins.project.id,
    agentName: ctx.agent,
  })
  assertDreamMemoryPath({
    target: full,
    agentName: ctx.agent,
    mode: "read",
    memoryRoot: Global.Path.memory,
    scope,
  })
})

const assertDreamWriteScope = Effect.fn("Tool.assertDreamWriteScope")(function* (
  ctx: Tool.Context,
  target: string,
) {
  if (!DREAM_AGENTS.has(ctx.agent)) return
  const full = FSUtil.resolve(target)
  if (!FSUtil.contains(Global.Path.memory, full) && !PathCase.within(Global.Path.memory, full)) return
  const ins = yield* InstanceState.context
  const scope = yield* memoryScopeFor({
    directory: ins.directory,
    projectID: ins.project.id,
    agentName: ctx.agent,
  })
  assertDreamMemoryPath({
    target: full,
    agentName: ctx.agent,
    mode: "write",
    memoryRoot: Global.Path.memory,
    scope,
  })
})

/**
 * Resolved with `Effect.serviceOption` rather than `yield* Config.Service` on
 * purpose: serviceOption reads the service out of the ambient runtime when present
 * and returns None when it is not (unit tests, detached fibers). Fails OPEN — no
 * Config service means writing stays enabled. A config we cannot read must never
 * silently block memory writes.
 */
const memoryWriteEnabled = Effect.gen(function* () {
  const svc = yield* Effect.serviceOption(Config.Service)
  if (Option.isNone(svc)) return true
  return isMemoryWriteEnabled(yield* svc.value.get())
})

/**
 * The single write-permission gate for file-mutating tools (edit, write,
 * apply_patch). Runs the two checks every write must pass, in order:
 *   1. external_directory — asks before touching paths outside the worktree.
 *   2. memory-path-guard — finer authority over the memory tree: a task-bound
 *      subagent may write its own tasks/<taskId>/*.md, the checkpoint-writer its
 *      canonical paths, and everything else is rejected.
 *
 * Collapsing both into one call removes the per-tool duplication and makes
 * "call external_directory but forget the memory guard" unrepresentable — a
 * new write tool that calls this one gate cannot drift into leaving the memory
 * tree unguarded. Read-only tools keep calling assertExternalDirectoryEffect;
 * the memory guard is write-only.
 */
export const assertWriteAllowed = Effect.fn("Tool.assertWriteAllowed")(function* (
  ctx: Tool.Context,
  target?: string,
  options?: Options,
) {
  yield* assertExternalDirectoryEffect(ctx, target, options)
  if (!target) return

  // F7: installed harness and research skills are read-only: a run must not
  // rewrite the product's own instructions. The deny is hard, so no allow rule
  // can relax it; user-authored skill dirs are outside these roots and stay writable.
  yield* InstalledSkill.assert(ctx, [target])

  const ins = yield* InstanceState.context
  const full = process.platform === "win32" ? FSUtil.normalizePath(target) : target

  // Dream/distill writes are narrower than the general memory sandbox: only the
  // run's own project memory. Must run before the generic memory write allowlist.
  yield* assertDreamWriteScope(ctx, full)

  // A turn triggered by a peer message may not rewrite
  // the configuration or agent instructions it runs under. Hard deny, no ask:
  // the human can make the same change from their own turn.
  if (isAuthorityPath(full) && isPeerOrigin(ctx.sessionID, ctx.messageID)) {
    yield* Effect.die(
      new Error(
        "peer-origin turn cannot modify configuration or agent instruction files; ask the user to make this change",
      ),
    )
  }

  assertAgentWriteSandbox({
    target: full,
    agentName: ctx.agent,
    memoryRoot: Global.Path.memory,
    worktree: ins.worktree,
    directory: ins.directory,
    writerDescendant: isWriterDescendant(ctx.sessionID),
  })

  assertMemoryWriteAllowed({
    target: full,
    agentName: ctx.agent,
    memoryRoot: Global.Path.memory,
    projectID: ins.project.id,
    // Exact directory so the non-git memory hint names the directory key
    // (mirrors core external-directory.ts).
    directory: ins.directory,
    sessionID: ctx.sessionID,
    // Ported from MiMo tool/external-directory.ts:145 (taskId: ctx.taskId).
    taskId: ctx.taskId,
    writeEnabled: yield* memoryWriteEnabled,
  })
})

/**
 * Perform the per-write `edit` permission ask, EXCEPT for targets under the
 * memory tree. The memory tree's authority is memory-path-guard (invoked by
 * assertWriteAllowed, which every write tool calls first): it already allows
 * the checkpoint-writer / task-bound subagent their canonical paths and rejects
 * everything else. Asking `edit` there is redundant and — for a background fork
 * inheriting a parent's `edit:ask`/`deny` — would deny/skip the checkpoint write.
 * Outside the memory tree, ask exactly as the write tools did inline before.
 */
export const askEditUnlessMemory = Effect.fn("Tool.askEditUnlessMemory")(function* (
  ctx: Tool.Context,
  filepath: string,
  input: { patterns: string[]; diff: string; files?: unknown },
) {
  const full = process.platform === "win32" ? FSUtil.normalizePath(filepath) : filepath
  if (FSUtil.contains(Global.Path.memory, full)) return
  yield* ctx.ask({
    permission: "edit",
    patterns: input.patterns,
    always: ["*"],
    metadata: { filepath, diff: input.diff, ...(input.files !== undefined ? { files: input.files } : {}) },
  })
})
