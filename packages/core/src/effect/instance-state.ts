import { Cause, Context, Duration, Effect, Exit, Fiber, ScopedCache, Scope } from "effect"
import { Instance, type InstanceContext } from "@opencode-ai/project/instance"
import { LocalContext } from "@opencode-ai/core/util"
import { InstanceRef, WorkspaceRef } from "./instance-ref"
import { registerDisposer } from "./instance-registry"
import { WorkspaceContext } from "@opencode-ai/control-plane/workspace-context"

const TypeId = "~opencode/InstanceState"

export interface InstanceState<A, E = never, R = never> {
  readonly [TypeId]: typeof TypeId
  readonly cache: ScopedCache.ScopedCache<string, A, E, R>
}

export const bind = <F extends (...args: any[]) => any>(fn: F): F => {
  try {
    return Instance.bind(fn)
  } catch (err) {
    if (!(err instanceof LocalContext.NotFound)) throw err
  }
  const fiber = Fiber.getCurrent()
  const ctx = fiber ? Context.getReferenceUnsafe(fiber.context, InstanceRef) : undefined
  if (!ctx) return fn
  return ((...args: any[]) => Instance.restore(ctx, () => fn(...args))) as F
}

let warnedMissingInstance = false

export const context = Effect.gen(function* () {
  const ctx = yield* InstanceRef
  if (!ctx) {
    // Upstream dies here (instance-state.ts:16). The fork falls back to the process cwd so the
    // TUI worker can start; warn once so any other caller that runs without an instance shows
    // up in the log instead of writing rows under a made-up project id.
    if (!warnedMissingInstance) {
      warnedMissingInstance = true
      yield* Effect.logWarning("InstanceRef not provided; falling back to the process cwd as instance")
    }
    const cwd = process.cwd()
    const now = Date.now()
    return {
      directory: cwd,
      worktree: cwd,
      project: {
        id: cwd,
        directory: cwd,
        worktree: cwd,
        time: { created: now, updated: now },
        sandboxes: [],
      },
    } as unknown as InstanceContext
  }
  return ctx
})

export const workspaceID = Effect.gen(function* () {
  return (yield* WorkspaceRef) ?? WorkspaceContext.workspaceID
})

export const directory = Effect.map(context, (ctx) => ctx.directory)

export const make = <A, E = never, R = never>(
  init: (ctx: InstanceContext) => Effect.Effect<A, E, R | Scope.Scope>,
  opts?: { phase?: "normal" | "late" },
): Effect.Effect<InstanceState<A, E, Exclude<R, Scope.Scope>>, never, R | Scope.Scope> =>
  Effect.gen(function* () {
    const cache = yield* ScopedCache.makeWith<string, A, E, R>({
      capacity: Number.POSITIVE_INFINITY,
      // The cache keeps every exit; an interrupted build says nothing about the next one.
      timeToLive: (exit) =>
        Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause) ? Duration.zero : Duration.infinity,
      lookup: () =>
        Effect.gen(function* () {
          return yield* init(yield* context)
        }),
    })

    const off = registerDisposer(
      (directory) => Effect.runPromise(ScopedCache.invalidate(cache, directory)),
      opts,
    )
    yield* Effect.addFinalizer(() => Effect.sync(off))

    return {
      [TypeId]: TypeId,
      cache,
    }
  })

export const get = <A, E, R>(self: InstanceState<A, E, R>) =>
  Effect.gen(function* () {
    const key = yield* directory
    if (yield* ScopedCache.has(self.cache, key)) return yield* ScopedCache.get(self.cache, key)
    // Hordecode-own: the build runs in its own fiber. It used to run in the first caller's, so one aborted HTTP request
    // during a slow start (an MCP server that never answers) interrupted the service for that folder until a restart.
    const build = yield* ScopedCache.get(self.cache, key).pipe(Effect.forkDetach({ startImmediately: true }))
    return yield* Fiber.join(build)
  })

export const use = <A, E, R, B>(self: InstanceState<A, E, R>, select: (value: A) => B) => Effect.map(get(self), select)

export const useEffect = <A, E, R, B, E2, R2>(
  self: InstanceState<A, E, R>,
  select: (value: A) => Effect.Effect<B, E2, R2>,
) => Effect.flatMap(get(self), select)

export const has = <A, E, R>(self: InstanceState<A, E, R>) =>
  Effect.gen(function* () {
    return yield* ScopedCache.has(self.cache, yield* directory)
  })

export const invalidate = <A, E, R>(self: InstanceState<A, E, R>) =>
  Effect.gen(function* () {
    return yield* ScopedCache.invalidate(self.cache, yield* directory)
  })

export * as InstanceState from "./instance-state"
