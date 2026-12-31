import { describe, it, expect, beforeEach, afterEach } from "bun:test"
import { Effect } from "effect"
import { Scheduler, layer as schedLayer } from "../src/scheduler"
import {
  getSessionCronTasks,
  clearSessionCronTasks,
  writeSessionCronTasks,
  writeCronTasks,
  readCronTasks,
} from "../src/cron-task"
import * as LoopState from "../src/loop-state"
import { mkdir, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { mkdtempSync } from "fs"

const dirs: string[] = []

const mkDir = async () => {
  const d = mkdtempSync(join(tmpdir(), "cron-p7-"))
  dirs.push(d)
  await mkdir(join(d, ".hordecode"), { recursive: true })
  return d
}

const withSched = <A>(fn: (s: any) => Effect.Effect<A>) =>
  Effect.runPromise(
    Effect.provide(
      Effect.gen(function* () {
        const s = yield* Scheduler
        return yield* fn(s)
      }),
      schedLayer,
    ),
  )

const startSession = (dir: string, sessionID: string, fires: string[]) =>
  withSched((s) =>
    s.start({
      workspaceRoot: dir,
      sessionID,
      isLoading: () => false,
      isKilled: () => false,
      onFire: (t: { id: string }) => fires.push(t.id),
      onLoopEnded: () => {},
      dir,
    }),
  )

const stopSched = () => withSched((s) => s.stop())

const tickAt = async (offset = 300_000) => {
  const orig = Date.now
  const fake = orig() + offset
  // @ts-ignore test clock
  Date.now = () => fake
  try {
    await withSched((s) => s.tickOnce())
  } finally {
    Date.now = orig
  }
}

beforeEach(() => {
  LoopState.clearAllLoopStates()
  clearSessionCronTasks()
})

afterEach(async () => {
  await stopSched().catch(() => undefined)
  clearSessionCronTasks()
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true }).catch(() => undefined)
})

