import { describe, expect, test } from "bun:test"
import { latestAdvisorReview } from "../../src/component/advisor-state"
import { advisorChainRows, advisorPatch, advisorSummary } from "../../src/component/dialog-advisor"
import { dict as en } from "../../src/i18n/en"
import { dict as tr } from "../../src/i18n/tr"

const msg = (id: string, created: number) => ({ id, time: { created } })
const part = (advisor: unknown) => ({ type: "text", metadata: { advisor } })

describe("latestAdvisorReview", () => {
  test("6. the footer hook is true after a fallback served the latest review", () => {
    const review = latestAdvisorReview([msg("m1", 1), msg("m2", 2)], {
      m1: [part({ backup: false, served: "a/x", skipped: [] })],
      m2: [part({ backup: true, served: "b/y", skipped: [{ model: "a/x", reason: "quota or credit exhausted" }] })],
    })
    expect(review?.backup).toBe(true)
    expect(review?.served).toBe("b/y")
    expect(review?.skipped).toEqual([{ model: "a/x", reason: "quota or credit exhausted" }])
  })

  test("the latest review wins: a later primary review turns the label off", () => {
    const review = latestAdvisorReview([msg("m2", 2), msg("m1", 1)], {
      m1: [part({ backup: true, served: "b/y", skipped: [] })],
      m2: [part({ backup: false, served: "a/x", skipped: [] })],
    })
    expect(review?.backup).toBe(false)
  })

  test("a failed review never reports a backup; messages without a review are ignored", () => {
    expect(latestAdvisorReview([msg("m1", 1)], { m1: [part({ backup: true, failed: "a: x", skipped: [] })] })?.backup).toBe(false)
    expect(latestAdvisorReview([msg("m1", 1)], { m1: [{ type: "text" }] })).toBeUndefined()
  })
})

describe("advisorChainRows", () => {
  test("shows model, fallback and the session model, then skipped models with their reason", () => {
    const rows = advisorChainRows(
      { model: "a/x", fallback: "b/y" },
      { backup: true, skipped: [{ model: "a/x", reason: "quota or credit exhausted" }] },
    )
    expect(rows.chain).toBe("Chain: a/x > b/y > session model")
    expect(rows.skipped).toEqual(["Skipped this session: a/x (quota or credit exhausted)"])
  })

  test("without a fallback the chain is the model then the session model", () => {
    expect(advisorChainRows({ model: "a/x" }).chain).toBe("Chain: a/x > session model")
  })

  test("both languages carry the new keys", () => {
    for (const key of ["tui.advisor.chain", "tui.advisor.session_model", "tui.advisor.skipped"]) {
      expect(en[key as keyof typeof en]).toBeTruthy()
      expect(tr[key as keyof typeof tr]).toBeTruthy()
    }
  })
})

describe("fallback row", () => {
  test("shows the backup model, or says the session model serves when unset", () => {
    expect(advisorSummary({ fallback: "b/y" }).fallback).toBe("Backup model: b/y")
    expect(advisorSummary({}).fallback).toBe("Backup model: not set (the session model serves)")
    expect(advisorSummary({ fallback: "  " }).fallback).toBe("Backup model: not set (the session model serves)")
  })

  test("a pick persists to config like the main model and keeps the other keys", () => {
    const patch = advisorPatch({ model: "a/x", sensitivity: "high" }, { fallback: "b/y" }) as {
      experimental: { advisor: Record<string, unknown> }
    }
    expect(patch.experimental.advisor).toEqual({ model: "a/x", sensitivity: "high", fallback: "b/y" })
  })
})
