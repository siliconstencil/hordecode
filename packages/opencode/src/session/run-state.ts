import { markStopping } from "./stop-reason"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { InstanceState } from "@/effect/instance-state"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Runner } from "@/effect/runner"
import { BackgroundJob } from "@/background/job"
import { Effect, Latch, Layer, Scope, Context } from "effect"
import { Database } from "@opencode-ai/core/storage"
import { waitIdle as waitWriterIdle } from "@opencode-ai/core/database/writer-gate"
import { and, eq } from "drizzle-orm"
import { PeerIdentity } from "@/peer/identity"
import { recordPeerSession, sweepOwnRunState } from "@/peer/run-state-owner"
import { Session } from "./session"
import { SessionID } from "./schema"
import { SessionStatus } from "./status"
import { SessionRunStateTable } from "./run-state.sql"

export interface Interface {
  readonly assertNotBusy: (sessionID: SessionID) => Effect.Effect<void, Session.BusyError>
  readonly cancel: (sessionID: SessionID) => Effect.Effect<void>
  readonly cancelSupervisor: (sessionID: SessionID, agentID: string) => Effect.Effect<void>
  readonly isRunning: (sessionID: SessionID, agentID: string) => Effect.Effect<boolean>
  readonly isBusy: (sessionID: SessionID) => Effect.Effect<boolean>
  readonly ensureRunning: (
    sessionID: SessionID,
    agentID: string,
    onInterrupt: Effect.Effect<SessionV1.WithParts>,
    work: Effect.Effect<SessionV1.WithParts>,
  ) => Effect.Effect<SessionV1.WithParts>
  readonly startShell: (
    sessionID: SessionID,
    onInterrupt: Effect.Effect<SessionV1.WithParts>,
    work: Effect.Effect<SessionV1.WithParts>,
    ready?: Latch.Latch,
  ) => Effect.Effect<SessionV1.WithParts, Session.BusyError>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionRunState") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const background = yield* BackgroundJob.Service
    const status = yield* SessionStatus.Service

    const state = yield* InstanceState.make(
      Effect.fn("SessionRunState.state")(function* () {
        const scope = yield* Scope.Scope
        const runners = new Map<string, Runner.Runner<SessionV1.WithParts>>()
        yield* Effect.addFinalizer(
          Effect.fnUntraced(function* () {
            // Hordecode /recover (stop-reason.ts): name a shutdown stop apart from the user's Esc.
            for (const key of runners.keys()) markStopping(key.slice(0, key.indexOf(":")))
            yield* Effect.forEach(runners.values(), (runner) => runner.cancel, {
              concurrency: "unbounded",
              discard: true,
            })
            runners.clear()
          }),
        )
        return { runners, scope }
      }),
    )

    // Sync legacy writes on every runner start and idle: wait for an open Effect-client
    // transaction first; ignoreCause because a SQLITE_BUSY throw is a defect Effect.ignore lets through.
    const persistRunner = (sessionID: SessionID, agentID: string) =>
      waitWriterIdle("run-state.persist").pipe(Effect.andThen(Effect.sync(() =>
        Database.use((db) =>
          db
            .insert(SessionRunStateTable)
            .values({
              session_id: sessionID,
              agent_id: agentID,
              status: "running",
              owner: PeerIdentity.id,
              time_created: Date.now(),
              time_updated: Date.now(),
            })
            .onConflictDoUpdate({
              target: [SessionRunStateTable.session_id, SessionRunStateTable.agent_id],
              set: { status: "running", owner: PeerIdentity.id, time_updated: Date.now() },
            })
            .run(),
        ),
      )), Effect.andThen(Effect.sync(() =>
        // Hordecode-own (peer addressing, D8): see recordPeerSession.
        Database.use((db) => recordPeerSession(db, sessionID)),
      ))).pipe(Effect.ignoreCause)

