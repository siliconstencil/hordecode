import * as Session from "./session"
import type { SessionID } from "./schema"
import { Provider } from "../provider/index"
import { MessageV2 } from "./message-v2"
import { Log } from "../util"
import { Config } from "../config/index"
import { Effect, Layer, Context } from "effect"
import { usable } from "./overflow"
import * as SessionCheckpoint from "./checkpoint"
import { isMainRequestActive } from "./request-activity"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
import type { SupervisorPromptOps } from "./prompt"
import { thresholdsCrossedPath } from "./checkpoint-paths"
import fs from "fs/promises"
import path from "path"

// FORK_DELTA (k1persist): MiMo v0.1.11 prune.ts:176 keeps crossed thresholds
// in process memory only, so every `horde run --continue` process re-fired the
// highest crossed threshold on its first turn (measured: 45 writer runs in 44 turns). The crossed set is persisted per
// session and seeded once per process. The seed is dropped when the session's
// token level fell below the stored level (compaction or rebuild shrank the
// context), so a shrunk context re-arms the ladder exactly as a reset does.
export type PersistedCrossed = { level: number; thresholds: number[] }

export async function readCrossed(sessionID: SessionID): Promise<PersistedCrossed | undefined> {
  const text = await fs.readFile(thresholdsCrossedPath(sessionID), "utf8").catch(() => "")
  if (!text.trim()) return undefined
  try {
    const v = JSON.parse(text)
    if (typeof v?.level !== "number" || !Array.isArray(v?.thresholds)) return undefined
    return { level: v.level, thresholds: v.thresholds.filter((t: unknown) => typeof t === "number") }
  } catch {
    return undefined
  }
}

export async function writeCrossed(sessionID: SessionID, value: PersistedCrossed | undefined): Promise<void> {
  const file = thresholdsCrossedPath(sessionID)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, value ? JSON.stringify(value) + "\n" : "")
}

/** Seed for a new process: the stored crossed set, unless the context shrank since. */
export function seedCrossed(stored: PersistedCrossed | undefined, currentTokens: number, thresholds: number[]): Set<number> {
  if (!stored || currentTokens < stored.level) return new Set()
  return new Set(stored.thresholds.filter((t) => thresholds.includes(t)))
}

const log = Log.create({ service: "session.prune" })

const CHECKPOINT_RESERVED = 13_000

export type TryStartCheckpointWriterResult = "started" | "queued" | "skipped"

export function defaultThresholdsFor(window: number): readonly string[] {
  if (window < 25_000) return []
  if (window <= 200_000) return ["20%", "40%", "60%", "80%"]
  if (window <= 500_000) {
    return ["10%", "20%", "30%", "40%", "50%", "60%", "70%", "80%", "90%"]
  }
  return Array.from({ length: 18 }, (_, i) => `${(i + 1) * 5}%`)
}


export function parseThreshold(s: string, windowSize: number): number {
  const trimmed = s.trim()
  if (trimmed.endsWith("%")) {
    const pct = parseFloat(trimmed.slice(0, -1))
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
      throw new Error(`Invalid checkpoint threshold percentage: "${s}" (must be 0 < n <= 100)`)
    }
    return Math.floor((windowSize * pct) / 100)
  }
  const match = trimmed.match(/^(\d+(?:\.\d+)?)([KkMm]?)$/)
  if (!match) throw new Error(`Invalid checkpoint threshold format: "${s}"`)
  let n = parseFloat(match[1])
  if (match[2] === "K" || match[2] === "k") n *= 1_000
  else if (match[2] === "M" || match[2] === "m") n *= 1_000_000
  return Math.floor(n)
}

