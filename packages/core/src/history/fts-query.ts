// Ported from MiMo v0.1.16 history/fts-query.ts:1-57.
// Dual-column index: body_idx isolates Han from Han/Latin/digit neighbors, so
// the query applies the same transform; otherwise mixed CJK phrases miss.
export type BuiltFtsQuery = { fts: string | null }

function segmentCjk(text: string): string {
  return text
    .replace(/([\p{Script=Han}])(?=\p{Script=Han})/gu, "$1 ")
    .replace(/([\p{Script=Han}])(?=[\p{L}\p{N}])/gu, "$1 ")
    .replace(/([\p{L}\p{N}])(?=\p{Script=Han})/gu, "$1 ")
    .replace(/\s+/g, " ")
    .trim()
}

function phrase(word: string): string {
  return `"${word.replaceAll('"', '""')}"`
}

const PUNCT = /[、，,。.；;：:！!？?（）()【】\[\]「」“”"'\|/\\]+/

export function buildFtsQuery(raw: string): string | null {
  const q = (raw || "").toLowerCase().trim()
  if (!q) return null

  const segments = q.split(PUNCT).map((s) => s.trim()).filter(Boolean)
  const fts: string[] = []

  const addSegment = (seg: string, adjacent: boolean) => {
    const words = seg.match(/[\p{L}\p{N}_]+/gu)?.filter(Boolean) ?? []
    if (!words.length) return
    if (adjacent) {
      const joined = segmentCjk(words.join(" "))
      if (joined) fts.push(phrase(joined))
      return
    }
    for (const w of words) {
      const sw = segmentCjk(w)
      if (sw) fts.push(phrase(sw))
    }
  }

  if (segments.length >= 2) {
    for (const seg of segments) addSegment(seg, true)
  } else {
    const seg = segments[0] ?? q
    addSegment(seg, !/\s/.test(seg))
  }
  return fts.length ? fts.join(" AND ") : null
}
