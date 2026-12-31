import { EDIT_TOOLS } from "@opencode-ai/core/permission/edit-tools"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { isNonInteractiveRejection } from "./non-interactive"
import { ConfigPermissionV1 } from "@opencode-ai/core/v1/config/permission"
import { InstanceState } from "@/effect/instance-state"
import { Wildcard } from "@opencode-ai/core/util/wildcard"
import { Context, Deferred, Duration, Effect, Layer, Option } from "effect"
import os from "os"
import path from "path"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Question } from "@/question"
import { forwardRef } from "@opencode-ai/core/permission/permission-forward-ref"
import { isEachTimeAsk, isExplicitAsk, isForcedAsk } from "@opencode-ai/core/permission/forced-ask"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { Database, eq } from "@opencode-ai/core/storage"
import { PermissionAudit } from "./audit"
import { PermissionLedger } from "./ledger"
import { PermissionHook } from "./hook"
import { disabled, isFloor } from "@opencode-ai/core/permission/tool-visibility"
import { isDetachedPeer, isPeerOrigin } from "@/peer/origin"
import { PeerRelay } from "@/peer/relay"
import { ClientPresence } from "@/client-presence"

export const Event = PermissionV1.Event

/**
 * Raised when a permission needs a human decision but the caller is non-interactive (a
 * background subagent with no attached human). Subclass of DeniedError so `instanceof
 * DeniedError` consumers keep treating it as a deny; only the message differs.
 */
export class NonInteractiveDeniedError extends PermissionV1.DeniedError {
  override get message() {
    return (
      "This tool call needs a permission that only a human can grant, and this background " +
      "agent has no human attached to ask. No rule forbids the call. The matching rules are " +
      `${JSON.stringify(this.ruleset)}. Report the blocked call to the parent instead of retrying ` +
      "it; the parent can run it or grant approval for this subagent."
    )
  }
}

// A permission ask that no human ever answers fails with a timeout error after this bound (no allow, the tool call is not run).
const DEFAULT_PERMISSION_TIMEOUT = 5 * 60 * 1000

// In skip-all mode a forced-ask permission (bash_delete) still needs a human, who is likely
// away. Bounded wait, then auto-reject with model-actionable feedback instead of hanging the
// unattended run (MiMo Code 0.1.11 permission/index.ts:25-29). Read lazily so tests and unusual
// deployments can override it through the environment.
const DEFAULT_FORCED_ASK_TIMEOUT = 60 * 1000
const MAX_FORCED_ASK_TIMEOUT = 60 * 60 * 1000

// Validate the configured forced-ask timeout instead of coercing it with `||`
// (opencode 2.2.5 packages/core/src/permission.ts has no forced-ask timer): Infinity never fired,
// negative values rejected instantly. Non-finite or non-positive values fall back to the 60 s
// default with a visible warning; larger values are clamped to 1 h.
export function forcedAskTimeoutMs(raw: string | undefined): { timeoutMs: number; warning?: string } {
  if (raw === undefined || raw.trim() === "") return { timeoutMs: DEFAULT_FORCED_ASK_TIMEOUT }
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) {
    return {
      timeoutMs: DEFAULT_FORCED_ASK_TIMEOUT,
      warning: `Forced-ask timeout must be a positive number of milliseconds; using ${DEFAULT_FORCED_ASK_TIMEOUT} ms.`,
    }
  }
  if (value > MAX_FORCED_ASK_TIMEOUT) {
    return {
      timeoutMs: MAX_FORCED_ASK_TIMEOUT,
      warning: `Forced-ask timeout of ${value} ms exceeds the maximum; clamping to ${MAX_FORCED_ASK_TIMEOUT} ms.`,
    }
  }
  return { timeoutMs: value }
}

export type Approval = Pick<PermissionV1.Rule, "permission" | "pattern">

export interface Interface {
  // Optional turn abort signal closes a pending ask (packages/core/src/permission/index.ts:225).
  // Hordecode-own: onShown runs only when the ask really becomes a question (not auto-allowed).
  readonly ask: (
    input: PermissionV1.AskInput,
    abortSignal?: AbortSignal,
    onShown?: () => void,
  ) => Effect.Effect<void, PermissionV1.Error>
  readonly reply: (input: PermissionV1.ReplyInput) => Effect.Effect<void, PermissionV1.NotFoundError>
  readonly list: () => Effect.Effect<ReadonlyArray<PermissionV1.Request>>
  /** What "always" replies allowed in this instance; it ends with the instance. */
  readonly approvals: () => Effect.Effect<ReadonlyArray<Approval>>
  /** Withdraws the approvals that match every given field (all of them without fields) and returns the rest. */
  readonly revokeApprovals: (input?: Partial<Approval>) => Effect.Effect<ReadonlyArray<Approval>>
  /** Runtime skip-all: auto-allow asks that would block for approval. Instance-wide, so
   *  subagents inherit it. Deny rules and forced-ask permissions still apply. */
  readonly skipAll: () => Effect.Effect<boolean>
  readonly setSkipAll: (enabled: boolean) => Effect.Effect<void>
  /** Careful guardrail: asks for edit, bash and webfetch even when a ruleset allows them, unless
   *  this session approved the pattern. Explicit deny rules still apply. Mutually exclusive with skipAll. */
  readonly careful: () => Effect.Effect<boolean>
  readonly setCareful: (enabled: boolean) => Effect.Effect<void>
}

