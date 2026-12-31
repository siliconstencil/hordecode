import { describe, expect, test } from "bun:test"
import { guardTargetSession } from "./session-visibility"

describe("guardTargetSession", () => {
  test("lets a root session through without reading supervisors", async () => {
    let reads = 0
    await guardTargetSession({ id: "ses_root", parentID: null }, async () => {
      reads += 1
      return []
    })
    expect(reads).toBe(0)
  })

  test("refuses a runtime-spawned child host", async () => {
    await expect(
      guardTargetSession({ id: "ses_writer", parentID: "ses_parent" }, async () => [
        { mode: "subagent", agent: "checkpoint-writer" },
      ]),
    ).rejects.toThrow(/Cannot open session: .*runtime-spawned checkpoint-writer/)
  })

  test("allows a peer child conversation", async () => {
    await guardTargetSession({ id: "ses_peer", parentID: "ses_parent" }, async () => [
      { mode: "peer", agent: "build" },
    ])
  })

  test("fails closed when supervisor rows cannot be read", async () => {
    await expect(
      guardTargetSession({ id: "ses_child", parentID: "ses_parent" }, async () => {
        throw new Error("boom")
      }),
    ).rejects.toThrow(/Cannot open session: could not verify/)
  })
})