export function resolveThresholds(raw: readonly string[], windowSize: number, reserved?: number): number[] {
  const effectiveReserved = reserved ?? CHECKPOINT_RESERVED
  const maxAllowed = windowSize - effectiveReserved
  if (maxAllowed <= 0) {
    throw new Error(
      `Model window size (${windowSize}) is too small for checkpoints ` +
        `(need > ${effectiveReserved} reserved tokens)`,
    )
  }

  const parsed = raw.map((s) => ({ raw: s, value: parseThreshold(s, windowSize) }))

  const result: number[] = []
  let cappedAlready = false
  for (const p of parsed) {
    if (p.value <= maxAllowed) {
      result.push(p.value)
      continue
    }
    if (!cappedAlready) {
      log.info(
        `checkpoint threshold "${p.raw}" (${p.value}) exceeds maxAllowed (${maxAllowed}) — clamped to maxAllowed`,
      )
      result.push(maxAllowed)
      cappedAlready = true
      continue
    }
    log.info(
      `checkpoint threshold "${p.raw}" (${p.value}) exceeds maxAllowed (${maxAllowed}) — dropped (already clamped earlier)`,
    )
  }

  const values = result.sort((a, b) => a - b)
  const deduped: number[] = []
  for (const v of values) {
    if (deduped.length === 0 || deduped[deduped.length - 1] !== v) deduped.push(v)
  }
  return deduped
}

export function maxAllowedFor(windowSize: number, reserved?: number): number {
  return windowSize - (reserved ?? CHECKPOINT_RESERVED)
}

export interface Interface {
  readonly fireCheckpoints: (input: {
    sessionID: SessionID
    model: Provider.Model
    tokens: MessageV2.Assistant["tokens"]
    promptOps: SupervisorPromptOps
    agentID?: string
  }) => Effect.Effect<void>
  readonly resetThresholds: (sessionID: SessionID) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionPrune") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const session = yield* Session.Service
    const checkpoint = yield* SessionCheckpoint.Service
    const supervisorReg = yield* SupervisorRegistryService.Service

    const crossed = new Map<SessionID, Set<number>>()
    const finalRetryAt = new Map<SessionID, number>()

