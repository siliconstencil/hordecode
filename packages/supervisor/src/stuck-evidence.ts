import { Database, sql } from "@opencode-ai/core/storage"
import { hasLiveWork, type StuckEvidence } from "./stuck-liveness"
import { DEFAULT_LIVENESS_ABANDON_MS, DEFAULT_LIVENESS_STALL_MS, deriveLiveness, type Liveness, type Supervisor } from "./schema"

// In-flight work of a session, read from the part and message rows the engine already writes.
// Only rows owned by the scanning instance are trusted: a running tool part left by a dead
// process stays "running" forever, so foreign rows keep the activity-only verdict.
export interface StuckEvidenceInput {
  sessionID: string
  instanceID: string
  owned: boolean
  now: number
  cutoff: number
}

// Effective deadline of a running tool call, from its own input. Mirrors the tool defaults:
// shell 2 min (opencode/src/tool/shell.ts), supervisor wait/run 10 min (tool/supervisor.ts),
// webfetch 30 s capped at 2 min (tool/webfetch.ts). Other tools declare none.
export function toolDeadlineMs(name: string, input: any): number | undefined {
  if (name === "bash" || name === "shell") return typeof input?.timeout === "number" ? input.timeout : 120_000
  if (name === "supervisor") {
    const op = input?.operation
    if (op?.action === "wait" || op?.action === "run") return typeof op.timeout_ms === "number" ? op.timeout_ms : 600_000
    return undefined
  }
  if (name === "webfetch") return Math.min((typeof input?.timeout === "number" ? input.timeout : 30) * 1000, 120_000)
  return undefined
}

export const readStuckEvidence = (input: StuckEvidenceInput): StuckEvidence =>
  input.owned ? Database.use((db) => readStuckEvidenceWith(db, input)) : { ownedByThisInstance: false, liveChildren: 0 }

export function readStuckEvidenceWith(db: { all: <T>(q: any) => T[] }, input: StuckEvidenceInput): StuckEvidence {
  if (!input.owned) return { ownedByThisInstance: false, liveChildren: 0 }
  {
    const toolFor = (id: string) =>
      db.all<{ name: string; started: number; input: string | null }>(sql`
        SELECT json_extract(data, '$.tool') AS name, json_extract(data, '$.state.time.start') AS started,
          json_extract(data, '$.state.input') AS input
        FROM part
        WHERE session_id = ${id} AND json_extract(data, '$.type') = 'tool'
          AND json_extract(data, '$.state.status') = 'running'
        ORDER BY started DESC LIMIT 1`)[0]
    const tool = toolFor(input.sessionID)
    // Only the newest assistant message counts: an older unfinished one is a crash leftover.
    const model = db.all<{ created: number; completed: number | null }>(sql`
      SELECT json_extract(data, '$.time.created') AS created, json_extract(data, '$.time.completed') AS completed
      FROM message
      WHERE session_id = ${input.sessionID} AND json_extract(data, '$.role') = 'assistant'
      ORDER BY created DESC LIMIT 1`)[0]
    const children = db.all<{ session_id: string; at: number }>(sql`
      SELECT r.session_id AS session_id, COALESCE(r.last_activity_time, r.last_turn_time) AS at
      FROM supervisor_registry r JOIN session s ON s.id = r.session_id
      WHERE s.parent_id = ${input.sessionID} AND r.status = 'running' AND r.instance_id = ${input.instanceID}`)
    const liveChildren = children.filter((c) => c.at > input.cutoff || toolFor(c.session_id) !== undefined).length
    return {
      ownedByThisInstance: true,
      tool: tool?.started
        ? { name: tool.name, ageMs: input.now - tool.started, deadlineMs: toolDeadlineMs(tool.name, tool.input ? JSON.parse(tool.input) : undefined) }
        : undefined,
      modelAgeMs: model?.created && model.completed == null ? input.now - model.created : undefined,
      liveChildren,
    }
  }
}

// The one liveness verdict for everything that reports a supervisor: the stall watchdog, the fleet views, `session
// status` and the roster. Departure from MiMo 0.1.12 actor/schema.ts deriveLiveness (activity time only), which called
// a child inside a long command, or a parent waiting on a working child, stalled and later idle.
export function liveness(
  supervisor: Pick<Supervisor, "sessionID" | "status" | "lastOutcome" | "lastActivityTime" | "time" | "instanceID">,
  options: {
    now: number
    // The registry instance of this process; work of another process is judged by its activity time only.
    instanceID?: string
    stallMs?: number
    abandonMs?: number
    read?: (input: StuckEvidenceInput) => StuckEvidence
  },
): Liveness {
  const stallMs = options.stallMs ?? DEFAULT_LIVENESS_STALL_MS
  const byAge = deriveLiveness(supervisor, options.now, stallMs, options.abandonMs ?? DEFAULT_LIVENESS_ABANDON_MS)
  if (byAge === "progressing" || (supervisor.status !== "running" && supervisor.status !== "pending")) return byAge
  if (!options.instanceID || supervisor.instanceID !== options.instanceID) return byAge
  try {
    const evidence = (options.read ?? readStuckEvidence)({
      sessionID: supervisor.sessionID,
      instanceID: options.instanceID,
      owned: true,
      now: options.now,
      cutoff: options.now - stallMs,
    })
    return hasLiveWork(evidence) ? "progressing" : byAge
  } catch {
    return byAge
  }
}
