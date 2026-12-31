import { describe, expect, test } from "bun:test"
import { computeStatus } from "./service"

describe("computeStatus", () => {
  test("empty rows -> zero counts", () => {
    const s = computeStatus([], Date.now())
    expect(s.fileCounts.total).toBe(0)
    expect(s.vectorCount).toBe(0)
    expect(s.health.warn).toBe(0)
    expect(s.health.stale).toBe(0)
    expect(s.lastReconcileAt).toBe(null)
  })

  test("counts by scope and type", () => {
    const now = Date.now()
    const rows = [
      { scope: "global", type: "concept", last_indexed_at: now, embedding: Buffer.from([1]) },
      { scope: "global", type: "concept", last_indexed_at: now, embedding: null },
      { scope: "projects", type: "decision", last_indexed_at: now, embedding: Buffer.from([1]) },
    ]
    const s = computeStatus(rows, now)
    expect(s.fileCounts.total).toBe(3)
    expect(s.fileCounts.byScope["global"]).toBe(2)
    expect(s.fileCounts.byScope["projects"]).toBe(1)
    expect(s.fileCounts.byType["concept"]).toBe(2)
    expect(s.vectorCount).toBe(2)
  })

  test("health WARN 48h STALE 72h thresholds", () => {
    const now = Date.now()
    const h = 60 * 60 * 1000
    const rows = [
      { scope: "global", type: "t", last_indexed_at: now - 10 * h, embedding: null },
      { scope: "global", type: "t", last_indexed_at: now - 50 * h, embedding: null },
      { scope: "global", type: "t", last_indexed_at: now - 80 * h, embedding: null },
    ]
    const s = computeStatus(rows, now)
    expect(s.health.warn).toBe(1)
    expect(s.health.stale).toBe(1)
    // A recent index pass exists (10h), so old unchanged rows raise no warning.
    expect(s.warnings.length).toBe(0)
  })

  test("lastReconcileAt is max last_indexed_at", () => {
    const now = Date.now()
    const rows = [
      { scope: "global", type: "t", last_indexed_at: 100, embedding: null },
      { scope: "global", type: "t", last_indexed_at: 300, embedding: null },
      { scope: "global", type: "t", last_indexed_at: 200, embedding: null },
    ]
    const s = computeStatus(rows, now)
    expect(s.lastReconcileAt).toBe(300)
  })

  test("warns only when nothing was indexed for over 72h", () => {
    const now = Date.now()
    const rows = [{ scope: "global", type: "t", last_indexed_at: now - 100 * 60 * 60 * 1000, embedding: null }]
    const s = computeStatus(rows, now)
    expect(s.warnings[0]).toContain("nothing indexed for 100h")
  })

  test("embedding defaults to 'unavailable' when caller passes nothing", () => {
    const s = computeStatus([], Date.now())
    expect(s.embedding).toBe("unavailable")
  })

  test("embedding reflects caller-supplied state", () => {
    const s = computeStatus([], Date.now(), "ready")
    expect(s.embedding).toBe("ready")
    const d = computeStatus([], Date.now(), "disabled")
    expect(d.embedding).toBe("disabled")
  })
})

describe("computeStatus backlog and FTS rebuild", () => {
  const row = (embedding: Buffer | null) => ({ scope: "projects", type: "note", last_indexed_at: 0, embedding })
  test("files without a vector are counted and named when embeddings are ready", () => {
    const status = computeStatus([row(Buffer.from([1])), row(null), row(null)], 0, "ready")
    expect(status.embeddingPending).toBe(2)
    expect(status.warnings.some((w) => w.includes("2 of 3 file(s) wait for a vector"))).toBe(true)
  })
  test("no backlog warning while embeddings are off", () => {
    const status = computeStatus([row(null)], 0, "disabled")
    expect(status.warnings.some((w) => w.includes("wait for a vector"))).toBe(false)
  })
  test("a running FTS rebuild is reported", () => {
    const status = computeStatus([], 0, "ready", null, "disabled", true)
    expect(status.ftsRebuilding).toBe(true)
    expect(status.warnings.some((w) => w.includes("keyword index is rebuilding"))).toBe(true)
  })
})

describe("status truth (area plan item 2)", () => {
  test("backlog splits missing and outdated vectors; recall and missing files counted", () => {
    const now = Date.now()
    const v = Buffer.alloc(8)
    const rows = [
      { scope: "g", type: "t", last_indexed_at: now, embedding: null },
      { scope: "g", type: "t", last_indexed_at: now, embedding: v, embedding_stale: 1, hit_count: 2 },
      { scope: "g", type: "t", last_indexed_at: now, embedding: v, embedding_stale: 0, hit_count: 0 },
    ]
    const s = computeStatus(rows, now, "ready", null, "disabled", false, 4)
    expect(s.statusVersion).toBe(2)
    expect(s.embeddingBacklog).toEqual({ missing: 1, stale: 1 })
    expect(s.embeddingPending).toBe(2)
    expect(s.recall).toEqual({ recalled: 1, never: 2 })
    expect(s.health.missing).toBe(4)
    expect(s.lastIndexedAt).toBe(now)
    expect(s.warnings.some((w) => w.includes("1 missing, 1 outdated"))).toBe(true)
  })
})