describe("session-scoped cron isolation", () => {
  it("fires only in the creator session and re-attaches when the creator restarts", async () => {
    const dir = await mkDir()
    const fires: string[] = []
    await startSession(dir, "p7-A", fires)
    const t = (await withSched((s) =>
      s.add({
        session_id: "p7-A",
        cron: "* * * * *",
        prompt: "p7 a prompt",
        recurring: true,
        durable: false,
      }),
    )) as { id: string }

    await startSession(dir, "p7-B", fires)
    await tickAt()
    expect(fires).toEqual([])
    expect(getSessionCronTasks().some((x) => x.id === t.id)).toBe(true)

    // Switch back in the same process: the scheduler re-binds to A.
    await startSession(dir, "p7-A", fires)
    await tickAt()
    expect(fires.filter((x) => x === t.id)).toHaveLength(1)

    await stopSched()
    clearSessionCronTasks()
    await startSession(dir, "p7-B", fires)
    await tickAt()
    expect(fires.filter((x) => x === t.id)).toHaveLength(1)

    await stopSched()
    clearSessionCronTasks()
    await startSession(dir, "p7-A", fires)
    await tickAt()
    expect(fires.filter((x) => x === t.id)).toHaveLength(2)
  })

  it("keeps a session task without a creator dormant", async () => {
    const dir = await mkDir()
    const fires: string[] = []
    await Effect.runPromise(
      writeSessionCronTasks(
        [
          {
            id: "p7-legacy",
            cron: "* * * * *",
            prompt: "legacy prompt",
            createdAt: Date.now() - 120_000,
            recurring: false,
          },
        ],
        dir,
      ),
    )
    await startSession(dir, "p7-A", fires)
    await tickAt()
    expect(fires).toEqual([])
    expect(getSessionCronTasks().some((x) => x.id === "p7-legacy")).toBe(true)
  })

  it("still fires durable project tasks from any session", async () => {
    const dir = await mkDir()
    const fires: string[] = []
    await startSession(dir, "p7-B", fires)
    const t = (await withSched((s) =>
      s.add({
        session_id: "p7-A",
        cron: "* * * * *",
        prompt: "durable prompt",
        recurring: false,
        durable: true,
      }),
    )) as { id: string }
    await tickAt()
    expect(fires).toContain(t.id)
  })

  it("holds durable missed tasks while canFire is false and fires them once released", async () => {
    const dir = await mkDir()
    const fires: string[] = []
    const task = {
      id: "p7-boot-hold",
      cron: "* * * * *",
      prompt: "durable boot hold",
      createdAt: Date.now() - 120_000,
      recurring: false,
      durable: true,
      createdBySessionId: "p7-A",
    }
    await Effect.runPromise(writeCronTasks([task], dir))
    await withSched((s) =>
      s.start({
        workspaceRoot: dir,
        sessionID: "__file_cron__",
        isLoading: () => false,
        isKilled: () => false,
        onFire: (t: { id: string }) => fires.push(t.id),
        onLoopEnded: () => {},
        dir,
        canFire: () => false,
      }),
    )
    await tickAt()
    expect(fires).toEqual([])
    const held = await Effect.runPromise(readCronTasks(dir))
    expect(held.find((x) => x.id === task.id)?.failedAt).toBeUndefined()
    expect(held.find((x) => x.id === task.id)?.attempts).toBeUndefined()

    await startSession(dir, "p7-A", fires)
    await tickAt()
    expect(fires.filter((x) => x === task.id)).toHaveLength(1)
  })

  it("does not let session B cancel session A's loop with the same prompt", async () => {
    const dir = await mkDir()
    const fires: string[] = []
    await startSession(dir, "p7-A", fires)
    const a = (await withSched((s) =>
      s.armLoop({
        prompt: "same loop prompt",
        delay_seconds: 60,
        reason_length: 1,
        session_id: "p7-A",
      }),
    )) as { id: string } | null
    expect(a).not.toBeNull()
    await startSession(dir, "p7-B", fires)
    await withSched((s) =>
      s.armLoop({
        prompt: "same loop prompt",
        delay_seconds: 60,
        reason_length: 1,
        session_id: "p7-B",
      }),
    )
    expect(getSessionCronTasks().some((x) => x.id === a!.id)).toBe(true)
  })

  it("persists a separate loop state for each session", async () => {
    const dir = await mkDir()
    const fires: string[] = []
    await startSession(dir, "p7b-A", fires)
    const a = await withSched((s) =>
      s.armLoop({
        prompt: "shared loop state",
        delay_seconds: 60,
        reason_length: 1,
        session_id: "p7b-A",
      }),
    )
    expect(a).not.toBeNull()
    await startSession(dir, "p7b-B", fires)
    const b = await withSched((s) =>
      s.armLoop({
        prompt: "shared loop state",
        delay_seconds: 60,
        reason_length: 1,
        session_id: "p7b-B",
      }),
    )
    expect(b).not.toBeNull()
    const states = await Effect.runPromise(LoopState.readLoopStates(dir))
    const shared = states.filter((s) => s.prompt === "shared loop state")
    expect(shared).toHaveLength(2)
    expect(shared.map((s) => s.createdBySessionId).sort()).toEqual(["p7b-A", "p7b-B"])
  })

  it("does not let a new session claim a legacy loop state on arm", async () => {
    const dir = await mkDir()
    LoopState.setLoopState({
      prompt: "legacy shared",
      startedAt: 1,
      lastScheduledFor: 2,
      keepaliveStrikes: 0,
      clampedDelaySeconds: 60,
    })
    await startSession(dir, "p7b-C", [])
    await withSched((s) =>
      s.armLoop({
        prompt: "legacy shared",
        delay_seconds: 60,
        reason_length: 1,
        session_id: "p7b-C",
      }),
    )
    const states = await Effect.runPromise(LoopState.readLoopStates(dir))
    const same = states.filter((s) => s.prompt === "legacy shared")
    expect(same.some((s) => s.createdBySessionId === undefined)).toBe(true)
    expect(same.some((s) => s.createdBySessionId === "p7b-C")).toBe(true)
  })
})
