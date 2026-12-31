// Advisor hook: the single entry point the session loop calls once per step. FORK_ONLY
// (Hordecode advisor). It is a no-op unless experimental.advisor is enabled with a model.
// When the trigger fires it resolves the advisor model (any provider, or a model group),
// runs one notes-only call and returns the admitted notes as a reminder for this step plus
// the usage, so the caller can add the cost to the step's assistant message.
// Model chain: advisor model, then the optional fallback, then always the session's own model; the first
// success serves. A model that failed for a permanent cause (credit, auth, not found, not available) is
// skipped for the rest of the session; transient causes only move on for this trigger. One 60 s budget is
// shared by the whole chain. It never fails: errors end as "no advice" with the reasons in `failed`.
import { Cause, Clock, Duration, Effect, Exit } from "effect"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import type { Usage } from "@opencode-ai/llm"
import { Provider } from "@/provider/provider"
import type { LLM } from "../llm"
import * as ModelValue from "../model-value"
import { collectFacts, currentTurn } from "./facts"
import { NO_PROGRESS_REARM, PRESETS, evaluate } from "./trigger"
import { ADVISOR_TIMEOUT, advise, errorMessage, isActive, renderReminder, renderTranscript, stateFor, type AdvisorConfig } from "./run"
import { classifyError, skippedList, type Skipped } from "./chain"
import type { Note } from "./emission-guard"
import { AdvisorRuntime } from "./runtime"

export interface Advice {
  reminder?: string
  // Notes admitted by the guard (empty when the review found nothing to report).
  notes: Note[]
  usage?: Usage
  // The model that served the review. Unset when no step served.
  model?: Provider.Model
  // "provider/model" of the serving step, and whether it was a step after the first.
  served?: string
  backup: boolean
  // Chain notes for the screen (a fallback taken, a model skipped); empty on the plain path.
  info: string[]
  // Models skipped for the rest of this session, with the reason (the dialog shows them).
  skipped: Skipped[]
  // The chain as configured, in order: model, fallback, session model.
  chain: string[]
  reasons: string[]
  // Why the review did not run or did not finish (model not resolved, timeout, provider error).
  failed?: string
}

const resolveModel = (provider: Provider.Interface, ref: string, contextProviderID: Provider.Model["providerID"]) =>
  Effect.gen(function* () {
    const parsed = yield* ModelValue.resolveModelValue(provider, ref, { advisor: true }, contextProviderID)
    if (!parsed) return undefined
    const exit = yield* provider.getModel(parsed.providerID, parsed.modelID).pipe(Effect.exit)
    return Exit.isSuccess(exit) ? exit.value : undefined
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("advisor model not resolved", { model: ref, error: String(Cause.squash(cause)) }).pipe(
            Effect.as(undefined),
          ),
    ),
  )

// Per-step wait cap for the steps before the session model.
const STEP_CAP_MS = 20_000

const modelName = (model: { providerID: unknown; id: unknown }) => `${String(model.providerID)}/${String(model.id)}`

