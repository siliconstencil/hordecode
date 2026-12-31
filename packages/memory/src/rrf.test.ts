import { describe, expect, test } from "bun:test"
import { floorFilter, fuseRrf, mmrSelect, RRF_K, timeDecay, typeBoost } from "./rrf"

describe("fuseRrf", () => {
  test("id present in both lists has fused score = sum 1/(K+rank) from each", () => {
    const fts = new Map<string, number>([
      ["a", 0],
      ["b", 1],
    ])
    const vec = new Map<string, number>([
      ["a", 1],
      ["b", 0],
    ])
    const fused = fuseRrf(fts, vec)
    const expectedA = 1 / (RRF_K + 0) + 1 / (RRF_K + 1)
    const expectedB = 1 / (RRF_K + 1) + 1 / (RRF_K + 0)
    expect(fused.get("a")!).toBeCloseTo(expectedA, 10)
    expect(fused.get("b")!).toBeCloseTo(expectedB, 10)
    expect(fused.get("a")).toBeCloseTo(fused.get("b")!, 10)
  })

  test("hand-computed expected value with asymmetric ranks", () => {
    const fts = new Map<string, number>([["x", 0]])
    const vec = new Map<string, number>([["x", 2]])
    const fused = fuseRrf(fts, vec)
    const expected = 1 / 60 + 1 / 62
    expect(fused.get("x")!).toBeCloseTo(expected, 10)
    expect(expected).toBeCloseTo(0.03279569892473118, 10)
  })

  test("id present in only one list gets nonzero score from that contribution", () => {
    const fts = new Map<string, number>([["onlyFts", 0]])
    const vec = new Map<string, number>([["onlyVec", 0]])
    const fused = fuseRrf(fts, vec)
    expect(fused.get("onlyFts")!).toBeCloseTo(1 / RRF_K, 10)
    expect(fused.get("onlyVec")!).toBeCloseTo(1 / RRF_K, 10)
    expect(fused.get("onlyFts")!).toBeGreaterThan(0)
  })

  test("final ordering: id highly ranked in BOTH outranks one highly ranked in only one", () => {
    const fts = new Map<string, number>([
      ["both", 0],
      ["onlyFts", 1],
    ])
    const vec = new Map<string, number>([
      ["both", 0],
      ["onlyVec", 1],
    ])
    const fused = fuseRrf(fts, vec)
    const bothScore = fused.get("both")!
    const onlyFtsScore = fused.get("onlyFts")!
    const onlyVecScore = fused.get("onlyVec")!
    expect(bothScore).toBeGreaterThan(onlyFtsScore)
    expect(bothScore).toBeGreaterThan(onlyVecScore)
    expect(bothScore).toBeCloseTo(2 / RRF_K, 10)
    expect(onlyFtsScore).toBeCloseTo(1 / (RRF_K + 1), 10)
  })

  test("empty vecRanks yields only FTS contributions", () => {
    const fts = new Map<string, number>([
      ["a", 0],
      ["b", 1],
    ])
    const fused = fuseRrf(fts, new Map())
    expect(fused.get("a")!).toBeCloseTo(1 / RRF_K, 10)
    expect(fused.get("b")!).toBeCloseTo(1 / (RRF_K + 1), 10)
    expect(fused.size).toBe(2)
  })

  test("empty both yields empty fused", () => {
    expect(fuseRrf(new Map(), new Map()).size).toBe(0)
  })
})

