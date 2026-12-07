import { describe, expect, it } from "bun:test"
import { dedupeSupervisors } from "../../src/context/supervisor-rows"

describe("dedupeSupervisors", () => {
  it("keeps one row per session/supervisor pair and prefers the newest copy", () => {
    const rows = dedupeSupervisors([
      { session_id: "ses_child", supervisor_id: "general-1", time_updated: 10, status: "completed" },
      { session_id: "ses_child", supervisor_id: "general-1", time_updated: 20, status: "running" },
      { session_id: "ses_other", supervisor_id: "general-1", time_updated: 5, status: "running" },
    ])
    expect(rows).toHaveLength(2)
    expect(rows.find((row) => row.session_id === "ses_child")?.status).toBe("running")
  })

  it("prefers a hydrated row over a newer fallback row", () => {
    const rows = dedupeSupervisors([
      { session_id: "ses_child", supervisor_id: "general-1", time_updated: 99, agent: "unknown", description: "" },
      { session_id: "ses_child", supervisor_id: "general-1", time_updated: 10, agent: "general", description: "task" },
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.agent).toBe("general")
  })

  it("prefers a hydrated row over a fallback row when time is tied", () => {
    const rows = dedupeSupervisors([
      { session_id: "ses_child", supervisor_id: "general-1", time_updated: 10, agent: "unknown" },
      { session_id: "ses_child", supervisor_id: "general-1", time_updated: 10, agent: "general" },
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.agent).toBe("general")
  })

  it("prefers a hydrated row with undefined time over a fallback with a time", () => {
    const rows = dedupeSupervisors([
      { session_id: "ses_child", supervisor_id: "general-1", time_updated: 99, agent: "unknown" },
      { session_id: "ses_child", supervisor_id: "general-1", agent: "general" },
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.agent).toBe("general")
  })

  it("keeps the first row when two hydrated rows have undefined time", () => {
    const rows = dedupeSupervisors([
      { session_id: "ses_child", supervisor_id: "general-1", agent: "general", description: "first" },
      { session_id: "ses_child", supervisor_id: "general-1", agent: "general", description: "second" },
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.description).toBe("first")
  })
})
