import { describe, expect, test } from "bun:test"
import { autoReplyPermission, isForcedRequest, offersAlways } from "../../src/util/permission-auto"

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

describe("offersAlways", () => {
  test("an ordinary ask offers Allow always", () => {
    expect(offersAlways({ permission: "bash" })).toBe(true)
  })

  test("webfetch_local is forced yet offers Allow always for its address", () => {
    expect(offersAlways({ permission: "webfetch_local", forced: true })).toBe(true)
  })

  test("a forced ask such as bash_delete offers only once and reject", () => {
    expect(offersAlways({ permission: "bash_delete", forced: true })).toBe(false)
  })

  test("a push and an answer for a child are agreed to one at a time", () => {
    expect(offersAlways({ permission: "bash_publish", forced: true })).toBe(false)
    expect(offersAlways({ permission: "session_approval", forced: true })).toBe(false)
  })

  test("webfetch_local in auto mode is still not answered", () => {
    const replies: string[] = []
    autoReplyPermission({ mode: "auto", permission: { permission: "webfetch_local", forced: true }, reply: (r) => replies.push(r) })
    expect(replies).toEqual([])
  })
})
