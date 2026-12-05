// Ported from MiMo v0.1.16 history/extract.ts:30-37.
// Isolate every Han char from Han/Latin/digit neighbors so unicode61 phrase
// queries match CJK text inside mixed words (npm打包脚本2).
export function buildSearchIndexText(text: string): string {
  return text
    .replace(/([\p{Script=Han}])(?=\p{Script=Han})/gu, "$1 ")
    .replace(/([\p{Script=Han}])(?=[\p{L}\p{N}])/gu, "$1 ")
    .replace(/([\p{L}\p{N}])(?=\p{Script=Han})/gu, "$1 ")
    .replace(/\s+/g, " ")
    .trim()
}
