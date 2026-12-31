import { Database, and, eq, desc } from "@opencode-ai/core/storage"
import { Global } from "@opencode-ai/global"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { Flock } from "@opencode-ai/core/util"
import { WorkflowRunTable } from "./workflow.sql"
import { Effect } from "effect"
import { createHash } from "node:crypto"
import path from "path"
import { appendFileSync, mkdirSync, readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs"

type JournalEvent =
  | { t: "agent"; key: string; result: unknown; pass: number }
  | { t: "log"; msg: string; pass: number }
  | { t: "phase"; title: string; pass: number }

const ROOT_DIR = path.join(Global.Path.data, "workflow-journals")

const RUN_ID = /^wf_[0-9A-Za-z-]+$/
const safeRunID = (runID: string) => {
  if (!RUN_ID.test(runID)) throw new Error(`invalid workflow runID: ${JSON.stringify(runID)}`)
  return runID
}

export interface RunSummary {
  runID: string
  sessionID: SessionID
  name: string
  status: string
  running: number
  succeeded: number
  failed: number
  currentPhase?: string
  timeCreated: number
  timeUpdated: number
  error?: string
}

const getRootDir = () => ROOT_DIR

export const acquireRunOwnership = async (
  runID: string,
  input?: { dir?: string; timeoutMs?: number },
) => {
  safeRunID(runID)
  const lease = await Flock.acquire("workflow-run:" + runID, {
    dir: input?.dir ?? path.join(getRootDir(), "locks"),
    timeoutMs: input?.timeoutMs ?? 0,
    baseDelayMs: 1,
    maxDelayMs: 1,
    staleMs: 60_000,
    ownerLiveness: true,
  })
  let released = false
  const release = async () => {
    if (released) return
    released = true
    await lease.release()
  }
  return {
    release,
    [Symbol.asyncDispose]: release,
  }
}

const ensureRootDir = () => {
  mkdirSync(getRootDir(), { recursive: true })
}

const log = (...args: unknown[]) => {
  appendFileSync(
    path.join(getRootDir(), "workflow.log"),
    `[${new Date().toISOString()}] ${args.join(" ")}\n`,
  )
}

type WorkflowRunRow = {
  id: string
  session_id: string
  name: string
  status: string
  running: number
  succeeded: number
  failed: number
  current_phase: string | null
  parent_supervisor_id: string | null
  args: unknown
  script_sha: string | null
  agent_timeout_ms: number | null
  error: string | null
  time_created: number
  time_updated: number
}

export interface WorkflowRecord {
  id: string
  sessionID: SessionID
  name: string
  status: "running" | "completed" | "failed" | "cancelled"
  running: number
  succeeded: number
  failed: number
  currentPhase?: string
  parentSupervisorID?: string
  args?: unknown
  scriptSha?: string
  agentTimeoutMs?: number
  error?: string
  timeCreated: number
  timeUpdated: number
}

const toRecord = (row: WorkflowRunRow): WorkflowRecord => ({
  id: row.id,
  sessionID: row.session_id as SessionID,
  name: row.name,
  status: row.status as WorkflowRecord["status"],
  running: row.running,
  succeeded: row.succeeded,
  failed: row.failed,
  ...(row.current_phase ? { currentPhase: row.current_phase } : {}),
  ...(row.parent_supervisor_id ? { parentSupervisorID: row.parent_supervisor_id } : {}),
  ...(row.args !== null && row.args !== undefined ? { args: row.args } : {}),
  ...(row.script_sha ? { scriptSha: row.script_sha } : {}),
  ...(row.agent_timeout_ms !== null ? { agentTimeoutMs: row.agent_timeout_ms } : {}),
  ...(row.error ? { error: row.error } : {}),
  timeCreated: row.time_created,
  timeUpdated: row.time_updated,
})

function canonical(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map(canonical)
  return Object.fromEntries(
    Object.keys(value as Record<string, unknown>)
      .sort()
      .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
  )
}

export function journalKeyBase(
  prompt: string,
  opts: {
    agentType?: string
    model?: unknown
    schema?: unknown
    phase?: string
    /** Stable identity for a call whose prompt embeds state the call itself changes (a listing of files an
     *  earlier step wrote). When set it replaces the prompt in the key, so resume finds the journaled result. */
    replayKey?: string
    [k: string]: unknown
  },
): string {
  const material = canonical({
    prompt: typeof opts.replayKey === "string" && opts.replayKey ? "replay:" + opts.replayKey : prompt,
    agentType: opts.agentType ?? null,
    model: opts.model ?? null,
    schema: opts.schema ?? null,
    phase: opts.phase ?? null,
  })
  return createHash("sha256").update(JSON.stringify(material)).digest("hex")
}

const WorkflowPersistence = {
  recordStart: (input: {
    runID: string
    sessionID: SessionID
    name: string
    parentSupervisorID: string
    args?: unknown
    scriptSha?: string
    agentTimeoutMs?: number
  }) =>
    Effect.sync(() =>
      Database.use((db) =>
        db
          .insert(WorkflowRunTable)
          .values({
            id: input.runID,
            session_id: input.sessionID,
            name: input.name,
            status: "running",
            running: 0,
            succeeded: 0,
            failed: 0,
            parent_supervisor_id: input.parentSupervisorID,
            args: input.args,
            script_sha: input.scriptSha,
            agent_timeout_ms: input.agentTimeoutMs,
          })
          // Ported from MiMo 0.1.12 packages/opencode/src/workflow/persistence.ts:153-175:
          // a resume re-stamps the current script's sha (the comparison happens in
          // resume() against the pre-launch load), while agent_timeout_ms is
          // overwritten only when the caller supplies an explicit override so an
          // omitted timeout preserves the persisted launch value.
          .onConflictDoUpdate({
            target: WorkflowRunTable.id,
            set: {
              status: "running",
              running: 0,
              succeeded: 0,
              failed: 0,
              script_sha: input.scriptSha ?? null,
              ...(input.agentTimeoutMs !== undefined ? { agent_timeout_ms: input.agentTimeoutMs } : {}),
              error: null,
            },
          })
          .run(),
      ),
    ),

  // Ported from MiMo 0.1.12 packages/opencode/src/workflow/persistence.ts:230-237:
  // overwrite the script body so a resume replaces source.ts instead of appending
  // a duplicate copy of the script.
  writeScript: (runID: string, script: string) =>
    Effect.sync(() => {
      ensureRootDir()
      const dir = path.join(getRootDir(), "scripts", safeRunID(runID))
      mkdirSync(dir, { recursive: true })
      writeFileSync(path.join(dir, "source.ts"), script)
    }),

  load: (runID: string): Effect.Effect<WorkflowRecord | undefined> =>
    Effect.sync(() =>
      Database.use((db) => {
        const row = db
          .select()
          .from(WorkflowRunTable)
          .where(eq(WorkflowRunTable.id, runID))
          .get() as WorkflowRunRow | undefined
        return row ? toRecord(row) : undefined
      }),
    ),

  list: (
    input?: { sessionID?: SessionID },
  ): Effect.Effect<RunSummary[]> =>
    Effect.sync(() =>
      Database.use((db) => {
        const rows = input?.sessionID
          ? db
              .select()
              .from(WorkflowRunTable)
              .where(eq(WorkflowRunTable.session_id, input.sessionID))
              .orderBy(desc(WorkflowRunTable.time_created))
              .all()
          : db.select().from(WorkflowRunTable).orderBy(desc(WorkflowRunTable.time_created)).all()
        return (rows as WorkflowRunRow[]).map((r) => ({
          runID: r.id,
          sessionID: r.session_id as SessionID,
          name: r.name,
          status: r.status,
          running: r.running,
          succeeded: r.succeeded,
          failed: r.failed,
          ...(r.current_phase ? { currentPhase: r.current_phase } : {}),
          timeCreated: r.time_created,
          timeUpdated: r.time_updated,
          ...(r.error ? { error: r.error } : {}),
        }))
      }),
    ),

  recordTerminal: (input: {
    runID: string
    status: "completed" | "failed" | "cancelled"
    error?: string
  }) =>
    Effect.sync(() =>
      Database.use((db) =>
        db
          .update(WorkflowRunTable)
          .set({
            status: input.status,
            error: input.error,
          })
          .where(eq(WorkflowRunTable.id, input.runID))
          .run(),
      ),
    ),

  recordPhase: (input: { runID: string; phase: string }) =>
    Effect.sync(() =>
      Database.use((db) =>
        db
          .update(WorkflowRunTable)
          .set({ current_phase: input.phase })
          .where(eq(WorkflowRunTable.id, input.runID))
          .run(),
      ),
    ),

  flushCounters: (input: {
    runID: string
    running: number
    succeeded: number
    failed: number
  }) =>
    Effect.sync(() =>
      Database.use((db) =>
        db
          .update(WorkflowRunTable)
          .set({
            running: input.running,
            succeeded: input.succeeded,
            failed: input.failed,
          })
          .where(eq(WorkflowRunTable.id, input.runID))
          .run(),
      ),
    ),

  readScript: (runID: string): Effect.Effect<string | undefined> =>
    Effect.sync(() => {
      const dir = path.join(getRootDir(), "scripts", safeRunID(runID))
      const p = path.join(dir, "source.ts")
      if (!existsSync(p)) return undefined
      return readFileSync(p, "utf-8")
    }),

  appendJournal: (runID: string, entry: JournalEvent): Effect.Effect<void> =>
    Effect.sync(() => {
      ensureRootDir()
      const dir = path.join(getRootDir(), "journals", safeRunID(runID))
      mkdirSync(dir, { recursive: true })
      appendFileSync(
        path.join(dir, "journal.jsonl"),
        JSON.stringify(entry) + "\n",
      )
    }),

  appendJournalSync: (
    runID: string,
    entries: JournalEvent[],
  ): Effect.Effect<void> =>
    Effect.sync(() => {
      ensureRootDir()
      const dir = path.join(getRootDir(), "journals", safeRunID(runID))
      mkdirSync(dir, { recursive: true })
      const text = entries.map((e) => JSON.stringify(e)).join("\n") + "\n"
      appendFileSync(path.join(dir, "journal.jsonl"), text)
    }),

  clearJournal: (runID: string): Effect.Effect<void> =>
    Effect.promise(async () => {
      const p = path.join(getRootDir(), "journals", safeRunID(runID), "journal.jsonl")
      await Bun.write(p, "")
    }),

  loadJournal: (
    runID: string,
  ): Effect.Effect<{ pass: number; results: Map<string, unknown> }> =>
    Effect.sync(() => {
      const p = path.join(getRootDir(), "journals", safeRunID(runID), "journal.jsonl")
      if (!existsSync(p)) return { pass: 0, results: new Map() }
      const lines = readFileSync(p, "utf-8").split("\n").filter(Boolean)
      let pass = 0
      const results = new Map<string, unknown>()
      for (const line of lines) {
        try {
          const entry = JSON.parse(line) as JournalEvent
          if (entry.t === "agent" && entry.result !== undefined) {
            results.set(entry.key, entry.result)
            if (entry.pass !== undefined && entry.pass >= pass) pass = entry.pass + 1
          }
          if (entry.t === "phase" && entry.pass >= pass) {
            pass = entry.pass + 1
          }
        } catch {
          // skip corrupt lines
        }
      }
      return { pass, results }
    }),

  cleanup: Effect.sync(() => {
    // journal cleanup on exit
  }),
}

// Hordecode: boot sweep for runs a killed process left `running`. A live run always holds its ownership lease
// (start/resume acquire it before the row is written), so a `running` row whose lease can be taken has no
// owner anywhere and is settled as failed with an "interrupted" note; the journal stays, so it can be resumed.
// MiMo 0.1.12 workflow/persistence.ts has no such sweep; the pattern follows the supervisor orphan settle
// (supervisor/src/registry.ts ORPHAN_ERROR_PREFIX).
export const INTERRUPTED_ERROR =
  "interrupted: the process exited while this run was active. Resume it with the workflow tool (action resume)."

export async function sweepInterruptedRuns(deps: {
  listRunning: () => string[]
  tryAcquire: (runID: string) => Promise<{ release: () => Promise<void> } | undefined>
  // Returns whether the row was still `running` and got settled (a run that finished meanwhile is left alone).
  mark: (runID: string) => boolean
}) {
  const settled: string[] = []
  for (const runID of deps.listRunning()) {
    const lease = await deps.tryAcquire(runID).catch(() => undefined)
    if (!lease) continue
    try {
      if (deps.mark(runID)) settled.push(runID)
    } finally {
      await lease.release().catch(() => undefined)
    }
  }
  return settled
}

// Answers for a run this process does not hold: after a restart, or one another process runs. MiMo 0.1.12
// workflow/runtime.ts reads the in-memory map only, so a restarted process called every earlier run unknown and the
// resume hint in INTERRUPTED_ERROR never reached the agent.
const ELSEWHERE = "This run belongs to another Hordecode process; it can only be waited for or cancelled there."

export function storedStatus(row: WorkflowRecord) {
  return {
    status: row.status,
    agentCount: row.running + row.succeeded + row.failed,
    running: row.running,
    succeeded: row.succeeded,
    failed: row.failed,
    ...(row.currentPhase ? { currentPhase: row.currentPhase } : {}),
    ...(row.error ? { error: row.error } : {}),
    ...(row.status === "running" ? { note: ELSEWHERE } : {}),
  }
}

export function storedOutcome(row: WorkflowRecord) {
  if (row.status === "completed")
    return {
      status: "completed" as const,
      result: null,
      note: "The run finished in an earlier process; its result text is not stored. Resume replays it from the journal.",
    }
  if (row.status === "cancelled") return { status: "cancelled" as const }
  if (row.status === "running") return { status: "failed" as const, error: `Cannot wait for ${row.id}. ${ELSEWHERE}` }
  return { status: "failed" as const, error: row.error ?? "the run failed; no error text was stored" }
}

export const sweepInterruptedRunsInDb = (input?: { lockDir?: string }) =>
  sweepInterruptedRuns({
    listRunning: () =>
      Database.use((db) =>
        (
          db
            .select({ id: WorkflowRunTable.id })
            .from(WorkflowRunTable)
            .where(eq(WorkflowRunTable.status, "running"))
            .all() as { id: string }[]
        )
          .map((r) => r.id)
          .filter((id) => RUN_ID.test(id)),
      ),
    tryAcquire: (runID) => acquireRunOwnership(runID, { dir: input?.lockDir, timeoutMs: 0 }).catch(() => undefined),
    mark: (runID) =>
      Database.use((db) => {
        const result = db
          .update(WorkflowRunTable)
          .set({ status: "failed", running: 0, error: INTERRUPTED_ERROR })
          .where(and(eq(WorkflowRunTable.id, runID), eq(WorkflowRunTable.status, "running")))
          .run() as unknown as { changes?: number } | undefined
        return (result?.changes ?? 0) > 0
      }),
  })

export { WorkflowPersistence }

