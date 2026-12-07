// Ported from MiMo v0.1.18 memory/search-text.ts:1-24 (same algorithm as
// v0.1.16 history/extract.ts:30-37): isolate Han characters for unicode61.
// Isolate every Han char from Han/Latin/digit neighbors so unicode61 phrase
// queries match CJK text inside mixed words (for example "npm" followed by CJK characters).
export function buildSearchIndexText(text: string): string {
  return text
    .replace(/([\p{Script=Han}])(?=\p{Script=Han})/gu, "$1 ")
    .replace(/([\p{Script=Han}])(?=[\p{L}\p{N}])/gu, "$1 ")
    .replace(/([\p{L}\p{N}])(?=\p{Script=Han})/gu, "$1 ")
    .replace(/\s+/g, " ")
    .trim()
}
