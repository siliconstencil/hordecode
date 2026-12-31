import { Effect } from "effect"
import { InstanceState } from "@/effect/instance-state"
import { Session } from "@/session/session"
import { projectMemoryKey } from "@opencode-ai/core/session/checkpoint-paths"
import { memoryScopeFor, type DreamMemoryScope } from "@opencode-ai/core/session/dream-scope"
import { dreamMemoryScopeRefusal } from "@opencode-ai/core/tool/memory-path-guard"
import { WRITE_SCOPES } from "@opencode-ai/memory/paths"

// cc is read-only: reconcile indexes the CC store, but a write through this tool
// lands under the memory root and is not parsed as a CC file. Reject it at the tool.
// The list lives in packages/memory/src/paths.ts so the service and the tools share it.
export { WRITE_SCOPES }
export type WriteScope = (typeof WRITE_SCOPES)[number]

// Same project key the checkpoint writer uses (core/src/session/checkpoint.ts:895),
// so an agent-written row and the injected project memory never split. The
// session row is the source: a child spawned with its own directory, or a row
// from another cwd, can differ from the live instance directory.
export const currentProjectScope = Effect.fn("Memory.currentProjectScope")(function* (
  sessionID: Session.Info["id"],
  sessions: Session.Interface,
) {
  const info = yield* sessions.get(sessionID).pipe(Effect.orElseSucceed(() => undefined))
  if (info)
    return {
      projectID: info.projectID,
      directory: info.directory,
      key: projectMemoryKey({ projectID: info.projectID, directory: info.directory }),
    }
  const ctx = yield* InstanceState.context
  return {
    projectID: ctx.project.id,
    directory: ctx.directory,
    key: projectMemoryKey({ projectID: ctx.project.id, directory: ctx.directory }),
  }
})

export const currentProjectKey = Effect.fn("Memory.currentProjectKey")(function* (
  sessionID: Session.Info["id"],
  sessions: Session.Interface,
) {
  return (yield* currentProjectScope(sessionID, sessions)).key
})

// The caller's session and its ancestors, nearest first. The root is the last
// element. memory_add, memory_forget and memory_session share this walk.
export const sessionChain = Effect.fn("Memory.sessionChain")(function* (
  sessionID: Session.Info["id"],
  sessions: Session.Interface,
) {
  const ids = new Set<string>([sessionID])
  let cursor = sessionID
  for (let i = 0; i < 32; i++) {
    const info = yield* sessions.get(cursor).pipe(Effect.catch(() => Effect.succeed(undefined)))
    if (!info?.parentID || ids.has(info.parentID)) break
    ids.add(info.parentID)
    cursor = info.parentID
  }
  return [...ids]
})

// A dream or distill run owns one memory scope. The path guard (DRY) owns
// read/glob/grep; these helpers let the memory tools obey the same scope
// instead of searching every scope.
export const isDreamScopeAgent = (agent: string | undefined) => agent === "dream" || agent === "distill"

export const dreamMemoryScope = Effect.fn("Memory.dreamScope")(function* (agent: string | undefined) {
  if (!isDreamScopeAgent(agent)) return undefined
  const ctx = yield* InstanceState.context
  return yield* memoryScopeFor({
    directory: ctx.directory,
    projectID: ctx.project.id,
    agentName: agent,
  })
})

/**
 * Refuse a memory tool call that aims at a scope the run does not own. The rows
 * a call returns are filtered separately; this stops the call itself.
 */
export function assertDreamScopeTarget(input: {
  agent: string
  scope: DreamMemoryScope
  requested: { scope?: string; scope_id?: string }
}): void {
  const requested = input.requested.scope
  if (!requested) return
  const foreign =
    requested === "cc" ||
    requested === "episodic" ||
    (requested === "projects" &&
      !!input.requested.scope_id &&
      input.requested.scope_id !== input.scope.projectKey) ||
    (requested === "sessions" &&
      !!input.requested.scope_id &&
      !input.scope.sessionIDs.includes(input.requested.scope_id))
  if (!foreign) return
  throw new Error(
    dreamMemoryScopeRefusal({
      agentName: input.agent,
      mode: "read",
      scope: input.scope,
      attempted: `scope=${requested}${input.requested.scope_id ? ` scope_id=${input.requested.scope_id}` : ""}`,
    }),
  )
}

export function resolveAddScope(input: {
  scope?: WriteScope
  scope_id?: string
  sessionID: string
  projectKey: string
  sessionIDs?: readonly string[]
}): { scope: WriteScope; scope_id?: string } {
  const scope = input.scope ?? "projects"
  if (scope === "global") return { scope }
  if (scope === "projects") {
    if (input.scope_id && input.scope_id !== input.projectKey)
      throw new Error(
        `memory_add scope=projects accepts only the current project scope_id "${input.projectKey}"; ` +
          "omit scope_id to use it, or use global for a cross-project fact.",
      )
    return { scope, scope_id: input.projectKey }
  }
  const allowed = input.sessionIDs ?? [input.sessionID]
  if (input.scope_id && !allowed.includes(input.scope_id))
    throw new Error(
      `memory_add scope=sessions accepts only the current session or its parent chain (${allowed.join(", ")}); ` +
        "use another scope for a fact from a different session.",
    )
  return { scope, scope_id: input.scope_id ?? input.sessionID }
}
