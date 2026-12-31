import { describe, expect, test } from "bun:test"
import {
  ACTIVE_LIMIT,
  FINISHED_EXPANDED_LIMIT,
  STALE_MS,
  compareTaskID,
  currentRequestStart,
  isStaleTask,
  taskSidebarRows,
} from "../../src/feature-plugins/sidebar/task"

const user = (created: number) => ({ role: "user", time: { created } })
const assistant = (created: number) => ({ role: "assistant", time: { created } })
const NOW = 1_000_000_000_000
const task = (id: string, status: string, extra: { ended_at?: number | null; last_event_at?: number } = {}) => ({
  id,
  status,
  ended_at: extra.ended_at ?? null,
  last_event_at: extra.last_event_at ?? NOW,
})

describe("task sidebar request boundary (Todo)", () => {
  test("uses the newest user message as the request boundary", () => {
    expect(currentRequestStart([user(100), assistant(150), user(300), assistant(400)])).toBe(300)
  })
  test("returns undefined when the session has no user message", () => {
    expect(currentRequestStart([assistant(100)])).toBeUndefined()
  })
})

describe("task sidebar rows (UXEYE G5)", () => {
  test("natural id order: T2 before T10, T1.2 before T1.10", () => {
    expect(["T10", "T2", "T1"].sort(compareTaskID)).toEqual(["T1", "T2", "T10"])
    expect(["T1.10", "T1.2"].sort(compareTaskID)).toEqual(["T1.2", "T1.10"])
    const rows = taskSidebarRows([task("T10", "open"), task("T2", "open")], NOW, { active: false, finished: false })
    expect(rows.active.map((r) => r.task.id)).toEqual(["T2", "T10"])
  })

  test("finished rows from earlier requests stay (done and abandoned), newest first, bounded", () => {
    const rows = taskSidebarRows(
      [task("T1", "done", { ended_at: 200 }), task("T2", "abandoned", { ended_at: 350 }), task("T3", "in_progress")],
      NOW,
      { active: false, finished: false },
    )
    expect(rows.active.map((r) => r.task.id)).toEqual(["T3"])
    expect(rows.finished.map((t) => t.id)).toEqual(["T2", "T1"])
  })

  test("finished list shows 3, expands to a bounded list", () => {
    const many = Array.from({ length: 30 }, (_, i) => task(`T${i + 1}`, "done", { ended_at: i }))
    const collapsed = taskSidebarRows(many, NOW, { active: false, finished: false })
    expect(collapsed.finished.length).toBe(3)
    expect(collapsed.hiddenFinished).toBe(FINISHED_EXPANDED_LIMIT - 3)
    const open = taskSidebarRows(many, NOW, { active: false, finished: true })
    expect(open.finished.length).toBe(FINISHED_EXPANDED_LIMIT)
    expect(open.hiddenFinished).toBe(0)
  })

  test("active rows are capped with an N more count", () => {
    const many = Array.from({ length: ACTIVE_LIMIT + 4 }, (_, i) => task(`T${i + 1}`, "open"))
    const rows = taskSidebarRows(many, NOW, { active: false, finished: false })
    expect(rows.active.length).toBe(ACTIVE_LIMIT)
    expect(rows.hiddenActive).toBe(4)
    expect(taskSidebarRows(many, NOW, { active: true, finished: false }).active.length).toBe(ACTIVE_LIMIT + 4)
  })

  test("stale active rows (no event for 7 days) are marked and sorted after fresh ones before the cap", () => {
    const old = NOW - STALE_MS - 1
    const stale = Array.from({ length: ACTIVE_LIMIT }, (_, i) => task(`T${i + 1}`, "in_progress", { last_event_at: old }))
    const rows = taskSidebarRows([...stale, task("T99", "open")], NOW, { active: false, finished: false })
    expect(rows.active[0]).toEqual({ task: expect.objectContaining({ id: "T99" }), stale: false })
    expect(rows.active.slice(1).every((r) => r.stale)).toBe(true)
    expect(isStaleTask(task("T1", "done", { last_event_at: old }), NOW)).toBe(false)
    expect(isStaleTask(task("T1", "open", { last_event_at: NOW - STALE_MS + 1000 }), NOW)).toBe(false)
  })
})
