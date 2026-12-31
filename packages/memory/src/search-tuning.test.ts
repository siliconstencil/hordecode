import { describe, expect, test } from "bun:test"
import { buildFtsQuery } from "./fts-query"
import { contentTokens, isLowConfidence, lexicalCoverage, timeDecay, DECAY_HALF_LIFE_DAYS } from "./rrf"

const DAY = 24 * 60 * 60 * 1000

describe("search tuning", () => {
  test("time decay halves every 90 days", () => {
    const now = Date.now()
    expect(DECAY_HALF_LIFE_DAYS).toBe(90)
    expect(timeDecay(now - 90 * DAY, now)).toBeCloseTo(0.5, 5)
    expect(timeDecay(now - 14 * DAY, now)).toBeGreaterThan(0.89)
  })

  test("FTS query drops stopwords, keeps content words", () => {
    expect(buildFtsQuery("how do I fix the timeout of the advisor")).toBe('"fix" OR "timeout" OR "advisor"')
  })

  test("FTS query keeps the original words when every word is a stopword", () => {
    expect(buildFtsQuery("how to do it")).toBe('"how" OR "to" OR "do" OR "it"')
  })

  test("content tokens are lower-cased, de-duplicated, stopword free", () => {
    expect(contentTokens("The Advisor and the advisor timeout")).toEqual(["advisor", "timeout"])
  })

  test("lexical coverage is the best share of query words found in any body", () => {
    const toks = ["advisor", "timeout", "retry", "queue"]
    expect(lexicalCoverage(toks, ["advisor timeout happened", "nothing"])).toBeCloseTo(0.5, 5)
    expect(lexicalCoverage(toks, [])).toBe(0)
    expect(lexicalCoverage([], ["x"])).toBe(1)
  })

  test("low confidence needs a weak best cosine and weak lexical coverage together", () => {
    expect(isLowConfidence(0.6, 0.3)).toBe(true)
    expect(isLowConfidence(0.6, 0.8)).toBe(false)
    expect(isLowConfidence(0.8, 0.1)).toBe(false)
    expect(isLowConfidence(0.65, 0.49)).toBe(true)
    expect(isLowConfidence(0.67, 0.2)).toBe(false)
  })
})
