import { describe, expect, test } from "bun:test"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { nonInteractiveRejection } from "../../../src/cli/cmd/run"

describe("horde run: rejected permission ask", () => {
  test("every refused ask carries a correction so the turn continues", () => {
    const bash = nonInteractiveRejection("bash", ["rm -rf __pycache__"])
    expect(bash).toContain("bash (rm -rf __pycache__)")
    expect(bash).toContain("non-interactive run")
    expect(bash).toContain("Continue without this action")
    expect(nonInteractiveRejection("external_directory", [])).toStartWith("Non-interactive run: permission for external_directory was refused")
    expect(nonInteractiveRejection("webfetch_local", ["x"])).toStartWith("Non-interactive run: ")
  })

  test("webfetch_local keeps its own guidance", () => {
    expect(nonInteractiveRejection("webfetch_local", ["127.0.0.1:80"])).toContain("HORDECODE_WEBFETCH_ALLOW_LOCAL=1")
  })

  test("a doom_loop ask is rejected without a message so the repeating call still stops", () => {
    expect(nonInteractiveRejection("doom_loop", ["bash"])).toBeUndefined()
  })

  test("a correction is not the RejectedError that ends the step", () => {
    // processor.ts blocks the loop only on PermissionV1.RejectedError; a reject with a message
    // resolves as CorrectedError (permission/index.ts reply), which becomes a tool error result.
    const error = new PermissionV1.CorrectedError({ feedback: nonInteractiveRejection("bash", ["ls"])! })
    expect(error instanceof PermissionV1.RejectedError).toBe(false)
    expect(error.message).toContain("Continue without this action")
  })
})
