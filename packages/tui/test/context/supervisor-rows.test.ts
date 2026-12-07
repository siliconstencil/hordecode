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
})
