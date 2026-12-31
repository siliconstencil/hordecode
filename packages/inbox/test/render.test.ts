import { describe, expect, test } from "bun:test"
import { cleanFailureText, renderSupervisorNotification } from "../src/render"

const base = {
  supervisorID: "sup-1",
  description: "general",
  status: "completed" as const,
  result: "done",
}

describe("renderSupervisorNotification status line", () => {
  test("omits the Status line when the child reports no status", () => {
    const text = renderSupervisorNotification(base)
    expect(text).toContain('Background supervisor "general" (supervisor_id: sup-1) completed.')
    expect(text).toContain("Result: done")
    expect(text).not.toContain("Status:")
    expect(text).not.toContain("unknown")
  })

  test("keeps a lowercased Status line when the child reports success", () => {
    const text = renderSupervisorNotification({ ...base, reportedStatus: "Success" })
    expect(text).toContain("\nStatus: success\n")
    expect(text).not.toContain("Status: Success")
  })

  test("keeps a lowercased Status line when the child reports partial", () => {
    const text = renderSupervisorNotification({ ...base, reportedStatus: "Partial" })
    expect(text).toContain('Background supervisor "general" (supervisor_id: sup-1) completed.')
    expect(text).toContain("\nStatus: partial\n")
  })

  test("failed is finished with its status and never says completed", () => {
    const text = renderSupervisorNotification({ ...base, reportedStatus: "failed", reportedSummary: "broke" })
    expect(text).toContain(
      'Background supervisor "general" (supervisor_id: sup-1) finished (status: failed).\nSummary: broke\nResult: done',
    )
    expect(text).not.toContain("completed")
    expect(text).not.toContain("Status:")
  })

  test("blocked is finished with its status and never says completed", () => {
    const text = renderSupervisorNotification({ ...base, reportedStatus: "Blocked" })
    expect(text).toContain('Background supervisor "general" (supervisor_id: sup-1) finished (status: blocked).')
    expect(text).not.toContain("completed")
    expect(text).not.toContain("Status:")
  })

  test("an unrecognized status ends with no fabricated status", () => {
    const text = renderSupervisorNotification({ ...base, reportedStatus: "weird" })
    expect(text).toContain('Background supervisor "general" (supervisor_id: sup-1) ended (status not reported).')
    expect(text).not.toContain("completed")
    expect(text).not.toContain("Status:")
    expect(text).not.toContain("weird")
  })

  test("no blank line is left behind when the Status line is omitted", () => {
    const text = renderSupervisorNotification({ ...base, reportedSummary: "did work" })
    expect(text).toContain("completed.\nSummary: did work\nResult: done")
    expect(text).not.toContain("completed.\n\n")
  })

  test("summary and status keep their order when both are present", () => {
    const text = renderSupervisorNotification({ ...base, reportedStatus: "partial", reportedSummary: "half" })
    expect(text).toContain("completed.\nStatus: partial\nSummary: half\nResult: done")
  })

  test("completed notification ends with the tree cost when provided", () => {
    const text = renderSupervisorNotification({ ...base, cost: 0.1234 })
    expect(text).toContain("Result: done\nCost: $0.1234\n</supervisor-notification>")
  })

  test("failed notification carries only the clean budget message, never the wrapper or stack", () => {
    const text = renderSupervisorNotification({
      supervisorID: "s",
      description: "d",
      status: "failed",
      error:
        "Error: Supervisor assistant failed: UnknownError: Budget exhausted: this session tree has used $1.8000 of its $1.50 limit.\n    at Supervisor.runAgentLoop (/$bunfs/root/chunk-2r1qkggk.js:102:4066)",
    })
    expect(text).toContain(
      "Error: Budget exhausted: this session tree has used $1.8000 of its $1.50 limit.\n</supervisor-notification>",
    )
    expect(text).not.toContain("Supervisor assistant failed")
    expect(text).not.toContain("bunfs")
  })

  test("cleanFailureText keeps one line and drops wrapper prefixes", () => {
    expect(cleanFailureText("Error: Error: boom\n    at x")).toBe("boom")
    expect(cleanFailureText("Supervisor assistant failed: APIError: credit balance is too low")).toBe(
      "credit balance is too low",
    )
    expect(cleanFailureText("boom")).toBe("boom")
  })

  test("failed notification carries the cost too, but a missing cost adds no line", () => {
    expect(
      renderSupervisorNotification({ supervisorID: "s", description: "d", status: "failed", error: "boom", cost: 1 }),
    ).toContain("Error: boom\nCost: $1.0000")
    expect(renderSupervisorNotification(base)).not.toContain("Cost:")
  })
})
