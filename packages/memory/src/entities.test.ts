
import { describe as d2, expect as e2, test as t2 } from "bun:test"
import { extractEntities as ex2 } from "./entities"
d2("entity extraction bounds (audit H2)", () => {
  t2("apostrophes in prose do not capture a sentence", () => {
    const out = ex2("I don't think it's the AcmeCorp release that broke, it's the 'cache-layer' flag")
    e2(out.every((x) => x.length <= 60)).toBe(true)
    e2(out.map((x) => x.toLowerCase())).toContain("cache-layer")
    e2(out.some((x) => x.includes("t think"))).toBe(false)
  })
})