    // Remove only this instance's rows. A second instance in the same data
    // home used to have its running markers wiped here (XH2/XH3 F-04).
    const deleteRunnerRow = (sessionID: SessionID, agentID: string) =>
      waitWriterIdle("run-state.delete").pipe(Effect.andThen(Effect.sync(() =>
        Database.use((db) =>
          db
            .delete(SessionRunStateTable)
            .where(
              and(
                eq(SessionRunStateTable.session_id, sessionID),
                eq(SessionRunStateTable.owner, PeerIdentity.id),
              ),
            )
            .run(),
        ),
      ))).pipe(Effect.ignoreCause)

    // Orphan recovery: drop rows this process left from a previous layer, and
    // rows whose owner has no live heartbeat. A live peer instance keeps its
    // own markers, so two instances in one data home no longer interfere.
    yield* Effect.sync(() => Database.use((db) => sweepOwnRunState(db, PeerIdentity.id))).pipe(
      Effect.flatMap((sessionIDs) =>
        Effect.forEach(
          sessionIDs,
          (sessionID) => status.set(sessionID as SessionID, { type: "idle" }).pipe(Effect.ignore),
          { discard: true },
        ),
      ),
      Effect.ignore,
    )

    const runner = Effect.fn("SessionRunState.runner")(function* (
      sessionID: SessionID,
      agentID: string,
      onInterrupt: Effect.Effect<SessionV1.WithParts>,
    ) {
      const data = yield* InstanceState.get(state)
      const key = runnerKey(sessionID, agentID)
      const isMain = agentID === "main"
      const existing = data.runners.get(key)
      if (existing) return existing
      const next = Runner.make<SessionV1.WithParts>(data.scope, {
        onIdle: isMain
          ? Effect.gen(function* () {
              data.runners.delete(key)
              yield* status.set(sessionID, { type: "idle" })
              yield* deleteRunnerRow(sessionID, agentID).pipe(Effect.ignore)
            })
          : Effect.gen(function* () {
              data.runners.delete(key)
              yield* deleteRunnerRow(sessionID, agentID).pipe(Effect.ignore)
              // Hordecode: runLoop (prompt.ts) sets busy every step for any agentID, so a finished
              // subagent loop must clear it, or its child session stays busy forever (stale TUI spinner,
              // no auto-archive). Departs from MiMo 0.1.12 run-state.ts:66-73, whose loop never set
              // busy for non-main agents (prompt.ts:3298). Only when no other runner of the session works.
              const prefix = `${sessionID}:`
              const otherBusy = [...data.runners].some(([k, r]) => k.startsWith(prefix) && r.busy)
              if (!otherBusy) yield* status.set(sessionID, { type: "idle" })
            }),
        onBusy: isMain ? status.set(sessionID, { type: "busy" }) : Effect.void,
        onInterrupt,
      })
      data.runners.set(key, next)
      yield* persistRunner(sessionID, agentID).pipe(Effect.ignore)
      return next
    })

    const assertNotBusy = Effect.fn("SessionRunState.assertNotBusy")(function* (sessionID: SessionID) {
      const data = yield* InstanceState.get(state)
      const existing = data.runners.get(runnerKey(sessionID, "main"))
      if (existing?.busy) yield* busyError(sessionID)
    })

    const isRunning = Effect.fn("SessionRunState.isRunning")(function* (sessionID: SessionID, agentID: string) {
      const data = yield* InstanceState.get(state)
      return !!data.runners.get(runnerKey(sessionID, agentID))?.busy
    })

    // A session's primary loop is registered under the turn agent's key, not
    // always "main", so the addressed key alone cannot answer "is this session
    // working". Match every runner owned by the session, as cancel does.
    const isBusy = Effect.fn("SessionRunState.isBusy")(function* (sessionID: SessionID) {
      const data = yield* InstanceState.get(state)
      const prefix = `${sessionID}:`
      for (const key of data.runners.keys()) {
        if (key.startsWith(prefix) && data.runners.get(key)?.busy) return true
      }
      return false
    })

