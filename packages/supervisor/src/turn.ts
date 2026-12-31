import { Cause, Effect, Exit } from "effect"
import { SupervisorRegistryService } from "@opencode-ai/supervisor"
import { cleanFailureText } from "@opencode-ai/inbox/render"
import type { SessionID } from "@opencode-ai/core/session/schema"

export const runTurn = <A, E>(
  sessionID: SessionID,
  supervisorID: string,
  work: Effect.Effect<A, E>,
  options?: { failure?: (value: A) => string | undefined },
): Effect.Effect<A, E, SupervisorRegistryService.Service> =>
  // Wrap the entire turn in Effect.uninterruptible so that status cleanup
  // always runs even when the fiber is externally interrupted (Fiber.interrupt).
  // The actual work is re-marked interruptible inside so it can be cancelled.
  Effect.uninterruptible(
    Effect.gen(function* () {
      const reg = yield* SupervisorRegistryService.Service
      // A failed status write must not skip the turn or its settlement. MiMo 0.1.12
      // actor/turn.ts:16 uses Effect.ignore, which lets a defect (a synchronous
      // SQLITE_BUSY throw) through and leaves the row pending with no turn.
      yield* reg.updateStatus(sessionID, supervisorID, { status: "running" }).pipe(ignoreStatusWrite)
      // Run work interruptibly so it can be cancelled by Fiber.interrupt.
      // Effect.exit captures the outcome without re-raising, letting us
      // write status unconditionally before propagating the cause.
      const exit: Exit.Exit<A, E> = yield* work.pipe(Effect.interruptible, Effect.exit)
      // Write the outcome unconditionally before re-raising.
      if (Exit.isSuccess(exit)) {
        // Fork settlement of a settled assistant error; MiMo 0.1.12 packages/opencode/src/actor/turn.ts:5
        // only writes success for a completed effect.
        // cancel() may have written "cancelled" while this turn was in flight; a
        // completed turn must not overwrite that terminal outcome with "success".
        const current = yield* reg.get(sessionID, supervisorID)
        const cancelled = current?.lastOutcome === "cancelled"
        const failure = cancelled ? undefined : options?.failure?.(exit.value)
        yield* reg
          .updateStatus(sessionID, supervisorID, {
            status: "idle",
            ...(cancelled ? {} : { lastOutcome: failure === undefined ? ("success" as const) : ("failure" as const) }),
            lastError: cancelled ? undefined : failure,
          })
          .pipe(ignoreStatusWrite)
        return exit.value
      }
      const cause = exit.cause
      const cancelled = Cause.hasInterruptsOnly(cause)
      yield* reg
        .updateStatus(sessionID, supervisorID, {
          status: "idle",
          lastOutcome: cancelled ? "cancelled" : "failure",
          lastError: cancelled ? undefined : extractErrorString(cause),
        })
        .pipe(ignoreStatusWrite)
      return yield* Effect.failCause(cause) as Effect.Effect<A, E>
    }),
  ) as Effect.Effect<A, E, SupervisorRegistryService.Service>

const ignoreStatusWrite = Effect.ignoreCause({ log: "Warn", message: "supervisor status write failed" })

function extractErrorString(cause: Cause.Cause<unknown>): string {
  return cleanFailureText(Cause.pretty(cause))
}

export * as SupervisorTurn from "./turn"
