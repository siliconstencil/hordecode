export const RRF_K = 60

export function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x))
}

export function adaptiveFtsWeight(avgIdf: number): number {
  // sigmoid centered at 2, scaled to ~0.5..1.5 range: weight = 0.5 + sigmoid(avgIdf-2)
  return 0.5 + sigmoid(avgIdf - 2)
}

export function distanceGate(cosine: number, threshold = 0.35): boolean {
  // true = gated (abstain/filter), cosine below threshold means too distant
  return cosine < threshold
}

export function fuseRrf(ftsRanks: Map<string, number>, vecRanks: Map<string, number>, k = RRF_K): Map<string, number> {
  const allIds = new Set<string>([...ftsRanks.keys(), ...vecRanks.keys()])
  const fused = new Map<string, number>()
  for (const id of allIds) {
    let s = 0
    const fr = ftsRanks.get(id)
    if (fr !== undefined) s += 1 / (k + fr)
    const vr = vecRanks.get(id)
    if (vr !== undefined) s += 1 / (k + vr)
    fused.set(id, s)
  }
  return fused
}

export function fuseRrfWeighted(
  ftsRanks: Map<string, number>,
  vecRanks: Map<string, number>,
  ftsWeight = 1,
  vecWeight = 1,
  k = RRF_K,
): Map<string, number> {
  const allIds = new Set<string>([...ftsRanks.keys(), ...vecRanks.keys()])
  const fused = new Map<string, number>()
  for (const id of allIds) {
    let s = 0
    const fr = ftsRanks.get(id)
    if (fr !== undefined) s += ftsWeight / (k + fr)
    const vr = vecRanks.get(id)
    if (vr !== undefined) s += vecWeight / (k + vr)
    fused.set(id, s)
  }
  return fused
}

// Hordecode-own: MiMo 0.1.12 has no MMR step. The token set of a body is
// built once per candidate and reused for every pairwise comparison.
function tokenSet(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])
}

function jaccardSets(ta: Set<string>, tb: Set<string>): number {
  if (ta.size === 0 && tb.size === 0) return 0
  let inter = 0
  for (const t of ta) if (tb.has(t)) inter++
  const union = ta.size + tb.size - inter
  return union === 0 ? 0 : inter / union
}

function cosineSim(a: Float32Array, b: Float32Array): number {
  let dot = 0
  let na = 0
  let nb = 0
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    dot += a[i]! * b[i]!
    na += a[i]! * a[i]!
    nb += b[i]! * b[i]!
  }
  if (na === 0 || nb === 0) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

export function mmrSelect<T extends { id: string; score: number; body: string; embedding?: Float32Array }>(
  candidates: T[],
  lambda = 0.5,
  k: number = candidates.length,
): T[] {
  if (candidates.length === 0) return []
  const sorted = [...candidates].sort((a, b) => b.score - a.score)
  const cap = Math.min(k, sorted.length, 20)
  // normalize scores to 0..1 for MMR formula
  const maxScore = sorted[0]!.score
  const minScore = sorted[sorted.length - 1]!.score
  const range = maxScore - minScore || 1
  const norm = (s: number) => (s - minScore) / range
  const selected: T[] = []
  const remaining = [...sorted]
  const tokens = new Map<T, Set<string>>()
  const tokensOf = (c: T) => {
    let t = tokens.get(c)
    if (!t) tokens.set(c, (t = tokenSet(c.body)))
    return t
  }
  // first pick highest score
  selected.push(remaining.shift()!)
  while (selected.length < cap && remaining.length > 0) {
    let bestIdx = -1
    let bestMmr = -Infinity
    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i]!
      let maxSim = 0
      for (const sel of selected) {
        let sim = 0
        if (cand.embedding && sel.embedding) sim = cosineSim(cand.embedding, sel.embedding)
        else sim = jaccardSets(tokensOf(cand), tokensOf(sel))
        if (sim > maxSim) maxSim = sim
      }
      const mmr = lambda * norm(cand.score) - (1 - lambda) * maxSim
      if (mmr > bestMmr) {
        bestMmr = mmr
        bestIdx = i
      }
    }
    if (bestIdx === -1) break
    selected.push(remaining.splice(bestIdx, 1)[0]!)
  }
  return selected
}

export function typeBoost(type: string): number {
  if (type === "decision") return 1.25
  if (type === "problem") return 1.15
  return 1.0
}

// Hordecode-own: recency half-life. The former 14 days cut a 100-day-old note to under 1% of a fresh one and lost
// top-1 hits on a labelled note set; 90 days keeps the recency prior (60-120 days measured alike).
export const DECAY_HALF_LIFE_DAYS = 90

export function timeDecay(lastIndexedAt: number, now = Date.now()): number {
  return Math.exp((Math.log(0.5) / (DECAY_HALF_LIFE_DAYS * 24 * 60 * 60 * 1000)) * Math.max(0, now - lastIndexedAt))
}

// Hordecode-own: English function words. They make the OR-joined FTS query match most rows (search p95 about 780 ms
// with them, 160 ms without on 2,850 notes; hit counts within one of each other) and hide the overlap check below.
const STOPWORDS = new Set(
  "a an the of to in on at by for with from and or but if then so as is are was were be been being do does did done how what why when where which who whom whose that this these those it its into about after before than too very can could should would may might will shall not no nor also any all each both few more most other some such only own same s t just there here their them they we you your i me my he she his her him us our over under again further once during while between out up down off above below until against through".split(
    " ",
  ),
)
export function isStopword(token: string): boolean {
  return STOPWORDS.has(token.toLowerCase())
}

export function contentTokens(query: string): string[] {
  const out = (query.match(/[\p{L}\p{N}_]+/gu) ?? []).map((t) => t.toLowerCase()).filter((t) => !STOPWORDS.has(t))
  return [...new Set(out)]
}

// Share of the query's content words that the best of the given bodies contains (substring match, lower-cased).
export function lexicalCoverage(tokens: string[], bodies: string[]): number {
  if (tokens.length === 0) return 1
  let best = 0
  for (const body of bodies) {
    const lower = body.toLowerCase()
    let n = 0
    for (const t of tokens) if (lower.includes(t)) n++
    if (n > best) best = n
  }
  return best / tokens.length
}

// Hordecode-own soft flag: bge-small cosines sit in a compressed 0.5-1 band (BAAI/bge-small-en-v1.5 model card), so no
// cosine cut alone separates "nothing relevant" from a paraphrase. Weak cosine AND under half of the query's content
// words in the best lexical hit flagged 0 of 100 answerable and 71% of 80 unanswerable queries on a labelled set.
export const LOW_CONFIDENCE_COSINE = 0.66
export const LOW_CONFIDENCE_COVERAGE = 0.5
export function isLowConfidence(bestCosine: number, coverage: number): boolean {
  return bestCosine < LOW_CONFIDENCE_COSINE && coverage < LOW_CONFIDENCE_COVERAGE
}

export function floorFilter<T extends { score: number }>(rows: T[], floorRatio: number): T[] {
  if (rows.length === 0) return []
  const sorted = [...rows].sort((a, b) => b.score - a.score)
  const topScore = sorted[0]!.score
  return sorted.filter((r, i) => i === 0 || r.score >= topScore * floorRatio)
}