    const cancel = Effect.fn("SessionRunState.cancel")(function* (sessionID: SessionID) {
      yield* cancelBackgroundJobs(background, sessionID)
      const data = yield* InstanceState.get(state)
      // A session's primary loop is registered under the turn agent's key
      // (prompt.loop passes the turn agentID, not always "main"), so match every
      // runner owned by this session and interrupt it regardless of key.
      const prefix = `${sessionID}:`
      const keys = [...data.runners.keys()].filter((k) => k.startsWith(prefix))
      if (keys.length === 0) {
        yield* status.set(sessionID, { type: "idle" })
        return
      }
      for (const key of keys) {
        const runner = data.runners.get(key)
        if (runner) yield* runner.cancel
      }
      // onIdle only resets status for the "main" agent key; a turn-agent-keyed
      // loop (e.g. prompt.loop with agentID) leaves status busy on cancel, so
      // reset it here.
      yield* status.set(sessionID, { type: "idle" })
    })

    const cancelSupervisor = Effect.fn("SessionRunState.cancelSupervisor")(function* (
      sessionID: SessionID,
      agentID: string,
    ) {
      const data = yield* InstanceState.get(state)
      const existing = data.runners.get(runnerKey(sessionID, agentID))
      if (!existing || !existing.busy) return
      yield* existing.cancel
      // onIdle only resets status for the "main" agent key; a turn-agent-keyed
      // supervisor loop leaves status busy on cancel, so reset it here.
      yield* status.set(sessionID, { type: "idle" })
    })

    const ensureRunning = Effect.fn("SessionRunState.ensureRunning")(function* (
      sessionID: SessionID,
      agentID: string,
      onInterrupt: Effect.Effect<SessionV1.WithParts>,
      work: Effect.Effect<SessionV1.WithParts>,
    ) {
      return yield* (yield* runner(sessionID, agentID, onInterrupt)).ensureRunning(work)
    })

    const startShell = Effect.fn("SessionRunState.startShell")(function* (
      sessionID: SessionID,
      onInterrupt: Effect.Effect<SessionV1.WithParts>,
      work: Effect.Effect<SessionV1.WithParts>,
      ready?: Latch.Latch,
    ) {
      return yield* (yield* runner(sessionID, "main", onInterrupt))
        .startShell(work, ready)
        .pipe(Effect.catchTag("RunnerBusy", () => Effect.fail(busyError(sessionID))))
    })

    return Service.of({ assertNotBusy, cancel, cancelSupervisor, isRunning, isBusy, ensureRunning, startShell })
  }),
)

const cancelBackgroundJobs = Effect.fn("SessionRunState.cancelBackgroundJobs")(function* (
  background: BackgroundJob.Interface,
  sessionID: SessionID,
) {
  const jobs = yield* background.list()
  const pending = new Set<string>([sessionID])
  const cancelled = new Set<string>()
  const matches = (job: BackgroundJob.Info) => {
    if (job.status !== "running") return false
    if (cancelled.has(job.id)) return false
    if (pending.has(job.id)) return true
    if (typeof job.metadata?.sessionId === "string" && pending.has(job.metadata.sessionId)) return true
    return typeof job.metadata?.parentSessionId === "string" && pending.has(job.metadata.parentSessionId)
  }
  let batch = jobs.filter(matches)
  while (batch.length > 0) {
    yield* Effect.forEach(
      batch,
      (job) =>
        background.cancel(job.id).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              cancelled.add(job.id)
              pending.add(job.id)
              if (typeof job.metadata?.sessionId === "string") pending.add(job.metadata.sessionId)
            }),
          ),
        ),
      { concurrency: "unbounded", discard: true },
    )
    batch = jobs.filter(matches)
  }
})

function busyError(sessionID: SessionID) {
  return new Session.BusyError({ sessionID })
}

const runnerKey = (sessionID: SessionID, agentID: string) => `${sessionID}:${agentID}`

export const node = LayerNode.make({ service: Service, layer: layer, deps: [BackgroundJob.node, SessionStatus.node] })

export * as SessionRunState from "./run-state"
