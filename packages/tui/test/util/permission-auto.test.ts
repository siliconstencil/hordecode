import { describe, expect, test } from "bun:test"
import { autoReplyPermission, isForcedRequest } from "../../src/util/permission-auto"

describe("autoReplyPermission", () => {
  test("does not reply to a forced ask in auto mode", () => {
    const replies: string[] = []
    autoReplyPermission({ mode: "auto", permission: { forced: true }, reply: (reply) => replies.push(reply) })
    expect(replies).toEqual([])
  })

  test("auto-replies once to a non-forced ask in auto mode", () => {
    const replies: string[] = []
    autoReplyPermission({ mode: "auto", permission: {}, reply: (reply) => replies.push(reply) })
    expect(replies).toEqual(["once"])
  })

  test("does not reply outside auto mode", () => {
    const replies: string[] = []
    autoReplyPermission({ mode: "careful", permission: {}, reply: (reply) => replies.push(reply) })
    expect(replies).toEqual([])
  })
})

describe("isForcedRequest", () => {
  test("only trusts the flag", () => {
    expect(isForcedRequest({ forced: true })).toBe(true)
    expect(isForcedRequest({ permission: "memory_forget" })).toBe(false)
  })
})
