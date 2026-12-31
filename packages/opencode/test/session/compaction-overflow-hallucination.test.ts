// Regression: native (non-DCP) compaction must never fabricate a cause
// that was not present in the compacted conversation. In particular, when an
// overflow triggers compaction, the auto-injected follow-up message must only
// claim "large media attachments" when the conversation actually contained
// media -- otherwise it hallucinates (upstream compaction.ts:465
// unconditionally blamed media on every overflow; fork ported it verbatim).
import { describe, expect, it } from "bun:test"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { buildCompactContinueText, conversationHadMedia, providerOverflowed } from "../../src/session/compaction"

// Minimal real-shaped messages: conversationHadMedia only inspects `parts`, so
// the projection's `info` is irrelevant here and kept minimal.
const msg = (parts: SessionV1.Part[]): SessionV1.WithParts =>
  ({ info: { role: "user" } as SessionV1.Info, parts }) as unknown as SessionV1.WithParts

const textPart = (text: string): SessionV1.Part => ({ type: "text", text }) as unknown as SessionV1.Part

const filePart = (mime: string): SessionV1.Part => ({ type: "file", mime, url: "file:///x" }) as unknown as SessionV1.Part

describe("native compaction overflow follow-up never fabricates absent content", () => {
  it("does not claim media attachments when the conversation had none (overflow path)", () => {
    const messages = [msg([textPart("just a plain text question")]), msg([textPart("and a plain reply")])]
    const hadMedia = conversationHadMedia(messages)
    expect(hadMedia).toBe(false)
    const text = buildCompactContinueText({ overflow: true, hadMedia })
    expect(text).not.toContain("media attachments")
    expect(text).toContain("Continue if you have next steps")
  })

  it("still explains media when the conversation genuinely contained media (overflow path)", () => {
    const messages = [msg([textPart("here is a screenshot"), filePart("image/png")])]
    const hadMedia = conversationHadMedia(messages)
    expect(hadMedia).toBe(true)
    const text = buildCompactContinueText({ overflow: true, hadMedia })
    expect(text).toContain("media attachments")
  })

  it("does not mention a size limit or media on the non-overflow (auto) path", () => {
    const messages = [msg([textPart("plain")])]
    const hadMedia = conversationHadMedia(messages)
    const text = buildCompactContinueText({ overflow: false, hadMedia })
    expect(text).not.toContain("media attachments")
    expect(text).not.toContain("provider's size limit")
    expect(text).toContain("Continue if you have next steps")
  })

  // G1: a local compaction.max_context threshold is not a provider size limit.
  it("says configured threshold, not provider limit, when no provider overflow error preceded", () => {
    const text = buildCompactContinueText({ overflow: true, hadMedia: true, providerLimit: false, configuredLimit: true })
    expect(text).not.toContain("provider's size limit")
    expect(text).not.toContain("media attachments")
    expect(text).toContain("configured context threshold")
  })

  it("tells a provider overflow from a finished step over the local threshold", () => {
    const at = (id: string, role: string, extra: Record<string, unknown> = {}) =>
      ({ info: { id, role, ...extra }, parts: [] }) as unknown as SessionV1.WithParts
    // Provider error with auto compaction on: the reply has no finish reason.
    expect(providerOverflowed([at("u1", "user"), at("a1", "assistant"), at("u2", "user")], "u2")).toBe(true)
    const errored = at("a1", "assistant", { finish: "error", error: { name: "ContextOverflowError" } })
    expect(providerOverflowed([at("u1", "user"), errored, at("u2", "user")], "u2")).toBe(true)
    // Local threshold: the step finished normally.
    const local = [at("u1", "user"), at("a0", "assistant"), at("a1", "assistant", { finish: "tool-calls" }), at("u2", "user")]
    expect(providerOverflowed(local, "u2")).toBe(false)
    expect(providerOverflowed([at("u1", "user")], "u1")).toBe(true)
  })

  // A finished-step overflow with no max_context in effect is the model's own usable
  // window, not a configured threshold and not a provider error: plain continue text.
  it("keeps the plain text for a local overflow without a configured limit", () => {
    const text = buildCompactContinueText({ overflow: true, hadMedia: false, providerLimit: false, configuredLimit: false })
    expect(text).toBe(
      "Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed.",
    )
  })
})
