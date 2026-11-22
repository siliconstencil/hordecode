import { Effect } from "effect"
import { InstanceState } from "@/effect/instance-state"
import { projectMemoryKey } from "@opencode-ai/core/session/checkpoint-paths"

export const WRITE_SCOPES = ["global", "projects", "sessions", "cc"] as const
export type WriteScope = (typeof WRITE_SCOPES)[number]

// Same project key the checkpoint writer uses (core/src/session/checkpoint.ts:895),
// so an agent-written row and the injected project memory never split.
export const currentProjectKey = Effect.gen(function* () {
  const ctx = yield* InstanceState.context
  return projectMemoryKey({ projectID: ctx.project.id, directory: ctx.directory })
})

export function resolveAddScope(input: {
  scope?: WriteScope
  scope_id?: string
  sessionID: string
  projectKey: string
}): { scope: WriteScope; scope_id?: string } {
  const scope = input.scope ?? "projects"
  if (scope === "global") return { scope }
  if (scope === "cc") return { scope, scope_id: input.scope_id }
  const fallback = scope === "sessions" ? input.sessionID : input.projectKey
  return { scope, scope_id: input.scope_id ?? fallback }
}
