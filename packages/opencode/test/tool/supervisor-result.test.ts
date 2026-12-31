import { describe, expect, test } from "bun:test"
import { supervisorResultStatusAttr, waitStatus } from "../../src/tool/supervisor-result"

describe("supervisorResultStatusAttr", () => {
  test("success without a reported status omits the attribute", () => {
    expect(supervisorResultStatusAttr({ status: "success" })).toBe("")
  })

  test("success with a reported status keeps it", () => {
    expect(supervisorResultStatusAttr({ status: "success", reportedStatus: "partial" })).toBe(' status="partial"')
  })

  test("timeout keeps its lifecycle status", () => {
    expect(supervisorResultStatusAttr({ status: "timeout" })).toBe(' status="timeout"')
  })

  test("cancelled keeps its lifecycle status", () => {
    expect(supervisorResultStatusAttr({ status: "cancelled" })).toBe(' status="cancelled"')
  })
})

describe("waitStatus", () => {
  test("a run that succeeded but reported failed shows failed", () => {
    expect(waitStatus({ status: "success", reportedStatus: "failed" })).toEqual({
      status: "failed",
      reportedStatus: "failed",
      run_status: "success",
    })
  })

  test("a reported success, no report, or a runtime failure stay as they are", () => {
    expect(waitStatus({ status: "success", reportedStatus: "success" })).toEqual({ status: "success", reportedStatus: "success" })
    expect(waitStatus({ status: "success" })).toEqual({ status: "success" })
    expect(waitStatus({ status: "failure", reportedStatus: "failed" })).toEqual({ status: "failure", reportedStatus: "failed" })
  })
})