export const maybeAdvise = (input: {
  cfg: AdvisorConfig | undefined
  step: number
  messages: SessionV1.WithParts[]
  provider: Provider.Interface
  llm: LLM.Interface
  model: Provider.Model
  // The same effective window the overflow check uses (core overflow.usable).
  // Falls back to the raw model limit only for callers that do not pass it.
  contextLimit?: number
  user: LLM.StreamInput["user"]
  agent: LLM.StreamInput["agent"]
  sessionID: string
  parentSessionID?: string
}): Effect.Effect<Advice | undefined> =>
  Effect.gen(function* () {
    // The runtime toggle (runtime.ts) wins over config for this process.
    const cfg = AdvisorRuntime.apply(input.cfg)
    if (!isActive(cfg)) return undefined
    // Primary sessions only, like omp (it reviews primary turns): subagent sessions would multiply
    // the cost and their parent already sees their result.
    if (input.parentSessionID) return undefined
    const state = stateFor(input.sessionID, cfg.max_notes)
    // A new user turn starts a fresh trigger history (cooldown and repeat suppression are per turn).
    const turnID = currentTurn(input.messages)[0]?.info.id
    if (state.turnID !== turnID) {
      state.turnID = turnID
      state.trigger.lastFiredStep = undefined
      state.trigger.lastReasons = []
      state.emitted = []
    }
    const facts = collectFacts(input.messages, input.contextLimit ?? input.model.limit?.context)
    const preset = PRESETS[cfg.sensitivity ?? "default"] ?? PRESETS.default
    const decision = evaluate(
      facts,
      { ...preset.triggers, ...cfg.triggers },
      state.trigger,
      input.step,
      cfg.cooldown_steps ?? preset.cooldown,
      { rearmNoProgress: cfg.rearm ?? NO_PROGRESS_REARM },
    )
    if (!decision.fire) return undefined
    state.trigger.lastFiredStep = input.step
    state.trigger.lastReasons = decision.reasons

    const sessionName = modelName(input.model)
    const refs = [cfg.model, ...(cfg.fallback?.trim() ? [cfg.fallback] : [])]
    const chain = [...refs, sessionName]
    const prompt = renderTranscript(input.messages)
    const failedSteps: { name: string; reason: string }[] = []
    const newlySkipped: { name: string; reason: string }[] = []
    const tried = new Set<string>()
    const started = yield* Clock.currentTimeMillis
    let firstName: string | undefined
    let served: Provider.Model | undefined
    let result: { notes: Note[]; usage?: Usage } | undefined
    // Steps: the configured models (resolved now), then the session model, which is never skipped.
    for (const [index, ref] of [...refs, undefined].entries()) {
      const model = ref === undefined ? input.model : yield* resolveModel(input.provider, ref, input.model.providerID)
      const name = model ? modelName(model) : (ref ?? sessionName)
      if (index === 0) firstName = name
      if (tried.has(name)) continue
      tried.add(name)
      const isSession = name === sessionName
      if (!isSession && state.chain.skipped.has(name)) continue
      const fail = (reason: string, permanent: boolean) => {
        failedSteps.push({ name, reason })
        if (permanent && !isSession && !state.chain.skipped.has(name)) {
          state.chain.skipped.set(name, reason)
          newlySkipped.push({ name, reason })
        }
      }
      if (!model) {
        fail("model not available", true)
        continue
      }
      // One budget for the whole chain: each attempt gets what is left, and no step waits past it.
      const left = Duration.toMillis(ADVISOR_TIMEOUT) - ((yield* Clock.currentTimeMillis) - started)
      // Steps before the last get at most STEP_CAP, and never so much that the session model (last) is left
      // under STEP_CAP: it always keeps time to serve. The last step gets whatever remains.
      const allowed = isSession ? left : Math.min(STEP_CAP_MS, left - STEP_CAP_MS)
      if (allowed <= 0) {
        failedSteps.push({ name, reason: "wait budget used up" })
        break
      }
      const attempt = yield* advise({
        llm: input.llm,
        model,
        user: input.user,
        agent: input.agent,
        sessionID: input.sessionID,
        parentSessionID: input.parentSessionID,
        transcript: prompt,
        reasons: decision.reasons,
        earlierNotes: state.emitted,
        timeout: Duration.millis(allowed),
      })
      if (!attempt.failed) {
        served = model
        result = attempt
        break
      }
      const why = classifyError(attempt.error)
      fail(why.reason, why.permanent)
    }
    const skippedLines = newlySkipped.map((s) => `Advisor: ${s.name} skipped for this session (${s.reason})`)
    if (!served || !result) {
      yield* Effect.logInfo("advisor", { "session.id": input.sessionID, failed: failedSteps.length })
      return {
        notes: [],
        reasons: decision.reasons,
        failed: failedSteps.map((f) => `${f.name}: ${f.reason}`).join("; "),
        backup: state.chain.backup,
        info: skippedLines,
        skipped: skippedList(state.chain),
        chain,
      }
    }
    const servedName = modelName(served)
    const backup = servedName !== firstName
    state.chain.backup = backup
    const info =
      failedSteps.length > 0
        ? [
            `Advisor: ${failedSteps.map((f) => `${f.name} failed (${f.reason})`).join(", ")}, reviewed by ${servedName}`,
            ...skippedLines,
          ]
        : skippedLines
    const model = served
    const notes = state.guard.admit(result.notes, cfg.min_severity ?? "concern")
    if (notes.length > 0) state.emitted = [...state.emitted, ...notes.map((note) => note.note)]
    yield* Effect.logInfo("advisor", {
      "session.id": input.sessionID,
      reasons: decision.reasons.join("; "),
      received: result.notes.length,
      admitted: notes.length,
      ...(failedSteps.length > 0 ? { fallbacks: failedSteps.length } : {}),
    })
    return {
      reminder: notes.length > 0 ? renderReminder(notes, decision.reasons) : undefined,
      notes,
      usage: result.usage,
      model,
      served: servedName,
      backup,
      info,
      skipped: skippedList(state.chain),
      chain,
      reasons: decision.reasons,
    }
  }).pipe(
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
      const message = errorMessage(Cause.squash(cause))
      return Effect.logWarning("advisor failed", {
        "session.id": input.sessionID,
        error: message,
      }).pipe(
        Effect.as({
          notes: [] as Note[],
          reasons: [] as string[],
          failed: message,
          backup: false,
          info: [] as string[],
          skipped: [] as Skipped[],
          chain: [] as string[],
        }),
      )
    }),
  )
