import { describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { buildFtsQuery } from "../src/history/fts-query"
import { buildSearchIndexText } from "../src/util/search-text"

function matches(body: string, query: string) {
  const db = new Database(":memory:")
  db.run("CREATE VIRTUAL TABLE t USING fts5(body_idx, tokenize='unicode61 remove_diacritics 1')")
  db.run("INSERT INTO t(body_idx) VALUES (?)", [buildSearchIndexText(body)])
  const fts = buildFtsQuery(query)
  if (!fts) return 0
  const row = db.query("SELECT count(*) AS n FROM t WHERE t MATCH ?").get(fts) as { n: number }
  db.close()
  return row.n
}

describe("history fts query builder", () => {
  test("a dotted word next to another word is not glued into one phrase", () => {
    expect(buildFtsQuery("chmod wc.sh")).toBe('"chmod" AND "wc" AND "sh"')
    expect(matches("chmod +x wc.sh && ./wc.sh", "chmod wc.sh")).toBe(1)
  })

  test("single-token and plain multi-word queries keep their shape", () => {
    expect(buildFtsQuery("wc.sh")).toBe('"wc" AND "sh"')
    expect(buildFtsQuery("chmod wc")).toBe('"chmod" AND "wc"')
    expect(buildFtsQuery("打包脚本")).toBe('"打 包 脚 本"')
    expect(buildFtsQuery("打包，脚本")).toBe('"打 包" AND "脚 本"')
  })

  test("still misses when a word is absent", () => {
    expect(matches("chmod +x wc.sh", "chmod run.sh")).toBe(0)
  })
})
