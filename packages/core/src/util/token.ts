export * as Token from "./token"

// MiMo 58f9aa6 (#2922) packages/cli/src/util/token.ts: tokens are estimated from UTF-8 bytes, not UTF-16
// units, which undercounted Turkish and CJK text.
export const BYTES_PER_TOKEN = 4

export function estimate(input: string) {
  if (!input) return 0
  return Math.round(Buffer.byteLength(input, "utf8") / BYTES_PER_TOKEN)
}

// MiMo 58f9aa6 (#2922) packages/cli/src/session/checkpoint.ts slicePrefixByUtf8Bytes / sliceSuffixByUtf8Bytes.
function utf8Bytes(codePoint: number) {
  if (codePoint <= 0x7f) return 1
  if (codePoint <= 0x7ff) return 2
  if (codePoint <= 0xffff) return 3
  return 4
}

/** The longest prefix of whole characters that fits in maxBytes of UTF-8. */
export function slicePrefix(text: string, maxBytes: number) {
  let bytes = 0
  let end = 0
  while (end < text.length) {
    const code = text.codePointAt(end)!
    bytes += utf8Bytes(code)
    if (bytes > maxBytes) break
    end += code > 0xffff ? 2 : 1
  }
  return text.slice(0, end)
}

/** The longest suffix of whole characters that fits in maxBytes of UTF-8. */
export function sliceSuffix(text: string, maxBytes: number) {
  let bytes = 0
  let start = text.length
  while (start > 0) {
    const low = text.charCodeAt(start - 1)
    const pair =
      low >= 0xdc00 && low <= 0xdfff && start >= 2 && (text.charCodeAt(start - 2) & 0xfc00) === 0xd800
    bytes += pair ? 4 : utf8Bytes(low)
    if (bytes > maxBytes) break
    start -= pair ? 2 : 1
  }
  return text.slice(start)
}

export function parseQuantity(raw: number | string, hard: number): number | undefined {
  if (typeof raw === "number") return raw
  const s = raw.trim()
  if (s === "") return undefined
  if (s.endsWith("%")) {
    const pct = Number(s.slice(0, -1))
    if (!Number.isFinite(pct)) return undefined
    return Math.floor((hard * pct) / 100)
  }
  const m = s.match(/^([\d.]+)\s*([KkMm])?$/)
  if (!m) return undefined
  const num = Number(m[1])
  if (!Number.isFinite(num)) return undefined
  const suffix = (m[2] ?? "").toLowerCase()
  if (suffix === "k") return Math.floor(num * 1000)
  if (suffix === "m") return Math.floor(num * 1000000)
  return Math.floor(num)
}