interface PendingEntry {
  info: PermissionV1.Request
  deferred: Deferred.Deferred<
    void,
    PermissionV1.RejectedError | PermissionV1.CorrectedError | PermissionV1.TimeoutError
  >
  /** A peer-turn or inbound-peer ask: an "always" reply never becomes a standing approval. */
  humanOnly?: boolean
  directory: string
  askedAt: number
}

interface State {
  pending: Map<PermissionV1.ID, PendingEntry>
  approved: PermissionV1.Rule[]
  skipAll: boolean
  careful: boolean
}

export function evaluate(
  permission: string,
  pattern: string | readonly string[],
  ...rulesets: PermissionV1.Ruleset[]
): PermissionV1.Rule {
  // opencode 4abc488 (#75588): a rule matches when any form of the resource matches (resource plus its aliases).
  const forms = typeof pattern === "string" ? [pattern] : pattern
  const matches = rulesets
    .flat()
    .filter(
      (rule) => Wildcard.match(permission, rule.permission) && forms.some((form) => Wildcard.match(form, rule.pattern)),
    )
  // Hordecode-own: rules of an untrusted project are a floor; they can raise the result and never lower it.
  const own = matches.findLast((rule) => !isFloor(rule)) ?? { action: "ask" as const, permission, pattern: "*" }
  const floor = matches.findLast(isFloor)
  return floor && STRICTNESS[floor.action] > STRICTNESS[own.action] ? floor : own
}

// opencode 4abc488 (#75588): file tools ask read/edit with a worktree-relative path, so a rule written as an
// absolute path (or `~/...`, expanded by fromConfig) never matched. Each relative file pattern is also matched
// in its lexical absolute form; nothing is resolved on disk.
const PATH_PERMISSIONS = new Set(["read", "edit"])
export function pathForms(permission: string, pattern: string, worktree: string): readonly string[] {
  if (!PATH_PERMISSIONS.has(permission) || !pattern || path.isAbsolute(pattern) || pattern.startsWith("*"))
    return [pattern]
  const absolute = path.resolve(worktree, pattern)
  const forms = [pattern, absolute]
  if (path.sep === "\\") forms.push(absolute.replaceAll("\\", "/"))
  return forms
}

const STRICTNESS = { allow: 0, ask: 1, deny: 2 }
// Permissions whose "allow" outcome must ALWAYS come from an explicit human ask.
// A wildcard rule like `*: "allow"` (or a stored `{permission:"*", pattern:"*",
// action:"allow"}` approval) MUST NOT be able to pre-authorize these -- the whole
// point of a forced-ask permission is that the intent to perform an irreversible
// action (e.g. bash_delete) must be recorded in-band, not inherited from a broad
// blanket rule. Explicit deny still wins; no allow rule silently pre-approves it.
// Permissions that the careful guardrail turns into asks when a ruleset allows them. Names are
// the ones the tools ask with: edit/write/multiedit/apply_patch all ask "edit"
// (tool/external-directory.ts:150, tool/apply_patch.ts:222), shell asks "bash"
// (tool/shell/id.ts:16), and webfetch asks "webfetch" (tool/webfetch.ts:43).
const CAREFUL = new Set(["edit", "bash", "webfetch"])

// A reply applies to the session tree it was given in, never to an unrelated tree
// (MiMo 0.1.12 shared-actor semantics). The tree root is the top of parent_id.
function sessionRoot(sessionID: SessionID): SessionID {
  let current = sessionID
  for (let hop = 0; hop < 8; hop++) {
    const row = Database.use((db) =>
      db.select({ parent_id: SessionTable.parent_id }).from(SessionTable).where(eq(SessionTable.id, current)).get(),
    )
    if (!row?.parent_id) break
    current = row.parent_id
  }
  return current
}

const settled = (
  entry: PendingEntry,
  answer: "once" | "always" | "reject",
  by: PermissionLedger.By,
  note?: string,
): Effect.Effect<void> =>
  Effect.suspend(() =>
    PermissionLedger.record({
      kind: "answer",
      answer,
      by,
      // Hordecode-own: a session contact or approval is stored by id; its title is what a person recognizes.
      note:
        note ??
        (entry.info.permission === "session_contact" || entry.info.permission === "session_approval"
          ? String(entry.info.metadata?.title ?? "")
          : undefined),
      directory: entry.directory,
      permission: entry.info.permission,
      patterns: entry.info.patterns,
      sessionID: entry.info.sessionID,
      rootID: sessionRoot(entry.info.sessionID),
      messageID: entry.info.tool?.messageID,
      askedAt: entry.askedAt,
    }),
  )

