import { describe, expect, test } from "bun:test"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { Schema } from "effect"

const decode = Schema.decodeUnknownSync(ConfigV1.Info)

describe("peer config schema", () => {
  test("peer is absent by default (off)", () => {
    expect(decode({})).toEqual({})
  })

  test("accepts the declared peer keys", () => {
    expect(decode({ peer: { enabled: true, accept: "same-directory", allowlist: ["/work"] } })).toEqual({
      peer: { enabled: true, accept: "same-directory", allowlist: ["/work"] },
    })
  })

  test("rejects an unknown accept value", () => {
    expect(() => decode({ peer: { accept: "everyone" } })).toThrow()
  })
})