    const fireCheckpoints = Effect.fn("SessionPrune.fireCheckpoints")(function* (input: {
      sessionID: SessionID
      model: Provider.Model
      tokens: MessageV2.Assistant["tokens"]
      promptOps: SupervisorPromptOps
      agentID?: string
    }) {
      // Faithful to v0.1.11 ActorRegistry.servesCheckpoint (FIX-1): a
      // session running under a system-spawned agent (e.g. checkpoint-writer)
      // or a subagent must not trigger a checkpoint, otherwise the writer's
      // own child re-enters tryStartCheckpointWriter and cascades. The
      // registry's servesCheckpoint is the single source of truth and fails
      // open for main / unregistered / race so main and peers never silently
      // lose checkpoints.
      if (!(yield* supervisorReg.servesCheckpoint(input.sessionID, input.agentID))) {
        return
      }

      if (isMainRequestActive(input.sessionID)) {
        log.info("checkpoint trigger deferred - parent main request in flight", { sessionID: input.sessionID })
        return
      }

      if (yield* checkpoint.isWriterRunning(input.sessionID)) {
        log.info("checkpoint writer running, skipping new threshold trigger", {
          sessionID: input.sessionID,
        })
        return
      }

      const cfg = yield* config.get()
      const windowSize = usable({ cfg, model: input.model })
      if (windowSize === 0) return
      const raw = cfg.checkpoint?.thresholds ?? defaultThresholdsFor(windowSize)

      const thresholds = resolveThresholds(raw, windowSize, cfg.checkpoint?.reserved)
      if (thresholds.length === 0) return

      const currentTokens = input.tokens
        ? input.tokens.total ||
          input.tokens.input + input.tokens.output + input.tokens.reasoning + input.tokens.cache.read + input.tokens.cache.write
        : 0

      const maxThreshold = thresholds[thresholds.length - 1]
      let already = crossed.get(input.sessionID)
      if (!already) {
        const stored = yield* Effect.promise(() => readCrossed(input.sessionID))
        already = seedCrossed(stored, currentTokens, thresholds)
        if (already.size > 0) log.info("checkpoint thresholds seeded from session", { sessionID: input.sessionID, thresholds: [...already] })
      }
      const before = already.size
      // The ladder's own spacing: the token growth the design already accepts
      // as worth one writer. Used below as the recovery gate's step so a retry
      // can never fire faster than a normal threshold would have.
      const step = thresholds.length > 1 ? maxThreshold - thresholds[thresholds.length - 2] : maxThreshold
      const maxAllowed = maxAllowedFor(windowSize, cfg.checkpoint?.reserved)

      for (const t of thresholds) {
        if (currentTokens < t) break
        if (already.has(t)) {
          // The FINAL threshold is the only one that may fire twice, and only
          // once its recovery gate has been reached. Every other threshold has
          // a successor in the ladder, which is its retry.
          const gate = finalRetryAt.get(input.sessionID)
          if (t !== maxThreshold || gate == null || currentTokens < gate) continue
          // Consume the gate before firing: one gate is one attempt. A further
          // transient failure re-arms it a step higher (below), which is what
          // makes the retry budget the remaining window rather than a count.
          finalRetryAt.delete(input.sessionID)
          log.info("checkpoint recovery gate reached — re-firing the final threshold", {
            sessionID: input.sessionID,
            threshold: t,
            gate,
            currentTokens,
          })
        }

        const info = yield* session
          .get(input.sessionID)
          .pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(undefined)))
        if (!info) continue

        const outcome = yield* Effect.scoped(
          checkpoint.tryStartCheckpointWriter({
            sessionID: input.sessionID,
            model: { providerID: input.model.providerID, modelID: input.model.id },
            promptOps: input.promptOps,
            level: currentTokens,
            trigger: "threshold",
          }),
        ).pipe(Effect.catch(() => Effect.succeed<TryStartCheckpointWriterResult>("skipped")))

        if (outcome === "started") {
          // No accounting, no in-place retry on an arbitrary threshold. A failed
          // write is self-healing, so there is nothing to book (see
          // checkpoint.ts for the full rationale). Only the FINAL threshold gets
          // a recovery gate: armed on a transient (retryable) failure, fired one
          // ladder step above, consumed on retry.
          const isFinal = t === maxThreshold
          const firedAt = currentTokens
          yield* Effect.gen(function* () {
            const settled = yield* checkpoint.waitForWriterSettlement(input.sessionID)
            if (!isFinal) return
            // "timeout" means STILL IN FLIGHT -- the writer may yet succeed and
            // advance the watermark, so it must not arm anything.
            if (settled.outcome !== "failure") return
            // Truthiness, not `=== undefined`: an absent classification is
            // "unknown", not "retryable", so it is treated the same as a
            // deterministic failure (no recovery gate).
            if (!settled.failure?.retryable) {
              log.info("final checkpoint threshold failed without a retryable class — no recovery gate armed", {
                sessionID: input.sessionID,
                threshold: t,
                kind: settled.failure?.kind,
                cause: settled.failure?.name,
              })
              return
            }
            const gate = Math.min(firedAt + step, maxAllowed)
            if (gate <= firedAt) {
              log.info("final checkpoint threshold failed transiently but the window has no room left for a retry", {
                sessionID: input.sessionID,
                threshold: t,
                firedAt,
                maxAllowed,
              })
              return
            }
            finalRetryAt.set(input.sessionID, gate)
            log.info("final checkpoint threshold failed transiently — recovery gate armed", {
              sessionID: input.sessionID,
              threshold: t,
              firedAt,
              gate,
              kind: settled.failure.kind,
            })
          }).pipe(Effect.forkDetach)
        }

        already.add(t)
        log.info("checkpoint triggered", { threshold: t, currentTokens })

      }

      crossed.set(input.sessionID, already)
      if (already.size !== before) {
        const value = { level: currentTokens, thresholds: [...already] }
        yield* Effect.promise(() => writeCrossed(input.sessionID, value).catch(() => {}))
      }
    })

    const resetThresholds = Effect.fn("SessionPrune.resetThresholds")(function* (sessionID: SessionID) {
      crossed.delete(sessionID)
      // A rebuild re-arms the whole ladder, which supersedes any pending
      // recovery gate -- leaving it set would let the (now re-armable) final
      // threshold fire out of order.
      finalRetryAt.delete(sessionID)
      yield* Effect.promise(() => writeCrossed(sessionID, undefined).catch(() => {}))
    })

    return Service.of({ fireCheckpoints, resetThresholds })
  }),
)

export * as SessionPrune from "./prune"