export class Service extends Context.Service<Service, Interface>()("@opencode/Permission") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const events = yield* EventV2Bridge.Service
    const state = yield* InstanceState.make<State>(
      Effect.fn("Permission.state")(function* (ctx) {
        void ctx
        const state = {
          pending: new Map<PermissionV1.ID, PendingEntry>(),
          approved: [],
          skipAll: false,
          careful: false,
        }

        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            for (const item of state.pending.values()) {
              yield* Deferred.fail(item.deferred, new PermissionV1.RejectedError())
            }
            state.pending.clear()
          }),
        )

        return state
      }),
    )

    // Hordecode-own (TOCTOU guard): forwards the onShown callback to the question boundary.
    const ask = Effect.fn("Permission.ask")(function* (input: PermissionV1.AskInput, abortSignal?: AbortSignal, onShown?: () => void) {
      const s = yield* InstanceState.get(state)
      const { approved, pending } = s
      const { ruleset, ...request } = input
      const { worktree, directory } = yield* InstanceState.context
      const forms = (pattern: string) => pathForms(request.permission, pattern, worktree)
      let needsAsk = false
      const explicit = isExplicitAsk(request.permission)
      // Explicit asks share the forced-ask containment: skip-all and `run --auto` do not answer them.
      const forced = isForcedAsk(request.permission) || explicit
      // Only rules naming an explicit permission can allow it; deny rules stay whatever their name.
      const named = (rules: ReadonlyArray<PermissionV1.Rule>) =>
        explicit ? rules.filter((rule) => rule.permission === request.permission || rule.action === "deny") : [...rules]

      // A peer message never counts as consent. A turn
      // triggered by one starts with no in-session approvals, so an "always
      // allow" the human clicked in an earlier turn cannot be spent by peer
      // text. The human's own ruleset still applies -- it is explicit consent
      // authored outside the conversation -- and skip-all/inheritance are
      // disabled below so nothing auto-approves on the peer's behalf.
      const peerOrigin = isPeerOrigin(request.sessionID, request.tool?.messageID)
      const approvals = peerOrigin ? [] : approved
      // Hordecode-own: the approval of an inbound peer message, and every ask a peer turn raises, needs a person:
      // skip-all, `run --auto`, parent grants and "always" never answer it.
      const humanOnly = peerOrigin || request.permission === "peer_inbound"
      // An answering fork and a `session send` turn run in the sender's process, where the receiver's user is
      // not: their asks cross to that user through the peer relay.
      const detached =
        peerOrigin &&
        request.permission !== "peer_inbound" &&
        isDetachedPeer(request.sessionID, request.tool?.messageID)

      // Publish this session's effective grant snapshot so background children
      // in another Instance can inherit it. Kept as two ordered phases.
      // The careful flag travels with the snapshot: a child in another instance has its own state.
      const parentGrants = input.inherit ? forwardRef.getParentGrants(input.inherit.parentSessionID) : undefined
      const careful = s.careful || parentGrants?.careful === true
      // The approval of an inbound peer message carries no ruleset of the session's own: publishing it would
      // strip the grants this session's children inherit.
      if (request.permission !== "peer_inbound")
        forwardRef.setParentGrants(request.sessionID, { ruleset: [...ruleset], approved: [...approved], careful })

      for (const pattern of request.patterns) {
        const rule = evaluate(request.permission, forms(pattern), named(ruleset), named(approvals))
        // Upstream 1.19.6 permission/index.ts logs the pattern as is; for bash that is the whole command, keys included.
        yield* Effect.logInfo("evaluated", {
          permission: request.permission,
          pattern: PermissionAudit.loggable(pattern),
          action: rule,
        })
        if (rule.action === "deny") {
          return yield* new PermissionV1.DeniedError({
            ruleset: ruleset.filter((rule) => Wildcard.match(request.permission, rule.permission)),
          })
        }
        // Forced-ask permissions skip the allow short-circuit: neither the ruleset
        // nor the persisted approvals can pre-authorize them. They always land in
        // the human ask flow below (unless denied above).
        if (forced && !explicit) {
          needsAsk = true
          continue
        }
        // Careful guardrail: an allow from the ruleset does not stand for a careful permission
        // unless this session's approvals also allow the pattern.
        if (
          careful &&
          CAREFUL.has(request.permission) &&
          rule.action === "allow" &&
          evaluate(request.permission, forms(pattern), approvals).action !== "allow"
        ) {
          needsAsk = true
          continue
        }
        // A peer turn's shell command can reach any file, so an allow rule does not stand for it.
        if (rule.action === "allow" && !(peerOrigin && request.permission === "bash")) continue
        needsAsk = true
      }

      // A deny-only probe (see Tool.Context.denied) stops here: nothing is allowed, asked or recorded.
      if (input.denyOnly) return

      // Runtime skip-all: auto-allow anything that would block for approval. Ordered AFTER
      // the deny loop (explicit deny still wins) and EXCLUDES forced-ask permissions
      // (bash_delete etc.), the same containment as a wildcard allow rule, which forced-ask is
      // designed to resist. Ported from MiMo Code 0.1.11 permission/index.ts:262-272.
      if (needsAsk && s.skipAll && !forced && !humanOnly) {
        yield* Effect.logInfo("skip-all active, auto-allowing", {
          permission: request.permission,
          patterns: request.patterns,
        })
        return
      }

      // Parent-grant inheritance: an ordinary background subagent reuses the
      // permissions its parent already holds. Consult the parent session's
      // published grant snapshot; auto-allow ONLY when the parent already grants
      // every requested pattern. Ordered AFTER the deny loop (explicit deny still
      // wins). A path the parent doesn't hold fails closed — no human wait.
      // Hordecode-own (MiMo 0.1.12 permission/index.ts has no such limit): a forced ask is answered by a person only, so
      // neither the parent's rules nor an agent's `grant-approval` stands for it. An explicit ask may still be
      // inherited from a rule or approval that names it.
      if (needsAsk && input.inherit && !peerOrigin && !isForcedAsk(request.permission)) {
        // An explicit `session grant-approval <child|all>` pre-authorizes this child. The grant
        // is checked here as well as in the forward path because decideAskRouting routes an
        // ordinary background subagent to `inherit`, never to `forward`; without this the
        // command did nothing for subagents and their asks failed closed below. Ported from
        // MiMo Code 0.1.11 permission/index.ts:281-298.
        if (!forced && forwardRef.grantAllowed(input.inherit.parentSessionID, request.sessionID)) {
          yield* Effect.logInfo("parent holds an explicit approval grant, auto-allowing", {
            permission: request.permission,
            patterns: request.patterns,
            parentSessionID: input.inherit.parentSessionID,
          })
          return
        }
        const parentSnapshot = forwardRef.getParentGrants(input.inherit.parentSessionID)
        if (parentSnapshot) {
          const allAllowed = request.patterns.every((pattern) => {
            const granted = named(parentSnapshot.ruleset)
            if (evaluate(request.permission, forms(pattern), granted).action === "deny") return false
            // Under careful, a ruleset allow is not a grant for a careful permission: only an
            // approval the parent session actually gave counts.
            if (careful && CAREFUL.has(request.permission))
              return evaluate(request.permission, forms(pattern), parentSnapshot.approved).action === "allow"
            return (
              evaluate(request.permission, forms(pattern), granted, named(parentSnapshot.approved)).action === "allow"
            )
          })
          if (allAllowed) return
        }
      }

      // Hordecode-own (peer relay): before the non-interactive refusal and the parent forward, so that neither a
      // background child nor `session approve` decides for the receiver's user.
      if (needsAsk && detached) {
        const answer = yield* PeerRelay.ask({
          sessionID: request.sessionID,
          permission: request.permission,
          patterns: request.patterns,
          metadata: request.metadata,
          abort: abortSignal,
        })
        if (answer === "allowed") return
        if (answer === "refused")
          return yield* new PermissionV1.CorrectedError({ feedback: "The receiving user refused this call." })
        return yield* new NonInteractiveDeniedError({
          ruleset: ruleset.filter((rule) => Wildcard.match(request.permission, rule.permission)),
        })
      }

      // Hordecode-own: a forced or explicit ask from a background agent is shown to an attached
      // interactive client; the parent agent never answers it.
      const presence = Option.getOrUndefined(yield* Effect.serviceOption(ClientPresence.Service))
      const showToUser = forced && input.interactive === false && !!presence && (yield* presence.attached())

      // Non-interactive caller (background agent with no attached human): an
      // ask that would block instead fails clean. The error is a DeniedError so every
      // consumer treats it as a deny, but its message says what happened: nobody could be
      // asked. The plain DeniedError text claims a user rule forbids the call, which is false
      // here (only ask/allow rules matched) and led models to give up on allowed work.
      if (needsAsk && input.interactive === false && !showToUser) {
        return yield* new NonInteractiveDeniedError({
          ruleset: ruleset.filter((rule) => Wildcard.match(request.permission, rule.permission)),
        })
      }

      if (!needsAsk) return

      // A turn aborted before the prompt exists never opens one.
      if (abortSignal?.aborted) {
        yield* Effect.logInfo("permission request skipped, turn already aborted", {
          sessionID: request.sessionID,
          permission: request.permission,
        })
        return yield* new PermissionV1.RejectedError()
      }

      // Consult Question.neverAsk before blocking -- scope-verified: the toast says
      // "Permission requests still need your approval" so neverAsk (question-only) does NOT auto-approve permissions.
      // We still read the flag to prove the toggle is consulted (fix for NEVER-ASK-TOGGLE-NOT-CONSULTED) but keep blocking.
      // Use serviceOption so permission layer does not hard-require Question at composition time.
      const neverAskEnabled = yield* Effect.serviceOption(Question.Service).pipe(
        Effect.flatMap((opt) => (opt._tag === "Some" ? opt.value.neverAsk() : Effect.succeed(false))),
        Effect.orElseSucceed(() => false),
      )
      if (neverAskEnabled) {
        yield* Effect.logInfo("never-ask is on but permission still requires approval (question scope only)", {
          permission: request.permission,
        })
      }

      const id = request.id ?? PermissionV1.ID.ascending()
      const source = showToUser
        ? Database.use((db) =>
            db
              .select({ title: SessionTable.title, agent: SessionTable.agent })
              .from(SessionTable)
              .where(eq(SessionTable.id, request.sessionID))
              .get(),
          )
        : undefined
      const subagent = source?.title?.trim() || source?.agent?.trim()
      const info: PermissionV1.Request = {
        id,
        sessionID: request.sessionID,
        permission: request.permission,
        patterns: request.patterns,
        metadata: subagent ? { ...request.metadata, subagent } : request.metadata,
        always: request.always,
        tool: request.tool,
        forced: forced || humanOnly,
      }
      yield* Effect.logInfo("asking", { id, permission: info.permission, patterns: info.patterns })

      const deferred = yield* Deferred.make<
        void,
        PermissionV1.RejectedError | PermissionV1.CorrectedError | PermissionV1.TimeoutError
      >()
      // Identity check so the abort branch cannot remove a newer prompt with the same id.
      const entry: PendingEntry = { info, deferred, humanOnly, directory, askedAt: Date.now() }
      // Hordecode-own (TOCTOU guard): the tool records script files before the question reaches the user.
      onShown?.()
      pending.set(id, entry)
      yield* events.publish(Event.Asked, info)

      // A forced or human-only ask is never handed to the parent agent: it stays open for the user.
      if (input.forward && !forced && !humanOnly) {
        const parentSessionID = input.forward.parentSessionID
        if (forwardRef.grantAllowed(parentSessionID, info.sessionID)) {
          yield* settled(entry, "once", "parent_agent")
          yield* Deferred.succeed(deferred, void 0)
        } else {
          // Hordecode-own (session_approval): the parent agent sees this child's permission and patterns before answering.
          forwardRef.addPending(String(id), {
            childSessionID: info.sessionID,
            parentSessionID,
            permission: info.permission,
            patterns: info.patterns,
            resolve: (decision) =>
              Effect.runFork(
                settled(entry, decision === "allow" ? "once" : "reject", "parent_agent").pipe(
                  Effect.andThen(
                    decision === "allow"
                      ? Deferred.succeed(deferred, void 0)
                      : Deferred.fail(deferred, new PermissionV1.RejectedError()),
                  ),
                ),
              ),
          })
        }
      }

      // Skip-all mode: the user opted into unattended execution, so a forced-ask (the only ask
      // that still blocks here) must not hang the run. Bound it with the short timeout and fail
      // with CorrectedError, not RejectedError, so the processor does not block the session: the
      // model sees an error result with actionable feedback and the loop continues. Ported from
      // MiMo Code 0.1.11 permission/index.ts:455-480. Hordecode D1: the feedback also forbids a retry in the
      // same turn (a model re-issued memory_forget with a reworded reason) and asks for the user.
      const skipAllForced = s.skipAll && forced
      const configured = skipAllForced
        ? forcedAskTimeoutMs(
            process.env["HORDECODE_SKIP_ALL_FORCED_ASK_TIMEOUT_MS"] ??
              process.env["OPENCODE_SKIP_ALL_FORCED_ASK_TIMEOUT_MS"],
          )
        : undefined
      if (configured?.warning) yield* Effect.logWarning(configured.warning)
      const timeoutMs = configured?.timeoutMs ?? DEFAULT_PERMISSION_TIMEOUT

      // End a pending ask when the turn is aborted, mirroring the legacy core
      // permission service's abortSignal race (core/src/permission/index.ts:302-327). The prompt
      // receives permission.replied reject so the TUI closes it, and the ask fails as rejected.
      const aborted = abortSignal
        ? Effect.callback<void>((resume) => {
            if (abortSignal.aborted) {
              resume(Effect.void)
              return
            }
            const onAbort = () => resume(Effect.void)
            abortSignal.addEventListener("abort", onAbort, { once: true })
            return Effect.sync(() => abortSignal.removeEventListener("abort", onAbort))
          })
        : Effect.never

      return yield* Effect.ensuring(
        Effect.raceFirst(
          Deferred.await(deferred),
          aborted.pipe(
            Effect.andThen(
              Effect.gen(function* () {
                if (pending.get(id) !== entry) return yield* Deferred.await(deferred)
                pending.delete(id)
                yield* settled(entry, "reject", "turn_stopped")
                yield* events.publish(Event.Replied, {
                  sessionID: info.sessionID,
                  requestID: info.id,
                  reply: "reject",
                })
                yield* Effect.logInfo("permission request cancelled because the turn was aborted", {
                  sessionID: info.sessionID,
                  id: info.id,
                  permission: info.permission,
                })
                const error = new PermissionV1.RejectedError()
                yield* Deferred.fail(deferred, error)
                return yield* error
              }),
            ),
          ),
        ).pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(timeoutMs),
            orElse: () =>
              Effect.gen(function* () {
                yield* settled(entry, "reject", "timeout")
                if (skipAllForced) {
                  yield* events.publish(Event.Replied, {
                    sessionID: info.sessionID,
                    requestID: info.id,
                    reply: "reject",
                  })
                  const error = new PermissionV1.CorrectedError({
                    // Hordecode-own: session_approval is named like the other explicit asks.
                    feedback: `No user response within ${Math.round(timeoutMs / 1000)}s (auto-approve mode is on, user likely away). This ${request.permission === "session_contact" ? "contact with another session" : request.permission === "session_approval" ? "answer for a child session" : request.permission === "webfetch_local" ? "local network access" : request.permission === "bash_publish" ? "push or publish" : explicit ? "access" : "destructive action"} was auto-rejected as a safety measure, NOT an explicit user denial. Skip this operation and continue with the rest of the task; leave the cleanup or deletion for the user to do manually. Do not call this tool again in this turn with the same or a reworded input: it will be auto-rejected the same way. If the action is still needed, tell the user in your reply and ask them to approve it when they are back.`,
                  })
                  yield* Deferred.fail(deferred, error)
                  return yield* error
                }
                // Close the prompt in every client and tell the model what happened: this is not a user decision, so the
                // session keeps running and the tool result carries the timeout sentence.
                yield* events.publish(Event.Replied, {
                  sessionID: info.sessionID,
                  requestID: info.id,
                  reply: "reject",
                })
                const timeout = new PermissionV1.TimeoutError({
                  seconds: Math.round(timeoutMs / 1000),
                  command: info.permission === "bash",
                })
                yield* Effect.logWarning("permission request timed out", {
                  sessionID: info.sessionID,
                  id: info.id,
                  permission: info.permission,
                })
                yield* Deferred.fail(deferred, timeout)
                return yield* timeout
              }),
          }),
        ),
        Effect.sync(() => {
          pending.delete(id)
          forwardRef.removePending(String(id))
        }),
      )
    })

    const reply = Effect.fn("Permission.reply")(function* (input: PermissionV1.ReplyInput) {
      const { approved, pending } = yield* InstanceState.get(state)
      const existing = pending.get(input.requestID)
      if (!existing) return yield* new PermissionV1.NotFoundError({ requestID: input.requestID })
      const existingRoot = sessionRoot(existing.info.sessionID)

      pending.delete(input.requestID)
      yield* events.publish(Event.Replied, {
        sessionID: existing.info.sessionID,
        requestID: existing.info.id,
        reply: input.reply,
      })
      yield* settled(
        existing,
        // A forced or human-only ask never keeps an "always": it counts once.
        input.reply === "always" && (isEachTimeAsk(existing.info.permission) || existing.humanOnly) ? "once" : input.reply,
        isNonInteractiveRejection(input.message) ? "no_user" : input.automatic ? "auto_mode" : "user",
        input.message,
      )

      if (input.reply === "reject") {
        yield* Deferred.fail(
          existing.deferred,
          input.message
            ? new PermissionV1.CorrectedError({ feedback: input.message })
            : new PermissionV1.RejectedError(),
        )

        for (const [id, item] of pending.entries()) {
          if (sessionRoot(item.info.sessionID) !== existingRoot) continue
          pending.delete(id)
          yield* events.publish(Event.Replied, {
            sessionID: item.info.sessionID,
            requestID: item.info.id,
            reply: "reject",
          })
          yield* settled(item, "reject", "tree_rejected")
          // Fork delta (opencode 1.19.6 permission/index.ts:137 and MiMo 0.1.12 permission/index.ts:233 fail
          // every sibling with a bare RejectedError): a `horde run` refusal passes its correction to the other
          // pending asks of the tree, so parallel calls do not end the step (see ./non-interactive.ts).
          yield* Deferred.fail(
            item.deferred,
            isNonInteractiveRejection(input.message)
              ? new PermissionV1.CorrectedError({ feedback: input.message! })
              : new PermissionV1.RejectedError(),
          )
        }
        return
      }

      yield* Deferred.succeed(existing.deferred, undefined)
      if (input.reply === "once") return
      // Forced-ask permissions never persist an approval -- the promise of
      // "human must confirm every time" trumps an `always` reply. Treating
      // "always" as "once" for these keeps the reply path a no-op instead of
      // writing a rule that ask()'s forced branch would just ignore next call.
      // Hordecode-own: a human-only ask (peer turn, inbound message) never becomes a standing approval either.
      // An explicit ask (webfetch_local) shares info.forced for its skip-all containment, but its "always"
      // is kept by design (core permission/forced-ask.ts EXPLICIT_ASK); a human-only or each-time one (a push) is dropped.
      if (isEachTimeAsk(existing.info.permission) || existing.humanOnly) return
      if (existing.info.forced && !isExplicitAsk(existing.info.permission)) return

      for (const pattern of existing.info.always) {
        approved.push({
          permission: existing.info.permission,
          pattern,
          action: "allow",
        })
      }

      for (const [id, item] of pending.entries()) {
        if (sessionRoot(item.info.sessionID) !== existingRoot) continue
        // An explicit ask keeps its "always", so one answer closes the same question of parallel subagents.
        if (isEachTimeAsk(item.info.permission) || item.humanOnly) continue
        const explicit = isExplicitAsk(item.info.permission)
        const rules = explicit ? approved.filter((rule) => rule.permission === item.info.permission) : approved
        const ok = item.info.patterns.every(
          (pattern) => evaluate(item.info.permission, pattern, rules).action === "allow",
        )
        if (!ok) continue
        pending.delete(id)
        yield* events.publish(Event.Replied, {
          sessionID: item.info.sessionID,
          requestID: item.info.id,
          reply: "always",
        })
        yield* settled(item, "always", "same_answer")
        yield* Deferred.succeed(item.deferred, undefined)
      }
    })

    const list = Effect.fn("Permission.list")(function* () {
      const pending = (yield* InstanceState.get(state)).pending
      return Array.from(pending.values(), (item) => item.info)
    })

    const approvals = Effect.fn("Permission.approvals")(function* () {
      const seen = new Map<string, Approval>()
      for (const rule of (yield* InstanceState.get(state)).approved)
        seen.set(`${rule.permission}\0${rule.pattern}`, { permission: rule.permission, pattern: rule.pattern })
      for (const pattern of forwardRef.grantTargets())
        seen.set(`session_approval\0${pattern}`, { permission: "session_approval", pattern })
      return [...seen.values()]
    })

    const revokeApprovals = Effect.fn("Permission.revokeApprovals")(function* (input?: Partial<Approval>) {
      const s = yield* InstanceState.get(state)
      const match = (rule: Approval) =>
        (input?.permission === undefined || rule.permission === input.permission) &&
        (input?.pattern === undefined || rule.pattern === input.pattern)
      // Child snapshots of other folders stay: only rules this instance held are withdrawn from them.
      const gone: Approval[] = s.approved.filter(match)
      for (const pattern of forwardRef.grantTargets()) {
        const grant = { permission: "session_approval", pattern }
        if (!match(grant)) continue
        forwardRef.revokeGrant(pattern)
        if (!gone.some((item) => item.permission === grant.permission && item.pattern === pattern)) gone.push(grant)
      }
      // In place: a reply that is being handled holds this array.
      s.approved.splice(0, Infinity, ...s.approved.filter((rule) => !match(rule)))
      forwardRef.revokeApproved((rule) =>
        gone.some((item) => item.permission === rule.permission && item.pattern === rule.pattern),
      )
      const { directory } = yield* InstanceState.context
      for (const rule of gone)
        yield* PermissionLedger.record({
          kind: "withdrawn",
          answer: "withdrawn",
          by: "user",
          directory,
          permission: rule.permission,
          patterns: [rule.pattern],
        })
      yield* Effect.logInfo("approvals withdrawn", { count: gone.length, left: s.approved.length })
      return yield* approvals()
    })

    const skipAll = Effect.fn("Permission.skipAll")(function* () {
      return (yield* InstanceState.get(state)).skipAll
    })

    const setSkipAll = Effect.fn("Permission.setSkipAll")(function* (enabled: boolean) {
      const s = yield* InstanceState.get(state)
      s.skipAll = enabled
      // Skip-all and careful are mutually exclusive: enabling one clears the other.
      if (enabled) s.careful = false
      yield* Effect.logInfo("skip-all set", { enabled })
      yield* PermissionLedger.record({
        kind: "mode",
        answer: enabled ? "on" : "off",
        by: "user",
        directory: (yield* InstanceState.context).directory,
        permission: "skip_all",
        patterns: [],
      })
      // Flush already-blocked asks so enabling mid-wait unblocks them. Forced-ask pendings
      // stay: they must always be answered by a human (MiMo Code 0.1.11 permission/index.ts:577-595).
      if (!enabled) return
      for (const [id, item] of s.pending.entries()) {
        if (isForcedAsk(item.info.permission) || isExplicitAsk(item.info.permission)) continue
        s.pending.delete(id)
        yield* events.publish(Event.Replied, {
          sessionID: item.info.sessionID,
          requestID: item.info.id,
          reply: "once",
        })
        yield* settled(item, "once", "auto_mode")
        yield* Deferred.succeed(item.deferred, undefined)
      }
    })

    const careful = Effect.fn("Permission.careful")(function* () {
      return (yield* InstanceState.get(state)).careful
    })

    const setCareful = Effect.fn("Permission.setCareful")(function* (enabled: boolean) {
      const s = yield* InstanceState.get(state)
      s.careful = enabled
      // Skip-all and careful are mutually exclusive: enabling careful clears skip-all.
      if (enabled) s.skipAll = false
      yield* Effect.logInfo("careful set", { enabled })
    })

    return Service.of({
      ask: PermissionHook.ask(PermissionAudit.ask(ask)),
      reply: PermissionAudit.reply(reply),
      list,
      approvals,
      revokeApprovals,
      skipAll,
      setSkipAll,
      careful,
      setCareful,
    })
  }),
)

