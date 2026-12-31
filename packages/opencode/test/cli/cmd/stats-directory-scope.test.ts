// regression test -- stats directory scope (SCP).
//
// `horde stats` used to aggregate every session in the store through a raw
// db.select. The default is now the instance directory using the by-id
// admission (own directory or a root ancestor). The explicit --all-sessions
// path keeps the old global aggregate.
//
// Cases pinned:
//   1. scope A counts A's sessions and their messages, not B's
//   2. a child session under A/child whose parent is A counts (ancestor rule)
//   3. the admin path (directory undefined) counts both directories
//   4. --project still filters inside the scoped set

import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { Effect } from "effect"
import { SessionID } from "@opencode-ai/core/session/schema"
import { MessageID } from "@opencode-ai/core/session/schema"
import { MessageTable, SessionTable } from "@opencode-ai/core/session/sql"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { Database as CoreDatabase } from "@opencode-ai/core/database/database"
import {
  useCheckpointHarness,
  resetCheckpointHarness,
  runWithCheckpoint,
  clearDatabase,
} from "../../lib/checkpoint-harness"
import { aggregateSessionStats } from "@/cli/cmd/stats"

type StatsResult = {
  totalSessions: number
  totalMessages: number
  modelUsage: Record<string, { messages: number; cost: number }>
}

