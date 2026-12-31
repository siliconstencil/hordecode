import { contentTokens } from "./rrf"

// Lower-casing U+0130 (capital I with a dot) yields two code units, which would shift every offset after it.
const lower = (text: string) => text.replaceAll("İ", "i").toLowerCase()

// Start of the densest run of query words in body, -1 when none occurs. Rare words weigh more.
export function matchStart(body: string, query: string, size: number) {
  const text = lower(body)
  const hits: { at: number; word: string }[] = []
  const count = new Map<string, number>()
  for (const word of new Set(contentTokens(query.replaceAll("İ", "i")).filter((w) => w.length > 1))) {
    for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + word.length)) {
      hits.push({ at, word })
      count.set(word, (count.get(word) ?? 0) + 1)
    }
  }
  hits.sort((a, b) => a.at - b.at)
  let best = 0
  let start = -1
  for (let i = 0; i < hits.length; i++) {
    const seen = new Set<string>()
    let score = 0
    for (let j = i; j < hits.length && hits[j]!.at < hits[i]!.at + size - 30; j++) {
      if (seen.has(hits[j]!.word)) continue
      seen.add(hits[j]!.word)
      score += 1 / Math.sqrt(count.get(hits[j]!.word)!)
    }
    if (score <= best) continue
    best = score
    start = Math.max(0, hits[i]!.at - 30)
  }
  return start
}