function expand(pattern: string): string {
  if (pattern.startsWith("~/")) return os.homedir() + pattern.slice(1)
  if (pattern === "~") return os.homedir()
  if (pattern.startsWith("$HOME/")) return os.homedir() + pattern.slice(5)
  if (pattern.startsWith("$HOME")) return os.homedir() + pattern.slice(5)
  return pattern
}

export function fromConfig(permission: ConfigPermissionV1.Info) {
  const ruleset: PermissionV1.Rule[] = []
  for (const [key, value] of Object.entries(permission)) {
    const rules =
      typeof value === "string"
        ? [{ permission: key, action: value, pattern: "*" }]
        : Object.entries(value).map(([pattern, action]) => ({ permission: key, pattern: expand(pattern), action }))
    for (const rule of rules) {
      ruleset.push(rule)
      // Every file changing tool asks as "edit", so a rule named after one of them (`write: deny`) was never read, while
      // `tools: { write: false }` did deny. Only a restriction carries over: `write: allow` must not open every edit.
      if (rule.action !== "allow" && key !== "edit" && (key === "patch" || EDIT_TOOLS.includes(key)))
        ruleset.push({ ...rule, permission: "edit" })
    }
  }
  return ruleset
}

/**
 * Merge rulesets by concatenation; last match wins. No default-allow:
 * `evaluate` defaults to `ask` when no rule matches.
 */