describe("typeBoost / timeDecay / floorFilter (BM25 fallback scoring)", () => {
  test("typeBoost values", () => {
    expect(typeBoost("decision")).toBe(1.25)
    expect(typeBoost("problem")).toBe(1.15)
    expect(typeBoost("free")).toBe(1.0)
    expect(typeBoost("unknown")).toBe(1.0)
  })

  test("timeDecay: now -> 1.0, 90 days -> 0.5, 0 days clamped", () => {
    const now = Date.now()
    expect(timeDecay(now, now)).toBeCloseTo(1.0, 5)
    const halfLifeMs = 90 * 24 * 60 * 60 * 1000
    expect(timeDecay(now - halfLifeMs, now)).toBeCloseTo(0.5, 5)
    expect(timeDecay(now + 1000, now)).toBeCloseTo(1.0, 5)
  })

  test("floorFilter keeps top and those >= top* ratio", () => {
    const rows = [{ score: 10 }, { score: 9 }, { score: 2 }, { score: 1 }]
    const kept = floorFilter(rows, 0.15)
    expect(kept.map((r) => r.score)).toEqual([10, 9, 2])
  })

  test("floorFilter with single row", () => {
    expect(floorFilter([{ score: 5 }], 0.15)).toEqual([{ score: 5 }])
  })

  test("floorFilter empty", () => {
    expect(floorFilter([], 0.15)).toEqual([])
  })

  test("BM25 fallback shape: scoring uses typeBoost*timeDecay and floor", () => {
    const now = Date.now()
    const rows = [
      { path: "a.md", score: 10, type: "decision", last_indexed_at: now },
      { path: "b.md", score: 9, type: "free", last_indexed_at: now },
      { path: "c.md", score: 1, type: "free", last_indexed_at: now },
    ]
    const scored = rows.map((r) => ({ ...r, score: r.score * typeBoost(r.type) * timeDecay(r.last_indexed_at, now) }))
    expect(scored[0]!.score).toBeCloseTo(12.5, 5)
    expect(scored[1]!.score).toBeCloseTo(9, 5)
    const filtered = floorFilter(scored, 0.15)
    expect(filtered.some((r) => r.path === "c.md")).toBe(false)
    expect(filtered.some((r) => r.path === "a.md")).toBe(true)
  })
})

describe("mmrSelect token sets", () => {
  // Reference: the pairwise Jaccard that tokenizes both bodies on every comparison.
  function reference<T extends { id: string; score: number; body: string }>(candidates: T[], lambda: number, k: number): T[] {
    const toks = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])
    const jac = (a: string, b: string) => {
      const ta = toks(a)
      const tb = toks(b)
      if (ta.size === 0 && tb.size === 0) return 0
      let inter = 0
      for (const t of ta) if (tb.has(t)) inter++
      const union = ta.size + tb.size - inter
      return union === 0 ? 0 : inter / union
    }
    const sorted = [...candidates].sort((a, b) => b.score - a.score)
    const cap = Math.min(k, sorted.length, 20)
    const range = sorted[0]!.score - sorted[sorted.length - 1]!.score || 1
    const min = sorted[sorted.length - 1]!.score
    const selected = [sorted.shift()!]
    while (selected.length < cap && sorted.length > 0) {
      let best = -1
      let bestMmr = -Infinity
      sorted.forEach((c, i) => {
        let maxSim = 0
        for (const s of selected) maxSim = Math.max(maxSim, jac(c.body, s.body))
        const m = lambda * ((c.score - min) / range) - (1 - lambda) * maxSim
        if (m > bestMmr) {
          bestMmr = m
          best = i
        }
      })
      selected.push(sorted.splice(best, 1)[0]!)
    }
    return selected
  }

  function corpus(n: number) {
    let seed = 7
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
    return Array.from({ length: n }, (_, i) => ({
      id: String(i),
      score: rnd() * 10,
      body: Array.from({ length: 5 + Math.floor(rnd() * 40) }, () => `w${Math.floor(rnd() * 30)}`).join(" "),
    }))
  }

  test("selection and order equal the pairwise reference", () => {
    for (const n of [1, 2, 7, 25, 50]) {
      const input = corpus(n)
      for (const k of [3, 5, 20]) {
        expect(mmrSelect(input, 0.5, k).map((x) => x.id)).toEqual(reference(input, 0.5, k).map((x) => x.id))
      }
    }
  })

  test("each candidate body is read once, not once per comparison", () => {
    const reads = new Map<string, number>()
    const input = corpus(25).map((c) => ({
      id: c.id,
      score: c.score,
      get body() {
        reads.set(c.id, (reads.get(c.id) ?? 0) + 1)
        return (c as { body: string }).body
      },
    }))
    mmrSelect(input, 0.5, 20)
    for (const n of reads.values()) expect(n).toBe(1)
  })
})