const UNIQ = () => `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

const seedStore = Effect.fn("seedStore")(function* (opts: {
  projectID: string
  directoryA: string
  directoryB: string
  suffix: string
}) {
  const { db } = yield* CoreDatabase.Service
  yield* db
    .insert(ProjectTable)
    .values({
      id: opts.projectID as never,
      name: "scope",
      worktree: opts.directoryA as never,
      sandboxes: [],
    })
    .onConflictDoNothing()
    .run()

  const sessions = [
    { id: `ses_a1_${opts.suffix}`, directory: opts.directoryA, parentID: undefined },
    { id: `ses_a2_${opts.suffix}`, directory: opts.directoryA, parentID: undefined },
    // A subagent/worktree child: its own directory differs, its root ancestor is A.
    { id: `ses_ac_${opts.suffix}`, directory: `${opts.directoryA}/child`, parentID: `ses_a1_${opts.suffix}` },
    { id: `ses_b1_${opts.suffix}`, directory: opts.directoryB, parentID: undefined },
  ]

  for (const session of sessions) {
    const id = SessionID.make(session.id)
    const now = Date.now()
    yield* db
      .insert(SessionTable)
      .values({
        id,
        project_id: opts.projectID as never,
        parent_id: session.parentID ? (SessionID.make(session.parentID) as never) : null,
        slug: `scope-${session.id}-${UNIQ()}`,
        directory: session.directory,
        title: session.id,
        version: "test",
        time_created: now,
        time_updated: now,
      })
      .run()
    for (let i = 0; i < 2; i++) {
      yield* db
        .insert(MessageTable)
        .values({
          id: MessageID.make(`${session.id}-m${i}`),
          session_id: id,
          agent_id: "main",
          time_created: now,
          time_updated: now,
          data: {
            role: "user",
            time: { created: now },
            agent: "build",
          } as never,
        })
        .run()
    }
  }
})

describe("aggregateSessionStats directory scope", () => {
  beforeEach(async () => {
    await clearDatabase()
    useCheckpointHarness()
  })
  afterEach(() => {
    resetCheckpointHarness()
  })

  const run = (directory?: string) => {
    const suffix = UNIQ()
    const base = `/tmp/scp-stats-${suffix}`
    return runWithCheckpoint(() =>
      Effect.gen(function* () {
        yield* seedStore({
          projectID: `prj_scope_${suffix}`,
          directoryA: `${base}/a`,
          directoryB: `${base}/b`,
          suffix,
        })
        return (yield* aggregateSessionStats(undefined, undefined, undefined, directory)) as StatsResult
      }) as Effect.Effect<StatsResult, never, never>,
    ) as Promise<StatsResult>
  }

  it("counts only the instance directory, including a root-ancestor child", async () => {
    const suffix = UNIQ()
    const base = `/tmp/scp-stats-${suffix}`
    const result = (await runWithCheckpoint(() =>
      Effect.gen(function* () {
        yield* seedStore({
          projectID: `prj_scope_${suffix}`,
          directoryA: `${base}/a`,
          directoryB: `${base}/b`,
          suffix,
        })
        return (yield* aggregateSessionStats(undefined, undefined, undefined, `${base}/a`)) as StatsResult
      }) as Effect.Effect<StatsResult, never, never>,
    )) as StatsResult

    expect(result.totalSessions).toBe(3)
    expect(result.totalMessages).toBe(6)
  })

  it("counts messages from every agent slice", async () => {
    const suffix = UNIQ()
    const directory = `/tmp/scp-stats-slice-${suffix}`
    const projectID = `prj_slice_${suffix}`
    const sessionID = SessionID.make(`ses_slice_${suffix}`)
    const result = (await runWithCheckpoint(() =>
      Effect.gen(function* () {
        const { db } = yield* CoreDatabase.Service
        const now = Date.now()
        yield* db
          .insert(ProjectTable)
          .values({ id: projectID as never, name: "slice", worktree: directory as never, sandboxes: [] })
          .onConflictDoNothing()
          .run()
        yield* db
          .insert(SessionTable)
          .values({
            id: sessionID,
            project_id: projectID as never,
            slug: `slice-${suffix}`,
            directory,
            title: "slice",
            version: "test",
            time_created: now,
            time_updated: now,
          })
          .run()
        yield* db
          .insert(MessageTable)
          .values({
            id: MessageID.make(`msg_slice_main_${suffix}`),
            session_id: sessionID,
            agent_id: "main",
            time_created: now,
            time_updated: now,
            data: { role: "user", time: { created: now }, agent: "build" } as never,
          })
          .run()
        yield* db
          .insert(MessageTable)
          .values({
            id: MessageID.make(`msg_slice_supervisor_${suffix}`),
            session_id: sessionID,
            agent_id: "general-1",
            time_created: now + 1,
            time_updated: now + 1,
            data: {
              role: "assistant",
              time: { created: now + 1, completed: now + 2 },
              parentID: `msg_slice_main_${suffix}`,
              modelID: "super-model",
              providerID: "super-provider",
              mode: "build",
              agent: "build",
              path: { cwd: directory, root: directory },
              cost: 7,
              tokens: { input: 10, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
              finish: "stop",
            } as never,
          })
          .run()
        return (yield* aggregateSessionStats(undefined, undefined, undefined, directory)) as StatsResult
      }) as Effect.Effect<StatsResult, never, never>,
    )) as StatsResult

    expect(result.totalSessions).toBe(1)
    expect(result.totalMessages).toBe(2)
    expect(result.modelUsage["super-provider/super-model"]).toMatchObject({ messages: 1, cost: 7 })
  })

  it("keeps the global aggregate on the explicit admin path", async () => {
    const result = await run(undefined)
    expect(result.totalSessions).toBe(4)
    expect(result.totalMessages).toBe(8)
  })

  it("applies --project inside the scoped directory", async () => {
    const suffix = UNIQ()
    const base = `/tmp/scp-stats-${suffix}`
    const result = (await runWithCheckpoint(() =>
      Effect.gen(function* () {
        yield* seedStore({
          projectID: `prj_scope_${suffix}`,
          directoryA: `${base}/a`,
          directoryB: `${base}/b`,
          suffix,
        })
        return (yield* aggregateSessionStats(undefined, "scope", undefined, `${base}/b`)) as StatsResult
      }) as Effect.Effect<StatsResult, never, never>,
    )) as StatsResult

    expect(result.totalSessions).toBe(1)
    expect(result.totalMessages).toBe(2)
  })
})