/** The rules of untrusted project config that apply to one agent, marked as a floor. */
export function floorRules(
  floors: readonly { agent?: string; rules: Parameters<typeof fromConfig>[0] }[],
  agent: string,
): PermissionV1.Rule[] {
  return floors
    .filter((floor) => floor.agent === undefined || floor.agent === agent)
    .flatMap((floor) => fromConfig(floor.rules).map((rule) => ({ ...rule, floor: true })))
}

/**
 * The rules another session may copy. A copy loses the floor mark, after which an ask of an untrusted project would
 * replace a deny, so only the floor's denials travel; the other session gets the floor through its own agent.
 */
export function inheritable(ruleset: PermissionV1.Ruleset): PermissionV1.Rule[] {
  return ruleset.filter((rule) => !isFloor(rule) || rule.action === "deny")
}

export function merge(...rulesets: PermissionV1.Ruleset[]): PermissionV1.Rule[] {
  return rulesets.flat()
}

/**
 * The last rule of the user's own and of a project floor that name `permission`, for callers that look at the name
 * alone. They are kept apart so that a floor cannot replace what the user set.
 */
export function lastMatches(ruleset: PermissionV1.Ruleset, permission: string) {
  const matches = ruleset.filter((rule) => Wildcard.match(permission, rule.permission))
  return [matches.findLast((rule) => !isFloor(rule)), matches.findLast(isFloor)]
}

export { disabled }

export function visibleTools<T>(tools: Record<string, T>, ruleset: PermissionV1.Ruleset): Record<string, T> {
  const hidden = disabled(Object.keys(tools), ruleset)
  return Object.fromEntries(Object.entries(tools).filter(([name]) => !hidden.has(name)))
}

export const node = LayerNode.make({ service: Service, layer: layer, deps: [EventV2Bridge.node, ClientPresence.node] })

export * as Permission from "."
